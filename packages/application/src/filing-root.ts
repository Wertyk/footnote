import type { Fact, Filing } from "@footnote/domain";
import type { FactTree, FilingSource, RegistryReader, TreeBuilder } from "./ports.ts";

export type FilingRootPorts = { source: FilingSource; trees: TreeBuilder };

export type BuiltFilingRoot = {
  filing: Filing;
  facts: readonly Fact[];
  tree: FactTree;
  sourceHash: `0x${string}`;
};

export type RootExpectation = { cik: number; accession: string; root: string; sourceHash: string };

type HashMismatch = { ok: false; reason: "ROOT_MISMATCH" | "SOURCE_MISMATCH" };

export type RootVerification = { ok: true } | HashMismatch | { ok: false; reason: "ACCESSION_MISMATCH" };

export type PublishedVerification =
  | { ok: true; version: number }
  | Exclude<RootVerification, { ok: true }>
  | { ok: false; reason: "NOT_PUBLISHED" | "METADATA_MISMATCH" };

export async function buildFilingRoot(ports: FilingRootPorts, cik: number): Promise<BuiltFilingRoot> {
  return buildFilingRootFor(ports, await ports.source.latestFiling(cik));
}

export async function buildFilingRootFor(
  { source, trees }: FilingRootPorts,
  filing: Filing,
): Promise<BuiltFilingRoot> {
  const facts = await source.facts(filing);
  const tree = trees.build(filing, facts);
  const sourceHash = trees.digest(filing, facts);
  return { filing, facts, tree, sourceHash };
}

export async function verifyRoot(
  ports: FilingRootPorts,
  expected: RootExpectation,
): Promise<RootVerification> {
  const filing = await ports.source.latestFiling(expected.cik);
  if (filing.accession !== expected.accession) return { ok: false, reason: "ACCESSION_MISMATCH" };
  const result = await verifyHashes(ports, filing, expected);
  return result.ok ? { ok: true } : result;
}

export async function verifyPublished(
  ports: FilingRootPorts & { registry: RegistryReader },
  cik: number,
): Promise<PublishedVerification> {
  const result = await verifyPublishedRoot(ports, cik);
  return result.ok ? { ok: true, version: result.version } : result;
}

export async function verifyPublishedRoot(
  { source, trees, registry }: FilingRootPorts & { registry: RegistryReader },
  cik: number,
): Promise<
  { ok: true; version: number; built: BuiltFilingRoot } | Exclude<PublishedVerification, { ok: true }>
> {
  const published = await registry.latest(cik);
  if (!published) return { ok: false, reason: "NOT_PUBLISHED" };

  const filing = await source.latestFiling(cik);
  if (filing.accession !== published.accession) return { ok: false, reason: "ACCESSION_MISMATCH" };
  if (
    filing.cik !== cik ||
    published.cik !== cik ||
    filing.form !== published.form ||
    filing.periodEndDay !== published.periodEndDay ||
    filing.filedDay !== published.filedDay
  ) {
    return { ok: false, reason: "METADATA_MISMATCH" };
  }

  const result = await verifyHashes({ source, trees }, filing, published);
  return result.ok ? { ...result, version: published.version } : result;
}

async function verifyHashes(
  { source, trees }: FilingRootPorts,
  filing: Filing,
  expected: Pick<RootExpectation, "root" | "sourceHash">,
): Promise<{ ok: true; built: BuiltFilingRoot } | HashMismatch> {
  const facts = await source.facts(filing);
  const tree = trees.build(filing, facts);
  if (tree.root.toLowerCase() !== expected.root.toLowerCase()) return { ok: false, reason: "ROOT_MISMATCH" };
  const sourceHash = trees.digest(filing, facts);
  if (sourceHash.toLowerCase() !== expected.sourceHash.toLowerCase()) {
    return { ok: false, reason: "SOURCE_MISMATCH" };
  }
  return { ok: true, built: { filing, facts, tree, sourceHash } };
}

type FilingSnapshot = Pick<BuiltFilingRoot, "filing" | "facts">;

export async function verifyPublishedSnapshot(
  ports: FilingRootPorts & { registry: RegistryReader },
  cik: number,
): Promise<
  | (Extract<PublishedVerification, { ok: true }> & FilingSnapshot)
  | Exclude<PublishedVerification, { ok: true }>
> {
  const result = await verifyPublishedRoot(ports, cik);
  if (!result.ok) return result;
  const { filing, facts } = result.built;
  return { ok: true, version: result.version, filing, facts };
}
