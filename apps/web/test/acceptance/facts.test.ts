import type { PublishedFiling } from "@footnote/application";
import { expect, it } from "vitest";
import { compareFiling } from "../../src/view/compare-filing.ts";

const h = (b: string) => `0x${b.repeat(32)}` as const;
const own = {
  filing: {
    cik: 1,
    accession: "0000000001-26-000001",
    form: 1,
    periodEndDay: 20726,
    filedDay: 20761,
  } as const,
  root: h("aa"),
  sourceHash: h("bb"),
};
const published = (change: Partial<PublishedFiling> = {}): PublishedFiling => ({
  ...own.filing,
  version: 1,
  root: h("aa"),
  sourceHash: h("bb"),
  ...change,
});

it("совпали корень, источник и все реквизиты, регистр не важен", () => {
  expect(compareFiling(own, published({ root: `0x${"AA".repeat(32)}` }))).toEqual([]);
});
it("M2-16: подмена любого реквизита названа по имени", () => {
  const changes: Partial<PublishedFiling>[] = [
    { cik: 2 },
    { accession: "0000000001-26-000002" },
    { form: 2 },
    { periodEndDay: 1 },
    { filedDay: 1 },
    { root: h("cc") },
    { sourceHash: h("cc") },
  ];
  for (const change of changes) {
    expect(compareFiling(own, published(change))).toEqual(Object.keys(change));
  }
});
