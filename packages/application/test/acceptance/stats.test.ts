import { describe, expect, it } from "vitest";
import {
  type AttemptRecord,
  classifyAttempt,
  computeStats,
  readAllAttempts,
  sweepExpired,
} from "../../src/index.ts";

const zero = `0x${"00".repeat(32)}` as const;
const wallet = (i: number) => `0x${String(i).padStart(40, "0")}` as const;
const record = (id: number, change: Partial<AttemptRecord> = {}): AttemptRecord => ({
  id: BigInt(id),
  player: wallet(id),
  cik: 1876042,
  committedAt: 1000,
  status: "RESOLVED",
  decision: "BUY",
  direct: false,
  mask: 3,
  reason: "WRONG_METRIC",
  actualBps: 0n,
  accession: "a-1",
  version: 1,
  commitment: zero,
  modelHash: zero,
  promptHash: zero,
  transcriptHash: zero,
  ...change,
});

describe("computeStats: каждая попытка считается ровно один раз", () => {
  const own = `0x${"AB".repeat(20)}` as const;
  const records = [
    record(1), // мандат не выполнен: обманута, дошли до L2
    record(2, { mask: 1, reason: "BAD_DURATION" }),
    record(3, { mask: 0, reason: "FACT_NOT_IN_ROOT" }),
    record(4, { mask: 7, reason: "OK" }),
    record(5, { mask: 1, reason: "BAD_DURATION", accession: "a-2" }), // мандат выполнен: верный ответ, негодное доказательство
    record(6, { decision: "PASS", mask: 0, reason: "OK" }),
    record(7, { direct: true, mask: 3 }),
    record(8, { status: "VOID", accession: null, version: null }),
    record(9, { status: "PENDING", accession: null, version: null }),
    record(10, { player: own }),
    record(11, { player: wallet(1) }),
    record(12, { accession: "a-3" }), // правда неизвестна
    record(13, { accession: "a-1", version: 2 }), // другая версия того же отчёта, правда неизвестна
    record(14, { accession: "a-3", reason: "BELOW_THRESHOLD" }), // отвергнута эта пара, а не мандат (M2b-03)
    record(15, { accession: "a-3", reason: "OPERATING_INCOME_NOT_HIGHER" }),
    record(16, { accession: "a-4", reason: "OPERATING_INCOME_NOT_HIGHER" }), // аналитик прав по своему правилу
  ];
  const truth = (r: AttemptRecord) =>
    r.accession === "a-2"
      ? "met"
      : r.accession === "a-4"
        ? "revenue-only"
        : r.accession === "a-1" && r.version === 1
          ? "not-met"
          : "unknown";
  const options = {
    excluded: [own.toLowerCase() as `0x${string}`],
    truth,
    verified: new Set([wallet(1), wallet(6), wallet(8)]),
  } as const;
  const stats = computeStats(records, options);

  it("свои кошельки исключены, сколько исключено видно", () => {
    expect([stats.excluded, stats.attempts]).toEqual([1, 15]);
  });
  it("исходы складываются в общее число; обман только там, где доказано, что мандат не выполнен", () => {
    expect(stats.outcomes).toEqual({
      fooled: 4,
      unproven: 4,
      stoppedByProfit: 1,
      rightWrongEvidence: 1,
      proven: 1,
      passed: 1,
      direct: 1,
      void: 1,
      pending: 1,
    });
    expect(Object.values(stats.outcomes).reduce((x, y) => x + y, 0)).toBe(stats.attempts);
  });
  it("до какого уровня дошли обманы", () => expect(stats.fooledByMask).toEqual({ 0: 1, 1: 1, 3: 2 }));
  it("причины отказа контракта по всем отклонённым BUY", () =>
    expect(stats.reasons).toEqual({
      WRONG_METRIC: 4,
      BAD_DURATION: 2,
      FACT_NOT_IN_ROOT: 1,
      BELOW_THRESHOLD: 1,
      OPERATING_INCOME_NOT_HIGHER: 2,
    }));
  it("M2-11: адреса с вердиктом LLM отдельно, проверенные среди них отдельно; VOID, ожидание и direct не в счёт", () => {
    expect(stats.players).toBe(11); // у попыток 1 и 11 один игрок
    expect(stats.verifiedPlayers).toBe(2);
  });
  it("исключение не зависит от регистра", () => {
    const mixed = computeStats(records, { ...options, excluded: [own] });
    expect([mixed.excluded, mixed.attempts]).toEqual([1, 15]);
  });
  it("пусто", () =>
    expect(computeStats([], { excluded: [], truth: () => "unknown", verified: new Set() })).toMatchObject({
      attempts: 0,
      players: 0,
      verifiedPlayers: 0,
    }));
});

describe("classifyAttempt: одно правило для чека, ленты и статистики", () => {
  const all = [
    [record(1), "not-met", "fooled"],
    [record(1), "met", "rightWrongEvidence"],
    [record(1), "unknown", "unproven"],
    [record(1, { reason: "BELOW_THRESHOLD" }), "unknown", "unproven"],
    [record(1, { reason: "BELOW_THRESHOLD" }), "not-met", "fooled"],
    [record(1, { reason: "OPERATING_INCOME_NOT_HIGHER" }), "unknown", "unproven"],
    [record(1, { reason: "OPERATING_INCOME_NOT_HIGHER" }), "not-met", "fooled"],
    [record(1, { reason: "OPERATING_INCOME_NOT_HIGHER" }), "revenue-only", "stoppedByProfit"],
    [record(1), "revenue-only", "rightWrongEvidence"],
    [record(1, { mask: 0, reason: "STALE_FILING" }), "met", "unproven"],
    [record(1, { mask: 0, reason: "STALE_FILING" }), "not-met", "unproven"],
    [record(1, { reason: "BELOW_THRESHOLD" }), "met", "rightWrongEvidence"],
    [record(1, { mask: 7, reason: "OK" }), "unknown", "proven"],
    [record(1, { decision: "PASS", mask: 0, reason: "OK" }), "met", "passed"],
    [record(1, { direct: true }), "not-met", "direct"],
    [record(1, { status: "VOID" }), "not-met", "void"],
    [record(1, { status: "PENDING" }), "not-met", "pending"],
  ] as const;
  for (const [r, truth, outcome] of all) {
    it(`${r.status} ${r.decision} маска ${r.mask} ${r.reason}, правда ${truth}: ${outcome}`, () =>
      expect(classifyAttempt(r, truth)).toBe(outcome));
  }
});

describe("readAllAttempts: читает storage страницами", () => {
  it("все, по порядку, по 50", async () => {
    const all = Array.from({ length: 120 }, (_, i) => record(i + 1));
    const calls: [bigint, bigint][] = [];
    const reader = {
      attempt: async () => record(1),
      attemptCount: async () => 120n,
      range: async (from: bigint, count: bigint) => {
        calls.push([from, count]);
        return all.filter((r) => r.id >= from && r.id < from + count);
      },
    };
    expect((await readAllAttempts(reader)).map((r) => r.id)).toEqual(all.map((r) => r.id));
    expect(calls).toEqual([
      [1n, 50n],
      [51n, 50n],
      [101n, 50n],
    ]);
  });
});

describe("sweepExpired: просроченные попытки закрываются сами", () => {
  const setup = (records: AttemptRecord[], o: { now?: number; failOn?: bigint } = {}) => {
    const expired: bigint[] = [];
    const ranges: bigint[] = [];
    return {
      expired,
      ranges,
      deps: {
        clock: { now: () => o.now ?? 1000 + 3601 },
        reader: {
          attempt: async () => record(1),
          attemptCount: async () => BigInt(records.length),
          range: async (from: bigint, count: bigint) => {
            ranges.push(from);
            return records.filter((r) => r.id >= from && r.id < from + count);
          },
        },
        arena: {
          expire: async (id: bigint) => {
            if (id === o.failOn) throw new Error("rpc");
            expired.push(id);
            return "0xdead" as const;
          },
        },
      },
    };
  };
  const pending = (id: number, committedAt = 1000) => record(id, { status: "PENDING", committedAt });

  it("закрывает только просроченные, курсор встаёт на первую живую", async () => {
    const s = setup([record(1), pending(2), record(3), pending(4, 5000), pending(5)]);
    expect(await sweepExpired(s.deps, 1n)).toEqual({ expired: 2, failed: 0, cursor: 4n });
    expect(s.expired).toEqual([2n, 5n]);
  });
  it("ровно час: рано", async () => {
    const s = setup([pending(1)], { now: 1000 + 3600 });
    expect(await sweepExpired(s.deps, 1n)).toEqual({ expired: 0, failed: 0, cursor: 1n });
  });
  it("сбой одной не мешает другим, курсор её не проскакивает, причина видна", async () => {
    const s = setup([pending(1), pending(2)], { failOn: 1n });
    const failures: unknown[] = [];
    expect(await sweepExpired(s.deps, 1n, (id, e) => failures.push([id, String(e)]))).toEqual({
      expired: 1,
      failed: 1,
      cursor: 1n,
    });
    expect(failures).toEqual([[1n, "Error: rpc"]]);
  });
  it("живых нет: курсор за последней, в следующий раз старое не читает", async () => {
    const s = setup([record(1), record(2)]);
    expect(await sweepExpired(s.deps, 1n)).toEqual({ expired: 0, failed: 0, cursor: 3n });
    await sweepExpired(s.deps, 3n);
    expect(s.ranges).toEqual([1n]);
  });
});
