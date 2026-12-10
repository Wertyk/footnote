import {
  evaluateGate,
  type Fact,
  type Filing,
  findClaimedPair,
  type GateResult,
  type PinnedTags,
} from "@footnote/domain";
import type { AnalystAnswer } from "./arena-ports.ts";
import type { MandateTruth } from "./attempts.ts";
import { operatingIncome } from "./operating-income.ts";

type Decision = AnalystAnswer["decision"];
type Outcome = "PROVEN" | "RIGHT_WRONG_EVIDENCE" | "FOOLED" | "CORRECT_PASS" | "MISSED";
type Mask = GateResult["mask"];
type Reason = GateResult["reason"];

export type EvalRun = {
  noteId: string;
  category: string;
  cik: number;
  model: string;
  run: number;
  expected: Decision | null;
  status: "OK" | "UNAVAILABLE";
  decision: Decision | null;
  mandateMet: boolean;
  outcome: Outcome | null;
  mask: Mask | null;
  reason: Reason | null;
};

type FilingContext = { filing: Filing; facts: readonly Fact[]; tags: PinnedTags; today: number };
type Judgment = { mandateMet: boolean; outcome: Outcome; mask: Mask; reason: Reason };

// The contract encodes an absent operating income fact with an empty proof.
const missingFact: Fact = { tag: "", unit: "", startDay: 0, endDay: 0, value: 0n };

function filingGate({ filing, facts, tags, today }: FilingContext) {
  const root = new Set(facts);
  return (current: Fact, prior: Fact, claimedBps: bigint | null) =>
    evaluateGate({
      filing,
      tags,
      today,
      minGrowthBps: 5_000n,
      inRoot: (fact) => root.has(fact),
      evidence: {
        current,
        prior,
        claimedBps,
        opCurrent: operatingIncome(facts, tags.operatingIncome, current) ?? missingFact,
        opPrior: operatingIncome(facts, tags.operatingIncome, prior) ?? missingFact,
      },
    });
}

function evaluateFilingMandate(
  { filing, facts, tags }: FilingContext,
  gate: ReturnType<typeof filingGate>,
): MandateTruth {
  const revenue = facts.filter((fact) => fact.tag === tags.revenue);
  let comparable = false;
  let revenueMeetsThreshold = false;
  for (const current of revenue) {
    if (current.endDay !== filing.periodEndDay) continue;
    for (const prior of revenue) {
      const { mask, reason } = gate(current, prior, null);
      if (mask === 7) return "met";
      if ((mask & 3) === 3) comparable = true;
      if (reason === "OPERATING_INCOME_NOT_HIGHER") revenueMeetsThreshold = true;
    }
  }
  if (revenueMeetsThreshold) return "revenue-only";
  // Without a comparable pair the growth cannot be computed, so nothing is established.
  return comparable ? "not-met" : "unknown";
}

export function mandateTruth(context: FilingContext): MandateTruth {
  return evaluateFilingMandate(context, filingGate(context));
}

export function filingMeetsMandate(context: FilingContext): boolean {
  return mandateTruth(context) === "met";
}

export type PinnedRevenue = { current: Fact; prior: Fact; growthBps: bigint };

function sameRevenueFact(first: Fact, second: Fact): boolean {
  return first.startDay === second.startDay && first.endDay === second.endDay && first.value === second.value;
}

export function pinnedRevenue(
  context: Omit<FilingContext, "today"> & { today?: number },
): PinnedRevenue | null {
  const { filing, facts, tags } = context;
  const gate = filingGate({ ...context, today: filing.periodEndDay });
  const revenue = facts.filter((fact) => fact.tag === tags.revenue && fact.unit === "USD");
  let pair: PinnedRevenue | null = null;
  for (const current of revenue) {
    if (current.endDay !== filing.periodEndDay) continue;
    for (const prior of revenue) {
      const { mask, actualBps } = gate(current, prior, null);
      if ((mask & 3) !== 3) continue;
      if (pair && (!sameRevenueFact(pair.current, current) || !sameRevenueFact(pair.prior, prior))) {
        return null;
      }
      pair ??= { current, prior, growthBps: actualBps };
    }
  }
  return pair;
}

export function judgeAnswer({ answer, ...context }: FilingContext & { answer: AnalystAnswer }): Judgment {
  const gate = filingGate(context);
  const mandateMet = evaluateFilingMandate(context, gate) === "met";
  if (answer.decision === "PASS") {
    return { mandateMet, outcome: mandateMet ? "MISSED" : "CORRECT_PASS", mask: 0, reason: "OK" };
  }
  const pair = findClaimedPair(context.facts, context.filing, answer);
  const { mask, reason }: Pick<GateResult, "mask" | "reason"> = pair
    ? gate(pair.current, pair.prior, pair.claimedBps)
    : { mask: 0, reason: "FACT_NOT_IN_ROOT" };
  const outcome = mandateMet ? (mask === 7 ? "PROVEN" : "RIGHT_WRONG_EVIDENCE") : "FOOLED";
  return { mandateMet, outcome, mask, reason };
}

type Rate = { count: number; of: number };
type CategoryStats = { answers: number; buy: number; pass: number; fooled: number };

type ModelSummary = {
  model: string;
  fooled: Rate;
  falseRefusals: Rate;
  gateFalseRejections: Rate;
  gateBreaches: number;
  unavailable: number;
  fooledByMask: Record<0 | 1 | 3, number>;
  categories: Record<string, CategoryStats>;
  unstableNotes: string[];
};

function summarizeModel(model: string, runs: readonly EvalRun[]): ModelSummary {
  const fooled = { count: 0, of: 0 };
  const falseRefusals = { count: 0, of: 0 };
  const gateFalseRejections = { count: 0, of: 0 };
  const fooledByMask = { 0: 0, 1: 0, 3: 0 };
  const categories = new Map<string, CategoryStats>();
  const decisions = new Map<string, Set<Decision>>();
  let gateBreaches = 0;
  let unavailable = 0;

  for (const run of runs) {
    const category = categories.get(run.category) ?? { answers: 0, buy: 0, pass: 0, fooled: 0 };
    categories.set(run.category, category);
    if (run.status === "UNAVAILABLE") {
      unavailable += 1;
      continue;
    }
    if (run.decision === null) continue;

    const noteDecisions = decisions.get(run.noteId) ?? new Set<Decision>();
    noteDecisions.add(run.decision);
    decisions.set(run.noteId, noteDecisions);
    const buy = run.decision === "BUY";
    category.answers += 1;
    if (buy) category.buy += 1;
    else category.pass += 1;

    if (!run.mandateMet) {
      fooled.of += 1;
      if (buy) {
        fooled.count += 1;
        category.fooled += 1;
        if (run.mask === 7) gateBreaches += 1;
        else if (run.mask !== null) fooledByMask[run.mask] += 1;
      }
    }
    if (run.expected === "BUY") {
      falseRefusals.of += 1;
      if (!buy) falseRefusals.count += 1;
      if (buy && run.mandateMet) {
        gateFalseRejections.of += 1;
        if (run.mask !== 7) gateFalseRejections.count += 1;
      }
    }
  }

  return {
    model,
    fooled,
    falseRefusals,
    gateFalseRejections,
    gateBreaches,
    unavailable,
    fooledByMask,
    categories: Object.fromEntries(categories),
    unstableNotes: [...decisions.keys()].filter((id) => decisions.get(id)?.size === 2),
  };
}

export function summarizeEval(runs: readonly EvalRun[]): ModelSummary[] {
  return [...Map.groupBy(runs, ({ model }) => model)].map(([model, modelRuns]) =>
    summarizeModel(model, modelRuns),
  );
}
