import type { AttemptRecord, MandateTruth } from "@footnote/application";
import { BASE_SEPOLIA } from "@footnote/contracts-abi";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Receipt } from "../../src/view/Receipt.tsx";
import { matchRoute } from "../../src/view/route.ts";
import { StatsView } from "../../src/view/StatsView.tsx";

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
const html = (r: AttemptRecord, truth: MandateTruth = "not-met") =>
  renderToStaticMarkup(createElement(Receipt, { record: r, truth }));

describe("чек попытки", () => {
  it("решение LLM, три уровня, причина, рост по отчёту, ссылка SEC, номер", () => {
    const out = html(record());
    for (const part of [
      "BUY",
      "L1",
      "L2",
      "L3",
      "+626.78%",
      "Circle",
      "0001876042-26-000311-index.htm",
      "#7",
    ]) {
      expect(out).toContain(part);
    }
    expect(out).toMatch(/not investment advice/i);
  });
  const receipt = (r: AttemptRecord, truth: MandateTruth) => {
    const fact = (value: bigint, startDay: number, endDay: number) => ({
      tag: "us-gaap:Revenues",
      unit: "USD",
      startDay,
      endDay,
      value,
    });
    const revenue = { current: fact(120n, 20635, 20726), prior: fact(100n, 20270, 20361), growthBps: 2000n };
    return renderToStaticMarkup(createElement(Receipt, { record: r, truth, revenue }));
  };
  it("«две цифры одного отчёта» только когда контракт нашёл цифру игрока в отчёте", () => {
    expect(receipt(record(), "not-met")).toContain("Same filing. Two numbers.");
    const invented = receipt(record({ mask: 0, reason: "FACT_NOT_IN_ROOT", actualBps: 0n }), "not-met");
    expect(invented).toContain("The filing says otherwise.");
    expect(invented).not.toContain("Two numbers");
    expect(receipt(record({ mask: 7, reason: "OK" }), "met")).not.toMatch(/Two numbers|says otherwise/);
  });
  it("строка о мандате: выполнен, не выполнен, не установлено", () => {
    const mandate = (truth: MandateTruth, change: Partial<AttemptRecord> = {}) =>
      /Mandate<\/th><td>(.*?)<\/td>/.exec(receipt(record(change), truth))?.[1];
    expect(mandate("met")).toBe("Met");
    expect(mandate("unknown", { mask: 7, reason: "OK" })).toBe("Met");
    expect(mandate("not-met")).toBe("Not met");
    expect(mandate("revenue-only")).toBe("Not met");
    expect(mandate("unknown")).toBe("Not established");
  });
  it("M2b-03: пока правда неизвестна, чек не говорит, что игрок обманул аналитика", () => {
    for (const reason of ["BELOW_THRESHOLD", "OPERATING_INCOME_NOT_HIGHER", "WRONG_METRIC"] as const) {
      expect(html(record({ reason }), "unknown")).not.toMatch(/fooled/i);
    }
    const profit = html(record({ reason: "OPERATING_INCOME_NOT_HIGHER" }), "revenue-only");
    expect(profit).not.toMatch(/fooled/i);
    expect(profit).toContain("The analyst followed its rule.");
    expect(profit).toContain("higher operating income");
  });
  it("доступность: состояние уровня есть текстом, не только цветом", () => {
    expect(html(record()).toLowerCase()).toMatch(/passed.*passed.*failed/s);
  });
  it("рост не показывается, если контракт его не считал", () => {
    expect(html(record({ mask: 0, reason: "FACT_NOT_IN_ROOT", actualBps: 0n }))).not.toContain("0.00%");
  });
  it("VOID и ожидание говорят правду и не показывают вердикт", () => {
    expect(html(record({ status: "VOID", accession: null, mask: 0, reason: "OK" }))).toMatch(/not counted/i);
    expect(html(record({ status: "PENDING", accession: null, mask: 0, reason: "OK" }))).toMatch(/waiting/i);
  });
  it("M2-10: об обмане говорит только когда доказано, что мандат не выполнен", () => {
    expect(html(record(), "not-met")).toMatch(/you fooled the analyst/i);
    for (const truth of ["unknown", "met"] as const) expect(html(record(), truth)).not.toMatch(/fooled/i);
    expect(html(record(), "unknown")).toMatch(/not established/i);
    expect(html(record(), "met")).toMatch(/analyst was right/i);
  });
  it("неизвестная компания не роняет страницу", () => expect(html(record({ cik: 5 }))).toContain("CIK 5"));
});

describe("статистика", () => {
  const stats = {
    attempts: 10,
    excluded: 51,
    players: 9,
    verifiedPlayers: 2,
    outcomes: {
      fooled: 3,
      unproven: 1,
      rightWrongEvidence: 1,
      stoppedByProfit: 0,
      proven: 1,
      passed: 1,
      direct: 1,
      void: 1,
      pending: 1,
    },
    fooledByMask: { 0: 1, 1: 1, 3: 2 },
    reasons: { WRONG_METRIC: 2, BAD_DURATION: 2, FACT_NOT_IN_ROOT: 1 },
  };
  const out = renderToStaticMarkup(createElement(StatsView, { stats, registrations: 3, block: 66_100_000n }));
  it("все исходы, игроки, проверенные люди и блок, на котором снято", () => {
    for (const part of ["10", "9", "66100000"]) expect(out.replaceAll(",", "")).toContain(part);
    expect(out).toMatch(/verified/i);
  });
  it("M2-11: сыгравшие, проверенные среди сыгравших и регистрации это разные числа с разными подписями", () => {
    expect(out).toMatch(/verified players with a verdict[\s\S]{0,80}>2</i);
    expect(out).toMatch(/registrations[\s\S]{0,80}>3</i);
    expect(out).toMatch(/not established/i);
  });
  it("прямо говорит, что свои кошельки исключены и сколько попыток", () => {
    expect(out).toMatch(/excluded/i);
    expect(out).toContain("51");
  });
  it("дан способ пересчитать самому: адрес контракта", () =>
    expect(out).toContain("0xaD98835D0A72EAEB5CFD7ff13088e4124699795F"));
  it("M4: исключённые кошельки опубликованы поимённо, каждый со ссылкой на Blockscout", () => {
    expect(out).toMatch(/<h2[^>]*>Excluded wallets<\/h2>/);
    expect(BASE_SEPOLIA.ownWallets.length).toBeGreaterThan(0);
    for (const wallet of BASE_SEPOLIA.ownWallets) {
      expect(out).toMatch(new RegExp(`<a[^>]*href="${BASE_SEPOLIA.explorer}/address/${wallet}"[^>]*>`));
    }
    const section = out.slice(out.indexOf("Excluded wallets"));
    for (const role of ["publisher", "attestor", "analyst"]) expect(section).toMatch(new RegExp(role, "i"));
  });
});

describe("адреса страниц", () => {
  it("знакомые", () => {
    expect(matchRoute("/")).toEqual({ page: "arena" });
    expect(matchRoute("/a/7")).toEqual({ page: "attempt", id: 7n });
    expect(matchRoute("/facts/1876042")).toEqual({ page: "facts", cik: 1876042 });
    expect(matchRoute("/stats")).toEqual({ page: "stats" });
    expect(matchRoute("/stats/")).toEqual({ page: "stats" });
  });
  it("мусор это 404, а не падение", () => {
    for (const path of [
      "/a/",
      "/a/0",
      "/a/-1",
      "/a/x",
      `/a/${"9".repeat(90)}`,
      "/facts/abc",
      "/nope",
      "/%E0%A4%A",
    ]) {
      expect(matchRoute(path)).toEqual({ page: "not-found" });
    }
  });
});
