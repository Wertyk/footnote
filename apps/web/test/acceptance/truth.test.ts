import type { MandateTruth, PublishedFiling } from "@footnote/application";
import { expect, it } from "vitest";
import { createRevenueReader, createTruthMemory, createTruthReader } from "../../src/adapters/truth.ts";

const h = (b: string) => `0x${b.repeat(32)}` as const;
const cik = 1876042;
const filing = {
  cik,
  accession: "0001876042-26-000400",
  form: 1,
  periodEndDay: 20726,
  filedDay: 20761,
} as const;
const fact = (tag: string, startDay: number, endDay: number, value: bigint) => ({
  tag: `us-gaap:${tag}`,
  unit: "USD",
  startDay,
  endDay,
  value,
});
const strong = [
  fact("Revenues", 20635, 20726, 200n),
  fact("Revenues", 20270, 20361, 100n),
  fact("OperatingIncomeLoss", 20635, 20726, 20n),
  fact("OperatingIncomeLoss", 20270, 20361, 10n),
];
const setup = (
  o: {
    facts?: typeof strong;
    published?: Partial<PublishedFiling> | null;
    proven?: boolean | Error;
    snapshot?: Partial<typeof filing>;
  } = {},
) => {
  const asked: unknown[][] = [];
  let now = 1;
  const read = createTruthReader({
    clock: { now: () => now },
    mandateProven: async () => {
      if (o.proven instanceof Error) throw o.proven;
      return o.proven ?? false;
    },
    readFilingSnapshot: async (...args) => {
      asked.push(args);
      return {
        filing: { ...filing, ...o.snapshot },
        facts: o.facts ?? strong,
        root: h("aa"),
        sourceHash: h("bb"),
      };
    },
    filingAt: async (accession, version) =>
      o.published === null
        ? null
        : { ...filing, accession, version, root: h("aa"), sourceHash: h("bb"), ...o.published },
  });
  return {
    ask: (accession: string = filing.accession, version = 1) => read({ cik, accession, version }),
    asked,
    at: (seconds: number) => {
      now = seconds;
    },
    change: (next: typeof o) => Object.assign(o, next),
  };
};

it("архивный снимок сверен с записью реестра: мандат выполнен, выполнен наполовину или нет", async () => {
  const s = setup();
  expect(await s.ask()).toBe("met");
  expect(s.asked).toEqual([[filing.accession, 1]]);
  const weak = strong.map((f) => (f.value === 200n ? { ...f, value: 120n } : f));
  expect(await setup({ facts: weak }).ask()).toBe("not-met");
  const unprofitable = strong.map((f) => (f.value === 20n ? { ...f, value: 5n } : f));
  expect(await setup({ facts: unprofitable }).ask()).toBe("revenue-only");
});
it("M2b-10: вышла следующая версия, прежняя попытка судится по своей", async () => {
  const s = setup();
  expect(await s.ask(filing.accession, 1)).toBe("met");
  expect(await s.ask(filing.accession, 2)).toBe("met");
  expect(s.asked).toEqual([
    [filing.accession, 1],
    [filing.accession, 2],
  ]);
});
it("снимок другого отчёта или другой компании не подходит", async () => {
  expect(
    await setup({ snapshot: { accession: "0001876042-26-000311" as typeof filing.accession } }).ask(),
  ).toBe("unknown");
  expect(await setup({ snapshot: { cik: 5 as typeof cik }, published: { cik: 5 } }).ask()).toBe("unknown");
});
it("версии нет в реестре, расхождение со снимком или сбой сети это «неизвестно»", async () => {
  expect(await setup({ published: null }).ask()).toBe("unknown");
  expect(await setup({ published: { sourceHash: h("cc") } }).ask()).toBe("unknown");
  expect(await setup({ published: { version: 9 } }).ask()).toBe("unknown");
  expect(await setup({ proven: new Error("429") }).ask()).toBe("unknown");
});
it("доказательство в контракте сильнее снимка", async () =>
  expect(await setup({ proven: true, published: { root: h("cc") } }).ask()).toBe("met"));
it("M2b-10: установленное не забывается при сбое, неизвестное перечитывается через 30 секунд", async () => {
  const s = setup();
  expect(await s.ask()).toBe("met");
  s.change({ published: null, proven: new Error("429") });
  s.at(100_000);
  expect(await s.ask()).toBe("met");
  const t = setup({ published: null });
  expect(await t.ask()).toBe("unknown");
  t.change({ published: {} });
  t.at(30);
  expect(await t.ask()).toBe("unknown");
  t.at(31);
  expect(await t.ask()).toBe("met");
});

it("число для сноски: только из снимка, сверенного с записью реестра, с закреплённым тегом", async () => {
  const ports = (
    o: { facts?: typeof strong; published?: Partial<PublishedFiling> | null; fail?: boolean } = {},
  ) =>
    createRevenueReader({
      clock: { now: () => 1 },
      mandateProven: async () => false,
      readFilingSnapshot: async () => {
        if (o.fail) throw new Error("404");
        return { filing, facts: o.facts ?? strong, root: h("aa"), sourceHash: h("bb") };
      },
      filingAt: async (accession, version) =>
        o.published === null
          ? null
          : { ...filing, accession, version, root: h("aa"), sourceHash: h("bb"), ...o.published },
    });
  const ask = (reader: ReturnType<typeof ports>) => reader({ cik, accession: filing.accession, version: 1 });
  expect(await ask(ports())).toEqual({ current: strong[0], prior: strong[1], growthBps: 10_000n });
  expect(await ask(ports({ facts: strong.slice(2) }))).toBeNull();
  expect(await ask(ports({ published: null }))).toBeNull();
  expect(await ask(ports({ published: { root: h("cc") } }))).toBeNull();
  expect(await ask(ports({ fail: true }))).toBeNull();
  expect(await ports()({ cik, accession: null, version: null })).toBeNull();
});

it("M2c-02: установленное переживает сбой следующего чтения, неизвестное перечитывается, отчёты не путаются", async () => {
  const remember = createTruthMemory();
  const ref = { cik, accession: filing.accession, version: 1 };
  const answers =
    (...list: MandateTruth[]) =>
    async () =>
      list.shift() ?? "unknown";
  expect(await remember(ref, answers("unknown"))).toBe("unknown");
  expect(await remember(ref, answers("not-met"))).toBe("not-met");
  expect(await remember(ref, answers("unknown"))).toBe("not-met");
  expect(await remember({ ...ref, version: 2 }, answers("unknown"))).toBe("unknown");
  expect(await remember({ ...ref, cik: 5 }, answers("met"))).toBe("met");
  await expect(
    remember({ ...ref, accession: "0001876042-26-000999" }, async () => {
      throw new Error("429");
    }),
  ).rejects.toThrow("429");
});
