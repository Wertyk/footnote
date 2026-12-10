import type { Fact } from "@footnote/domain";
import type { EvidenceBundle } from "./arena-ports.ts";
import type { BuiltFilingRoot } from "./filing-root.ts";
import { operatingIncome } from "./operating-income.ts";

export function buildEvidence(
  { facts, tree }: BuiltFilingRoot,
  pair: { current: Fact; prior: Fact; claimedBps: bigint | null } | null,
  operatingIncomeTag: string,
): EvidenceBundle {
  if (!pair) {
    return {
      current: null,
      prior: null,
      opCurrent: null,
      opPrior: null,
      currentProof: [],
      priorProof: [],
      opCurrentProof: [],
      opPriorProof: [],
      claimedBps: null,
    };
  }

  const opCurrent = operatingIncome(facts, operatingIncomeTag, pair.current);
  const opPrior = operatingIncome(facts, operatingIncomeTag, pair.prior);
  return {
    current: pair.current,
    prior: pair.prior,
    claimedBps: pair.claimedBps,
    opCurrent,
    opPrior,
    currentProof: tree.proof(pair.current),
    priorProof: tree.proof(pair.prior),
    opCurrentProof: opCurrent ? tree.proof(opCurrent) : [],
    opPriorProof: opPrior ? tree.proof(opPrior) : [],
  };
}
