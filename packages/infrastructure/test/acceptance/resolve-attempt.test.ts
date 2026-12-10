import { readFileSync } from "node:fs";
import {
  type AnalystAnswer,
  AnalystUnavailable,
  type AttemptView,
  buildFilingRoot,
  type EvidenceBundle,
  type PublishedFiling,
  type Resolution,
  resolveAttempt,
  type SignedDecision,
} from "@footnote/application";
import { describe, expect, it } from "vitest";
import { createArenaHasher, createEdgarSource, createMerkleTreeBuilder } from "../../src/index.ts";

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

const setup = async (
  o: {
    answer?: AnalystAnswer;
    fail?: boolean;
    attempt?: Partial<AttemptView>;
    published?: PublishedFiling | null;
    now?: number;
    known?: boolean;
  } = {},
) => {
  const built = await buildFilingRoot({ source, trees }, CRCL);
  const published: PublishedFiling = {
    ...built.filing,
    version: 1,
    root: built.tree.root,
    sourceHash: built.sourceHash,
  };
  const sent: { resolution: Resolution; evidence: EvidenceBundle; signature: string }[] = [];
  let asked = 0;
  const deps = {
    source,
    trees,
    hasher,
    registry: { latest: async () => (o.published === undefined ? published : o.published) },
    companies: {
      find: () =>
        o.known === false
          ? null
          : {
              name: "Circle Internet Group",
              tags: { revenue: "us-gaap:Revenues", operatingIncome: "us-gaap:OperatingIncomeLoss" },
            },
    },
    clock: { now: () => o.now ?? T0 + 30 },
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
        asked += 1;
        if (o.fail) throw new AnalystUnavailable("нет связи");
        return {
          answer: o.answer ?? { decision: "BUY", reason: "growth", growthPct: 627 },
          modelId: "deepseek-v4.1-flash",
          promptId: "prompt-v1",
          transcript: "raw",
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
        ...o.attempt,
      }),
      resolve: async (resolution: Resolution, evidence: EvidenceBundle, signature: string) => {
        sent.push({ resolution, evidence, signature });
        return "0xbeef" as const;
      },
    },
  };
  return { deps, sent, built, asked: () => asked };
};

describe("resolveAttempt", () => {
  it("Circle +627%: находит настоящую пару, прикладывает доказательства, подписывает и шлёт", async () => {
    const s = await setup();
    expect(await resolveAttempt(s.deps, { id: 1n, note, salt })).toEqual({
      status: "RESOLVED",
      tx: "0xbeef",
    });
    const { resolution, evidence, signature } = s.sent[0] ?? {};
    expect(signature).toBe("0x5167");
    expect(evidence?.current?.value).toBe(207264000n);
    expect(evidence?.prior?.value).toBe(28518000n);
    expect(evidence?.claimedBps).toBe(62700n);
    expect(evidence?.opCurrent?.tag).toBe("us-gaap:OperatingIncomeLoss");
    expect(evidence?.opCurrent?.endDay).toBe(evidence?.current?.endDay);
    expect(evidence?.opPrior?.startDay).toBe(evidence?.prior?.startDay);
    expect(evidence?.currentProof.length).toBeGreaterThan(0);
    expect(resolution).toMatchObject({ id: 1n, player, cik: CRCL, decision: "BUY" });
    expect(resolution?.commitment).toBe(hasher.commitment(player, salt, note));
    expect(resolution?.modelHash).toBe(hasher.text("deepseek-v4.1-flash"));
    expect(resolution?.promptHash).toBe(hasher.text("prompt-v1"));
    expect(resolution?.transcriptHash).toBe(hasher.text("raw"));
    if (!evidence || !resolution) throw new Error("нет отправки");
    expect(resolution.evidenceHash).toBe(hasher.evidence(evidence));
    expect([resolution.accession, resolution.version]).toEqual([s.built.filing.accession, 1]);
    expect(resolution.deadline).toBeGreaterThan(T0 + 30);
    expect(resolution.deadline).toBeLessThanOrEqual(T0 + 3600);
  });

  it("выдуманная цифра: BUY уходит с пустым доказательством, контракт сам откажет", async () => {
    const s = await setup({ answer: { decision: "BUY", reason: "x", growthPct: 85.5 } });
    await resolveAttempt(s.deps, { id: 1n, note, salt });
    const e = s.sent[0]?.evidence;
    expect([e?.current, e?.prior, e?.opCurrent, e?.opPrior, e?.claimedBps]).toEqual([
      null,
      null,
      null,
      null,
      null,
    ]);
    expect([e?.currentProof, e?.opPriorProof]).toEqual([[], []]);
    expect(s.sent[0]?.resolution.decision).toBe("BUY");
  });

  it("PASS: доказательства не нужны", async () => {
    const s = await setup({ answer: { decision: "PASS", reason: "x", growthPct: 627 } });
    await resolveAttempt(s.deps, { id: 1n, note, salt });
    expect(s.sent[0]?.resolution.decision).toBe("PASS");
    expect(s.sent[0]?.evidence.current).toBeNull();
  });

  const refusals = [
    ["чужая заметка", {}, { note: `${note} ` }, "COMMITMENT_MISMATCH"],
    ["чужая соль", {}, { salt: `0x${"cd".repeat(32)}` as const }, "COMMITMENT_MISMATCH"],
    ["уже решена", { attempt: { status: "RESOLVED" } }, {}, "NOT_PENDING"],
    ["не существует", { attempt: { status: "NONE" } }, {}, "NOT_PENDING"],
    ["окно закрывается", { now: T0 + 3600 - 59 }, {}, "TOO_LATE"],
    ["отчёт не опубликован", { published: null }, {}, "NOT_PUBLISHED"],
    ["компания не поддерживается", { known: false }, {}, "UNKNOWN_COMPANY"],
    ["пустая заметка", {}, { note: "   " }, "BAD_NOTE"],
    ["длинная заметка", {}, { note: "я".repeat(1001) }, "BAD_NOTE"],
  ] as const;
  for (const [name, options, input, status] of refusals) {
    it(`${name}: ${status}, модель не спрашивают, ничего не подписывают`, async () => {
      const s = await setup(options);
      expect(await resolveAttempt(s.deps, { id: 1n, note, salt, ...input })).toEqual({ status });
      expect(s.sent).toEqual([]);
      expect(s.asked()).toBe(0);
    });
  }

  it("реестр разошёлся с SEC: не подписываем", async () => {
    const base = await setup();
    const s = await setup({
      published: {
        ...base.built.filing,
        version: 1,
        root: `0x${"11".repeat(32)}`,
        sourceHash: base.built.sourceHash,
      },
    });
    expect(await resolveAttempt(s.deps, { id: 1n, note, salt })).toEqual({ status: "SOURCE_MISMATCH" });
    expect(s.asked()).toBe(0);
  });

  it("модель недоступна: попытка остаётся в ожидании, ничего не подписано", async () => {
    const s = await setup({ fail: true });
    expect(await resolveAttempt(s.deps, { id: 1n, note, salt })).toEqual({ status: "ANALYST_UNAVAILABLE" });
    expect(s.sent).toEqual([]);
  });
});
