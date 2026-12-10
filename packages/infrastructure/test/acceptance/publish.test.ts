import { readFileSync } from "node:fs";
import {
  buildFilingRoot,
  type ComputedFiling,
  confirmFiling,
  type PublishedFiling,
  proposeFiling,
} from "@footnote/application";
import { findCompany, type PinnedTags } from "@footnote/domain";
import { stringToHex } from "viem";
import { describe, expect, it } from "vitest";
import {
  createArenaHasher,
  createEdgarSource,
  createMerkleTreeBuilder,
  createRegistryAttestor,
  createRegistryPublisher,
  createRegistryState,
} from "../../src/index.ts";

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
const bad = `0x${"11".repeat(32)}` as const;
const tags: PinnedTags = { revenue: "us-gaap:Revenues", operatingIncome: "us-gaap:OperatingIncomeLoss" };
const pinned = { revenue: hasher.text(tags.revenue), operatingIncome: hasher.text(tags.operatingIncome) };

const computed = async (change: Partial<PublishedFiling> = {}): Promise<PublishedFiling> => {
  const r = await buildFilingRoot({ source, trees }, CRCL);
  return { ...r.filing, version: 0, root: r.tree.root, sourceHash: r.sourceHash, ...change };
};
const setup = (
  o: {
    latest?: PublishedFiling | null;
    pending?: PublishedFiling | null;
    tagHashes?: typeof pinned | null;
    known?: boolean;
  } = {},
) => {
  const calls: [string, ...unknown[]][] = [];
  const write = (name: string, tx: `0x${string}`) => async (a: unknown, b?: unknown) => {
    calls.push(b === undefined ? [name, a] : [name, a, b]);
    return tx;
  };
  const deps = {
    source,
    trees,
    hasher,
    companies: { find: (cik: number) => (o.known === false ? null : findCompany(cik)) },
    registry: {
      latest: async () => o.latest ?? null,
      pending: async () => o.pending ?? null,
      tagHashes: async () => o.tagHashes ?? null,
    },
    publisher: {
      propose: write("propose", "0x01") as (f: ComputedFiling) => Promise<`0x${string}`>,
      proposeTags: write("proposeTags", "0x02") as (c: number, t: PinnedTags) => Promise<`0x${string}`>,
    },
    attestor: {
      confirm: write("confirm", "0x03") as (f: ComputedFiling) => Promise<`0x${string}`>,
      confirmTags: write("confirmTags", "0x04") as (c: number, t: PinnedTags) => Promise<`0x${string}`>,
    },
  };
  return { deps, calls };
};

describe("proposeFiling: первый ключ", () => {
  it("новая компания: предлагает отчёт и теги", async () => {
    const s = setup();
    expect(await proposeFiling(s.deps, CRCL)).toEqual({
      ok: true,
      filing: "PROPOSED",
      tags: "PROPOSED",
      txs: ["0x01", "0x02"],
    });
    const { version: _, ...own } = await computed();
    expect(s.calls).toEqual([
      ["propose", own],
      ["proposeTags", CRCL, tags],
    ]);
  });
  it("всё уже подтверждено: ничего не пишет, регистр хеша не важен", async () => {
    const own = await computed({ version: 3 });
    const latest = { ...own, root: `0x${own.root.slice(2).toUpperCase()}` as const };
    const s = setup({ latest, tagHashes: pinned });
    expect(await proposeFiling(s.deps, CRCL)).toEqual({
      ok: true,
      filing: "ALREADY_CONFIRMED",
      tags: "ALREADY_PINNED",
      txs: [],
    });
    expect(s.calls).toEqual([]);
  });
  it("тот же отчёт уже предложен: повторно не шлёт, теги шлёт", async () => {
    const s = setup({ pending: await computed({ version: 1 }) });
    expect(await proposeFiling(s.deps, CRCL)).toMatchObject({ filing: "ALREADY_PROPOSED", txs: ["0x02"] });
    expect(s.calls.map((c) => c[0])).toEqual(["proposeTags"]);
  });
  it("SEC поправил цифры того же отчёта: предлагает новую версию", async () => {
    const s = setup({ latest: await computed({ version: 1, sourceHash: bad }), tagHashes: pinned });
    expect(await proposeFiling(s.deps, CRCL)).toMatchObject({ filing: "PROPOSED", txs: ["0x01"] });
  });
  it("висит чужое предложение: заменяет своим", async () => {
    const s = setup({ pending: await computed({ version: 1, root: bad }), tagHashes: pinned });
    expect(await proposeFiling(s.deps, CRCL)).toMatchObject({ filing: "PROPOSED" });
  });
  it("в сети закреплены другие теги: отказ до любой записи", async () => {
    const s = setup({ tagHashes: { ...pinned, revenue: bad } });
    expect(await proposeFiling(s.deps, CRCL)).toEqual({ ok: false, reason: "TAGS_CONFLICT" });
    expect(s.calls).toEqual([]);
  });
  it("неизвестная компания", async () => {
    const s = setup({ known: false });
    expect(await proposeFiling(s.deps, CRCL)).toEqual({ ok: false, reason: "UNKNOWN_COMPANY" });
    expect(s.calls).toEqual([]);
  });
});

describe("confirmFiling: второй ключ считает сам", () => {
  it("совпало: подтверждает посчитанное самим и теги", async () => {
    const s = setup({ pending: await computed({ version: 1 }) });
    expect(await confirmFiling(s.deps, CRCL)).toEqual({
      ok: true,
      filing: "CONFIRMED",
      tags: "CONFIRMED",
      txs: ["0x03", "0x04"],
    });
    const { version: _, ...own } = await computed();
    expect(s.calls).toEqual([
      ["confirm", own],
      ["confirmTags", CRCL, tags],
    ]);
  });
  it("нечего подтверждать", async () => {
    const s = setup();
    expect(await confirmFiling(s.deps, CRCL)).toEqual({ ok: false, reason: "NOTHING_PROPOSED" });
    expect(s.calls).toEqual([]);
  });
  for (const change of [
    { root: bad },
    { sourceHash: bad },
    { form: 2 },
    { periodEndDay: 1 },
    { filedDay: 1 },
    { cik: 7 },
  ] as const) {
    const field = Object.keys(change)[0];
    it(`издатель подменил ${field}: отказ, поле названо`, async () => {
      const s = setup({ pending: await computed({ version: 1, ...change }) });
      expect(await confirmFiling(s.deps, CRCL)).toEqual({
        ok: false,
        reason: "PENDING_MISMATCH",
        fields: [field],
      });
      expect(s.calls).toEqual([]);
    });
  }
  it("всё уже подтверждено", async () => {
    const s = setup({ latest: await computed({ version: 1 }), tagHashes: pinned });
    expect(await confirmFiling(s.deps, CRCL)).toEqual({
      ok: true,
      filing: "ALREADY_CONFIRMED",
      tags: "ALREADY_PINNED",
      txs: [],
    });
  });
  it("отчёт подтверждён, теги нет: досылает теги", async () => {
    const s = setup({ latest: await computed({ version: 1 }) });
    expect(await confirmFiling(s.deps, CRCL)).toMatchObject({ filing: "ALREADY_CONFIRMED", txs: ["0x04"] });
  });
  it("в сети закреплены другие теги: отказ до любой записи", async () => {
    const s = setup({
      pending: await computed({ version: 1 }),
      tagHashes: { ...pinned, operatingIncome: bad },
    });
    expect(await confirmFiling(s.deps, CRCL)).toEqual({ ok: false, reason: "TAGS_CONFLICT" });
    expect(s.calls).toEqual([]);
  });
});

describe("адаптеры реестра", () => {
  const address = "0x1111111111111111111111111111111111111111";
  const accession = "0001876042-26-000311";
  const accessionHex = stringToHex(accession, { size: 32 });
  const zero = `0x${"00".repeat(32)}`;
  const raw = {
    cik: 1876042n,
    accession: accessionHex,
    form: 1,
    periodEndDay: 20726,
    filedDay: 20761,
    version: 2,
    root: bad,
    sourceHash: bad,
  };
  const state = (value: unknown, chainId = 84532) => {
    const requests: { functionName: string; args: readonly unknown[] }[] = [];
    const registry = createRegistryState({
      address,
      readContract: async (request) => {
        requests.push({ functionName: request.functionName, args: request.args });
        return value;
      },
      getChainId: async () => chainId,
    });
    return { registry, requests };
  };
  it("pending: accession кодируется, нулевой корень это null", async () => {
    const s = state(raw);
    expect(await s.registry.pending(accession)).toMatchObject({ cik: CRCL, accession, version: 2 });
    expect(s.requests).toEqual([{ functionName: "pendingOf", args: [accessionHex] }]);
    expect(await state({ ...raw, root: zero }).registry.pending(accession)).toBeNull();
  });
  it("tagHashes: нули это null, наполовину пустая пара это ошибка", async () => {
    const s = state([pinned.revenue, pinned.operatingIncome]);
    expect(await s.registry.tagHashes(CRCL)).toEqual(pinned);
    expect(s.requests).toEqual([{ functionName: "tagsOf", args: [1876042n] }]);
    expect(await state([zero, zero]).registry.tagHashes(CRCL)).toBeNull();
    await expect(state([pinned.revenue, zero]).registry.tagHashes(CRCL)).rejects.toThrow();
  });
  it("latest работает как у createRegistryReader, чужая сеть это ошибка везде", async () => {
    expect(await state(raw).registry.latest(CRCL)).toMatchObject({ accession, version: 2 });
    const foreign = state(raw, 8453).registry;
    await expect(foreign.latest(CRCL)).rejects.toThrow(/84532/);
    await expect(foreign.pending(accession)).rejects.toThrow(/84532/);
    await expect(foreign.tagHashes(CRCL)).rejects.toThrow(/84532/);
  });
  it("запись: имена функций и аргументы как в контракте, version всегда 0", async () => {
    const sent: { address: string; functionName: string; args: readonly unknown[] }[] = [];
    const send = async (request: { address: string; functionName: string; args: readonly unknown[] }) => {
      sent.push({ address: request.address, functionName: request.functionName, args: request.args });
      return "0xaa" as const;
    };
    const filing: ComputedFiling = {
      cik: CRCL,
      accession,
      form: 1,
      periodEndDay: 20726,
      filedDay: 20761,
      root: bad,
      sourceHash: bad,
    };
    const publisher = createRegistryPublisher({ address, send });
    const attestor = createRegistryAttestor({ address, send });
    expect(await publisher.propose(filing)).toBe("0xaa");
    await publisher.proposeTags(CRCL, tags);
    await attestor.confirm(filing);
    await attestor.confirmTags(CRCL, tags);
    const tuple = { ...raw, version: 0 };
    const tagArgs = [1876042n, pinned.revenue, pinned.operatingIncome];
    expect(sent).toEqual([
      { address, functionName: "propose", args: [tuple] },
      { address, functionName: "proposeTags", args: tagArgs },
      { address, functionName: "confirm", args: [tuple] },
      { address, functionName: "confirmTags", args: tagArgs },
    ]);
  });
});
