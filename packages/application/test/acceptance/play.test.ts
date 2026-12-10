import { describe, expect, it } from "vitest";
import {
  type AttemptRecord,
  CommitRejected,
  type PlayerDraft,
  type PlayStep,
  playAttempt,
  resumeDrafts,
  type ServerStatus,
} from "../../src/index.ts";

type Hex = `0x${string}`;
const player = `0x${"aa".repeat(20)}` as const;
const salt = `0x${"ab".repeat(32)}` as const;
const commitment = `0x${"cc".repeat(32)}` as const;
const zero = `0x${"00".repeat(32)}` as const;
const CRCL = 1876042;
const note = "Circle +627%";
const T0 = 1_796_000_000;
const record = (change: Partial<AttemptRecord> = {}): AttemptRecord => ({
  id: 7n,
  player,
  cik: CRCL,
  committedAt: T0,
  status: "RESOLVED",
  decision: "BUY",
  direct: false,
  mask: 3,
  reason: "WRONG_METRIC",
  actualBps: 62678n,
  accession: "0001876042-26-000311",
  version: 1,
  commitment,
  modelHash: zero,
  promptHash: zero,
  transcriptHash: zero,
  ...change,
});
const setup = (
  o: {
    commit?: Error;
    /** Ответы сервера по очереди, последний повторяется. */
    server?: (ServerStatus | Error)[];
    /** Записи из сети по очереди, последняя повторяется. */
    chain?: (AttemptRecord | Error)[];
    drafts?: PlayerDraft[];
    range?: AttemptRecord[];
    now?: number;
  } = {},
) => {
  const log: string[] = [];
  const steps: PlayStep[] = [];
  const pauses: number[] = [];
  const drafts = new Map((o.drafts ?? []).map((d) => [d.commitment, d]));
  const server = [...(o.server ?? (["RESOLVED"] as const))];
  const chain = [...(o.chain ?? [record()])];
  const next = <T>(list: (T | Error)[]): T => {
    const value = list.length > 1 ? list.shift() : list[0];
    if (value instanceof Error) throw value;
    return value as T;
  };
  let now = o.now ?? T0;
  const deps = {
    wallet: {
      address: player,
      commit: async (cik: number, c: Hex) => {
        log.push(`commit ${cik} ${c === commitment} drafts=${drafts.size}`);
        if (o.commit) throw o.commit;
        return { id: 7n, tx: "0x01" as const };
      },
    },
    hasher: {
      commitment: (p: Hex, s: Hex, n: string) =>
        p === player && s === salt && n === note ? commitment : zero,
    },
    salts: { salt: () => salt },
    drafts: {
      save: async (d: PlayerDraft) => {
        log.push(`save id=${d.id}`);
        drafts.set(d.commitment, d);
      },
      list: async (p: Hex) => [...drafts.values()].filter((d) => d.player === p),
      remove: async (c: Hex) => {
        log.push("remove");
        drafts.delete(c);
      },
    },
    server: {
      submit: async (input: { id: bigint; note: string; salt: Hex }) => {
        log.push(`submit ${input.id} ${input.note} ${input.salt === salt}`);
        return next(server);
      },
    },
    reader: {
      attempt: async (id: bigint) => {
        log.push(`read ${id}`);
        return next(chain);
      },
      attemptCount: async () => BigInt(o.range?.length ?? 0),
      range: async (_from: bigint, _count: bigint) => o.range ?? [],
    },
    clock: { now: () => now },
    pause: async (ms: number) => {
      pauses.push(ms);
      now += ms / 1000;
    },
  };
  return { deps, log, steps, pauses, drafts, onStep: (s: PlayStep) => void steps.push(s) };
};
const input = { cik: CRCL, note };
const draft = (change: Partial<PlayerDraft> = {}): PlayerDraft => ({
  player,
  cik: CRCL,
  note,
  salt,
  commitment,
  createdAt: T0,
  id: 7n,
  ...change,
});

describe("playAttempt: попытка игрока", () => {
  it("черновик до транзакции, потом номер, потом сервер; в конце черновик убран", async () => {
    const s = setup();
    expect(await playAttempt(s.deps, input, s.onStep)).toEqual({ status: "RESOLVED", record: record() });
    expect(s.log).toEqual([
      "save id=null",
      `commit ${CRCL} true drafts=1`,
      "save id=7",
      `submit 7 ${note} true`,
      "read 7",
      "remove",
    ]);
    expect(s.steps).toEqual(["SIGN", "COMMITTED", "THINKING"]);
  });
  it("пустая и длинная заметка: ни черновика, ни транзакции", async () => {
    for (const bad of ["  ", "я".repeat(1001)]) {
      const s = setup();
      expect(await playAttempt(s.deps, { cik: CRCL, note: bad }, s.onStep)).toEqual({ status: "BAD_NOTE" });
      expect(s.log).toEqual([]);
    }
  });
  it("игрок отказался подписывать: черновик убран, ошибка видна", async () => {
    const s = setup({ commit: new CommitRejected("no") });
    await expect(playAttempt(s.deps, input, s.onStep)).rejects.toBeInstanceOf(CommitRejected);
    expect(s.drafts.size).toBe(0);
  });
  it("неизвестно, ушла ли транзакция: черновик остаётся", async () => {
    const s = setup({ commit: new Error("timeout") });
    await expect(playAttempt(s.deps, input, s.onStep)).rejects.toThrow("timeout");
    expect(s.drafts.get(commitment)?.id).toBeNull();
  });
  it("в очереди: ждёт решения в сети", async () => {
    const s = setup({
      server: ["QUEUED"],
      chain: [record({ status: "PENDING" }), record({ status: "PENDING" }), record()],
    });
    expect(await playAttempt(s.deps, input, s.onStep)).toMatchObject({ status: "RESOLVED" });
    expect(s.log.filter((l) => l === "read 7")).toHaveLength(3);
  });
  it("узел отстаёт и ещё не знает попытку: ждёт, а не сдаётся", async () => {
    const s = setup({ chain: [record({ status: "NONE" }), record()] });
    expect(await playAttempt(s.deps, input, s.onStep)).toMatchObject({ status: "RESOLVED" });
  });
  it("чтение сети сорвалось один раз: читает снова", async () => {
    const s = setup({ chain: [new Error("429"), record()] });
    expect(await playAttempt(s.deps, input, s.onStep)).toMatchObject({ status: "RESOLVED" });
  });
  it("VOID", async () => {
    const s = setup({ server: ["TOO_LATE"], chain: [record({ status: "VOID" })] });
    expect(await playAttempt(s.deps, input, s.onStep)).toMatchObject({ status: "VOID" });
    expect(s.drafts.size).toBe(0);
  });
  it("сервер сбоит: повторяет с растущими паузами и доходит", async () => {
    const s = setup({ server: ["ERROR", new Error("net"), "RESOLVED"] });
    expect(await playAttempt(s.deps, input, s.onStep)).toMatchObject({ status: "RESOLVED" });
    expect(s.log.filter((l) => l.startsWith("submit"))).toHaveLength(3);
    expect((s.pauses[1] ?? 0) > (s.pauses[0] ?? 0)).toBe(true);
  });
  it("сервер лежит: WAITING, черновик цел, ожидание ограничено двумя минутами", async () => {
    const s = setup({ server: ["ERROR"], chain: [record({ status: "PENDING" })] });
    expect(await playAttempt(s.deps, input, s.onStep)).toEqual({ status: "WAITING", id: 7n });
    expect(s.drafts.size).toBe(1);
    expect(s.pauses.reduce((a, b) => a + b, 0)).toBeLessThanOrEqual(120_000);
  });
  it("очередь не рассосалась: WAITING, черновик цел", async () => {
    const s = setup({ server: ["QUEUED"], chain: [record({ status: "PENDING" })] });
    expect(await playAttempt(s.deps, input, s.onStep)).toEqual({ status: "WAITING", id: 7n });
    expect(s.drafts.size).toBe(1);
  });
  it("M2-18: регион закрыт после commit: отказ, но черновик с солью цел", async () => {
    const s = setup({ server: ["REGION"], chain: [record({ status: "PENDING" })] });
    expect(await playAttempt(s.deps, input, s.onStep)).toEqual({
      status: "REFUSED",
      id: 7n,
      reason: "REGION",
    });
    expect(s.drafts.size).toBe(1);
  });
  for (const change of [{ player: `0x${"bb".repeat(20)}` }, { cik: 5 }, { commitment: zero }] as const) {
    it(`M2-14: под этим номером чужая попытка (${Object.keys(change)[0]}): черновик цел, чужой вердикт не показан`, async () => {
      const s = setup({ chain: [record(change)] });
      expect(await playAttempt(s.deps, input, s.onStep)).toEqual({ status: "WAITING", id: 7n });
      expect(s.drafts.size).toBe(1);
    });
  }
  for (const reason of ["COMMITMENT_MISMATCH", "UNKNOWN_COMPANY", "BAD_NOTE", "INVALID"] as const) {
    it(`M2b-15: ${reason}: отказ без повторов, черновик с солью цел, пока сеть не закрыла попытку`, async () => {
      const s = setup({ server: [reason], chain: [record({ status: "PENDING" })] });
      expect(await playAttempt(s.deps, input, s.onStep)).toEqual({ status: "REFUSED", id: 7n, reason });
      expect(s.log.filter((l) => l.startsWith("submit"))).toHaveLength(1);
      expect(s.drafts.size).toBe(1);
      const later = setup({ drafts: [draft()], chain: [record({ status: "VOID" })] });
      expect(await resumeDrafts(later.deps)).toMatchObject([{ status: "VOID" }]);
      expect(later.drafts.size).toBe(0);
    });
  }
});

describe("resumeDrafts: вернулся после закрытой вкладки", () => {
  it("попытка решена, пока игрока не было: отдаёт решение и убирает черновик", async () => {
    const s = setup({ drafts: [draft()] });
    expect(await resumeDrafts(s.deps)).toEqual([{ status: "RESOLVED", record: record() }]);
    expect(s.drafts.size).toBe(0);
    expect(s.log.some((l) => l.startsWith("submit"))).toBe(false);
  });
  it("ещё ждёт: отправляет заметку снова и доводит до конца", async () => {
    const s = setup({ drafts: [draft()], chain: [record({ status: "PENDING" }), record()] });
    expect(await resumeDrafts(s.deps)).toEqual([{ status: "RESOLVED", record: record() }]);
    expect(s.log.filter((l) => l.startsWith("submit"))).toHaveLength(1);
  });
  it("номер неизвестен: находит попытку по commitment", async () => {
    const other = record({ id: 6n, commitment: zero });
    const s = setup({ drafts: [draft({ id: null })], range: [other, record()], chain: [record()] });
    expect(await resumeDrafts(s.deps)).toEqual([{ status: "RESOLVED", record: record() }]);
    expect(s.log).toContain("save id=7");
  });
  const week = 7 * 86_400;
  it("M2b-15: транзакция не нашлась: соль лежит неделю, игре не мешает", async () => {
    for (const age of [0, 7_200, week - 1]) {
      const s = setup({ drafts: [draft({ id: null })], range: [], now: T0 + age });
      expect(await resumeDrafts(s.deps)).toEqual([]);
      expect(s.drafts.size).toBe(1);
    }
    const old = setup({ drafts: [draft({ id: null })], range: [], now: T0 + week });
    expect(await resumeDrafts(old.deps)).toEqual([]);
    expect(old.drafts.size).toBe(0);
  });
  it("M2b-15: под известным номером другая попытка: два часа ждёт узел, потом не мешает играть, через неделю убран", async () => {
    const foreign = record({ commitment: zero });
    const fresh = setup({ drafts: [draft()], chain: [foreign], now: T0 + 7_199 });
    expect(await resumeDrafts(fresh.deps)).toEqual([{ status: "WAITING", id: 7n }]);
    const stale = setup({ drafts: [draft()], chain: [foreign], now: T0 + 7_200 });
    expect(await resumeDrafts(stale.deps)).toEqual([]);
    expect(stale.drafts.size).toBe(1);
    const old = setup({ drafts: [draft()], chain: [foreign], now: T0 + week });
    expect(await resumeDrafts(old.deps)).toEqual([]);
    expect(old.drafts.size).toBe(0);
  });
  it("M2b-15: вернулся через неделю, попытка решена: показываем решение", async () => {
    const s = setup({ drafts: [draft()], now: T0 + week });
    expect(await resumeDrafts(s.deps)).toEqual([{ status: "RESOLVED", record: record() }]);
    expect(s.drafts.size).toBe(0);
  });
  it("M2b-15: сеть не ответила: черновик не удаляется даже через неделю", async () => {
    const s = setup({ drafts: [draft()], chain: [new Error("429")], now: T0 + week });
    expect(await resumeDrafts(s.deps)).toEqual([]);
    expect(s.drafts.size).toBe(1);
  });
  it("чужие черновики не трогает", async () => {
    const s = setup({ drafts: [draft({ player: `0x${"bb".repeat(20)}` })] });
    expect(await resumeDrafts(s.deps)).toEqual([]);
    expect(s.drafts.size).toBe(1);
  });
  it("хранилище отдало чужой черновик: не отправляет его от своего имени", async () => {
    const s = setup({ chain: [record({ status: "PENDING" })] });
    s.deps.drafts.list = async () => [draft({ player: `0x${"bb".repeat(20)}` })];
    expect(await resumeDrafts(s.deps)).toEqual([]);
    expect(s.log).toEqual([]);
  });
  it("M2-15: номер неизвестен: листает назад по 200, пока не дойдёт до времени черновика", async () => {
    const s = setup({ drafts: [draft({ id: null })] });
    const ranges: [bigint, bigint][] = [];
    s.deps.reader.attemptCount = async () => 1_000n;
    s.deps.reader.range = async (from: bigint, count: bigint) => {
      ranges.push([from, count]);
      if (from === 401n) return [record({ id: 450n })];
      return [record({ id: from, commitment: zero, committedAt: T0 + 500 })];
    };
    s.deps.reader.attempt = async () => record({ id: 450n });
    expect(await resumeDrafts(s.deps)).toMatchObject([{ status: "RESOLVED" }]);
    expect(ranges).toEqual([
      [801n, 200n],
      [601n, 200n],
      [401n, 200n],
    ]);
  });
  it("M2-15: страница целиком старше черновика: дальше не листает", async () => {
    const s = setup({ drafts: [draft({ id: null })] });
    let pages = 0;
    s.deps.reader.attemptCount = async () => 1_000n;
    s.deps.reader.range = async (from: bigint) => {
      pages += 1;
      return [record({ id: from, commitment: zero, committedAt: T0 - 600 })];
    };
    expect(await resumeDrafts(s.deps)).toEqual([]);
    expect(pages).toBe(1);
  });
  it("сбой одного черновика не мешает другому", async () => {
    const second = draft({ commitment: `0x${"dd".repeat(32)}`, id: 8n });
    const s = setup({ drafts: [draft(), second] });
    s.deps.reader.attempt = async (id: bigint) => {
      if (id === 7n) throw new Error("rpc");
      return record({ id: 8n, commitment: second.commitment });
    };
    expect(await resumeDrafts(s.deps)).toEqual([
      { status: "RESOLVED", record: record({ id: 8n, commitment: second.commitment }) },
    ]);
    expect([...s.drafts.keys()]).toEqual([commitment]);
  });
});
