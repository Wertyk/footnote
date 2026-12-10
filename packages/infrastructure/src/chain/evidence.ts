import type { EvidenceBundle } from "@footnote/application";
import type { Fact } from "@footnote/domain";
import { keccak256, stringToHex, zeroHash } from "viem";

export function hashText(value: string) {
  return keccak256(stringToHex(value));
}

function encodeFact(fact: Fact | null) {
  if (!fact) return { tag: zeroHash, unit: zeroHash, startDay: 0, endDay: 0, value: 0n };
  return { ...fact, tag: hashText(fact.tag), unit: hashText(fact.unit) };
}

export function toContractEvidence(evidence: EvidenceBundle) {
  const { current, prior, opCurrent, opPrior, claimedBps, ...proofs } = evidence;
  return {
    current: encodeFact(current),
    prior: encodeFact(prior),
    opCurrent: encodeFact(opCurrent),
    opPrior: encodeFact(opPrior),
    ...proofs,
    hasClaim: claimedBps !== null,
    claimedBps: claimedBps ?? 0n,
  };
}
