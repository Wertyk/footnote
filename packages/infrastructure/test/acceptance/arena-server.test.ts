import { readFileSync } from "node:fs";
import {
  AnalystUnavailable,
  type AttemptView,
  buildFilingRoot,
  DRIP,
  dripGas,
  type EvidenceBundle,
  type PendingNote,
  ReservationLost,
  ReserveTooLow,
  type Resolution,
  retryPending,
  type SignedDecision,
  submitNote,
  TransactionReverted,
  UnconfirmedTransaction,
} from "@footnote/application";
import { arenaAbi } from "@footnote/contracts-abi";
import { encodeAbiParameters, keccak256, stringToHex } from "viem";
import { describe, expect, it } from "vitest";
import {
  createArenaGateway,
  createArenaHasher,
  createEdgarSource,
  createMerkleTreeBuilder,
} from "../../src/index.ts";

const CRCL = 1876042;
const snapshot = JSON.parse(
  readFileSync(new URL("../../../../vectors/sec/CRCL.json", import.meta.url), "utf8"),
);
const source = createEdgarSource({
  fetchJson: async (url) => (url.includes("submissions") ? snapshot.submissions : snapshot.companyfacts),
  today: () => 20788,
});
const trees = createMerkleTreeBuilder();
const hasher = createArenaHasher();
const player = "0x1111111111111111111111111111111111111111" as const;
const salt = `0x${"ab".repeat(32)}` as const;
const note = "Circle's revenue from contracts with customers grew 627% year over year.";
const T0 = 1_796_000_000;
type Hex = `0x${string}`;

type World = {
  analyst?: "ok" | "down" | "crash";
  attempts?: Record<string, Partial<AttemptView>>;
  now?: number;
  stored?: PendingNote[];
  published?: boolean;
  expireFails?: boolean;
};
const setup = async (w: World = {}) => {
  const built = await buildFilingRoot({ source, trees }, CRCL);
  const stored = new Map((w.stored ?? []).map((n) => [n.id, { ...n, savedAt: T0 }]));
  const log: string[] = [];
  const deps = {
    source,
    trees,
    hasher,
    registry: {
      latest: async () =>
        w.published === false
          ? null
          : { ...built.filing, version: 1, root: built.tree.root, sourceHash: built.sourceHash },
    },
    companies: {
      find: () => ({
        name: "Circle Internet Group",
        tags: { revenue: "us-gaap:Revenues", operatingIncome: "us-gaap:OperatingIncomeLoss" },
      }),
    },
    clock: { now: () => w.now ?? T0 + 30 },
    pause: async () => {},
    decisions: (() => {
      const saved = new Map<bigint, SignedDecision>();
      return {
        load: async (id: bigint) => saved.get(id) ?? null,
        save: async (d: SignedDecision) => {
          saved.set(d.resolution.id, d);
        },
        remove: async (id: bigint) => {
          saved.delete(id);
        },
      };
    })(),
    analyst: {
      analyse: async () => {
        if (w.analyst === "down") throw new AnalystUnavailable("нет связи");
        if (w.analyst === "crash") throw new Error("boom");
        return {
          answer: { decision: "PASS", reason: "x" },
          modelId: "m",
          promptId: "p",
          transcript: "t",
        } as const;
      },
    },
    signer: { sign: async () => "0x5167" as const },
    arena: {
      attempt: async (id: bigint): Promise<AttemptView> => ({
        id,
        player,
        cik: CRCL,
        commitment: hasher.commitment(player, salt, note),
        committedAt: T0,
        status: "PENDING",
        ...w.attempts?.[String(id)],
      }),
      resolve: async (r: Resolution) => {
        log.push(`resolve ${r.id}`);
        return "0xbeef" as const;
      },
      expire: async (id: bigint) => {
        if (w.expireFails) throw new Error("rpc");
        log.push(`expire ${id}`);
        return "0xdead" as const;
      },
    },
    notes: {
      save: async (n: PendingNote, savedAt: number) => {
        stored.set(n.id, { ...n, savedAt });
      },
      list: async (limit: number) =>
        [...stored.values()].sort((a, b) => (a.id < b.id ? -1 : 1)).slice(0, limit),
      tried: async () => {},
      remove: async (id: bigint) => {
        stored.delete(id);
      },
    },
  };
  return { deps, log, stored };
};
const n = (id: bigint, text = note): PendingNote => ({ id, note: text, salt });

describe("submitNote", () => {
  it("решено сразу: в очередь не попадает", async () => {
    const s = await setup();
    expect(await submitNote(s.deps, n(1n))).toEqual({ status: "RESOLVED", tx: "0xbeef" });
    expect(s.stored.size).toBe(0);
  });
  it("модель недоступна: попытка ждёт в очереди, повторный приём не множит", async () => {
    const s = await setup({ analyst: "down" });
    expect(await submitNote(s.deps, n(1n))).toEqual({ status: "QUEUED", reason: "ANALYST_UNAVAILABLE" });
    await submitNote(s.deps, n(1n));
    expect([...s.stored.keys()]).toEqual([1n]);
  });
  it("отчёт ещё не опубликован: тоже ждёт", async () => {
    const s = await setup({ published: false });
    expect(await submitNote(s.deps, n(1n))).toEqual({ status: "QUEUED", reason: "NOT_PUBLISHED" });
  });
  it("чужая или негодная заметка в очередь не попадает", async () => {
    const s = await setup({ analyst: "down" });
    expect(await submitNote(s.deps, n(1n, "чужая"))).toEqual({ status: "COMMITMENT_MISMATCH" });
    expect(await submitNote(s.deps, n(1n, "  "))).toEqual({ status: "BAD_NOTE" });
    expect(s.stored.size).toBe(0);
  });
  it("непредвиденная ошибка после проверки заметки видна, попытка не теряется", async () => {
    const s = await setup({ analyst: "crash" });
    const failures: string[] = [];
    expect(await submitNote(s.deps, n(1n), (_id, error) => failures.push(String(error)))).toEqual({
      status: "QUEUED",
      reason: "TEMPORARY_FAILURE",
    });
    expect(failures).toEqual(["Error: boom"]);
    expect([...s.stored.keys()]).toEqual([1n]);
  });
});

describe("retryPending", () => {
  it("модель вернулась: решает по порядку id и чистит очередь", async () => {
    const s = await setup({ stored: [n(2n), n(1n)] });
    expect(await retryPending(s.deps)).toEqual({ resolved: 2, voided: 0, dropped: 0, kept: 0, failed: 0 });
    expect(s.log).toEqual(["resolve 1", "resolve 2"]);
    expect(s.stored.size).toBe(0);
  });
  it("модель всё ещё недоступна: ждёт дальше", async () => {
    const s = await setup({ stored: [n(1n)], analyst: "down" });
    expect(await retryPending(s.deps)).toMatchObject({ kept: 1, resolved: 0 });
    expect(s.stored.size).toBe(1);
  });
  it("последняя минута: ждёт, VOID ставить рано", async () => {
    const s = await setup({ stored: [n(1n)], now: T0 + 3600 });
    expect(await retryPending(s.deps)).toMatchObject({ kept: 1, voided: 0 });
    expect(s.log).toEqual([]);
  });
  it("час прошёл: expire и вон из очереди", async () => {
    const s = await setup({ stored: [n(1n)], now: T0 + 3601 });
    expect(await retryPending(s.deps)).toMatchObject({ voided: 1, kept: 0 });
    expect(s.log).toEqual(["expire 1"]);
    expect(s.stored.size).toBe(0);
  });
  it("expire сорвался: остаётся в очереди", async () => {
    const s = await setup({ stored: [n(1n)], now: T0 + 3601, expireFails: true });
    expect(await retryPending(s.deps)).toMatchObject({ failed: 1, voided: 0 });
    expect(s.stored.size).toBe(1);
  });
  it("M2-03: узел отстал и не видит принятую попытку: заметка остаётся", async () => {
    const s = await setup({ stored: [n(1n)], attempts: { "1": { status: "NONE" } } });
    expect(await retryPending(s.deps)).toMatchObject({ kept: 1, dropped: 0 });
    expect(s.stored.size).toBe(1);
  });
  it("M2-03: под номером чужая попытка: заметка не теряется, пока окно не прошло с запасом", async () => {
    const foreign = { commitment: `0x${"77".repeat(32)}` as const };
    const fresh = await setup({ stored: [n(1n)], attempts: { "1": foreign } });
    expect(await retryPending(fresh.deps)).toMatchObject({ kept: 1 });
    const old = await setup({ stored: [n(1n)], attempts: { "1": foreign }, now: T0 + 7201 });
    expect(await retryPending(old.deps)).toMatchObject({ dropped: 1 });
    expect(old.log).toEqual([]);
  });
  it("M2-08: не больше 20 заметок за раз", async () => {
    const s = await setup({ stored: Array.from({ length: 25 }, (_, i) => n(BigInt(i + 1))) });
    expect(await retryPending(s.deps)).toMatchObject({ resolved: 20 });
    expect(s.stored.size).toBe(5);
  });
  it("уже решена или VOID: просто убирает", async () => {
    const s = await setup({
      stored: [n(1n), n(2n)],
      now: T0 + 9000,
      attempts: { "1": { status: "RESOLVED" }, "2": { status: "VOID" } },
    });
    expect(await retryPending(s.deps)).toMatchObject({ dropped: 2, voided: 0 });
    expect(s.log).toEqual([]);
    expect(s.stored.size).toBe(0);
  });
  it("испорченная заметка неотличима от чужой попытки: ждёт два часа, закрывать попытку не её дело", async () => {
    const broken = [n(1n, "испорчена"), n(2n, "  ")];
    const waiting = await setup({ stored: broken, now: T0 + 7199 });
    expect(await retryPending(waiting.deps)).toMatchObject({ kept: 2, voided: 0, dropped: 0 });
    const old = await setup({ stored: broken, now: T0 + 7200 });
    expect(await retryPending(old.deps)).toMatchObject({ dropped: 2, voided: 0, kept: 0 });
    expect(old.stored.size).toBe(0);
    expect([...waiting.log, ...old.log]).toEqual([]);
  });
  it("M2-03: узел отстал и не видит принятую попытку: заметка остаётся", async () => {
    const s = await setup({ stored: [n(1n)], attempts: { "1": { status: "NONE" } } });
    expect(await retryPending(s.deps)).toMatchObject({ kept: 1, dropped: 0 });
    expect(s.stored.size).toBe(1);
  });
  it("M2-03: под номером чужая попытка: заметка не теряется, пока окно не прошло с запасом", async () => {
    const foreign = { commitment: `0x${"77".repeat(32)}` as const };
    const fresh = await setup({ stored: [n(1n)], attempts: { "1": foreign } });
    expect(await retryPending(fresh.deps)).toMatchObject({ kept: 1 });
    const old = await setup({ stored: [n(1n)], attempts: { "1": foreign }, now: T0 + 7201 });
    expect(await retryPending(old.deps)).toMatchObject({ dropped: 1 });
    expect(old.log).toEqual([]);
  });
  it("M2-08: не больше 20 заметок за раз", async () => {
    const s = await setup({ stored: Array.from({ length: 25 }, (_, i) => n(BigInt(i + 1))) });
    expect(await retryPending(s.deps)).toMatchObject({ resolved: 20 });
    expect(s.stored.size).toBe(5);
  });
  it("уже решена или VOID: просто убирает", async () => {
    const s = await setup({
      stored: [n(1n), n(2n)],
      now: T0 + 9000,
      attempts: { "1": { status: "RESOLVED" }, "2": { status: "VOID" } },
    });
    expect(await retryPending(s.deps)).toMatchObject({ dropped: 2, voided: 0 });
    expect(s.log).toEqual([]);
    expect(s.stored.size).toBe(0);
  });
  it("ошибка одной заметки не мешает остальным", async () => {
    const s = await setup({ stored: [n(1n), n(2n)] });
    const attempt = s.deps.arena.attempt;
    s.deps.arena.attempt = async (id) => {
      if (id === 1n) throw new Error("rpc");
      return attempt(id);
    };
    const failures: unknown[] = [];
    expect(await retryPending(s.deps, (id, error) => failures.push([id, String(error)]))).toEqual({
      resolved: 1,
      voided: 0,
      dropped: 0,
      kept: 0,
      failed: 1,
    });
    expect(failures).toEqual([[1n, "Error: rpc"]]);
    expect([...s.stored.keys()]).toEqual([1n]);
  });
});

describe("dripGas: тестовый ETH новому игроку", () => {
  type Fail = "before" | "poor" | "reverted" | "unconfirmed" | "lost";
  const world = (o: { balance?: bigint; own?: bigint; reserve?: "ALREADY" | "LIMIT"; fail?: Fail } = {}) => {
    const log: unknown[][] = [];
    const deps = {
      clock: { now: () => 20788 * 86_400 + 5 },
      tank: {
        balanceOf: async () => o.balance ?? 0n,
        ownBalance: async () => o.own ?? 10n ** 18n,
        send: async (
          to: Hex,
          amount: { amountWei: bigint; keepWei: bigint },
          onSigned: (hash: Hex) => Promise<void>,
        ) => {
          if (o.fail === "before") throw new Error("rpc");
          if (o.fail === "poor") throw new ReserveTooLow("poor");
          await onSigned("0xfeed");
          if (o.fail === "unconfirmed") throw new UnconfirmedTransaction("0xfeed");
          if (o.fail === "reverted") throw new TransactionReverted("0xfeed");
          log.push(["send", to, amount]);
          return "0xfeed" as const;
        },
      },
      ledger: {
        reserve: async (...args: [Hex, number, number, number, { reserved: number; signed: number }]) => {
          log.push(["reserve", ...args]);
          return o.reserve ? { status: o.reserve } : { status: "OK" as const, token: "t1" };
        },
        signed: async (...args: [string, Hex]) => {
          log.push(["signed", ...args]);
          if (o.fail === "lost") throw new ReservationLost("lost");
        },
        settled: async (...args: [string]) => {
          log.push(["settled", ...args]);
        },
        release: async (...args: [string]) => {
          log.push(["release", ...args]);
        },
      },
    };
    return { deps, log };
  };
  const upper = `0x${"AB".repeat(20)}` as const;
  const lower = `0x${"ab".repeat(20)}` as const;
  const now = 20788 * 86_400 + 5;
  const amount = { amountWei: 20_000_000_000_000n, keepWei: 6_000_000_000_000_000n };
  it("лимиты: 0,00002 ETH, порог 0,000005, 150 в день, запас 0,006 ETH, резерв 10 минут, подписанное час", () =>
    expect(DRIP).toEqual({
      ...amount,
      enoughWei: 5_000_000_000_000n,
      dailyLimit: 150,
      reservedFor: 600,
      signedFor: 3_600,
    }));
  it("резерв, запись хеша до рассылки, отправка, закрытие; адрес в нижнем регистре", async () => {
    const w = world();
    expect(await dripGas(w.deps, upper)).toEqual({ status: "SENT", tx: "0xfeed" });
    expect(w.log).toEqual([
      ["reserve", lower, 20788, 150, now, { reserved: 600, signed: 3_600 }],
      ["signed", "t1", "0xfeed"],
      ["send", lower, amount],
      ["settled", "t1"],
    ]);
  });
  it("газа хватает: не резервирует", async () => {
    const w = world({ balance: 5_000_000_000_000n });
    expect(await dripGas(w.deps, upper)).toEqual({ status: "ENOUGH" });
    expect(w.log).toEqual([]);
  });
  it("M2-02: запас на решения попыток выдача не трогает", async () => {
    const w = world({ own: 6_000_000_000_000_000n + 20_000_000_000_000n - 1n });
    expect(await dripGas(w.deps, upper)).toEqual({ status: "LIMIT" });
    expect(w.log).toEqual([]);
  });
  it("M2b-01: отправитель увидел, что запас будет задет: место вернули, ответ LIMIT", async () => {
    const w = world({ fail: "poor" });
    expect(await dripGas(w.deps, upper)).toEqual({ status: "LIMIT" });
    expect(w.log.at(-1)).toEqual(["release", "t1"]);
  });
  it("M2b-01: откат в блоке сжёг газ: место не возвращается, повторить нельзя", async () => {
    const w = world({ fail: "reverted" });
    await expect(dripGas(w.deps, upper)).rejects.toBeInstanceOf(TransactionReverted);
    expect(w.log.at(-1)).toEqual(["settled", "t1"]);
    expect(w.log.some(([name]) => name === "release")).toBe(false);
  });
  for (const status of ["ALREADY", "LIMIT"] as const) {
    it(`${status}: не шлёт`, async () => {
      const w = world({ reserve: status });
      expect(await dripGas(w.deps, upper)).toEqual({ status });
      expect(w.log).toHaveLength(1);
    });
  }
  it("M2-01: исход неизвестен, резерв остаётся, второй выдачи не будет", async () => {
    const w = world({ fail: "unconfirmed" });
    expect(await dripGas(w.deps, upper)).toEqual({ status: "SENT", tx: "0xfeed" });
    expect(w.log.map(([name]) => name)).toEqual(["reserve", "signed"]);
  });
  it("точно не ушло: резерв снят, ошибка видна", async () => {
    const w = world({ fail: "before" });
    await expect(dripGas(w.deps, upper)).rejects.toThrow("rpc");
    expect(w.log.at(-1)).toEqual(["release", "t1"]);
  });
  it("M2b-04: резерв отдан другому: ошибка видна, отправки нет", async () => {
    const w = world({ fail: "lost" });
    await expect(dripGas(w.deps, upper)).rejects.toBeInstanceOf(ReservationLost);
    expect(w.log.some(([name]) => name === "send")).toBe(false);
  });
});

describe("createArenaGateway", () => {
  const address = "0x2222222222222222222222222222222222222222";
  const commitment = hasher.commitment(player, salt, note);
  const zero = `0x${"00".repeat(32)}` as const;
  const raw = {
    player,
    cik: 1876042n,
    committedAt: T0,
    status: 1,
    decision: 0,
    direct: false,
    mask: 0,
    reason: 0,
    actualBps: 0n,
    accession: zero,
    version: 0,
    commitment,
    modelHash: zero,
    promptHash: zero,
    transcriptHash: zero,
  };
  const gateway = (value: unknown, chainId = 84532) => {
    const sent: { address: string; functionName: string; args: readonly unknown[] }[] = [];
    const reads: { functionName: string; args: readonly unknown[] }[] = [];
    const g = createArenaGateway({
      address,
      readContract: async (r) => {
        reads.push({ functionName: r.functionName, args: r.args });
        return value;
      },
      getChainId: async () => chainId,
      send: async (r: { address: string; functionName: string; args: readonly unknown[] }) => {
        sent.push({ address: r.address, functionName: r.functionName, args: r.args });
        return "0xaa" as const;
      },
    });
    return { g, sent, reads };
  };
  it("attempt: все статусы, лишнего не отдаёт", async () => {
    for (const [status, name] of ["NONE", "PENDING", "RESOLVED", "VOID"].entries()) {
      const w = gateway({ ...raw, status });
      expect(await w.g.attempt(7n)).toEqual({
        id: 7n,
        player,
        cik: CRCL,
        commitment,
        committedAt: T0,
        status: name,
      });
      expect(w.reads).toEqual([{ functionName: "attempt", args: [7n] }]);
    }
    await expect(gateway({ ...raw, status: 4 }).g.attempt(7n)).rejects.toThrow();
    await expect(gateway(raw, 8453).g.attempt(7n)).rejects.toThrow(/84532/);
  });
  it("несуществующая попытка с нулевым cik читается как NONE", async () => {
    const w = gateway({
      ...raw,
      status: 0,
      cik: 0n,
      committedAt: 0,
      player: `0x${"00".repeat(20)}`,
      commitment: zero,
    });
    expect(await w.g.attempt(99n)).toMatchObject({ status: "NONE", cik: 0 });
  });

  const fn = arenaAbi.find((i) => i.type === "function" && i.name === "resolve");
  if (!fn) throw new Error("нет resolve");
  const fact = { tag: "us-gaap:Revenues", unit: "USD", startDay: 1, endDay: 2, value: -5n };
  const empty: EvidenceBundle = {
    current: null,
    prior: null,
    opCurrent: null,
    opPrior: null,
    currentProof: [],
    priorProof: [],
    opCurrentProof: [],
    opPriorProof: [],
    claimedBps: null,
  };
  const full: EvidenceBundle = {
    ...empty,
    current: fact,
    prior: { ...fact, value: 9n },
    currentProof: [commitment],
    claimedBps: 62700n,
  };
  for (const [name, evidence, decision] of [
    ["пустое доказательство, PASS", empty, "PASS"],
    ["частичное доказательство, BUY", full, "BUY"],
  ] as const) {
    it(`resolve: ${name}; отправленное хешируется в evidenceHash`, async () => {
      const resolution: Resolution = {
        id: 7n,
        player,
        cik: CRCL,
        commitment,
        modelHash: hasher.text("m"),
        promptHash: hasher.text("p"),
        transcriptHash: hasher.text("t"),
        decision,
        evidenceHash: hasher.evidence(evidence),
        accession: "0001876042-26-000311",
        version: 3,
        deadline: T0 + 600,
      };
      const w = gateway({
        ...raw,
        status: 2,
        decision: decision === "BUY" ? 1 : 0,
        accession: stringToHex(resolution.accession, { size: 32 }),
        version: 3,
        modelHash: resolution.modelHash,
        promptHash: resolution.promptHash,
        transcriptHash: resolution.transcriptHash,
      });
      expect(await w.g.resolve(resolution, evidence, "0x5167")).toBe("0xaa");
      const [call] = w.sent;
      expect([call?.address, call?.functionName, call?.args[2]]).toEqual([address, "resolve", "0x5167"]);
      expect(call?.args[0]).toEqual({
        ...resolution,
        cik: 1876042n,
        accession: stringToHex(resolution.accession, { size: 32 }),
        decision: decision === "BUY" ? 1 : 0,
      });
      const encoded = encodeAbiParameters([fn.inputs[1]], [call?.args[1]] as never);
      expect(keccak256(encoded)).toBe(resolution.evidenceHash);
    });
  }
  it("expire", async () => {
    const w = gateway({ ...raw, status: 3 });
    expect(await w.g.expire(7n)).toBe("0xaa");
    expect(w.sent).toEqual([{ address, functionName: "expire", args: [7n] }]);
  });
  it("запись в чужую сеть запрещена", async () => {
    const w = gateway(raw, 8453);
    await expect(w.g.expire(7n)).rejects.toThrow(/84532/);
    expect(w.sent).toEqual([]);
  });
});
