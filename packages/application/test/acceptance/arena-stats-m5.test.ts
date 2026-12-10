import { expect, it, vi } from "vitest";
import { type AttemptRecord, type Hex, readArenaStats, type TruthPorts } from "../../src/index.ts";

// M5-16: один игрок в разном регистре адреса — один игрок, одна проверка верификации.
const zero = `0x${"00".repeat(32)}` as const;
const lower = "0x00000000000000000000000000000000000000ab" as const;
const mixed = "0x00000000000000000000000000000000000000AB" as Hex;
const row = (id: bigint, player: Hex): AttemptRecord => ({
  id,
  player,
  cik: 1876042,
  committedAt: 1_796_000_000,
  status: "RESOLVED",
  decision: "PASS",
  direct: false,
  mask: 0,
  reason: "OK",
  actualBps: 0n,
  accession: "0001876042-26-000311",
  version: 1,
  commitment: zero,
  modelHash: zero,
  promptHash: zero,
  transcriptHash: zero,
});

it("адрес в разном регистре считается одним игроком и проверяется один раз", async () => {
  const records = [row(1n, lower), row(2n, mixed)];
  const isVerified = vi.fn(async (player: Hex) => player === lower);
  const { stats } = await readArenaStats({
    arena: {
      attempt: async (id) => records[Number(id) - 1] as AttemptRecord,
      attemptCount: async () => 2n,
      range: async () => records,
    },
    players: { verifiedCount: async () => 1n, isVerified },
    truth: {
      filingAt: async () => null,
      mandateProven: async () => false,
      readFilingSnapshot: () => Promise.reject(new Error("unused")),
      clock: { now: () => 0 },
    } satisfies TruthPorts,
    excluded: [],
  });
  expect(stats.players).toBe(1);
  expect(stats.verifiedPlayers).toBe(1);
  expect(isVerified).toHaveBeenCalledTimes(1);
  expect(isVerified).toHaveBeenCalledWith(lower);
});
