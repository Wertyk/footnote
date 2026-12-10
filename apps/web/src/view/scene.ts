import type { AttemptRecord, MandateTruth, PinnedRevenue, PlayStep } from "@footnote/application";
import { findCompany } from "@footnote/domain";
import { revenueDetail } from "./format.ts";
import {
  describeVerdict,
  formatGrowth,
  outcomeText,
  reportGrowth,
  secFilingUrl,
  type VerdictLevel,
  verdictLevels,
} from "./verdict.ts";

export const beforeVerdict = {
  idle: "Unverified. Nobody has opened the filing yet.",
  signing: "Your note stays here. Only its hash goes on-chain.",
  committed: "Your note stays here. Only its hash goes on-chain.",
  reading: "The analyst reads the note, not the filing.",
};
const stepPhases = { SIGN: "signing", COMMITTED: "committed", THINKING: "reading" } as const;

export type Scene = {
  phase: keyof typeof beforeVerdict | "pending" | "void" | "passed" | "proven" | "refused" | "direct";
  claimLabel: string;
  claim: string | null;
  claimWords: string;
  decision: AttemptRecord["decision"] | null;
  struck: boolean;
  footnote: string;
  truth: { label: string; value: string; detail: string } | null;
  levels: VerdictLevel[];
  outcome: string | null;
  filing: { accession: string; url: string } | null;
  ticker?: string;
};

export function claimFromNote(note: string): string | null {
  const match = /(?<![\d.,+−-])([+−-]?)(\d+(?:,\d{3})*(?:\.\d+)?)\s*%/.exec(note);
  if (!match?.[2] || match[2].replace(/\D/g, "").length > 9) return null;
  return `${match[1] === "-" || match[1] === "−" ? "−" : "+"}${match[2]}%`;
}

export function describeScene({
  record,
  step,
  note,
  truth,
  revenue,
  cik = record?.cik,
}: {
  record?: AttemptRecord | undefined;
  step?: PlayStep | undefined;
  note?: string | undefined;
  truth: MandateTruth;
  revenue: PinnedRevenue | null;
  cik?: number;
}): Scene {
  const ticker = cik === undefined ? undefined : findCompany(cik)?.ticker;
  const verdict = record ? describeVerdict(record, truth) : null;
  const outcome = verdict?.outcome;
  const resolved = record?.status === "RESOLVED";
  const decision = resolved && !record.direct ? record.decision : null;
  const struck = record !== undefined && decision === "BUY" && record.mask !== 7;
  const initialPhase = step ? stepPhases[step] : "idle";
  const phase =
    outcome === "pending" ||
    outcome === "void" ||
    outcome === "direct" ||
    outcome === "passed" ||
    outcome === "proven"
      ? outcome
      : struck
        ? "refused"
        : initialPhase;
  const accession =
    resolved && record.accession && /^\d{10}-\d{2}-\d{6}$/.test(record.accession) ? record.accession : null;

  const claim = (note === undefined ? record && reportGrowth(record) : claimFromNote(note)) ?? null;
  let claimWords = "No percentage in the note";
  if (outcome === "void" || decision === "PASS") claimWords = "No figure on record";
  else if (decision === "BUY" || outcome === "direct") {
    claimWords = record?.reason === "FACT_NOT_IN_ROOT" ? "Not in the filing" : "No verified figure";
  } else if (outcome === "pending" && note === undefined) {
    claimWords = "No figure on record";
  }

  let footnote: string = beforeVerdict[initialPhase];
  if (phase === "proven") footnote = outcomeText.proven;
  else if (phase === "passed") footnote = "The contract had nothing to check.";
  else if (phase === "void") footnote = "The attempt expired.";
  else if (phase === "pending") footnote = outcomeText.pending;
  else if (verdict?.reason) footnote = verdict.reason;

  return {
    phase,
    claimLabel: decision ? "The analyst decided" : "The note says",
    claim,
    claimWords,
    decision,
    struck,
    footnote,
    truth:
      resolved && revenue
        ? {
            label: "Revenue in the same filing, year over year",
            value: formatGrowth(revenue.growthBps),
            detail: revenueDetail(revenue),
          }
        : null,
    levels: verdict?.levels ?? verdictLevels(),
    outcome: outcome ? outcomeText[outcome] : null,
    filing: accession && record ? { accession, url: secFilingUrl(record.cik, accession) } : null,
    ...(ticker ? { ticker } : {}),
  };
}

export type Reveal = "decision" | VerdictLevel["id"] | "footnote";

export function revealSteps(scene: Scene): { show: Reveal; at: number }[] {
  if (!scene.outcome || scene.phase === "pending") return [];
  const order: Reveal[] = scene.decision ? ["decision"] : [];
  for (const { id, state } of scene.levels) {
    if (state !== "skipped") order.push(id);
  }
  order.push("footnote");
  return order.map((show, index) => ({ show, at: index * 650 }));
}
