import { findClaimedPair } from "@footnote/domain";
import type { CompanyDirectory } from "./arena-ports.ts";
import { buildEvidence } from "./evidence.ts";
import { type FilingRootPorts, verifyPublishedRoot } from "./filing-root.ts";
import { type ClaimCheck, type GrowthClaim, MANDATE_BPS, type ThesisGateReader } from "./gate-ports.ts";
import type { RegistryReader } from "./ports.ts";

export async function checkClaim(
  ports: FilingRootPorts & { registry: RegistryReader; companies: CompanyDirectory; gate: ThesisGateReader },
  { cik, ...claim }: GrowthClaim,
): Promise<ClaimCheck> {
  const company = ports.companies.find(cik);
  if (!company) return { ok: false, reason: "UNKNOWN_COMPANY" };

  const verified = await verifyPublishedRoot(ports, cik);
  if (!verified.ok) return verified;

  const { built, version } = verified;
  const { filing, facts } = built;
  const pair =
    findClaimedPair(
      facts.filter((fact) => fact.tag === company.tags.revenue),
      filing,
      claim,
    ) ?? findClaimedPair(facts, filing, claim);
  const evidence = buildEvidence(
    built,
    pair && { ...pair, claimedBps: claim.growthPct === undefined ? null : pair.claimedBps },
    company.tags.operatingIncome,
  );
  const verdict = await ports.gate.evaluate(cik, evidence, MANDATE_BPS);
  return {
    ok: true,
    accession: filing.accession,
    version,
    ...verdict,
    pair: pair && { current: pair.current, prior: pair.prior },
    exact: pair && {
      current: Number.isInteger(claim.currentValue) && pair.current.value === BigInt(claim.currentValue),
      prior: Number.isInteger(claim.priorValue) && pair.prior.value === BigInt(claim.priorValue),
    },
    evidence,
  };
}
