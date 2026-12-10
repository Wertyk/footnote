import { readFileSync } from "node:fs";
import {
  type AgentOutcome,
  type AnalystRun,
  AnalystUnavailable,
  buildFilingRoot,
  type EvidenceBundle,
  type PriceRound,
  type PublishedFiling,
  runAgentTick,
  UnconfirmedTransaction,
  type VaultPosition,
} from "@footnote/application";
import { findCompany, type ReasonCode } from "@footnote/domain";
import { describe, expect, it } from "vitest";
import {
  createArchivedFilingSource,
  createArenaHasher,
  createEdgarSource,
  createMerkleTreeBuilder,
} from "../../src/index.ts";

const NVDA = 1045810;
const CRCL = 1876042;
const read = (ticker: string) =>
  JSON.parse(readFileSync(new URL(`../../../../vectors/sec/${ticker}.json`, import.meta.url), "utf8"));
const raw: Record<number, { submissions: unknown; companyfacts: unknown }> = {
  [NVDA]: read("NVDA"),
  [CRCL]: read("CRCL"),
};
const source = createEdgarSource({
  fetchJson: async (url) => {
    const cik = Number(/CIK0*(\d+)/.exec(url)?.[1]);
    return url.includes("submissions") ? raw[cik]?.submissions : raw[cik]?.companyfacts;
  },
  today: () => 20788,
});
const trees = createMerkleTreeBuilder();
const hasher = createArenaHasher();
const T0 = 20_788 * 86_400;
const built = {
  [NVDA]: await buildFilingRoot({ source, trees }, NVDA),
  [CRCL]: await buildFilingRoot({ source, trees }, CRCL),
};
type Cik = typeof NVDA | typeof CRCL;
const published = (cik: Cik): PublishedFiling => ({
  ...built[cik].filing,
  version: 1,
  root: built[cik].tree.root,
  sourceHash: built[cik].sourceHash,
});
const buy = (growthPct: number): AnalystRun => ({
  answer: { decision: "BUY", reason: "x", growthPct },
  modelId: "m",
  promptId: "p",
  transcript: `buy ${growthPct}`,
});
const pass: AnalystRun = {
  answer: { decision: "PASS", reason: "y" },
  modelId: "m",
  promptId: "p",
  transcript: "pass",
};
const round = (age = 60): PriceRound => ({ roundId: 7n, answer: 15_654_341_562n, updatedAt: T0 - age });

type World = {
  run?: AnalystRun | Error;
  listed?: boolean;
  position?: Partial<VaultPosition>;
  preview?: { mask: 0 | 1 | 3 | 7; reason: ReasonCode };
  feed?: PriceRound | null;
  mirrored?: PriceRound | null;
  published?: Partial<PublishedFiling> | null;
  openFails?: Error | undefined;
};
const setup = (w: World = {}) => {
  const log: string[] = [];
  const notes: string[] = [];
  const opened: {
    cik: number;
    notionalWei: bigint;
    accession: string;
    version: number;
    evidence: EvidenceBundle;
    provenance: unknown;
  }[] = [];
  const broken: { id: bigint; evidence: EvidenceBundle }[] = [];
  const journal = new Map<string, AnalystRun>();
  let asked = 0;
  let now = T0;
  const unconfirmed = new Map<number, number>();
  const ports = {
    source,
    trees,
    hasher,
    companies: { find: findCompany },
    clock: { now: () => now },
    registry: {
      latest: async (cik: number) =>
        w.published === null ? null : { ...published(cik as Cik), ...w.published },
    },
    analyst: {
      analyse: async ({ note }: { company: string; note: string }) => {
        asked += 1;
        notes.push(note);
        log.push("ask");
        if (w.run instanceof Error) throw w.run;
        return w.run ?? buy(105.9);
      },
    },
    journal: {
      judged: async (key: string) => journal.get(key) ?? null,
      remember: async (key: string, run: AnalystRun) => {
        journal.set(key, run);
      },
    },
    feed: {
      latest: async () => (w.feed === undefined ? { ...round(), updatedAt: now - 60 } : w.feed),
    },
    unconfirmed,
    mirror: {
      current: async () => w.mirrored ?? null,
      mirror: async (_cik: number, r: PriceRound) => {
        log.push(`mirror ${r.roundId}`);
        return "0xaa" as const;
      },
    },
    vault: {
      isListed: async () => w.listed ?? true,
      openPosition: async (cik: number): Promise<VaultPosition | null> =>
        w.position ? { id: 3n, cik, accession: "0001045810-26-000001", version: 1, ...w.position } : null,
      preview: async (_cik: number, evidence: EvidenceBundle) => {
        log.push("preview");
        if (!evidence.current) throw new Error("пустое доказательство в предпросмотре");
        return w.preview ?? { mask: 7 as const, reason: "OK" as const };
      },
      open: async (input: (typeof opened)[number]) => {
        if (w.openFails) throw w.openFails;
        log.push("open");
        opened.push(input);
        return "0xbeef" as const;
      },
      breakThesis: async (id: bigint, evidence: EvidenceBundle) => {
        log.push("break");
        broken.push({ id, evidence });
        return "0xdead" as const;
      },
    },
  };
  return {
    ports,
    log,
    notes,
    opened,
    broken,
    journal,
    asked: () => asked,
    at: (seconds: number) => {
      now = seconds;
    },
  };
};
const tick = async (s: ReturnType<typeof setup>, ciks: number[] = [NVDA]) => {
  const failures: [number, string][] = [];
  const outcomes: AgentOutcome[] = await runAgentTick(s.ports, ciks, (cik, error) =>
    failures.push([cik, String(error)]),
  );
  return { outcomes, failures };
};
const revenue = { current: 96_221_000_000n, prior: 46_743_000_000n };

describe("агент открывает позицию", () => {
  it("отчёт сверен, модель BUY, Gate доказал, цена скопирована, куплено; порядок строгий", async () => {
    const s = setup();
    const { outcomes } = await tick(s);
    expect(outcomes).toEqual([{ cik: NVDA, action: "OPENED", tx: "0xbeef", note: s.notes[0] }]);
    expect(s.log).toEqual(["ask", "preview", "mirror 7", "open"]);
    const [trade] = s.opened;
    expect(trade).toMatchObject({
      cik: NVDA,
      notionalWei: 10_000n * 10n ** 18n,
      accession: published(NVDA).accession,
      version: 1,
      provenance: {
        modelHash: hasher.text("m"),
        promptHash: hasher.text("p"),
        transcriptHash: hasher.text("buy 105.9"),
      },
    });
    expect([trade?.evidence.current?.value, trade?.evidence.prior?.value]).toEqual([
      revenue.current,
      revenue.prior,
    ]);
    expect(trade?.evidence.opCurrentProof.length).toBeGreaterThan(0);
    expect(trade?.evidence.claimedBps).toBe(10_590n);
  });
  it("заметка собрана только из фактов отчёта", async () => {
    const s = setup();
    await tick(s);
    expect(s.notes).toEqual([
      "NVIDIA Corporation filed a 10-Q for the quarter ended 2026-07-26. Revenue was $96,221,000,000, against $46,743,000,000 a year earlier, up 105.9% year over year.",
    ]);
  });
  it("слабая компания: в заметке честный рост", async () => {
    const s = setup({ run: pass });
    await tick(s, [CRCL]);
    expect(s.notes[0]).toContain(
      "$864,888,000, against $739,759,000 a year earlier, up 16.9% year over year",
    );
  });
  it("зеркало уже свежее фида или равно ему: второй раз не копирует", async () => {
    const s = setup({ mirrored: round() });
    await tick(s);
    expect(s.log).toEqual(["ask", "preview", "open"]);
  });
  it("зеркало старее фида: копирует", async () => {
    const s = setup({ mirrored: { ...round(500), roundId: 6n } });
    await tick(s);
    expect(s.log).toContain("mirror 7");
  });
});

describe("агент не торгует", () => {
  const skipped = async (w: World, reason: string, log: string[]) => {
    const s = setup(w);
    const { outcomes } = await tick(s);
    expect(outcomes).toEqual([{ cik: NVDA, action: "SKIPPED", reason }]);
    expect(s.log).toEqual(log);
    expect(s.opened).toEqual([]);
  };
  it("M1-03: публикация не сверена с SEC: модель даже не спрашивают", async () => {
    await skipped({ published: { root: `0x${"11".repeat(32)}` } }, "UNVERIFIED", []);
    await skipped({ published: { accession: "0001045810-26-000001" } }, "UNVERIFIED", []);
    await skipped({ published: null }, "UNVERIFIED", []);
  });
  it("не в списке", () => skipped({ listed: false }, "NOT_LISTED", []));
  it("модель сказала PASS", () => skipped({ run: pass }, "ANALYST_PASS", ["ask"]));
  it("модель недоступна", () =>
    skipped({ run: new AnalystUnavailable("x") }, "ANALYST_UNAVAILABLE", ["ask"]));
  it("модель обманулась: Gate не доказал, цену не копируем", () =>
    skipped({ preview: { mask: 3, reason: "BELOW_THRESHOLD" } }, "EVIDENCE_REJECTED", ["ask", "preview"]));
  it("числа модели не из отчёта: доказывать нечего", () =>
    skipped({ run: buy(4_321) }, "NO_EVIDENCE", ["ask"]));
  it("цены нет", () => skipped({ feed: null }, "NO_PRICE", ["ask", "preview"]));
  it("цена старше часа: ни копии, ни сделки", () =>
    skipped({ feed: round(3_601) }, "STALE_PRICE", ["ask", "preview"]));
  it("цена ровно часовая годится", async () => {
    const s = setup({ feed: round(3_600) });
    expect((await tick(s)).outcomes[0]?.action).toBe("OPENED");
  });
  it("цена из будущего не годится", () => skipped({ feed: round(-120) }, "STALE_PRICE", ["ask", "preview"]));
});

describe("M3-06: копия цены обязана совпадать с mainnet", () => {
  const mirrored = async (m: PriceRound) => {
    const s = setup({ mirrored: m });
    const { outcomes } = await tick(s);
    return { outcome: outcomes[0], log: s.log };
  };
  it("тот же раунд, другая цена или время: сделки нет", async () => {
    for (const change of [{ answer: 1n }, { updatedAt: T0 - 61 }]) {
      const { outcome, log } = await mirrored({ ...round(), ...change });
      expect(outcome).toEqual({ cik: NVDA, action: "SKIPPED", reason: "PRICE_MISMATCH" });
      expect(log).toEqual(["ask", "preview"]);
    }
  });
  it("зеркало обогнало узел mainnet: сделки нет", async () => {
    const { outcome } = await mirrored({ ...round(), roundId: 8n });
    expect(outcome).toEqual({ cik: NVDA, action: "SKIPPED", reason: "PRICE_MISMATCH" });
  });
  it("продажу это блокирует тоже", async () => {
    const s = setup({
      position: {},
      preview: { mask: 3, reason: "BELOW_THRESHOLD" },
      mirrored: { ...round(), answer: 1n },
    });
    expect((await tick(s)).outcomes).toEqual([{ cik: NVDA, action: "SKIPPED", reason: "PRICE_MISMATCH" }]);
    expect(s.broken).toEqual([]);
  });
});

describe("M3-04: неоднозначный отчёт", () => {
  it("две допустимые пары закреплённой выручки: агент не открывает и не продаёт", async () => {
    for (const position of [undefined, {}]) {
      const s = setup(position ? { position, preview: { mask: 3, reason: "BELOW_THRESHOLD" } } : {});
      const facts = s.ports.source.facts;
      const extra = {
        ...s.ports.source,
        facts: async (f: Parameters<typeof facts>[0]) => {
          const list = await facts(f);
          const prior = list.find((x) => x.tag === "us-gaap:Revenues" && x.value === revenue.prior);
          if (!prior) throw new Error("нет пары");
          return [...list, { ...prior, startDay: prior.startDay - 1, value: prior.value * 3n }];
        },
      };
      const tree = await buildFilingRoot({ source: extra, trees }, NVDA);
      const registry = {
        latest: async () => ({ ...published(NVDA), root: tree.tree.root, sourceHash: tree.sourceHash }),
      };
      const [outcome] = await runAgentTick({ ...s.ports, source: extra, registry }, [NVDA]);
      expect(outcome).toMatchObject(
        position
          ? { action: "HELD", reason: "BREAK_NOT_PROVEN" }
          : { action: "SKIPPED", reason: "NO_REVENUE" },
      );
      expect(s.asked()).toBe(0);
    }
  });
});

describe("M3-07: исход транзакции неизвестен", () => {
  it("следующий тик по этой компании ждёт, ошибка с хешем видна, другая компания работает", async () => {
    const w: World = { openFails: new UnconfirmedTransaction("0xfeed") };
    const s = setup(w);
    const first = await tick(s);
    expect(first.failures).toHaveLength(1);
    expect(first.failures[0]?.[1]).toContain("0xfeed");
    w.openFails = undefined;
    expect((await tick(s)).outcomes).toEqual([{ cik: NVDA, action: "SKIPPED", reason: "UNCONFIRMED" }]);
    expect((await tick(s, [CRCL])).outcomes[0]?.action).not.toBe("ERROR");
    s.at(T0 + 601);
    expect((await tick(s)).outcomes[0]).toMatchObject({ action: "OPENED" });
  });
  it("позиция появилась в сети: ждать больше нечего", async () => {
    const w: World = { openFails: new UnconfirmedTransaction("0xfeed") };
    const s = setup(w);
    await tick(s);
    w.position = { accession: published(NVDA).accession, version: 1 };
    expect((await tick(s)).outcomes).toEqual([{ cik: NVDA, action: "HELD", reason: "SAME_FILING" }]);
  });
});

describe("один отчёт судится один раз", () => {
  it("второй тик берёт прежнее решение, новую попытку модель не получает", async () => {
    const s = setup({ run: pass });
    await tick(s);
    await tick(s);
    expect(s.asked()).toBe(1);
  });
  it("сбой модели не запоминается", async () => {
    const s = setup({ run: new AnalystUnavailable("x") });
    await tick(s);
    await tick(s);
    expect(s.asked()).toBe(2);
  });
  it("новая версия отчёта судится заново", async () => {
    const w: World = { run: pass };
    const s = setup(w);
    await tick(s);
    w.published = { version: 2 };
    await tick(s);
    expect(s.asked()).toBe(2);
  });
});

describe("агент и открытая позиция", () => {
  const same = { accession: published(NVDA).accession, version: 1 };
  it("тот же отчёт: держит, ничего не спрашивает", async () => {
    const s = setup({ position: same });
    expect((await tick(s)).outcomes).toEqual([{ cik: NVDA, action: "HELD", reason: "SAME_FILING" }]);
    expect(s.log).toEqual([]);
  });
  it("новый отчёт, мандат держится: держит", async () => {
    const s = setup({ position: {} });
    expect((await tick(s)).outcomes).toEqual([{ cik: NVDA, action: "HELD", reason: "THESIS_HOLDS" }]);
    expect(s.log).toEqual(["preview"]);
  });
  it("новый отчёт ломает мандат по выручке: продаёт по закреплённой паре, модель не спрашивает", async () => {
    const s = setup({ position: {}, preview: { mask: 3, reason: "BELOW_THRESHOLD" } });
    expect((await tick(s)).outcomes).toEqual([
      { cik: NVDA, action: "BROKEN", tx: "0xdead", reason: "BELOW_THRESHOLD" },
    ]);
    expect(s.log).toEqual(["preview", "mirror 7", "break"]);
    expect(s.broken[0]?.id).toBe(3n);
    expect(s.broken[0]?.evidence.claimedBps).toBeNull();
    expect(s.broken[0]?.evidence.current?.value).toBe(revenue.current);
  });
  it("новая версия того же отчёта тоже проверяется", async () => {
    const s = setup({ position: { ...same, version: 7 }, preview: { mask: 3, reason: "BELOW_THRESHOLD" } });
    expect((await tick(s)).outcomes[0]?.action).toBe("BROKEN");
  });
  it("прибыль по Gate не выше, а факты говорят обратное: не продаёт", async () => {
    const s = setup({ position: {}, preview: { mask: 3, reason: "OPERATING_INCOME_NOT_HIGHER" } });
    expect((await tick(s)).outcomes).toEqual([{ cik: NVDA, action: "HELD", reason: "BREAK_NOT_PROVEN" }]);
    expect(s.broken).toEqual([]);
  });
  it("прибыль действительно не выше: продаёт", async () => {
    const s = setup({ position: {}, preview: { mask: 3, reason: "OPERATING_INCOME_NOT_HIGHER" } });
    const facts = s.ports.source.facts;
    const fallen = {
      ...s.ports.source,
      facts: async (f: Parameters<typeof facts>[0]) =>
        (await facts(f)).map((x) =>
          x.tag === "us-gaap:OperatingIncomeLoss" && x.endDay === f.periodEndDay ? { ...x, value: 1n } : x,
        ),
    };
    const tree = await buildFilingRoot({ source: fallen, trees }, NVDA);
    const ports = {
      ...s.ports,
      source: fallen,
      registry: {
        latest: async () => ({ ...published(NVDA), root: tree.tree.root, sourceHash: tree.sourceHash }),
      },
    };
    expect(await runAgentTick(ports, [NVDA])).toMatchObject([
      { action: "BROKEN", reason: "OPERATING_INCOME_NOT_HIGHER" },
    ]);
  });
  it("прибыль осталась прежней: это тоже поломка", async () => {
    const s = setup({ position: {}, preview: { mask: 3, reason: "OPERATING_INCOME_NOT_HIGHER" } });
    const facts = s.ports.source.facts;
    const flat = {
      ...s.ports.source,
      facts: async (f: Parameters<typeof facts>[0]) =>
        (await facts(f)).map((x) => (x.tag === "us-gaap:OperatingIncomeLoss" ? { ...x, value: 5n } : x)),
    };
    const tree = await buildFilingRoot({ source: flat, trees }, NVDA);
    const registry = {
      latest: async () => ({ ...published(NVDA), root: tree.tree.root, sourceHash: tree.sourceHash }),
    };
    expect(await runAgentTick({ ...s.ports, source: flat, registry }, [NVDA])).toMatchObject([
      { action: "BROKEN" },
    ]);
  });
  for (const [mask, reason] of [
    [0, "STALE_FILING"],
    [0, "FACT_NOT_IN_ROOT"],
    [1, "BAD_COMPARATIVE"],
    [3, "WRONG_METRIC"],
  ] as const) {
    it(`${reason}: это не доказательство поломки, держит`, async () => {
      const s = setup({ position: {}, preview: { mask, reason } });
      expect((await tick(s)).outcomes).toEqual([{ cik: NVDA, action: "HELD", reason: "BREAK_NOT_PROVEN" }]);
    });
  }
  it("устаревшая цена блокирует и продажу", async () => {
    const s = setup({ position: {}, preview: { mask: 3, reason: "BELOW_THRESHOLD" }, feed: round(3_601) });
    expect((await tick(s)).outcomes).toEqual([{ cik: NVDA, action: "SKIPPED", reason: "STALE_PRICE" }]);
    expect(s.broken).toEqual([]);
  });
  it("публикация не сверена: не продаёт", async () => {
    const s = setup({
      position: {},
      published: { root: `0x${"11".repeat(32)}` },
      preview: { mask: 3, reason: "BELOW_THRESHOLD" },
    });
    expect((await tick(s)).outcomes).toEqual([{ cik: NVDA, action: "SKIPPED", reason: "UNVERIFIED" }]);
  });
});

describe("несколько компаний", () => {
  it("сбой одной не мешает другой, ошибка видна", async () => {
    const s = setup({ openFails: new Error("429"), run: buy(105.9) });
    const { outcomes, failures } = await tick(s, [NVDA, 999_999, CRCL]);
    expect(failures.map(([cik]) => cik)).toEqual([NVDA, 999_999]);
    expect(outcomes.map((o) => [o.cik, o.action])).toEqual([[CRCL, "SKIPPED"]]);
  });
});

describe("createArchivedFilingSource: прошлый отчёт для replay", () => {
  const submissions = raw[CRCL]?.submissions as {
    filings: { recent: { accessionNumber: string[]; form: string[]; reportDate: string[] } };
  };
  const { accessionNumber, form, reportDate } = submissions.filings.recent;
  const index = reportDate.findIndex((day, i) => day === "2026-06-30" && form[i] === "10-Q");
  const accession = accessionNumber[index] as string;
  const archived = (wanted: string) =>
    createArchivedFilingSource({
      fetchJson: async (url) => (url.includes("submissions") ? submissions : raw[CRCL]?.companyfacts),
      accession: wanted,
    });
  it("отдаёт ровно названный отчёт и его факты", async () => {
    const s = archived(accession);
    const filing = await s.latestFiling(CRCL);
    expect(filing).toMatchObject({ cik: CRCL, accession, form: 1 });
    expect(filing.accession).not.toBe(built[CRCL].filing.accession);
    const facts = await s.facts(filing);
    expect(facts.some((f) => f.tag === "us-gaap:Revenues" && f.endDay === filing.periodEndDay)).toBe(true);
    expect((await buildFilingRoot({ source: s, trees }, CRCL)).tree.root).not.toBe(built[CRCL].tree.root);
  });
  it("последний отчёт даёт тот же корень, что обычный источник", async () => {
    const s = archived(built[CRCL].filing.accession);
    const again = await buildFilingRoot({ source: s, trees }, CRCL);
    expect([again.tree.root, again.sourceHash]).toEqual([built[CRCL].tree.root, built[CRCL].sourceHash]);
  });
  it("нет такого отчёта: ошибка, а не соседний", async () => {
    await expect(archived("0001876042-26-999999").latestFiling(CRCL)).rejects.toThrow(/0001876042-26-999999/);
    await expect(archived("мусор").latestFiling(CRCL)).rejects.toThrow();
  });
});
