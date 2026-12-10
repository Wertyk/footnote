import type { PublishedFiling } from "@footnote/application";
import { type Fact, findCompany } from "@footnote/domain";
import { expect, it, vi } from "vitest";
import { createRevenueReader, createTruthReader } from "../../src/adapters/truth.ts";

const company = findCompany(1876042);
if (!company) throw new Error("Missing test company");

const published: PublishedFiling = {
  cik: company.cik,
  accession: "0001876042-26-000311",
  form: 1,
  periodEndDay: 20_600,
  filedDay: 20_630,
  version: 3,
  root: "0xaa",
  sourceHash: "0xbb",
};
const facts: Fact[] = [
  { tag: company.tags.revenue, unit: "USD", startDay: 20_511, endDay: 20_600, value: 160n },
  { tag: company.tags.revenue, unit: "USD", startDay: 20_146, endDay: 20_235, value: 100n },
  { tag: company.tags.operatingIncome, unit: "USD", startDay: 20_511, endDay: 20_600, value: 20n },
  { tag: company.tags.operatingIncome, unit: "USD", startDay: 20_146, endDay: 20_235, value: 10n },
];
const snapshot = { filing: published, root: published.root, sourceHash: published.sourceHash, facts };

function setup() {
  const mandateProven = vi.fn(async (_accession: string, _version: number) => false);
  const filingAt = vi.fn(async (_accession: string, _version: number) => published);
  const readFilingSnapshot = vi.fn(async (_accession: string, _version: number) => snapshot);
  const now = vi.fn(() => 100);
  const ports = { mandateProven, filingAt, readFilingSnapshot, clock: { now } };
  const readTruth = createTruthReader(ports);
  const readRevenue = createRevenueReader(ports);
  return { mandateProven, filingAt, readFilingSnapshot, now, readTruth, readRevenue };
}

it("shares the verified snapshot between mandate and revenue reads and checks each requested company", async () => {
  const s = setup();
  const [truth, revenue, wrongCompany] = await Promise.all([
    s.readTruth(published),
    s.readRevenue(published),
    s.readRevenue({ ...published, cik: 1045810 }),
  ]);
  expect(truth).toBe("met");
  expect(revenue?.growthBps).toBe(6000n);
  expect(wrongCompany).toBeNull();
  expect(s.readFilingSnapshot).toHaveBeenCalledTimes(1);
  expect(s.filingAt).toHaveBeenCalledTimes(1);
});

it("uses the Arena proof first and shares in-flight reads by accession and version", async () => {
  const s = setup();
  s.mandateProven.mockResolvedValue(true);
  expect(await Promise.all([s.readTruth(published), s.readTruth(published)])).toEqual(["met", "met"]);
  expect(s.mandateProven).toHaveBeenCalledExactlyOnceWith(published.accession, published.version);
  expect(s.readFilingSnapshot).not.toHaveBeenCalled();
  expect(s.filingAt).not.toHaveBeenCalled();
});

it("evaluates matching snapshots and treats a different version as unknown", async () => {
  const s = setup();
  expect(await s.readTruth(published)).toBe("met");
  expect(await s.readTruth({ ...published, version: 4 })).toBe("unknown");
});

it("uses not-met only when the matching snapshot fails the filing mandate", async () => {
  const s = setup();
  const weak = facts.map((fact) => (fact.value === 160n ? { ...fact, value: 120n } : fact));
  s.readFilingSnapshot.mockResolvedValue({ ...snapshot, facts: weak });
  expect(await s.readTruth(published)).toBe("not-met");
});

it("keeps verified truth scoped to the company", async () => {
  const s = setup();
  expect(await s.readTruth(published)).toBe("met");
  expect(await s.readTruth({ ...published, cik: 1045810 })).toBe("unknown");
});

it.each([
  { accession: "0001876042-26-000400" },
  { form: 2 },
  { filedDay: published.filedDay + 1 },
  { root: "0xcc" },
  { sourceHash: "0xcc" },
] satisfies Partial<PublishedFiling>[])(
  "returns unknown when the registry disagrees on %j",
  async (change) => {
    const s = setup();
    s.filingAt.mockResolvedValue({ ...published, ...change });
    expect(await s.readTruth(published)).toBe("unknown");
  },
);

it("returns unknown on RPC failure and retries when the cache expires", async () => {
  const s = setup();
  s.mandateProven.mockRejectedValueOnce(new Error("RPC unavailable"));
  expect(await s.readTruth(published)).toBe("unknown");
  expect(s.readFilingSnapshot).not.toHaveBeenCalled();
  expect(await s.readTruth(published)).toBe("unknown");
  s.now.mockReturnValue(131);
  expect(await s.readTruth(published)).toBe("met");
});
