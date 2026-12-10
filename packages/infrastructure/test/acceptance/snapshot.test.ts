import { readFileSync } from "node:fs";
import { buildFilingRoot } from "@footnote/application";
import { describe, expect, it } from "vitest";
import {
  createEdgarSource,
  createMerkleTreeBuilder,
  createSnapshotSource,
  serializeSnapshot,
} from "../../src/index.ts";

const CRCL = 1876042;
const raw = JSON.parse(readFileSync(new URL("../../../../vectors/sec/CRCL.json", import.meta.url), "utf8"));
const edgar = createEdgarSource({
  fetchJson: async (url) => (url.includes("submissions") ? raw.submissions : raw.companyfacts),
  today: () => 20788,
});
const trees = createMerkleTreeBuilder();
const built = await buildFilingRoot({ source: edgar, trees }, CRCL);
const json = (): Record<string, unknown> => JSON.parse(serializeSnapshot(built.filing, built.facts));
const from = (value: unknown) => {
  let loads = 0;
  const source = createSnapshotSource({
    load: async () => {
      loads += 1;
      return value;
    },
  });
  return { source, loads: () => loads };
};

describe("снимок фактов отчёта", () => {
  it("даёт тот же корень и тот же sourceHash, что SEC", async () => {
    const copy = await buildFilingRoot({ source: from(json()).source, trees }, CRCL);
    expect(copy.filing).toEqual(built.filing);
    expect(copy.tree.root).toBe(built.tree.root);
    expect(copy.sourceHash).toBe(built.sourceHash);
    expect(copy.facts).toEqual(built.facts);
  });
  it("суммы хранятся строками без потери точности", () => {
    const text = serializeSnapshot(built.filing, [
      { tag: "us-gaap:X", unit: "USD", startDay: 1, endDay: 2, value: -9007199254740993n },
    ]);
    expect(text).toContain('"-9007199254740993"');
  });
  it("один файл на компанию читается один раз на отчёт", async () => {
    const s = from(json());
    const filing = await s.source.latestFiling(CRCL);
    await s.source.facts(filing);
    await s.source.facts(filing);
    expect(s.loads()).toBe(1);
  });
  it("после нового latestFiling файл перечитывается: публикация нового отчёта видна", async () => {
    const s = from(json());
    await s.source.latestFiling(CRCL);
    await s.source.latestFiling(CRCL);
    expect(s.loads()).toBe(2);
  });
  it("чужая компания, чужой отчёт, не USD, лишняя форма и мусор это ошибка", async () => {
    await expect(from(json()).source.latestFiling(1045810)).rejects.toThrow();
    await expect(
      from(json()).source.facts({ ...built.filing, accession: "0001876042-26-000001" }),
    ).rejects.toThrow();
    const facts = json().facts as Record<string, unknown>[];
    for (const value of [
      null,
      {},
      { ...json(), facts: [{ ...facts[0], unit: "BRL" }] },
      { ...json(), facts: [{ ...facts[0], value: 5 }] },
      { ...json(), facts: [{ ...facts[0], value: "1e5" }] },
      { ...json(), facts: [] },
      { ...json(), filing: { ...built.filing, form: 9 } },
    ]) {
      await expect(from(value).source.latestFiling(CRCL)).rejects.toThrow();
    }
  });
});
