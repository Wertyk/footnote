import type { Fact, Filing } from "@footnote/domain";
import { expect, it, vi } from "vitest";
import {
  type CompanyDirectory,
  checkClaim,
  type FilingSource,
  type PublishedFiling,
  type RegistryReader,
  type ThesisGateReader,
  type TreeBuilder,
} from "../../src/index.ts";

// Правки аудита M5: M5-02 (точность совпадения), M5-03 (закреплённый тег при равных суммах), M5-16 (доказательства
// операционной прибыли).
const REV = "us-gaap:Revenues";
const CONTRACT = "us-gaap:RevenueFromContractWithCustomerExcludingAssessedTax";
const OP = "us-gaap:OperatingIncomeLoss";
const fact = (tag: string, startDay: number, endDay: number, value: bigint): Fact => ({
  tag,
  unit: "USD",
  startDay,
  endDay,
  value,
});
const root = `0x${"aa".repeat(32)}` as const;
const sourceHash = `0x${"bb".repeat(32)}` as const;
const proofOf = (f: Fact) =>
  [`0x${f.tag.length.toString(16)}${f.endDay.toString(16)}${f.value.toString(16)}`] as `0x${string}`[];

function ports(cik: number, filing: Filing, facts: readonly Fact[], pinned: string) {
  const published: PublishedFiling = { ...filing, version: 1, root, sourceHash };
  const gate = {
    evaluate: vi
      .fn<ThesisGateReader["evaluate"]>()
      .mockResolvedValue({ mask: 3, reason: "BELOW_THRESHOLD", actualBps: 0n }),
  } satisfies ThesisGateReader;
  return {
    source: {
      latestFiling: vi.fn<FilingSource["latestFiling"]>().mockResolvedValue(filing),
      facts: vi.fn<FilingSource["facts"]>().mockResolvedValue(facts),
    } satisfies FilingSource,
    trees: {
      build: vi.fn<TreeBuilder["build"]>().mockReturnValue({ root, has: () => true, proof: proofOf }),
      digest: vi.fn<TreeBuilder["digest"]>().mockReturnValue(sourceHash),
      leaf: vi.fn<TreeBuilder["leaf"]>().mockReturnValue(`0x${"cc".repeat(32)}`),
    } satisfies TreeBuilder,
    registry: {
      latest: vi.fn<RegistryReader["latest"]>().mockResolvedValue(published),
    } satisfies RegistryReader,
    companies: {
      find: (id: number) =>
        id === cik ? { name: "Co", tags: { revenue: pinned, operatingIncome: OP } } : null,
    } satisfies CompanyDirectory,
    gate,
  };
}

// Tesla: суммы выручки по договорам и всей выручки совпадают за те же периоды.
const tesla = 1318605;
const teslaFiling: Filing = {
  cik: tesla,
  accession: "0001628280-26-066775",
  form: 1,
  periodEndDay: 20726,
  filedDay: 20750,
};
const teslaFacts = [
  fact(CONTRACT, 20635, 20726, 28_046_000_000n),
  fact(CONTRACT, 20270, 20361, 28_095_000_000n),
  fact(REV, 20635, 20726, 28_046_000_000n),
  fact(REV, 20270, 20361, 28_095_000_000n),
  fact(OP, 20635, 20726, 1_000_000_000n),
  fact(OP, 20270, 20361, 2_000_000_000n),
];

it("M5-03: при равных суммах у нескольких тегов берётся закреплённая выручка компании", async () => {
  const p = ports(tesla, teslaFiling, teslaFacts, REV);
  const result = await checkClaim(p, {
    cik: tesla,
    currentValue: 28_046_000_000,
    priorValue: 28_095_000_000,
  });
  expect(result.ok).toBe(true);
  const evidence = p.gate.evaluate.mock.calls[0]?.[1];
  expect(evidence?.current?.tag).toBe(REV);
  expect(evidence?.prior?.tag).toBe(REV);
});

it("M5-03: если у закреплённого тега таких сумм нет, ищется по всем тегам, как раньше", async () => {
  const p = ports(tesla, teslaFiling, teslaFacts.slice(0, 2).concat(teslaFacts.slice(4)), REV);
  await checkClaim(p, { cik: tesla, currentValue: 28_046_000_000, priorValue: 28_095_000_000 });
  expect(p.gate.evaluate.mock.calls[0]?.[1].current?.tag).toBe(CONTRACT);
});

it("M5-02: ответ говорит, совпали ли суммы с фактами точно или в пределах округления", async () => {
  const exact = ports(tesla, teslaFiling, teslaFacts, REV);
  const precise = await checkClaim(exact, {
    cik: tesla,
    currentValue: 28_046_000_000,
    priorValue: 28_095_000_000,
  });
  expect(precise).toMatchObject({ ok: true, exact: { current: true, prior: true } });

  const rounded = ports(tesla, teslaFiling, teslaFacts, REV);
  const near = await checkClaim(rounded, {
    cik: tesla,
    currentValue: 28_000_000_000,
    priorValue: 28_095_000_000,
  });
  expect(near).toMatchObject({ ok: true, exact: { current: false, prior: true } });
  if (!near.ok) throw new Error("unreachable");
  expect(near.pair?.current.value).toBe(28_046_000_000n);

  const absent = ports(tesla, teslaFiling, teslaFacts, REV);
  const none = await checkClaim(absent, { cik: tesla, currentValue: 5, priorValue: 7 });
  expect(none).toMatchObject({ ok: true, pair: null, exact: null });
});

it("M5-16: в доказательство идут факты и доказательства операционной прибыли обоих периодов", async () => {
  const p = ports(tesla, teslaFiling, teslaFacts, REV);
  await checkClaim(p, { cik: tesla, currentValue: 28_046_000_000, priorValue: 28_095_000_000 });
  const evidence = p.gate.evaluate.mock.calls[0]?.[1];
  expect(evidence?.opCurrent).toEqual(teslaFacts[4]);
  expect(evidence?.opPrior).toEqual(teslaFacts[5]);
  expect(evidence?.opCurrentProof).toEqual(proofOf(teslaFacts[4] as Fact));
  expect(evidence?.opPriorProof).toEqual(proofOf(teslaFacts[5] as Fact));
});
