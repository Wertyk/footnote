import { type ArenaServer, DRIP, type Hex, type ServerStatus } from "@footnote/application";
import { z } from "zod";

const submitStatus = z.object({
  status: z.enum([
    "RESOLVED",
    "QUEUED",
    "BAD_NOTE",
    "COMMITMENT_MISMATCH",
    "NOT_PENDING",
    "TOO_LATE",
    "UNKNOWN_COMPANY",
    "REGION",
    "INVALID",
    "BUSY",
    "ERROR",
  ]),
});
const dripStatus = z.object({
  status: z.enum(["SENT", "ENOUGH", "ALREADY", "LIMIT", "REGION", "ERROR"]),
});
const accessStatus = z.object({ actions: z.boolean() });
type ArenaAccess = "allowed" | "blocked" | "unknown";

async function readJson(response: Response): Promise<unknown> {
  return response.json().catch(() => undefined);
}

export function createArenaApi({ fetch }: { fetch: typeof globalThis.fetch }) {
  const post = (path: string, body: object) =>
    fetch(path, {
      method: "POST",
      signal: AbortSignal.timeout(20_000),
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });

  const submit: ArenaServer["submit"] = async ({ id, note, salt }): Promise<ServerStatus> => {
    const response = await post("/api/attempts", { id: id.toString(), note, salt });
    const parsed = submitStatus.safeParse(await readJson(response));
    if (!parsed.success || response.status >= 500) return "ERROR";
    if (!response.ok && parsed.data.status === "RESOLVED") return "ERROR";
    return parsed.data.status;
  };

  return {
    submit,
    async drip(player: Hex): Promise<DripStatus> {
      const response = await post("/api/drip", { player });
      const parsed = dripStatus.safeParse(await readJson(response));
      return response.status < 500 && parsed.success ? parsed.data.status : "ERROR";
    },
    async access(): Promise<ArenaAccess> {
      try {
        const response = await fetch("/api/access", {
          cache: "no-store",
          signal: AbortSignal.timeout(6_000),
        });
        if (!response.ok) return "unknown";
        const parsed = accessStatus.safeParse(await readJson(response));
        if (!parsed.success) return "unknown";
        return parsed.data.actions ? "allowed" : "blocked";
      } catch {
        return "unknown";
      }
    },
  };
}

type DripStatus = z.infer<typeof dripStatus>["status"];
const minimumCommitBalance = 2_000_000_000_000n;
const balanceChecks = 8;

export async function ensureGas(
  {
    balanceOf,
    drip,
    pause,
  }: {
    balanceOf(player: Hex): Promise<bigint>;
    drip(player: Hex): Promise<DripStatus>;
    pause(ms: number): Promise<void>;
  },
  player: Hex,
): Promise<DripStatus> {
  try {
    let balance = await balanceOf(player);
    if (balance >= DRIP.enoughWei) return "ENOUGH";

    const status = await drip(player);
    if (status === "REGION") return status;
    if (status !== "SENT") return balance >= minimumCommitBalance ? "ENOUGH" : status;

    for (let check = 0; check < balanceChecks; check++) {
      if (check > 0) await pause(1_000);
      balance = await balanceOf(player);
      if (balance >= minimumCommitBalance) return "SENT";
    }
    return "ERROR";
  } catch {
    return "ERROR";
  }
}
