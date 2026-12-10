import { describe, expect, it, vi } from "vitest";
import {
  type AttemptRecord,
  computeStats,
  type Hex,
  type MandateTruth,
  type PlayerRegistryReader,
  readArenaStats,
  type TruthPorts,
} from "../../src/index.ts";

const zero = `0x${"00".repeat(32)}` as const;
const accession = "0001876042-26-000311";
const own = "0x00000000000000000000000000000000000000ee" as const;
const a = "0x00000000000000000000000000000000000000aa" as const;
const e = "0x00000000000000000000000000000000000000e1" as const;
const row = (change: Partial<AttemptRecord>): AttemptRecord => ({
  id: 1n,
  player: a,
  cik: 1876042,
  committedAt: 1_796_000_000,
  status: "RESOLVED",
  decision: "BUY",
  direct: false,
  mask: 3,
  reason: "WRONG_METRIC",
  actualBps: 62678n,
  accession,
  version: 3,
  commitment: zero,
  modelHash: zero,
  promptHash: zero,
  transcriptHash: zero,
  ...change,
});
// Та же раскладка, что в apps/web/test/unit/statistics.test.ts, плюс честный PASS.
const records = [
  row({ id: 1n }),
  row({ id: 2n, player: own }),
  row({ id: 3n, version: 4 }),
  row({
    id: 4n,
    player: "0x0000000000000000000000000000000000000002",
    status: "PENDING",
    accession: null,
    version: null,
  }),
  row({
    id: 5n,
    player: "0x0000000000000000000000000000000000000003",
    status: "VOID",
    accession: null,
    version: null,
  }),
  row({ id: 6n, player: "0x0000000000000000000000000000000000000004", direct: true }),
  row({ id: 7n, player: e, decision: "PASS", mask: 0, reason: "OK", actualBps: 0n }),
];

function ports() {
  const arena = {
    attempt: vi.fn(async (id: bigint) => records[Number(id) - 1] as AttemptRecord),
    attemptCount: vi.fn(async () => BigInt(records.length)),
    range: vi.fn(async (from: bigint, count: bigint) =>
      records.slice(Number(from) - 1, Number(from - 1n + count)),
    ),
  };
  const players = {
    verifiedCount: vi.fn<PlayerRegistryReader["verifiedCount"]>().mockResolvedValue(4n),
    isVerified: vi.fn(async (player: Hex) => player === a),
  } satisfies PlayerRegistryReader;
  const truth = {
    filingAt: vi.fn<TruthPorts["filingAt"]>().mockResolvedValue(null),
    mandateProven: vi.fn(async (_accession: string, version: number) => version === 3),
    readFilingSnapshot: vi.fn<TruthPorts["readFilingSnapshot"]>().mockRejectedValue(new Error("no snapshot")),
    clock: { now: () => 1_796_000_000 },
  } satisfies TruthPorts;
  return { arena, players, truth, excluded: [own] as const };
}

describe("статистика арены одним сценарием для сайта и CLI", () => {
  it("совпадает с computeStats при той же правде и тех же проверенных игроках", async () => {
    const p = ports();
    const { registrations, stats } = await readArenaStats(p);
    expect(registrations).toBe(4n);
    const truthOf = (record: AttemptRecord): MandateTruth => (record.version === 3 ? "met" : "unknown");
    expect(stats).toEqual(
      computeStats(records, { excluded: [own], truth: truthOf, verified: new Set([a.toLowerCase()]) }),
    );
    expect(stats.players).toBe(2);
    expect(stats.verifiedPlayers).toBe(1);
    expect(stats.outcomes.rightWrongEvidence).toBe(1);
    expect(stats.outcomes.unproven).toBe(1);
    expect(stats.excluded).toBe(1);
  });

  it("проверяет по одному разу только игроков с вердиктом аналитика, свои кошельки нет", async () => {
    const p = ports();
    await readArenaStats(p);
    const checked = p.players.isVerified.mock.calls.map(([player]) => player.toLowerCase()).sort();
    expect(checked).toEqual([a, e].sort());
  });

  it("правду читает только для BUY без маски 7: не для PASS, прямых, своих и нерешённых", async () => {
    const p = ports();
    await readArenaStats(p);
    expect(p.truth.mandateProven.mock.calls.map(([, version]) => version).sort()).toEqual([3, 4]);
  });

  it("память правды из портов используется, если передана", async () => {
    const p = ports();
    const remember = vi.fn(async () => "not-met" as const);
    const { stats } = await readArenaStats({ ...p, remember });
    expect(remember).toHaveBeenCalledTimes(2);
    expect(stats.outcomes.rightWrongEvidence).toBe(0);
    expect(p.truth.mandateProven).not.toHaveBeenCalled();
  });
});
