import type { Filing } from "@footnote/domain";
import { describe, expect, it, vi } from "vitest";
import {
  type FilingSource,
  type PublishedFiling,
  type TreeBuilder,
  verifyPublished,
  verifyRoot,
} from "../../src/index.ts";

const filing: Filing = {
  cik: 1,
  accession: "0000000001-26-000001",
  form: 1,
  periodEndDay: 20_660,
  filedDay: 20_691,
};

function deps() {
  const source = {
    latestFiling: vi.fn<FilingSource["latestFiling"]>().mockResolvedValue(filing),
    facts: vi.fn<FilingSource["facts"]>().mockResolvedValue([]),
  } satisfies FilingSource;
  const trees = {
    build: vi.fn<TreeBuilder["build"]>().mockReturnValue({ root: "0xaa", has: () => false, proof: () => [] }),
    digest: vi.fn<TreeBuilder["digest"]>().mockReturnValue("0xbb"),
    leaf: vi.fn<TreeBuilder["leaf"]>().mockReturnValue("0xcc"),
  } satisfies TreeBuilder;
  return { source, trees };
}

describe("verifyRoot", () => {
  it("проверяет accession до получения фактов", async () => {
    const ports = deps();
    const result = await verifyRoot(ports, { cik: 1, accession: "другой", root: "0xaa", sourceHash: "0xbb" });
    expect(result).toEqual({ ok: false, reason: "ACCESSION_MISMATCH" });
    expect(ports.source.facts).not.toHaveBeenCalled();
  });

  it("возвращает SOURCE_MISMATCH, если совпадает только корень", async () => {
    const result = await verifyRoot(deps(), {
      cik: 1,
      accession: filing.accession,
      root: "0xaa",
      sourceHash: "0xcc",
    });
    expect(result).toEqual({ ok: false, reason: "SOURCE_MISMATCH" });
  });
});

describe("verifyPublished", () => {
  it("не обращается к SEC, пока в реестре нет отчёта", async () => {
    const ports = deps();
    const latest = vi.fn(async () => null);
    expect(await verifyPublished({ ...ports, registry: { latest } }, filing.cik)).toEqual({
      ok: false,
      reason: "NOT_PUBLISHED",
    });
    expect(latest).toHaveBeenCalledWith(filing.cik);
    expect(ports.source.latestFiling).not.toHaveBeenCalled();
  });

  it("возвращает расхождение метаданных до построения дерева", async () => {
    const ports = deps();
    const published: PublishedFiling = { ...filing, form: 2, version: 3, root: "0xaa", sourceHash: "0xbb" };
    const registry = { latest: async () => published };
    expect(await verifyPublished({ ...ports, registry }, filing.cik)).toEqual({
      ok: false,
      reason: "METADATA_MISMATCH",
    });
    expect(ports.source.facts).not.toHaveBeenCalled();
    expect(ports.trees.build).not.toHaveBeenCalled();
  });
});
