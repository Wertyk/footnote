import { readFileSync } from "node:fs";
import {
  type AttemptView,
  buildFilingRoot,
  type PendingNote,
  type Resolution,
  resolveAttempt,
  retryPending,
  type SignedDecision,
  submitNote,
} from "@footnote/application";
import { describe, expect, it } from "vitest";
import {
  createArenaHasher,
  createEdgarSource,
  createMerkleTreeBuilder,
  TransactionUnconfirmed,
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
const built = await buildFilingRoot({ source, trees }, CRCL);

const setup = (
  o: {
    /** Ответы arena.attempt по очереди, последний повторяется. */
    attempts?: (Partial<AttemptView> | Error)[];
    resolve?: Error;
    analyst?: Error;
    published?: Error;
  } = {},
) => {
  const stored = new Map<bigint, PendingNote & { savedAt: number }>();
  const failures: string[] = [];
  const pauses: number[] = [];
  const queue = [...(o.attempts ?? [{}])];
  let reads = 0;
  const deps = {
    source,
    trees,
    hasher,
    registry: {
      latest: async () => {
        if (o.published) throw o.published;
        return { ...built.filing, version: 1, root: built.tree.root, sourceHash: built.sourceHash };
      },
    },
    companies: {
      find: () => ({
        name: "Circle",
        tags: { revenue: "us-gaap:Revenues", operatingIncome: "us-gaap:OperatingIncomeLoss" },
      }),
    },
    clock: { now: () => T0 + 30 },
    pause: async (ms: number) => {
      pauses.push(ms);
    },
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
        if (o.analyst) throw o.analyst;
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
      attempt: async (id: bigint): Promise<AttemptView> => {
        reads += 1;
        const next = queue.length > 1 ? queue.shift() : queue[0];
        if (next instanceof Error) throw next;
        return {
          id,
          player,
          cik: CRCL,
          commitment: hasher.commitment(player, salt, note),
          committedAt: T0,
          status: "PENDING",
          ...next,
        };
      },
      resolve: async (_r: Resolution) => {
        if (o.resolve) throw o.resolve;
        return "0xbeef" as const;
      },
      expire: async () => "0xdead" as const,
    },
    notes: {
      save: async (n: PendingNote, savedAt: number) => void stored.set(n.id, { ...n, savedAt }),
      list: async () => [...stored.values()],
      tried: async () => {},
      remove: async (id: bigint) => void stored.delete(id),
    },
  };
  return {
    deps,
    stored,
    failures,
    pauses,
    reads: () => reads,
    onFailure: (id: bigint, e: unknown) => void failures.push(`${id} ${String(e)}`),
  };
};
const n = { id: 7n, note, salt };

describe("узел отстаёт: попытка игрока ещё не видна", () => {
  it("ждёт и решает", async () => {
    const s = setup({ attempts: [{ status: "NONE" }, { status: "NONE" }, {}] });
    expect(await resolveAttempt(s.deps, n)).toEqual({ status: "RESOLVED", tx: "0xbeef" });
    expect(s.pauses).toHaveLength(2);
  });
  it("так и не появилась: NOT_PENDING, ждёт не дольше 4 секунд в сумме", async () => {
    const s = setup({ attempts: [{ status: "NONE" }] });
    expect(await resolveAttempt(s.deps, n)).toEqual({ status: "NOT_PENDING" });
    expect(s.pauses.reduce((a, b) => a + b, 0)).toBeLessThanOrEqual(4_000);
    expect(s.pauses.length).toBeGreaterThanOrEqual(3);
  });
  it("уже решена: не ждёт", async () => {
    const s = setup({ attempts: [{ status: "RESOLVED" }] });
    expect(await resolveAttempt(s.deps, n)).toEqual({ status: "NOT_PENDING" });
    expect(s.pauses).toEqual([]);
  });
});

describe("сбой после проверки заметки: попытка не теряется", () => {
  const cases: [string, Parameters<typeof setup>[0]][] = [
    ["узел не принял транзакцию", { resolve: new Error("429") }],
    ["квитанция не пришла", { resolve: new TransactionUnconfirmed("0xabc") }],
    ["реестр не читается", { published: new Error("429") }],
    ["неожиданная ошибка модели", { analyst: new Error("boom") }],
  ];
  for (const [name, o] of cases) {
    it(`${name}: QUEUED, заметка сохранена, причина передана в журнал`, async () => {
      const s = setup(o);
      expect(await submitNote(s.deps, n, s.onFailure)).toEqual({
        status: "QUEUED",
        reason: "TEMPORARY_FAILURE",
      });
      expect([...s.stored.keys()]).toEqual([7n]);
      expect(s.failures).toHaveLength(1);
    });
  }
  it("квитанция не пришла, но транзакция прошла: при повторе заметка убирается без второго решения", async () => {
    const s = setup({
      resolve: new TransactionUnconfirmed("0xabc"),
      attempts: [{}, {}, { status: "RESOLVED" }],
    });
    await submitNote(s.deps, n, s.onFailure);
    expect(await retryPending(s.deps, s.onFailure)).toMatchObject({ dropped: 1, resolved: 0 });
    expect(s.stored.size).toBe(0);
  });
  it("чужая заметка при сбое в очередь не попадает", async () => {
    const s = setup({ published: new Error("429") });
    expect(await submitNote(s.deps, { ...n, note: "чужая" }, s.onFailure)).toEqual({
      status: "COMMITMENT_MISMATCH",
    });
    expect(s.stored.size).toBe(0);
  });
  it("проверить заметку нельзя, узел молчит: ошибка наружу, в очередь ничего", async () => {
    const s = setup({ attempts: [new Error("429")] });
    await expect(submitNote(s.deps, n, s.onFailure)).rejects.toThrow("429");
    expect(s.stored.size).toBe(0);
  });
  it("окно кончается: не ставит в очередь то, что уже не решить, но и не теряет VOID", async () => {
    const s = setup({ resolve: new Error("429"), attempts: [{ committedAt: T0 + 30 - 3_590 }] });
    expect(await submitNote(s.deps, n, s.onFailure)).toEqual({ status: "TOO_LATE" });
  });
});
