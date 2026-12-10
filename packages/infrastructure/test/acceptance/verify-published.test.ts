import { readFileSync } from "node:fs";
import { buildFilingRoot, type PublishedFiling, verifyPublished } from "@footnote/application";
import { describe, expect, it } from "vitest";
import { createEdgarSource, createMerkleTreeBuilder, createRegistryReader } from "../../src/index.ts";

const CRCL = 1876042;
const snapshot = JSON.parse(
  readFileSync(new URL("../../../../vectors/sec/CRCL.json", import.meta.url), "utf8"),
);
const source = createEdgarSource({
  fetchJson: async (url) => (url.includes("submissions") ? snapshot.submissions : snapshot.companyfacts),
  today: () => 20788,
});
const trees = createMerkleTreeBuilder();
const published = async (change: Partial<PublishedFiling> = {}): Promise<PublishedFiling> => {
  const r = await buildFilingRoot({ source, trees }, CRCL);
  return { ...r.filing, version: 1, root: r.tree.root, sourceHash: r.sourceHash, ...change };
};
const check = async (value: PublishedFiling | null) =>
  verifyPublished({ source, trees, registry: { latest: async () => value } }, CRCL);
const bad = `0x${"11".repeat(32)}` as const;

describe("verifyPublished: сверка SEC с реестром в сети (M1-09)", () => {
  it("совпадает", async () => expect(await check(await published())).toEqual({ ok: true, version: 1 }));
  it("не опубликовано", async () =>
    expect(await check(null)).toEqual({ ok: false, reason: "NOT_PUBLISHED" }));
  it("другой отчёт", async () =>
    expect(await check(await published({ accession: "0001876042-26-000001" }))).toEqual({
      ok: false,
      reason: "ACCESSION_MISMATCH",
    }));
  for (const change of [{ form: 2 }, { periodEndDay: 1 }, { filedDay: 1 }, { cik: 7 }] as const) {
    it(`подменено поле ${Object.keys(change)[0]}`, async () =>
      expect(await check(await published(change))).toEqual({ ok: false, reason: "METADATA_MISMATCH" }));
  }
  it("другой корень", async () =>
    expect(await check(await published({ root: bad }))).toEqual({ ok: false, reason: "ROOT_MISMATCH" }));
  it("другой источник", async () =>
    expect(await check(await published({ sourceHash: bad }))).toEqual({
      ok: false,
      reason: "SOURCE_MISMATCH",
    }));
});

describe("createRegistryReader", () => {
  const raw = {
    cik: 1876042n,
    accession: `0x${Buffer.from("0001876042-26-000311").toString("hex").padEnd(64, "0")}`,
    form: 1,
    periodEndDay: 20726,
    filedDay: 20761,
    version: 2,
    root: bad,
    sourceHash: bad,
  };
  const reader = (value: unknown, chainId = 84532, expectedChainId?: number) =>
    createRegistryReader({
      address: "0x1111111111111111111111111111111111111111",
      readContract: async () => value,
      getChainId: async () => chainId,
      ...(expectedChainId === undefined ? {} : { expectedChainId }),
    });

  it("M1-14: чужая сеть это ошибка, по умолчанию ждём Base Sepolia", async () => {
    await expect(reader(raw, 31337).latest(CRCL)).rejects.toThrow(/84532/);
    await expect(reader(raw, 8453).latest(CRCL)).rejects.toThrow(/84532/);
    expect((await reader(raw, 31337, 31337).latest(CRCL))?.version).toBe(2);
    await expect(reader(raw, 84532, 31337).latest(CRCL)).rejects.toThrow(/31337/);
  });

  it("разбирает отчёт", async () => {
    expect(await reader(raw).latest(CRCL)).toEqual({
      cik: 1876042,
      accession: "0001876042-26-000311",
      form: 1,
      periodEndDay: 20726,
      filedDay: 20761,
      version: 2,
      root: bad,
      sourceHash: bad,
    });
  });
  it("нулевой корень значит «нет отчёта»", async () => {
    expect(await reader({ ...raw, root: `0x${"00".repeat(32)}` }).latest(CRCL)).toBeNull();
  });
  it("неизвестная форма или мусор в accession это ошибка", async () => {
    await expect(reader({ ...raw, form: 9 }).latest(CRCL)).rejects.toThrow();
    await expect(reader({ ...raw, accession: bad }).latest(CRCL)).rejects.toThrow();
  });
});
