import type { Fact, Filing } from "@footnote/domain";
import { describe, expect, it, vi } from "vitest";
import {
  type CompanyDirectory,
  checkClaim,
  type FilingSource,
  MANDATE_BPS,
  type PublishedFiling,
  type RegistryReader,
  type ThesisGateReader,
  type TreeBuilder,
} from "../../src/index.ts";

// Circle, 10-Q за квартал до 30.09.2026: цифры из снимка apps/web/public/filings/1876042.json.
const cik = 1876042;
const filing: Filing = {
  cik,
  accession: "0001876042-26-000311",
  form: 1,
  periodEndDay: 20726,
  filedDay: 20761,
};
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
const facts = [
  fact(REV, 20635, 20726, 864_888_000n),
  fact(REV, 20270, 20361, 739_759_000n),
  fact(CONTRACT, 20635, 20726, 207_264_000n),
  fact(CONTRACT, 20270, 20361, 28_518_000n),
  fact(OP, 20635, 20726, 40_000_000n),
  fact(OP, 20270, 20361, 50_000_000n),
];
const root = `0x${"aa".repeat(32)}` as const;
const sourceHash = `0x${"bb".repeat(32)}` as const;
const published: PublishedFiling = { ...filing, version: 2, root, sourceHash };
const proofOf = (f: Fact) => [`0x${f.endDay.toString(16)}${f.value.toString(16)}`] as `0x${string}`[];

function ports({ latest = published as PublishedFiling | null } = {}) {
  const source = {
    latestFiling: vi.fn<FilingSource["latestFiling"]>().mockResolvedValue(filing),
    facts: vi.fn<FilingSource["facts"]>().mockResolvedValue(facts),
  } satisfies FilingSource;
  const trees = {
    build: vi.fn<TreeBuilder["build"]>().mockReturnValue({ root, has: () => true, proof: proofOf }),
    digest: vi.fn<TreeBuilder["digest"]>().mockReturnValue(sourceHash),
    leaf: vi.fn<TreeBuilder["leaf"]>().mockReturnValue(`0x${"cc".repeat(32)}`),
  } satisfies TreeBuilder;
  const registry = {
    latest: vi.fn<RegistryReader["latest"]>().mockResolvedValue(latest),
  } satisfies RegistryReader;
  const companies = {
    find: (id: number) =>
      id === cik ? { name: "Circle", tags: { revenue: REV, operatingIncome: OP } } : null,
  } satisfies CompanyDirectory;
  const gate = {
    evaluate: vi
      .fn<ThesisGateReader["evaluate"]>()
      .mockResolvedValue({ mask: 3, reason: "BELOW_THRESHOLD", actualBps: 1691n }),
  } satisfies ThesisGateReader;
  return { source, trees, registry, companies, gate };
}

describe("проверка заявки о росте через Gate", () => {
  it("находит суммы в последнем подтверждённом отчёте, собирает доказательство и отдаёт ответ Gate", async () => {
    const p = ports();
    const result = await checkClaim(p, { cik, currentValue: 864_888_000, priorValue: 739_759_000 });
    expect(result).toMatchObject({
      ok: true,
      accession: "0001876042-26-000311",
      version: 2,
      mask: 3,
      reason: "BELOW_THRESHOLD",
      actualBps: 1691n,
    });
    if (!result.ok) throw new Error("unreachable");
    expect(result.pair?.current).toEqual(facts[0]);
    expect(result.pair?.prior).toEqual(facts[1]);
    expect(p.gate.evaluate).toHaveBeenCalledTimes(1);
    const [calledCik, evidence, threshold] = p.gate.evaluate.mock.calls[0] ?? [];
    expect(calledCik).toBe(cik);
    expect(threshold).toBe(MANDATE_BPS);
    expect(MANDATE_BPS).toBe(5000n);
    expect(evidence).toBe(result.evidence);
    expect(evidence?.current).toEqual(facts[0]);
    expect(evidence?.prior).toEqual(facts[1]);
    expect(evidence?.currentProof).toEqual(proofOf(facts[0] as Fact));
    expect(evidence?.priorProof).toEqual(proofOf(facts[1] as Fact));
    expect(evidence?.opCurrent).toEqual(facts[4]);
    expect(evidence?.opPrior).toEqual(facts[5]);
  });

  it("суммы другого тега (выручка по договорам) тоже находятся: решает Gate, а не CLI", async () => {
    const p = ports();
    p.gate.evaluate.mockResolvedValueOnce({ mask: 3, reason: "WRONG_METRIC", actualBps: 62678n });
    const result = await checkClaim(p, { cik, currentValue: 207_264_000, priorValue: 28_518_000 });
    expect(result).toMatchObject({ ok: true, mask: 3, reason: "WRONG_METRIC", actualBps: 62678n });
    expect(p.gate.evaluate.mock.calls[0]?.[1].current).toEqual(facts[2]);
  });

  it("процент роста из заявки попадает в доказательство", async () => {
    const p = ports();
    await checkClaim(p, { cik, currentValue: 864_888_000, priorValue: 739_759_000, growthPct: 16.9 });
    expect(p.gate.evaluate.mock.calls[0]?.[1].claimedBps).toBe(1690n);
  });

  it("сумм нет в отчёте: Gate получает пустое доказательство, его ответ возвращается как есть", async () => {
    const p = ports();
    p.gate.evaluate.mockResolvedValueOnce({ mask: 0, reason: "FACT_NOT_IN_ROOT", actualBps: 0n });
    const result = await checkClaim(p, { cik, currentValue: 18_500_000_000, priorValue: 10_000_000_000 });
    expect(result).toMatchObject({ ok: true, mask: 0, reason: "FACT_NOT_IN_ROOT", pair: null });
    expect(p.gate.evaluate).toHaveBeenCalledTimes(1);
    expect(p.gate.evaluate.mock.calls[0]?.[1].current).toBeNull();
  });

  it("отчёт не сверен с корнем в сети: Gate не вызывается", async () => {
    const mismatch = ports({ latest: { ...published, root: `0x${"dd".repeat(32)}` } });
    expect(await checkClaim(mismatch, { cik, currentValue: 1, priorValue: 1 })).toEqual({
      ok: false,
      reason: "ROOT_MISMATCH",
    });
    expect(mismatch.gate.evaluate).not.toHaveBeenCalled();
    const missing = ports({ latest: null });
    expect(await checkClaim(missing, { cik, currentValue: 1, priorValue: 1 })).toEqual({
      ok: false,
      reason: "NOT_PUBLISHED",
    });
    expect(missing.gate.evaluate).not.toHaveBeenCalled();
  });

  it("неизвестная компания: ничего не читается", async () => {
    const p = ports();
    expect(await checkClaim(p, { cik: 5, currentValue: 1, priorValue: 1 })).toEqual({
      ok: false,
      reason: "UNKNOWN_COMPANY",
    });
    expect(p.registry.latest).not.toHaveBeenCalled();
    expect(p.source.latestFiling).not.toHaveBeenCalled();
    expect(p.gate.evaluate).not.toHaveBeenCalled();
  });
});
