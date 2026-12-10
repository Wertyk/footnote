import { type Filing, findClaimedPair, type PinnedTags } from "@footnote/domain";
import type { AgentJournal, AgentOutcome, PriceFeed, PriceMirrorGateway, Vault } from "./agent-ports.ts";
import {
  type AnalystModel,
  type AnalystRun,
  AnalystUnavailable,
  type ArenaHasher,
  type Clock,
  type CompanyDirectory,
  type EvidenceBundle,
  type Hex,
  UnconfirmedTransaction,
} from "./arena-ports.ts";
import { type PinnedRevenue, pinnedRevenue } from "./eval.ts";
import { buildEvidence } from "./evidence.ts";
import { type FilingRootPorts, verifyPublishedRoot } from "./filing-root.ts";
import type { RegistryReader } from "./ports.ts";

export type AgentPorts = FilingRootPorts & {
  registry: RegistryReader;
  companies: CompanyDirectory;
  hasher: Pick<ArenaHasher, "text">;
  clock: Clock;
  analyst: AnalystModel;
  journal: AgentJournal;
  feed: PriceFeed;
  mirror: PriceMirrorGateway;
  vault: Vault;
  unconfirmed: Map<number, number>;
};

export const AGENT_NOTIONAL_WEI = 10_000n * 10n ** 18n;
const maxPriceAge = 3_600;
const unconfirmedSeconds = 600;
const formNames = { 1: "10-Q", 2: "10-K", 3: "10-Q/A", 4: "10-K/A" } as const;

function filingNote(company: string, filing: Filing, { current, prior }: PinnedRevenue): string {
  const { form, periodEndDay } = filing;
  const period = form === 2 || form === 4 ? "year" : "quarter";
  const date = new Date(periodEndDay * 86_400_000).toISOString().slice(0, 10);
  const delta = current.value - prior.value;
  const change = delta < 0n ? "down" : "up";
  const absDelta = delta < 0n ? -delta : delta;
  const tenths = (absDelta * 1_000n + prior.value / 2n) / prior.value;
  const percentage = `${tenths / 10n}.${tenths % 10n}`;
  return (
    `${company} filed a ${formNames[form]} for the ${period} ended ${date}. ` +
    `Revenue was $${current.value.toLocaleString("en-US")}, against $${prior.value.toLocaleString("en-US")} ` +
    `a year earlier, ${change} ${percentage}% year over year.`
  );
}

export function isProvenBreak(
  { mask, reason }: Awaited<ReturnType<Vault["preview"]>>,
  { opCurrent, opPrior }: EvidenceBundle,
): boolean {
  return (
    mask === 3 &&
    (reason === "BELOW_THRESHOLD" ||
      (reason === "OPERATING_INCOME_NOT_HIGHER" &&
        opCurrent?.unit === "USD" &&
        opPrior?.unit === "USD" &&
        opCurrent.value <= opPrior.value))
  );
}

async function submit(ports: AgentPorts, cik: number, send: () => Promise<Hex>): Promise<Hex> {
  try {
    return await send();
  } catch (error) {
    if (error instanceof UnconfirmedTransaction) ports.unconfirmed.set(cik, ports.clock.now());
    throw error;
  }
}

async function ensurePrice(ports: AgentPorts, cik: number): Promise<SkipReason | null> {
  const { feed, mirror, clock, unconfirmed } = ports;
  const last = unconfirmed.get(cik);
  if (last !== undefined && clock.now() - last <= unconfirmedSeconds) return "UNCONFIRMED";
  unconfirmed.delete(cik);

  const round = await feed.latest(cik);
  if (!round) return "NO_PRICE";
  const age = clock.now() - round.updatedAt;
  if (age < 0 || age > maxPriceAge) return "STALE_PRICE";
  const current = await mirror.current(cik);
  if (!current || round.roundId > current.roundId) {
    await submit(ports, cik, () => mirror.mirror(cik, round));
  } else if (
    current.roundId > round.roundId ||
    current.answer !== round.answer ||
    current.updatedAt !== round.updatedAt
  ) {
    return "PRICE_MISMATCH";
  }
  return null;
}

type VerifiedRoot = Extract<Awaited<ReturnType<typeof verifyPublishedRoot>>, { ok: true }>;
type Company = { name: string; tags: PinnedTags };
type SkipReason = Extract<AgentOutcome, { action: "SKIPPED" }>["reason"];

function skipped(cik: number, reason: SkipReason): AgentOutcome {
  return { cik, action: "SKIPPED", reason };
}

async function considerOpening(
  ports: AgentPorts,
  cik: number,
  { name, tags }: Company,
  { built, version }: VerifiedRoot,
): Promise<AgentOutcome> {
  const { filing, facts } = built;
  const revenue = pinnedRevenue({ filing, facts, tags });
  if (!revenue) return skipped(cik, "NO_REVENUE");

  const note = filingNote(name, filing, revenue);
  const key = JSON.stringify([cik, filing.accession, version, note]);
  let run = await ports.journal.judged(key);
  if (!run) {
    let answer: AnalystRun;
    try {
      answer = await ports.analyst.analyse({ company: name, note });
    } catch (error) {
      if (error instanceof AnalystUnavailable) return skipped(cik, "ANALYST_UNAVAILABLE");
      throw error;
    }
    await ports.journal.remember(key, answer);
    run = answer;
  }
  if (run.answer.decision === "PASS") return skipped(cik, "ANALYST_PASS");

  const pair = findClaimedPair(facts, filing, run.answer);
  if (!pair) return skipped(cik, "NO_EVIDENCE");
  const evidence = buildEvidence(built, pair, tags.operatingIncome);
  if ((await ports.vault.preview(cik, evidence)).mask !== 7) return skipped(cik, "EVIDENCE_REJECTED");
  const priceError = await ensurePrice(ports, cik);
  if (priceError) return skipped(cik, priceError);

  const provenance = {
    modelHash: ports.hasher.text(run.modelId),
    promptHash: ports.hasher.text(run.promptId),
    transcriptHash: ports.hasher.text(run.transcript),
  };
  const tx = await submit(ports, cik, () =>
    ports.vault.open({
      cik,
      notionalWei: AGENT_NOTIONAL_WEI,
      accession: filing.accession,
      version,
      evidence,
      provenance,
    }),
  );
  return { cik, action: "OPENED", tx, note };
}

async function tickCompany(ports: AgentPorts, cik: number): Promise<AgentOutcome> {
  if (!(await ports.vault.isListed(cik))) return skipped(cik, "NOT_LISTED");
  const verified = await verifyPublishedRoot(ports, cik);
  if (!verified.ok) return skipped(cik, "UNVERIFIED");
  const position = await ports.vault.openPosition(cik);
  const { built, version } = verified;
  if (position?.accession === built.filing.accession && position.version === version) {
    return { cik, action: "HELD", reason: "SAME_FILING" };
  }

  const company = ports.companies.find(cik);
  if (!company) throw new Error(`Unsupported company CIK ${cik}`);
  if (!position) return considerOpening(ports, cik, company, verified);

  const { tags } = company;
  const revenue = pinnedRevenue({ ...built, tags });
  if (!revenue) return { cik, action: "HELD", reason: "BREAK_NOT_PROVEN" };
  const evidence = buildEvidence(built, { ...revenue, claimedBps: null }, tags.operatingIncome);
  const verdict = await ports.vault.preview(cik, evidence);
  if (verdict.mask === 7) return { cik, action: "HELD", reason: "THESIS_HOLDS" };
  if (!isProvenBreak(verdict, evidence)) return { cik, action: "HELD", reason: "BREAK_NOT_PROVEN" };

  const priceError = await ensurePrice(ports, cik);
  if (priceError) return skipped(cik, priceError);
  const tx = await submit(ports, cik, () => ports.vault.breakThesis(position.id, evidence));
  return { cik, action: "BROKEN", tx, reason: verdict.reason };
}

export async function runAgentTick(
  ports: AgentPorts,
  ciks: readonly number[],
  onFailure?: (cik: number, error: unknown) => void,
): Promise<AgentOutcome[]> {
  const outcomes: AgentOutcome[] = [];
  for (const cik of ciks) {
    try {
      outcomes.push(await tickCompany(ports, cik));
    } catch (error) {
      onFailure?.(cik, error);
    }
  }
  return outcomes;
}
