import { findClaimedPair } from "@footnote/domain";
import { isValidNote } from "./arena-note.ts";
import {
  type AnalystModel,
  type AnalystRun,
  AnalystUnavailable,
  type ArenaGateway,
  type ArenaHasher,
  type Clock,
  type CompanyDirectory,
  type Hex,
  type Resolution,
  type ResolutionSigner,
  StaleFiling,
} from "./arena-ports.ts";
import type { DecisionStore, SignedDecision } from "./arena-server-ports.ts";
import { buildEvidence } from "./evidence.ts";
import { buildFilingRootFor, type FilingRootPorts } from "./filing-root.ts";
import type { PublishedFiling, RegistryReader } from "./ports.ts";

export const RESOLVE_WINDOW = 3_600;
const minimumTimeToAnalyse = 60;
const signatureLifetime = 600;
const attemptReadPauses = [200, 400, 800, 1_200, 1_400];

export type ResolveAttemptPorts = FilingRootPorts & {
  arena: ArenaGateway;
  registry: RegistryReader;
  companies: CompanyDirectory;
  clock: Clock;
  pause(ms: number): Promise<void>;
  hasher: ArenaHasher;
  analyst: AnalystModel;
  signer: ResolutionSigner;
  decisions: DecisionStore;
};

export type ResolveAttemptInput = { id: bigint; note: string; salt: Hex };

export type ResolveAttemptResult =
  | { status: "RESOLVED"; tx: Hex }
  | { status: "NOT_PENDING" }
  | { status: "TOO_LATE" }
  | { status: "BAD_NOTE" }
  | { status: "COMMITMENT_MISMATCH" }
  | { status: "UNKNOWN_COMPANY" }
  | { status: "NOT_PUBLISHED" }
  | { status: "SOURCE_MISMATCH" }
  | { status: "ANALYST_UNAVAILABLE" };

function matchesFiling(published: PublishedFiling | null, resolution: Resolution): boolean {
  return published?.accession === resolution.accession && published.version === resolution.version;
}

async function deliverDecision(
  { arena, decisions, registry }: ResolveAttemptPorts,
  { resolution, evidence, signature }: SignedDecision,
): Promise<ResolveAttemptResult> {
  let tx: Hex;
  try {
    tx = await arena.resolve(resolution, evidence, signature);
  } catch (error) {
    if (!(error instanceof StaleFiling)) throw error;
    const published = await registry.latest(resolution.cik);
    if (published && !matchesFiling(published, resolution)) {
      await decisions.remove(resolution.id, resolution.commitment);
    }
    return { status: "SOURCE_MISMATCH" };
  }
  await decisions.remove(resolution.id, resolution.commitment);
  return { status: "RESOLVED", tx };
}

export async function resolveAttempt(
  ports: ResolveAttemptPorts,
  { id, note, salt }: ResolveAttemptInput,
  onVerified?: () => void,
): Promise<ResolveAttemptResult> {
  const { arena, source, trees, registry, companies, clock, pause, hasher, analyst, signer, decisions } =
    ports;
  let attempt = await arena.attempt(id);
  for (const delay of attemptReadPauses) {
    if (attempt.status !== "NONE") break;
    await pause(delay);
    attempt = await arena.attempt(id);
  }
  if (attempt.status !== "PENDING") {
    if (
      attempt.status !== "NONE" &&
      isValidNote(note) &&
      hasher.commitment(attempt.player, salt, note).toLowerCase() === attempt.commitment.toLowerCase()
    ) {
      await decisions.remove(id, attempt.commitment);
    }
    return { status: "NOT_PENDING" };
  }

  const expiresAt = attempt.committedAt + RESOLVE_WINDOW;
  if (expiresAt - clock.now() < minimumTimeToAnalyse) return { status: "TOO_LATE" };
  if (!isValidNote(note)) return { status: "BAD_NOTE" };

  const { player, cik, commitment } = attempt;
  if (hasher.commitment(player, salt, note).toLowerCase() !== commitment.toLowerCase()) {
    return { status: "COMMITMENT_MISMATCH" };
  }
  onVerified?.();

  const saved = await decisions.load(id, commitment);
  if (saved) {
    const { resolution, evidence } = saved;
    if (
      resolution.id === id &&
      resolution.player.toLowerCase() === player.toLowerCase() &&
      resolution.cik === cik &&
      resolution.commitment.toLowerCase() === commitment.toLowerCase()
    ) {
      const now = clock.now();
      if (now >= expiresAt) return { status: "TOO_LATE" };
      if (now <= resolution.deadline) return deliverDecision(ports, saved);
      const renewed = { ...resolution, deadline: Math.min(Math.floor(now + signatureLifetime), expiresAt) };
      const signed = { resolution: renewed, evidence, signature: await signer.sign(renewed) };
      await decisions.save(signed);
      return deliverDecision(ports, signed);
    }
  }

  const company = companies.find(cik);
  if (!company) return { status: "UNKNOWN_COMPANY" };
  const published = await registry.latest(cik);
  if (!published) return { status: "NOT_PUBLISHED" };
  const filing = await source.latestFiling(cik);
  if (filing.accession !== published.accession) return { status: "SOURCE_MISMATCH" };
  const built = await buildFilingRootFor({ source, trees }, filing);
  if (
    built.tree.root.toLowerCase() !== published.root.toLowerCase() ||
    built.sourceHash.toLowerCase() !== published.sourceHash.toLowerCase()
  ) {
    return { status: "SOURCE_MISMATCH" };
  }

  if (expiresAt - clock.now() < minimumTimeToAnalyse) return { status: "TOO_LATE" };
  let run: AnalystRun;
  try {
    run = await analyst.analyse({ company: company.name, note });
  } catch (error) {
    if (error instanceof AnalystUnavailable) return { status: "ANALYST_UNAVAILABLE" };
    throw error;
  }

  const pair = run.answer.decision === "BUY" ? findClaimedPair(built.facts, filing, run.answer) : null;
  const evidence = buildEvidence(built, pair, company.tags.operatingIncome);
  const now = clock.now();
  if (now >= expiresAt) return { status: "TOO_LATE" };
  const resolution: Resolution = {
    id,
    player,
    cik,
    commitment,
    modelHash: hasher.text(run.modelId),
    promptHash: hasher.text(run.promptId),
    transcriptHash: hasher.text(run.transcript),
    decision: run.answer.decision,
    evidenceHash: hasher.evidence(evidence),
    accession: published.accession,
    version: published.version,
    deadline: Math.min(Math.floor(now + signatureLifetime), expiresAt),
  };
  const signed = { resolution, evidence, signature: await signer.sign(resolution) };
  await decisions.save(signed);
  return deliverDecision(ports, signed);
}
