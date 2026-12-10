import type { PublishedFiling } from "@footnote/application";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { compareFiling } from "../../src/view/compare-filing.ts";
import { FactsView } from "../../src/view/FactsView.tsx";

const published: PublishedFiling = {
  cik: 1876042,
  accession: "0001876042-26-000311",
  form: 1,
  periodEndDay: 20_600,
  filedDay: 20_630,
  version: 3,
  root: "0xaa",
  sourceHash: "0xbb",
};
const snapshot = {
  filing: { ...published, cik: 1, form: 2 } satisfies PublishedFiling,
  root: "0xcc",
  sourceHash: "0xdd",
};

it("lists all mismatches in order and keeps the previous check visible on a registry outage", () => {
  expect(compareFiling(snapshot, published)).toEqual(["cik", "form", "root", "sourceHash"]);
  const html = renderToStaticMarkup(
    <FactsView
      {...snapshot}
      cik={published.cik}
      facts={[]}
      registered={published}
      registryError
      retryRegistry={() => {}}
      search=""
      onSearch={() => {}}
      onCompany={() => {}}
    />,
  );
  expect(html).toMatch(/mismatch.*cik, form, root, sourceHash/);
  expect(html).toContain("last checked earlier, registry unavailable now");
});
