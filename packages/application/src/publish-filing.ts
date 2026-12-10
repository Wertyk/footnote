import type { PinnedTags } from "@footnote/domain";
import type { ArenaHasher, CompanyDirectory, Hex } from "./arena-ports.ts";
import { buildFilingRoot, type FilingRootPorts } from "./filing-root.ts";
import type { ComputedFiling, RegistryAttestor, RegistryPublisher, RegistryState } from "./publish-ports.ts";

type PublicationPorts = FilingRootPorts & {
  companies: CompanyDirectory;
  hasher: Pick<ArenaHasher, "text">;
  registry: RegistryState;
};

export type ProposeFilingPorts = PublicationPorts & { publisher: RegistryPublisher };
export type ConfirmFilingPorts = PublicationPorts & { attestor: RegistryAttestor };

type PublicationRefusal = { ok: false; reason: "UNKNOWN_COMPANY" | "TAGS_CONFLICT" };
type PublicationSuccess<FilingStatus, TagStatus> = {
  ok: true;
  filing: FilingStatus | "ALREADY_CONFIRMED";
  tags: TagStatus | "ALREADY_PINNED";
  txs: readonly Hex[];
};

export type ProposeFilingResult =
  | PublicationSuccess<"ALREADY_PROPOSED" | "PROPOSED", "PROPOSED">
  | PublicationRefusal;
export type ConfirmFilingResult =
  | PublicationSuccess<"CONFIRMED", "CONFIRMED">
  | PublicationRefusal
  | { ok: false; reason: "NOTHING_PROPOSED" }
  | { ok: false; reason: "PENDING_MISMATCH"; fields: readonly (keyof ComputedFiling)[] };

const filingFields: readonly (keyof ComputedFiling)[] = [
  "cik",
  "accession",
  "form",
  "periodEndDay",
  "filedDay",
  "root",
  "sourceHash",
];

function equalHash(a: Hex, b: Hex): boolean {
  return a.toLowerCase() === b.toLowerCase();
}

function differingFields(own: ComputedFiling, registered: ComputedFiling) {
  return filingFields.filter((field) => {
    if (field === "root" || field === "sourceHash") return !equalHash(own[field], registered[field]);
    return own[field] !== registered[field];
  });
}

async function prepareFiling(
  ports: PublicationPorts,
  cik: number,
): Promise<
  | PublicationRefusal
  | { ok: true; own: ComputedFiling; tags: PinnedTags; tagsPinned: boolean; alreadyConfirmed: boolean }
> {
  const { companies, hasher, registry } = ports;
  const company = companies.find(cik);
  if (!company) return { ok: false, reason: "UNKNOWN_COMPANY" };

  const { tags } = company;
  const pinned = await registry.tagHashes(cik);
  if (
    pinned &&
    (!equalHash(pinned.revenue, hasher.text(tags.revenue)) ||
      !equalHash(pinned.operatingIncome, hasher.text(tags.operatingIncome)))
  ) {
    return { ok: false, reason: "TAGS_CONFLICT" };
  }

  const { filing, tree, sourceHash } = await buildFilingRoot(ports, cik);
  const own = { ...filing, root: tree.root, sourceHash };
  const latest = await registry.latest(cik);
  const alreadyConfirmed = latest !== null && differingFields(own, latest).length === 0;
  return { ok: true, own, tags, tagsPinned: pinned !== null, alreadyConfirmed };
}

export async function proposeFiling(ports: ProposeFilingPorts, cik: number): Promise<ProposeFilingResult> {
  const prepared = await prepareFiling(ports, cik);
  if (!prepared.ok) return prepared;

  const { alreadyConfirmed, own, tags, tagsPinned } = prepared;
  const txs: Hex[] = [];
  let filing: "ALREADY_CONFIRMED" | "ALREADY_PROPOSED" | "PROPOSED" = "ALREADY_CONFIRMED";
  if (!alreadyConfirmed) {
    const pending = await ports.registry.pending(own.accession);
    if (pending && differingFields(own, pending).length === 0) {
      filing = "ALREADY_PROPOSED";
    } else {
      txs.push(await ports.publisher.propose(own));
      filing = "PROPOSED";
    }
  }
  if (!tagsPinned) txs.push(await ports.publisher.proposeTags(cik, tags));
  return { ok: true, filing, tags: tagsPinned ? "ALREADY_PINNED" : "PROPOSED", txs };
}

export async function confirmFiling(ports: ConfirmFilingPorts, cik: number): Promise<ConfirmFilingResult> {
  const prepared = await prepareFiling(ports, cik);
  if (!prepared.ok) return prepared;

  const { alreadyConfirmed, own, tags, tagsPinned } = prepared;
  const txs: Hex[] = [];
  if (!alreadyConfirmed) {
    const pending = await ports.registry.pending(own.accession);
    if (!pending) return { ok: false, reason: "NOTHING_PROPOSED" };
    const fields = differingFields(own, pending);
    if (fields.length > 0) return { ok: false, reason: "PENDING_MISMATCH", fields };
    txs.push(await ports.attestor.confirm(own));
  }
  if (!tagsPinned) txs.push(await ports.attestor.confirmTags(cik, tags));
  return {
    ok: true,
    filing: alreadyConfirmed ? "ALREADY_CONFIRMED" : "CONFIRMED",
    tags: tagsPinned ? "ALREADY_PINNED" : "CONFIRMED",
    txs,
  };
}
