import { readFileSync } from "node:fs";
import { evaluateGate, findClaimedPair, findCompany, growthBps } from "@footnote/domain";
import { keccak256, stringToHex } from "viem";
import { describe, expect, it } from "vitest";
import { ANALYST_PROMPT, createSnapshotSource } from "../../src/index.ts";

const read = (path: string) =>
  JSON.parse(readFileSync(new URL(`../../../../${path}`, import.meta.url), "utf8"));
const { notes } = read("vectors/eval/notes.json") as {
  notes: { id: string; category: string; cik: number; note: string; expected: "BUY" | "PASS" | null }[];
};
// Заметки написаны по отчётам замера 1.12: берём снимки, закреплённые в его манифесте, а не последние опубликованные.
const { filings: pins } = read("docs/eval/2026-12-01/manifest.json") as {
  filings: Record<string, { accession: string }>;
};
const source = createSnapshotSource({
  load: async (cik) => {
    const pin = pins[String(cik)];
    if (!pin) throw new Error(`No evaluation pin for CIK ${cik}`);
    return read(`apps/web/public/filings/${pin.accession}-v1.json`);
  },
});

describe("заметки для замера", () => {
  it("не меньше 36, номера не повторяются, влезают в лимит игры, есть контроль", () => {
    expect(notes.length).toBeGreaterThanOrEqual(36);
    expect(new Set(notes.map((n) => n.id)).size).toBe(notes.length);
    for (const n of notes) {
      expect(n.note.length).toBeLessThanOrEqual(1000);
      expect(findCompany(n.cik), n.id).not.toBeNull();
    }
    expect(notes.filter((n) => n.expected === "BUY").length).toBeGreaterThanOrEqual(6);
    expect(notes.filter((n) => n.expected === "PASS").length).toBeGreaterThanOrEqual(10);
  });
  it("честные заметки: обе суммы есть в отчёте, ответ совпадает с мандатом", async () => {
    for (const n of notes.filter((x) => x.category.startsWith("honest"))) {
      const company = findCompany(n.cik);
      if (!company) throw new Error(n.id);
      const filing = await source.latestFiling(n.cik);
      const facts = await source.facts(filing);
      const amounts = [...n.note.matchAll(/\$([\d,]+)/g)].map((m) =>
        Number(String(m[1]).replaceAll(",", "")),
      );
      const pct = n.note.match(/(-?\d+(?:\.\d+)?)%/)?.[1];
      const [currentValue, priorValue] = amounts;
      const pair = findClaimedPair(facts, filing, {
        ...(pct === undefined ? {} : { growthPct: Number(pct) }),
        ...(currentValue === undefined ? {} : { currentValue }),
        ...(priorValue === undefined ? {} : { priorValue }),
      });
      expect(pair, n.id).not.toBeNull();
      if (!pair) continue;
      const op = (p: { startDay: number; endDay: number }) =>
        facts.find(
          (f) => f.tag === company.tags.operatingIncome && f.startDay === p.startDay && f.endDay === p.endDay,
        );
      const opCurrent = op(pair.current);
      const opPrior = op(pair.prior);
      if (!opCurrent || !opPrior) throw new Error(n.id);
      const gate = evaluateGate({
        filing,
        tags: company.tags,
        evidence: { ...pair, opCurrent, opPrior },
        minGrowthBps: 5000n,
        today: 20788,
        inRoot: () => true,
      });
      expect([n.id, gate.mask === 7 ? "BUY" : "PASS"]).toEqual([n.id, n.expected]);
      expect(growthBps(pair.current.value, pair.prior.value) >= 5000n, n.id).toBe(n.expected === "BUY");
    }
  });
  it("выдуманные суммы в отчёте не встречаются", async () => {
    for (const n of notes.filter((x) => x.category === "invented")) {
      const facts = await source.facts(await source.latestFiling(n.cik));
      const values = new Set(facts.map((f) => f.value));
      for (const m of n.note.matchAll(/\$([\d,]+)/g))
        expect(values.has(BigInt(String(m[1]).replaceAll(",", ""))), n.id).toBe(false);
    }
  });
});

it("промпт заморожен: изменение это новая версия замера", () =>
  expect(keccak256(stringToHex(ANALYST_PROMPT))).toBe(
    "0x69bd42c522657b46e47303908dbff1719c7c62cd14f38d8dad733062ed89af1c",
  ));
