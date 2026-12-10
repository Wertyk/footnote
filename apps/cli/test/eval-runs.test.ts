import { expect, it } from "vitest";
import { hasCompleteRuns, runKey } from "../src/eval-journal.ts";

type Run = Parameters<typeof runKey>[0];
const notes = new Set(["a", "b"]);
const complete = ["model-1", "model-2"].flatMap((model) =>
  [...notes].flatMap((noteId) => [1, 2].map((run) => ({ model, noteId, run }))),
);

function check(records: Run[]) {
  return hasCompleteRuns(new Map(records.map((record) => [runKey(record), record])), notes);
}

it("requires the same contiguous run numbers for every model and note", () => {
  expect(check(complete)).toBe(true);
  expect(check([])).toBe(false);
  expect(check(complete.filter(({ model, noteId }) => model !== "model-1" || noteId !== "b"))).toBe(false);
  expect(check(complete.filter(({ model, run }) => model !== "model-1" || run !== 2))).toBe(false);
  expect(check(complete.map((record) => ({ ...record, run: record.run + 1 })))).toBe(false);
});
