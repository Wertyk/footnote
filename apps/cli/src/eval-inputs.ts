import type { EvalRun } from "@footnote/application";
import { CliError } from "./errors.ts";
import { isDecision, isObject } from "./eval-journal.ts";

export const EVAL_RULES_VERSION = 1;

export type Note = { id: string; category: string; cik: number; note: string; expected: EvalRun["expected"] };

function isNote(value: unknown): value is Note {
  return (
    isObject(value) &&
    typeof value.id === "string" &&
    value.id.trim().length > 0 &&
    typeof value.category === "string" &&
    value.category.trim().length > 0 &&
    typeof value.cik === "number" &&
    Number.isSafeInteger(value.cik) &&
    value.cik > 0 &&
    typeof value.note === "string" &&
    value.note.trim().length > 0 &&
    value.note.length <= 1_000 &&
    (value.expected === null || isDecision(value.expected))
  );
}

export function parseNotes(raw: string): Note[] {
  const value: unknown = JSON.parse(raw);
  if (
    !isObject(value) ||
    !Array.isArray(value.notes) ||
    value.notes.length === 0 ||
    !value.notes.every(isNote)
  ) {
    throw new CliError("Expected notes.json to contain a nonempty notes array with valid entries");
  }
  if (new Set(value.notes.map(({ id }) => id)).size !== value.notes.length) {
    throw new CliError("notes.json contains duplicate note IDs");
  }
  return value.notes;
}
