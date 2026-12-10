import {
  type DripGasResult,
  type Hex,
  isValidNote,
  type PendingNote,
  type SubmitNoteResult,
} from "@footnote/application";
import { type Context, type Handler, Hono } from "hono";
import { z } from "zod";
import { errorClass } from "./logging.ts";

export type Operator = {
  submit(note: PendingNote): Promise<SubmitNoteResult>;
  drip(player: Hex, ip: string): Promise<DripGasResult>;
};

type AppEnv<Bindings extends object> = { Bindings: Bindings };

const maxBodyBytes = 16 * 1024;
const maxId = 2n ** 256n - 1n;
const attemptBody = z.object({
  id: z.string().max(78).regex(/^\d+$/).transform(BigInt).pipe(z.bigint().positive().max(maxId)),
  note: z.string(),
  salt: z.custom<Hex>((value) => typeof value === "string" && /^0x[0-9a-fA-F]{64}$/.test(value)),
});
const dripBody = z.object({
  player: z.custom<Hex>(
    (value) => typeof value === "string" && /^0x[0-9a-fA-F]{40}$/.test(value) && !/^0x0+$/.test(value),
  ),
});
const attemptCodes = {
  RESOLVED: 200,
  QUEUED: 202,
  BUSY: 429,
  BAD_NOTE: 400,
  COMMITMENT_MISMATCH: 403,
  NOT_PENDING: 409,
  TOO_LATE: 409,
  UNKNOWN_COMPANY: 422,
} as const satisfies Record<SubmitNoteResult["status"], number>;
const dripCodes = { SENT: 200, ENOUGH: 200, ALREADY: 409, LIMIT: 429 } as const satisfies Record<
  DripGasResult["status"],
  number
>;

function actionsAllowed(country: string | undefined): boolean {
  return country !== "US";
}

function sameHost(origin: string, requestUrl: string): boolean {
  try {
    const parsed = new URL(origin);
    return (
      (parsed.protocol === "https:" || parsed.protocol === "http:") &&
      parsed.host === new URL(requestUrl).host
    );
  } catch {
    return false;
  }
}

async function readBytes(body: ReadableStream<Uint8Array> | null): Promise<Uint8Array | null> {
  const bytes = new Uint8Array(maxBodyBytes);
  if (!body) return bytes.subarray(0, 0);

  const reader = body.getReader();
  let size = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return bytes.subarray(0, size);
      if (size + value.byteLength > maxBodyBytes) {
        void reader.cancel().catch(() => undefined);
        return null;
      }
      bytes.set(value, size);
      size += value.byteLength;
    }
  } finally {
    reader.releaseLock();
  }
}

export function createApp<Bindings extends object = object>({
  operator,
  log,
}: {
  operator: (env: Bindings) => Operator;
  log: (event: { path: string; method: string; error: string }) => void;
}) {
  const app = new Hono<AppEnv<Bindings>>();
  function failure(error: unknown, c: Context<AppEnv<Bindings>>) {
    log({ path: c.req.path, method: c.req.method, error: errorClass(error) });
    return c.json({ status: "ERROR" }, 500);
  }
  app.onError(failure);
  app.use("*", async (c, next) => {
    c.header("Cache-Control", "no-store");
    try {
      await next();
    } catch (error) {
      return failure(error, c);
    }
  });
  app.notFound((c) => c.json({ status: "NOT_FOUND" }, 404));
  app.get("/api/health", (c) => c.json({ ok: true }));
  app.get("/api/access", (c) => c.json({ actions: actionsAllowed(c.req.header("cf-ipcountry")) }));

  function action(
    run: (c: Context<AppEnv<Bindings>>, body: unknown) => Promise<Response>,
  ): Handler<AppEnv<Bindings>> {
    return async (c) => {
      if (!actionsAllowed(c.req.header("cf-ipcountry"))) return c.json({ status: "REGION" }, 451);
      const origin = c.req.header("origin");
      if (origin !== undefined && !sameHost(origin, c.req.url)) return c.json({ status: "ORIGIN" }, 403);
      const mediaType = c.req.header("content-type")?.split(";", 1)[0]?.trim().toLowerCase();
      if (mediaType !== "application/json") return c.json({ status: "UNSUPPORTED_MEDIA_TYPE" }, 415);

      const bytes = await readBytes(c.req.raw.body);
      if (!bytes) return c.json({ status: "TOO_LARGE" }, 413);
      let body: unknown;
      try {
        body = JSON.parse(new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(bytes));
      } catch {
        return c.json({ status: "INVALID" }, 400);
      }
      return run(c, body);
    };
  }

  app.post(
    "/api/attempts",
    action(async (c, body) => {
      const parsed = attemptBody.safeParse(body);
      if (!parsed.success) return c.json({ status: "INVALID" }, 400);
      if (!isValidNote(parsed.data.note)) return c.json({ status: "BAD_NOTE" }, 400);
      const result = await operator(c.env).submit(parsed.data);
      return c.json(result, attemptCodes[result.status]);
    }),
  );
  app.post(
    "/api/drip",
    action(async (c, body) => {
      const parsed = dripBody.safeParse(body);
      const ip = c.req.header("cf-connecting-ip");
      if (!parsed.success || !ip) return c.json({ status: "INVALID" }, 400);
      const result = await operator(c.env).drip(parsed.data.player, ip);
      return c.json(result, dripCodes[result.status]);
    }),
  );
  return app;
}
