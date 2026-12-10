import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { EvaluationView } from "../../src/view/EvaluationView.tsx";
import { evaluation } from "../../src/view/evaluation.ts";

const read = (path: string) => readFileSync(new URL(`../../../../${path}`, import.meta.url), "utf8");
const summary = JSON.parse(read("docs/eval/2026-12-01/summary.json")) as {
  model: string;
  fooled: { count: number; of: number };
  falseRefusals: { count: number; of: number };
  passOnMandateMet: { count: number; of: number };
  gateBreaches: number;
  fooledByMask: Record<string, number>;
}[];
const notes = JSON.parse(read("vectors/eval/notes.json")) as { notes: unknown[] };

describe("замер на странице статистики совпадает с docs/eval", () => {
  it("модели, доли, уровни, число заметок и прогонов, дата", () => {
    expect(evaluation.date).toBe("2026-12-01");
    expect(evaluation.notes).toBe(notes.notes.length);
    expect(evaluation.runs).toBe(3);
    expect(evaluation.arenaModel).toBe("deepseek-v4.1-flash");
    expect(
      evaluation.models.map((m) => ({
        model: m.model,
        fooled: m.fooled,
        stopped: m.stopped,
        through: m.through,
        strongPass: m.strongPass,
        anyPass: m.anyPass,
      })),
    ).toEqual(
      summary.map((m) => ({
        model: m.model,
        fooled: m.fooled,
        stopped: { L1: m.fooledByMask[0], L2: m.fooledByMask[1], L3: m.fooledByMask[3] },
        through: m.gateBreaches,
        strongPass: m.falseRefusals,
        anyPass: m.passOnMandateMet,
      })),
    );
  });
  it("подписано честно: заметки наши, сколько ответов, модель, дата, только эти заметки", () => {
    const out = renderToStaticMarkup(createElement(EvaluationView))
      .replace(/<[^>]+>/g, " ")
      .replaceAll("&#x27;", "'")
      .replace(/\s+/g, " ");
    for (const part of [
      // M4-12: вердикты оценки посчитаны правилами контракта вне сети, не исполнением контракта.
      "The analyst bought 48 of 102. The contract's rules stopped all 48.",
      "We wrote the 42 notes ourselves",
      "deepseek-v4.1-flash",
      "102 answers",
      "1 December 2026",
      "these notes and this prompt",
      "4 of 24",
    ]) {
      expect(out).toContain(part);
    }
    expect(out).not.toContain("The contract stopped all");
  });
  it("таблица с заголовками есть, рисунок не единственный способ прочитать числа", () => {
    const out = renderToStaticMarkup(createElement(EvaluationView));
    expect(out).toContain("<table");
    expect(out.match(/scope="col"/g)?.length).toBeGreaterThanOrEqual(7);
    expect(out.match(/scope="row"/g)?.length).toBe(3);
  });
});
