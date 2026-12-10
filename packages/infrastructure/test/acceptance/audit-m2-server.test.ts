import { readFileSync } from "node:fs";
import {
  type AttemptView,
  buildFilingRoot,
  type EvidenceBundle,
  type PublishedFiling,
  type Resolution,
  resolveAttempt,
  retryPending,
  type SignedDecision,
  StaleFiling,
  submitNote,
  UnconfirmedTransaction,
} from "@footnote/application";
import { arenaAbi } from "@footnote/contracts-abi";
import {
  ContractFunctionExecutionError,
  ContractFunctionRevertedError,
  encodeErrorResult,
  stringToHex,
} from "viem";
import { describe, expect, it } from "vitest";
import {
  createArenaGateway,
  createArenaHasher,
  createEdgarSource,
  createMerkleTreeBuilder,
  TransactionUnconfirmed,
} from "../../src/index.ts";

const CRCL = 1876042;
const raw = JSON.parse(readFileSync(new URL("../../../../vectors/sec/CRCL.json", import.meta.url), "utf8"));
const source = createEdgarSource({
  fetchJson: async (url) => (url.includes("submissions") ? raw.submissions : raw.companyfacts),
  today: () => 20788,
});
const trees = createMerkleTreeBuilder();
const hasher = createArenaHasher();
const player = "0x1111111111111111111111111111111111111111" as const;
const salt = `0x${"ab".repeat(32)}` as const;
const note = "Circle's revenue from contracts with customers grew 627% year over year.";
const T0 = 1_796_000_000;
const built = await buildFilingRoot({ source, trees }, CRCL);

const setup = (o: { resolve?: (Error | "ok")[]; versions?: number[] } = {}) => {
  const saved = new Map<bigint, SignedDecision>();
  const log: string[] = [];
  const sent: { resolution: Resolution; evidence: EvidenceBundle; signature: string }[] = [];
  const outcomes = [...(o.resolve ?? ["ok" as const])];
  const versions = [...(o.versions ?? [1])];
  let now = T0 + 30;
  let answers = 0;
  let signatures = 0;
  const next = <T>(list: T[]): T => (list.length > 1 ? (list.shift() as T) : (list[0] as T));
  const deps = {
    source,
    trees,
    hasher,
    registry: {
      latest: async (): Promise<PublishedFiling> => ({
        ...built.filing,
        version: next(versions),
        root: built.tree.root,
        sourceHash: built.sourceHash,
      }),
    },
    companies: {
      find: () => ({
        name: "Circle",
        tags: { revenue: "us-gaap:Revenues", operatingIncome: "us-gaap:OperatingIncomeLoss" },
      }),
    },
    clock: { now: () => now },
    pause: async () => {},
    decisions: {
      load: async (id: bigint) => saved.get(id) ?? null,
      save: async (d: SignedDecision) => {
        log.push(`save v${d.resolution.version}`);
        saved.set(d.resolution.id, d);
      },
      remove: async (id: bigint) => {
        log.push("forget");
        saved.delete(id);
      },
    },
    analyst: {
      analyse: async () => {
        answers += 1;
        log.push("ask");
        return {
          answer:
            answers === 1
              ? ({ decision: "BUY", reason: "x", growthPct: 627 } as const)
              : ({ decision: "PASS", reason: "y" } as const),
          modelId: "m",
          promptId: "p",
          transcript: `t${answers}`,
        };
      },
    },
    signer: {
      sign: async () => {
        signatures += 1;
        return `0x${String(signatures).padStart(2, "0")}` as `0x${string}`;
      },
    },
    arena: {
      attempt: async (id: bigint): Promise<AttemptView> => ({
        id,
        player,
        cik: CRCL,
        commitment: hasher.commitment(player, salt, note),
        committedAt: T0,
        status: "PENDING",
      }),
      resolve: async (resolution: Resolution, evidence: EvidenceBundle, signature: string) => {
        log.push(`send v${resolution.version}`);
        sent.push({ resolution, evidence, signature });
        const outcome = next(outcomes);
        if (outcome !== "ok") throw outcome;
        return "0xbeef" as const;
      },
      expire: async () => "0xdead" as const,
    },
    notes: { save: async () => {}, list: async () => [], tried: async () => {}, remove: async () => {} },
  };
  return {
    deps,
    log,
    sent,
    saved,
    answers: () => answers,
    at: (s: number) => {
      now = T0 + s;
    },
  };
};
const input = { id: 7n, note, salt };

describe("M2-06: одна попытка, одно решение модели", () => {
  it("решение сохранено до отправки и забыто после успеха", async () => {
    const s = setup();
    expect(await resolveAttempt(s.deps, input)).toEqual({ status: "RESOLVED", tx: "0xbeef" });
    expect(s.log).toEqual(["ask", "save v1", "send v1", "forget"]);
  });
  it("исход неизвестен: повтор доставляет то же решение той же подписью, модель не спрашивают", async () => {
    const s = setup({ resolve: [new UnconfirmedTransaction("0x01"), "ok"] });
    expect(await submitNote(s.deps, input)).toMatchObject({ status: "QUEUED" });
    expect(await resolveAttempt(s.deps, input)).toMatchObject({ status: "RESOLVED" });
    expect(s.answers()).toBe(1);
    expect(s.sent[1]).toEqual(s.sent[0]);
  });
  it("срок подписи вышел: подпись новая, решение и доказательство прежние", async () => {
    const s = setup({ resolve: [new Error("429"), "ok"] });
    await submitNote(s.deps, input);
    s.at(30 + 601);
    expect(await resolveAttempt(s.deps, input)).toMatchObject({ status: "RESOLVED" });
    const [a, b] = s.sent;
    expect(s.answers()).toBe(1);
    expect({ ...b?.resolution, deadline: 0 }).toEqual({ ...a?.resolution, deadline: 0 });
    expect(b?.resolution.deadline).toBeGreaterThan(T0 + 30 + 601);
    expect(b?.resolution.deadline).toBeLessThanOrEqual(T0 + 3600);
    expect(b?.evidence).toEqual(a?.evidence);
    expect(b?.signature).not.toBe(a?.signature);
  });
});

describe("M2-04, M2b-07: версия отчёта сменилась, судит контракт", () => {
  const stale = () => new StaleFiling("x");
  it("контракт ответил StaleFiling, и реестр тоже на новой версии: решение забыто, дальше решает новая версия", async () => {
    const s = setup({ resolve: [new Error("429"), stale(), "ok"], versions: [1, 2] });
    expect(await submitNote(s.deps, input)).toMatchObject({ status: "QUEUED" });
    expect(await resolveAttempt(s.deps, input)).toEqual({ status: "SOURCE_MISMATCH" });
    expect(s.saved.size).toBe(0);
    expect(await resolveAttempt(s.deps, input)).toMatchObject({ status: "RESOLVED" });
    expect(s.sent.map((x) => x.resolution.version)).toEqual([1, 1, 2]);
    expect(s.answers()).toBe(2);
  });
  it("узел отстал и показывает прошлую версию: решение уходит, модель второй раз не спрашивают", async () => {
    const s = setup({ resolve: [new Error("429"), "ok"], versions: [2, 1] });
    await submitNote(s.deps, input);
    expect(await resolveAttempt(s.deps, input)).toMatchObject({ status: "RESOLVED" });
    expect(s.answers()).toBe(1);
    expect(s.sent[1]).toEqual(s.sent[0]);
  });
  it("StaleFiling от отставшего узла при той же версии в реестре: решение не теряется", async () => {
    const s = setup({ resolve: [stale(), "ok"] });
    expect(await submitNote(s.deps, input)).toEqual({ status: "QUEUED", reason: "SOURCE_MISMATCH" });
    expect(s.saved.size).toBe(1);
    expect(await resolveAttempt(s.deps, input)).toMatchObject({ status: "RESOLVED" });
    expect(s.answers()).toBe(1);
    expect(s.sent[1]).toEqual(s.sent[0]);
  });
  it("новый отчёт с тем же номером версии: контракт отверг, решение забыто, новое не спрашивают до снимка", async () => {
    const s = setup({ resolve: [new Error("429"), stale()] });
    await submitNote(s.deps, input);
    const latest = s.deps.registry.latest;
    s.deps.registry.latest = async () => ({ ...(await latest()), accession: "0001876042-26-000999" });
    expect(await resolveAttempt(s.deps, input)).toEqual({ status: "SOURCE_MISMATCH" });
    expect(s.saved.size).toBe(0);
    expect(await resolveAttempt(s.deps, input)).toEqual({ status: "SOURCE_MISMATCH" });
    expect(s.sent).toHaveLength(2);
    expect(s.answers()).toBe(1);
  });
  it("срок подписи вышел, версия в реестре уже другая: контракт отверг, решение забыто", async () => {
    const s = setup({ resolve: [new Error("429"), stale()], versions: [1, 2] });
    await submitNote(s.deps, input);
    s.at(30 + 601);
    expect(await resolveAttempt(s.deps, input)).toEqual({ status: "SOURCE_MISMATCH" });
    expect(s.saved.size).toBe(0);
  });
  for (const published of ["прошлую версию", "пустой реестр"] as const) {
    it(`M2c-07: срок подписи вышел, отставший узел показывает ${published}: решение то же, модель не спрашивают`, async () => {
      const s = setup({ resolve: [new Error("429"), "ok"], versions: [2, 1] });
      await submitNote(s.deps, input);
      if (published === "пустой реестр") s.deps.registry.latest = async () => null as never;
      s.at(30 + 601);
      expect(await resolveAttempt(s.deps, input)).toMatchObject({ status: "RESOLVED" });
      expect(s.answers()).toBe(1);
      const [a, b] = s.sent;
      expect({ ...b?.resolution, deadline: 0 }).toEqual({ ...a?.resolution, deadline: 0 });
    });
  }
  it("StaleFiling, а реестр отчёта не показал: решение не теряется", async () => {
    const s = setup({ resolve: [new Error("429"), stale()] });
    await submitNote(s.deps, input);
    const latest = s.deps.registry.latest;
    s.deps.registry.latest = async () => null as unknown as Awaited<ReturnType<typeof latest>>;
    expect(await resolveAttempt(s.deps, input)).toEqual({ status: "SOURCE_MISMATCH" });
    expect(s.saved.size).toBe(1);
  });
});

describe("M2b-02: решение чужого варианта не трогаем", () => {
  it("сохранённое решение относится к другому commitment: оно остаётся, наше спрашиваем отдельно", async () => {
    const s = setup();
    const other = `0x${"cd".repeat(32)}` as const;
    const keyed = new Map<string, SignedDecision>();
    s.deps.decisions = {
      load: async (id: bigint, commitment?: string) => keyed.get(`${id}:${commitment}`) ?? null,
      save: async (d: SignedDecision) => {
        keyed.set(`${d.resolution.id}:${d.resolution.commitment}`, d);
      },
      remove: async (id: bigint, commitment?: string) => {
        for (const key of [...keyed.keys()]) {
          if (commitment ? key === `${id}:${commitment}` : key.startsWith(`${id}:`)) keyed.delete(key);
        }
      },
    };
    const foreign = { resolution: { id: 7n, commitment: other } } as unknown as SignedDecision;
    keyed.set(`7:${other}`, foreign);
    const resolve = s.deps.arena.resolve;
    s.deps.arena.resolve = async (...args) => {
      await resolve(...args);
      throw new Error("429");
    };
    expect(await submitNote(s.deps, input)).toMatchObject({ status: "QUEUED" });
    s.deps.arena.resolve = resolve;
    expect(await resolveAttempt(s.deps, input)).toMatchObject({ status: "RESOLVED" });
    expect(s.answers()).toBe(1);
    expect(s.sent[1]).toEqual(s.sent[0]);
    expect([...keyed.keys()]).toEqual([`7:${other}`]);
  });
  for (const [status, seconds, outcome] of [
    ["PENDING", 3_601, "voided"],
    ["RESOLVED", 60, "dropped"],
    ["VOID", 60, "dropped"],
  ] as const) {
    it(`повтор закрытой попытки (${status}): удалены только её заметка и её решение`, async () => {
      const s = setup();
      const attempt = s.deps.arena.attempt;
      const removed: unknown[][] = [];
      const forgotten: unknown[][] = [];
      s.at(seconds);
      const deps = {
        ...s.deps,
        arena: { ...s.deps.arena, attempt: async (id: bigint) => ({ ...(await attempt(id)), status }) },
        decisions: {
          ...s.deps.decisions,
          remove: async (...args: unknown[]) => {
            forgotten.push(args);
          },
        },
        notes: {
          ...s.deps.notes,
          list: async () => [{ ...input, savedAt: T0 }],
          remove: async (...args: unknown[]) => {
            removed.push(args);
          },
        },
      };
      expect(await retryPending(deps)).toMatchObject({ [outcome]: 1 });
      expect(removed).toEqual([[7n, salt]]);
      expect(forgotten).toEqual([[7n, hasher.commitment(player, salt, note)]]);
    });
  }
  it("повтор чужого варианта не удаляет ни заметку, ни решение того, кто в сети", async () => {
    const s = setup();
    const removed: unknown[][] = [];
    const forgotten: unknown[][] = [];
    const wrong = { id: 7n, note: "другая заметка", salt: `0x${"cd".repeat(32)}` as const, savedAt: T0 };
    const deps = {
      ...s.deps,
      decisions: {
        ...s.deps.decisions,
        remove: async (...args: unknown[]) => {
          forgotten.push(args);
        },
      },
      notes: {
        ...s.deps.notes,
        list: async () => [wrong],
        remove: async (...args: unknown[]) => {
          removed.push(args);
        },
      },
    };
    expect(await retryPending(deps)).toMatchObject({ kept: 1 });
    expect(removed).toEqual([]);
    s.at(7_200);
    expect(await retryPending(deps)).toMatchObject({ dropped: 1 });
    expect(removed).toEqual([[7n, wrong.salt]]);
    const commitment = hasher.commitment(player, salt, note);
    for (const args of forgotten) expect(args).not.toContain(commitment);
    for (const args of forgotten) expect(args).toHaveLength(2);
  });
});

describe("шлюз Arena", () => {
  const address = "0x2222222222222222222222222222222222222222";
  const z = `0x${"00".repeat(32)}` as const;
  const record = (status: number, change: Record<string, unknown> = {}) => ({
    player,
    cik: 1876042n,
    committedAt: T0,
    status,
    decision: 0,
    direct: false,
    mask: 0,
    reason: 0,
    actualBps: 0n,
    accession: status === 2 ? stringToHex("0001876042-26-000311", { size: 32 }) : z,
    version: status === 2 ? 3 : 0,
    commitment: z,
    modelHash: z,
    promptHash: z,
    transcriptHash: z,
    ...change,
  });
  const resolution: Resolution = {
    id: 7n,
    player,
    cik: CRCL,
    commitment: z,
    modelHash: z,
    promptHash: z,
    transcriptHash: z,
    decision: "PASS",
    evidenceHash: z,
    accession: "0001876042-26-000311",
    version: 3,
    deadline: T0,
  };
  const evidence: EvidenceBundle = {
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
  const gateway = (o: { send?: Error; statuses?: number[]; change?: Record<string, unknown> } = {}) => {
    const statuses = [...(o.statuses ?? [2])];
    const sent: unknown[][] = [];
    let reads = 0;
    const g = createArenaGateway({
      address,
      pause: async () => {},
      getChainId: async () => 84532,
      readContract: async () => {
        reads += 1;
        return record(statuses.length > 1 ? (statuses.shift() as number) : (statuses[0] as number), o.change);
      },
      send: async (call: { args: readonly unknown[] }) => {
        sent.push([...call.args]);
        if (o.send) throw o.send;
        return "0xaa" as const;
      },
    });
    return { g, sent, reads: () => reads };
  };
  it("accession кодируется байтами, версия передаётся", async () => {
    const w = gateway();
    await w.g.resolve(resolution, evidence, "0x01");
    expect(w.sent[0]?.[0]).toMatchObject({
      accession: stringToHex("0001876042-26-000311", { size: 32 }),
      version: 3,
    });
  });
  it("отказ StaleFiling узнаётся по имени", async () => {
    const data = encodeErrorResult({ abi: arenaAbi, errorName: "StaleFiling" });
    const revert = new ContractFunctionRevertedError({ abi: arenaAbi, data, functionName: "resolve" });
    const error = new ContractFunctionExecutionError(revert, {
      abi: arenaAbi,
      functionName: "resolve",
      args: [],
    });
    await expect(gateway({ send: error }).g.resolve(resolution, evidence, "0x01")).rejects.toBeInstanceOf(
      StaleFiling,
    );
    await expect(gateway({ send: new Error("429") }).g.resolve(resolution, evidence, "0x01")).rejects.toThrow(
      "429",
    );
  });
  it("M2-14: успех только когда контракт подтвердил решение, узел может отстать", async () => {
    const lag = gateway({ statuses: [1, 1, 2] });
    expect(await lag.g.resolve(resolution, evidence, "0x01")).toBe("0xaa");
    expect(lag.reads()).toBe(3);
    const lie = gateway({ statuses: [1] });
    await expect(lie.g.resolve(resolution, evidence, "0x01")).rejects.toBeInstanceOf(UnconfirmedTransaction);
    const expire = gateway({ statuses: [1, 3] });
    expect(await expire.g.expire(7n)).toBe("0xaa");
    await expect(gateway({ statuses: [1] }).g.expire(7n)).rejects.toBeInstanceOf(UnconfirmedTransaction);
  });
  const one = `0x${"01".repeat(32)}` as const;
  for (const change of [
    { player: `0x${"99".repeat(20)}` },
    { cik: 5n },
    { decision: 1 },
    { direct: true },
    { accession: stringToHex("0001876042-26-000999", { size: 32 }) },
    { version: 2 },
    { commitment: one },
    { modelHash: one },
    { promptHash: one },
    { transcriptHash: one },
  ]) {
    it(`M2b-13: запись в сети спорит с подписанным решением (${Object.keys(change)[0]}): успеха нет`, async () =>
      expect(gateway({ change }).g.resolve(resolution, evidence, "0x01")).rejects.toBeInstanceOf(
        UnconfirmedTransaction,
      ));
  }
  it("TransactionUnconfirmed это UnconfirmedTransaction", () =>
    expect(new TransactionUnconfirmed("0x01")).toBeInstanceOf(UnconfirmedTransaction));
});
