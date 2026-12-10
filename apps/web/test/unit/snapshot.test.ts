import { readFile } from "node:fs/promises";
import { pinnedRevenue } from "@footnote/application";
import { COMPANIES } from "@footnote/domain";
import { afterEach, expect, it, vi } from "vitest";
import { readFilingSnapshot, readSnapshot } from "../../src/adapters/snapshot.ts";

afterEach(() => vi.unstubAllGlobals());

it("preserves the pinned revenue pair in all 12 published company snapshots", async () => {
  vi.stubGlobal(
    "fetch",
    async (path: string) =>
      new Response(await readFile(new URL(`../../public${path}`, import.meta.url), "utf8")),
  );
  const rows = await Promise.all(
    COMPANIES.map(async ({ cik, ticker, tags }) => {
      const snapshot = await readSnapshot(cik);
      const pair = pinnedRevenue({ ...snapshot, tags });
      return [
        ticker,
        pair && [
          [pair.current.startDay, pair.current.endDay, pair.current.value],
          [pair.prior.startDay, pair.prior.endDay, pair.prior.value],
          pair.growthBps,
        ],
      ];
    }),
  );
  expect(Object.fromEntries(rows)).toEqual({
    NVDA: [[20661, 20751, 115844000000n], [20297, 20387, 57006000000n], 10321n],
    AAPL: [[20359, 20722, 478834000000n], [19995, 20358, 416161000000n], 1505n],
    MSFT: [[20635, 20726, 92279000000n], [20270, 20361, 77673000000n], 1880n],
    GOOGL: [[20635, 20726, 127577000000n], [20270, 20361, 102346000000n], 2465n],
    AMZN: [[20635, 20726, 201944000000n], [20270, 20361, 180169000000n], 1208n],
    META: [[20635, 20726, 64601000000n], [20270, 20361, 51242000000n], 2607n],
    TSLA: [[20635, 20726, 28046000000n], [20270, 20361, 28095000000n], -17n],
    INTC: [[20632, 20722, 16513000000n], [20268, 20358, 13653000000n], 2094n],
    COIN: [[20635, 20726, 1215582000n], [20270, 20361, 1868693000n], -3495n],
    MSTR: [[20635, 20726, 125427000n], [20270, 20361, 128691000n], -253n],
    CRCL: [[20635, 20726, 864888000n], [20270, 20361, 739759000n], 1691n],
    SNDK: [[20638, 20728, 11031000000n], [20267, 20364, 2308000000n], 37794n],
  });
});

it("keeps the filing that opened fpNVDA in the archive after a newer 10-Q", async () => {
  vi.stubGlobal(
    "fetch",
    async (path: string) =>
      new Response(await readFile(new URL(`../../public${path}`, import.meta.url), "utf8")),
  );
  const nvda = COMPANIES.find((c) => c.ticker === "NVDA");
  if (!nvda) throw new Error("NVDA");
  const opening = await readFilingSnapshot("0001045810-26-000075", 1);
  const latest = await readSnapshot(nvda.cik);
  expect(opening.filing.accession).toBe("0001045810-26-000075");
  expect(latest.filing.accession).not.toBe(opening.filing.accession);
  expect(pinnedRevenue({ ...opening, tags: nvda.tags })?.growthBps).toBe(10585n);
});

it("hashes the versioned snapshot the same way as the current snapshot", async () => {
  const accession = "0001876042-26-000311";
  const archive = `/filings/${accession}-v1.json`;
  const json = await readFile(new URL(`../../public${archive}`, import.meta.url), "utf8");
  const fetchSnapshot = vi.fn(async () => new Response(json));
  vi.stubGlobal("fetch", fetchSnapshot);

  const historical = await readFilingSnapshot(accession, 1);
  expect(historical.filing.accession).toBe(accession);
  expect(historical).toEqual(await readSnapshot(1876042));
  expect(fetchSnapshot).toHaveBeenNthCalledWith(1, archive, { signal: expect.any(AbortSignal) });
  expect(fetchSnapshot).toHaveBeenNthCalledWith(2, "/filings/1876042.json", {
    signal: expect.any(AbortSignal),
  });
});
