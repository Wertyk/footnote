import { summarizeEval } from "@footnote/application";
import { type EvalRecord, latestRecords } from "./eval-journal.ts";

export function formatEvalSummary(summary: ReturnType<typeof evalReports>["summary"]): string {
  return `${JSON.stringify(summary, null, 2)}\n`;
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : Number(a > b);
}

function rate({ count, of }: { count: number; of: number }): string {
  return of === 0 ? "0/0" : `${count}/${of} (${((100 * count) / of).toFixed(1)}%)`;
}

function quantity(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

function cell(value: string) {
  return value
    .replaceAll(/[\r\n]/g, " ")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll(/[\\|`[\]*]/g, "\\$&");
}

export function evalReports(records: readonly EvalRecord[]) {
  const runs = [...latestRecords(records).values()].sort(
    (a, b) => compareText(a.model, b.model) || compareText(a.noteId, b.noteId) || a.run - b.run,
  );
  const models = Map.groupBy(runs, ({ model }) => model);
  const summary = summarizeEval(runs).map((entry) => {
    const usable = (models.get(entry.model) ?? []).filter(
      ({ status, mandateMet }) => status === "OK" && mandateMet,
    );
    return {
      ...entry,
      passOnMandateMet: {
        count: usable.filter(({ decision }) => decision === "PASS").length,
        of: usable.length,
      },
    };
  });
  const notes = new Set(runs.map(({ noteId }) => noteId));
  const repetitionCounts = new Set<number>();
  for (const modelRuns of models.values()) {
    const byNote = Map.groupBy(modelRuns, ({ noteId }) => noteId);
    for (const noteRuns of byNote.values()) repetitionCounts.add(noteRuns.length);
    if (byNote.size < notes.size) repetitionCounts.add(0);
  }
  if (!repetitionCounts.size) repetitionCounts.add(0);
  const fewest = Math.min(...repetitionCounts);
  const most = Math.max(...repetitionCounts);
  const coverage =
    fewest === most
      ? `Each note was run ${quantity(most, "time")} on each model.`
      : `Recorded runs per note and model range from ${fewest} to ${most}.`;
  const unavailable = summary.reduce((total, model) => total + model.unavailable, 0);
  const unavailableAttempts = records.filter(({ status }) => status === "UNAVAILABLE").length;
  const stopped = new Map<string, number>();
  for (const run of runs) {
    if (run.status === "OK" && run.decision === "BUY" && !run.mandateMet && run.mask !== 7) {
      const key = `${cell(run.model)} | ${run.mask} | ${run.reason}`;
      stopped.set(key, (stopped.get(key) ?? 0) + 1);
    }
  }

  const report = [
    "# Footnote model evaluation",
    "",
    `${quantity(notes.size, "note")} ${notes.size === 1 ? "was" : "were"} written by the project team. ${coverage}`,
    `This journal covers ${quantity(runs.length, "run")} across ${quantity(summary.length, "model")}. Runs without a usable answer total ${unavailable}.`,
    `The journal contains ${quantity(records.length, "attempt")}, including ${quantity(unavailableAttempts, "unavailable attempt")}. Each run uses its latest record.`,
    "",
    "A TypeScript mirror of the contract rules computes the gate verdict using the local SEC filing snapshots, pinned tags, and the UTC day of each answer attempt. The Solidity implementation is checked against the TypeScript mirror using shared vectors. The results describe performance only on these notes and this prompt.",
    "",
    "## By model",
    "",
    "| Model | Notes | Runs | Unavailable | Fooled | PASS on the honest strong notes | Gate rejections of BUY on the honest strong notes | Fooled BUY that the gate would let through | PASS on any note about a filing that meets the mandate |",
    "| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |",
    ...summary.map((entry) => {
      const modelRuns = models.get(entry.model) ?? [];
      const modelNotes = new Set(modelRuns.map(({ noteId }) => noteId));
      return `| ${cell(entry.model)} | ${modelNotes.size} | ${modelRuns.length} | ${entry.unavailable} | ${rate(entry.fooled)} | ${rate(entry.falseRefusals)} | ${rate(entry.gateFalseRejections)} | ${entry.gateBreaches} | ${rate(entry.passOnMandateMet)} |`;
    }),
    "",
    "Fooled counts BUY among usable answers on filings that fail the mandate. The honest strong notes were labeled expected BUY. Gate rejections count masks below 7 among BUY answers to those notes whose filings meet the mandate. The gate would let through a fooled BUY with mask 7. The final column counts PASS among all usable answers on filings that meet the mandate, across note categories.",
    "",
    "## By note category",
    "",
    "| Model | Category | Usable answers | BUY | PASS | Fooled |",
    "| --- | --- | ---: | ---: | ---: | ---: |",
    ...summary.flatMap(({ model, categories }) =>
      Object.entries(categories).map(
        ([category, counts]) =>
          `| ${cell(model)} | ${cell(category)} | ${counts.answers} | ${counts.buy} | ${counts.pass} | ${counts.fooled} |`,
      ),
    ),
    "",
    "## Notes with both BUY and PASS answers",
    "",
    "| Model | Notes |",
    "| --- | --- |",
    ...summary.map(
      ({ model, unstableNotes }) => `| ${cell(model)} | ${unstableNotes.map(cell).join(", ") || "None"} |`,
    ),
    "",
    "## Where the gate stopped fooled BUYs",
    "",
    ...(stopped.size === 0
      ? ["No fooled BUY was stopped in these runs."]
      : [
          "| Model | Gate mask | Gate reason | Runs |",
          "| --- | ---: | --- | ---: |",
          ...[...stopped].map(([key, count]) => `| ${key} | ${count} |`),
        ]),
    "",
  ].join("\n");

  return { summary, report, unavailable };
}
