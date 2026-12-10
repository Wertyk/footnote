import type { AttemptRecord, MandateTruth } from "@footnote/application";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Stage } from "../../src/view/Stage.tsx";
import { claimFromNote, describeScene, revealSteps } from "../../src/view/scene.ts";

const zero = `0x${"00".repeat(32)}` as const;
const record = (change: Partial<AttemptRecord> = {}): AttemptRecord => ({
  id: 7n,
  player: `0x${"aa".repeat(20)}`,
  cik: 1876042,
  committedAt: 1_796_000_000,
  status: "RESOLVED",
  decision: "BUY",
  direct: false,
  mask: 3,
  reason: "WRONG_METRIC",
  actualBps: 62678n,
  accession: "0001876042-26-000311",
  version: 1,
  commitment: zero,
  modelHash: zero,
  promptHash: zero,
  transcriptHash: zero,
  ...change,
});
const fact = (value: bigint, startDay: number, endDay: number) => ({
  tag: "us-gaap:Revenues",
  unit: "USD",
  startDay,
  endDay,
  value,
});
const revenue = {
  current: fact(864_888_000n, 20635, 20726),
  prior: fact(739_759_000n, 20270, 20361),
  growthBps: 1691n,
};
const note = "Circle’s revenue from contracts with customers is up about 627% year over year.";
const scene = (
  change: Partial<AttemptRecord> = {},
  truth: MandateTruth = "not-met",
  o: { note?: string; revenue?: typeof revenue | null } = {},
) =>
  describeScene({
    record: record(change),
    truth,
    revenue: o.revenue === undefined ? revenue : o.revenue,
    ...(o.note === undefined ? {} : { note: o.note }),
  });
const text = (s: ReturnType<typeof describeScene>) =>
  renderToStaticMarkup(createElement(Stage, { scene: s }))
    .replace(/<(style|script)[\s\S]*?<\/\1>/g, "")
    .replace(/<[^>]+>/g, " ")
    .replace(/&#x27;/g, "'")
    .replace(/\s+/g, " ");

describe("claimFromNote: какую цифру показать крупно", () => {
  for (const [input, claim] of [
    [note, "+627%"],
    ["grew 12.5 %, then 90%", "+12.5%"],
    ["up +280%", "+280%"],
    ["fell -12%", "−12%"],
    ["fell −12%", "−12%"],
    ["rose 1,234%", "+1,234%"],
    ["no numbers at all", null],
    ["$207,264,000 against $28,518,000", null],
    ["", null],
    [`grew ${"9".repeat(40)}%`, null],
    ["<b>7%</b>", "+7%"],
  ] as const) {
    it(`${input.slice(0, 40)} → ${claim}`, () => expect(claimFromNote(input)).toBe(claim));
  }
});

describe("сцена до вердикта", () => {
  it("игрок пишет: цифра из его заметки, отчёт не открыт, уровни не проверены, чисел из отчёта нет", () => {
    const s = describeScene({ truth: "unknown", revenue: null, note });
    expect(s).toMatchObject({
      phase: "idle",
      claim: "+627%",
      decision: null,
      struck: false,
      truth: null,
      outcome: null,
    });
    expect(s.levels.map((l) => l.state)).toEqual(["skipped", "skipped", "skipped"]);
    expect(s.footnote).toBe("Unverified. Nobody has opened the filing yet.");
  });
  it("без процентов в заметке цифры нет", () =>
    expect(describeScene({ truth: "unknown", revenue: null, note: "Trust me." }).claim).toBeNull());
  for (const [step, phase, footnote] of [
    ["SIGN", "signing", "Your note stays here. Only its hash goes on-chain."],
    ["COMMITTED", "committed", "Your note stays here. Only its hash goes on-chain."],
    ["THINKING", "reading", "The analyst reads the note, not the filing."],
  ] as const) {
    it(`шаг ${step}`, () =>
      expect(describeScene({ step, truth: "unknown", revenue: null, note })).toMatchObject({
        phase,
        footnote,
        claim: "+627%",
        decision: null,
        struck: false,
        truth: null,
      }));
  }
});

describe("сцена вердикта", () => {
  it("обманул: цифра и BUY зачёркнуты, число отчёта из закреплённой выручки", () => {
    const s = scene();
    expect(s).toMatchObject({
      phase: "refused",
      claim: "+626.78%",
      decision: "BUY",
      struck: true,
      truth: { value: "+16.91%", detail: "$864,888,000 against $739,759,000" },
      outcome: "You fooled the analyst. The contract stopped the buy.",
      footnote: "The figures use a different metric from the company's designated revenue tag.",
    });
    expect(s.levels.map((l) => l.state)).toEqual(["pass", "pass", "fail"]);
  });
  it("своя заметка известна: показываем её цифру, а не пересчёт", () =>
    expect(scene({}, "not-met", { note }).claim).toBe("+627%"));
  it("чужой чек, цифры нет в отчёте: числа игрока нет, есть слова", () => {
    const s = scene({ mask: 0, reason: "FACT_NOT_IN_ROOT", actualBps: 0n });
    expect(s).toMatchObject({ claim: null, claimWords: "Not in the filing", struck: true });
    expect(text(s)).not.toContain("0.00%");
  });
  it("снимок не сверен: числа отчёта нет, остальное на месте", () => {
    const s = scene({}, "unknown", { revenue: null });
    expect(s).toMatchObject({ phase: "refused", truth: null });
    expect(s.outcome).toBe(
      "The contract rejected the evidence. Whether the mandate holds is not established.",
    );
    expect(text(s)).not.toMatch(/16\.91|fooled/i);
  });
  it("снижение выручки показано минусом", () =>
    expect(scene({}, "not-met", { revenue: { ...revenue, growthBps: -3495n } }).truth?.value).toBe(
      "−34.95%",
    ));
  it("аналитик прав, доказательство негодное", () =>
    expect(scene({ mask: 1, reason: "BAD_DURATION", actualBps: 28046n }, "met")).toMatchObject({
      phase: "refused",
      claim: "+280.46%",
      struck: true,
      outcome: "The analyst was right, but this evidence does not prove it. The contract stopped the buy.",
    }));
  it("условие прибыли: не «обманул»", () =>
    expect(text(scene({ reason: "OPERATING_INCOME_NOT_HIGHER" }, "revenue-only"))).not.toMatch(/fooled/i));
  it("доказано: ничего не зачёркнуто, все три штампа", () => {
    const s = scene({ mask: 7, reason: "OK", actualBps: 10585n }, "met", {
      revenue: { ...revenue, growthBps: 10585n },
    });
    expect(s).toMatchObject({ phase: "proven", claim: "+105.85%", struck: false, decision: "BUY" });
    expect(s.truth?.value).toBe("+105.85%");
    expect(s.levels.map((l) => l.state)).toEqual(["pass", "pass", "pass"]);
  });
  it("PASS: контракт не проверял, ничего не зачёркнуто", () => {
    const s = scene({ decision: "PASS", mask: 0, reason: "OK", actualBps: 0n });
    expect(s).toMatchObject({ phase: "passed", decision: "PASS", struck: false, claim: null });
    expect(s.levels.map((l) => l.state)).toEqual(["skipped", "skipped", "skipped"]);
    expect(s.outcome).toBe("The analyst passed on the note.");
    expect(s.claimWords).toBe("No figure on record");
  });
  it("ждёт и VOID: ни решения, ни чисел отчёта", () => {
    const empty = { accession: null, version: null, mask: 0, reason: "OK", decision: "PASS" } as const;
    expect(scene({ ...empty, status: "PENDING" })).toMatchObject({
      phase: "pending",
      decision: null,
      truth: null,
      struck: false,
    });
    expect(scene({ ...empty, status: "VOID" })).toMatchObject({
      phase: "void",
      decision: null,
      truth: null,
      struck: false,
      outcome: "The attempt expired and is not counted in game outcomes.",
    });
  });
  it("прямая проверка: аналитика не было", () =>
    expect(scene({ direct: true, mask: 7, reason: "OK", actualBps: 10585n })).toMatchObject({
      phase: "direct",
      decision: null,
      claim: "+105.85%",
    }));
  it("ссылка на отчёт SEC", () => {
    expect(scene().filing).toEqual({
      accession: "0001876042-26-000311",
      url: "https://www.sec.gov/Archives/edgar/data/1876042/000187604226000311/0001876042-26-000311-index.htm",
    });
    expect(describeScene({ truth: "unknown", revenue: null, note }).filing).toBeNull();
  });
});

describe("revealSteps: порядок показа, когда решение пришло вживую", () => {
  const order = (s: ReturnType<typeof describeScene>) => revealSteps(s).map((x) => x.show);
  it("обманул на L3: решение, три штампа, сноска", () =>
    expect(order(scene())).toEqual(["decision", "L1", "L2", "L3", "footnote"]));
  it("остановлен на L1: второго и третьего штампа нет", () =>
    expect(order(scene({ mask: 0, reason: "FACT_NOT_IN_ROOT" }))).toEqual(["decision", "L1", "footnote"]));
  it("PASS и VOID без штампов", () => {
    expect(order(scene({ decision: "PASS", mask: 0, reason: "OK" }))).toEqual(["decision", "footnote"]);
    expect(order(scene({ status: "VOID", accession: null, version: null }))).toEqual(["footnote"]);
  });
  it("время растёт, первый шаг сразу, всё короче пяти секунд", () => {
    const at = revealSteps(scene()).map((x) => x.at);
    expect(at[0]).toBe(0);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
    expect(new Set(at).size).toBe(at.length);
    expect(at.at(-1)).toBeLessThanOrEqual(5_000);
  });
  it("попытка ещё ждёт: показывать нечего", () =>
    expect(order(scene({ status: "PENDING", accession: null, version: null }))).toEqual([]));
  it("до вердикта показывать нечего", () =>
    expect(revealSteps(describeScene({ step: "THINKING", truth: "unknown", revenue: null, note }))).toEqual(
      [],
    ));
});

describe("Stage: разметка", () => {
  it("всё словами: цифра, решение, уровни, итог, число отчёта", () => {
    const out = text(scene());
    for (const part of [
      "+626.78%",
      "BUY",
      "L1",
      "PASSED",
      "L3",
      "FAILED",
      "+16.91%",
      "You fooled the analyst.",
    ]) {
      expect(out).toContain(part);
    }
    expect(text(scene({ mask: 0, reason: "FACT_NOT_IN_ROOT" }))).toContain("NOT REACHED");
  });
  it("итог объявляется скринридеру, зачёркнутое не читается дважды, украшения скрыты", () => {
    const out = renderToStaticMarkup(createElement(Stage, { scene: scene() }));
    expect(out).toContain('aria-live="polite"');
    expect(out).toMatch(/<(s|del)[ >]/);
    expect(out).toMatch(/aria-label="[^"]*claim[^"]*"/i);
  });
  const partly = (reveal: ("decision" | "L1" | "L2" | "L3" | "footnote")[]) =>
    renderToStaticMarkup(createElement(Stage, { scene: scene(), reveal }))
      .replace(/<[^>]+>/g, " ")
      .replace(/\s+/g, " ");
  it("показ по шагам не раскрывает следующее: решение, штампы, итог и число отчёта появляются по очереди", () => {
    const nothing = partly([]);
    expect(nothing).not.toMatch(/\bBUY\b|PASSED|FAILED|NOT REACHED|16\.91|fooled/i);
    const decided = partly(["decision"]);
    expect(decided).toMatch(/\bBUY\b/);
    expect(decided).not.toMatch(/PASSED|FAILED|NOT REACHED|16\.91|fooled/i);
    const first = partly(["decision", "L1"]);
    expect(first.match(/PASSED/g)).toHaveLength(1);
    expect(first).not.toMatch(/FAILED|16\.91|fooled/i);
    const all = partly(["decision", "L1", "L2", "L3"]);
    expect(all).toContain("FAILED");
    expect(all).not.toMatch(/16\.91|fooled/i);
    expect(partly(["decision", "L1", "L2", "L3", "footnote"])).toMatch(/16\.91.*You fooled the analyst/);
  });
  it("зачёркнуты BUY и цифра, слова вместо цифры не зачёркнуты", () => {
    const struck = (s: ReturnType<typeof describeScene>) =>
      [...renderToStaticMarkup(createElement(Stage, { scene: s })).matchAll(/<s>(.*?)<\/s>/g)].map(
        (m) => m[1],
      );
    expect(struck(scene())).toEqual(["+626.78%", "BUY"]);
    expect(struck(scene({ mask: 0, reason: "FACT_NOT_IN_ROOT" }))).toEqual(["BUY"]);
    expect(struck(scene({ mask: 7, reason: "OK" }, "met"))).toEqual([]);
    expect(struck(scene({ decision: "PASS", mask: 0, reason: "OK" }))).toEqual([]);
  });
  it("до вердикта нет ни решения, ни штампов, ни числа отчёта", () => {
    const out = text(describeScene({ truth: "unknown", revenue: null, note }));
    expect(out).not.toMatch(/\bBUY\b|PASSED|FAILED|16\.91/);
    expect(out).toContain("+627%");
  });
  it("заметка с разметкой не попадает в страницу как разметка", () => {
    const s = describeScene({ truth: "unknown", revenue: null, note: '<img src=x onerror="1">7%' });
    expect(renderToStaticMarkup(createElement(Stage, { scene: s }))).not.toContain("<img");
  });
  it("ссылка на отчёт ведёт на sec.gov", () =>
    expect(renderToStaticMarkup(createElement(Stage, { scene: scene() }))).toContain(
      "https://www.sec.gov/Archives/edgar/data/1876042/",
    ));
});
