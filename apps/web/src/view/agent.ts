import type { Hex, Provenance } from "@footnote/application";
import type { ReasonCode } from "@footnote/domain";
import { formatNumber } from "./format.ts";

export type AgentPosition = {
  id: bigint;
  cik: number;
  token: Hex;
  symbol: string;
  status: "OPEN" | "CLOSED";
  accession: string;
  version: number;
  openedAt: number;
  openBps: bigint;
  shares: bigint;
  openPrice: bigint;
  closedAt: number;
  closeAccession: string | null;
  closeVersion: number;
  closeReason: ReasonCode;
  closePrice: bigint;
  closeBps: bigint;
  provenance: Provenance;
};

export type PriceMark = { roundId: bigint; answer: bigint; updatedAt: number };

export type JournalDecision = {
  cik: number;
  accession: string;
  version: number;
  note: string;
  decision: "BUY" | "PASS";
  reason: string;
  modelId: string;
  hashes: Provenance;
};

export type AgentBook = {
  block: bigint;
  vault: Hex;
  cash: bigint;
  positions: readonly AgentPosition[];
  marks: ReadonlyMap<number, PriceMark>;
  journal: readonly JournalDecision[] | null;
  replay: { vault: Hex; positions: readonly AgentPosition[] };
};

export function positionValue(shares18: bigint, price8: bigint): bigint {
  return (shares18 * price8) / 100_000_000n;
}

function formatCurrency(amount: bigint, unitsPerCent: bigint): string {
  const magnitude = amount < 0n ? -amount : amount;
  const cents = (magnitude + unitsPerCent / 2n) / unitsPerCent;
  return `${amount < 0n ? "-" : ""}$${formatNumber(cents / 100n)}.${String(cents % 100n).padStart(2, "0")}`;
}

export function formatUsd(wei18: bigint): string {
  return formatCurrency(wei18, 10n ** 16n);
}

export function formatPrice(price8: bigint): string {
  return formatCurrency(price8, 10n ** 6n);
}

export function matchDecision(
  position: AgentPosition,
  journal: AgentBook["journal"],
): JournalDecision | null {
  const { modelHash, promptHash, transcriptHash } = position.provenance;
  return (
    journal?.find(
      ({ cik, accession, version, hashes }) =>
        cik === position.cik &&
        accession === position.accession &&
        version === position.version &&
        hashes.modelHash.toLowerCase() === modelHash.toLowerCase() &&
        hashes.promptHash.toLowerCase() === promptHash.toLowerCase() &&
        hashes.transcriptHash.toLowerCase() === transcriptHash.toLowerCase(),
    ) ?? null
  );
}

export function bookValue({ cash, positions, marks }: AgentBook): { value: bigint; marked: boolean } {
  let value = cash;
  let marked = true;
  for (const position of positions) {
    if (position.status !== "OPEN") continue;
    const mark = marks.get(position.cik);
    value += positionValue(position.shares, mark?.answer ?? position.openPrice);
    if (!mark) marked = false;
  }
  return { value, marked };
}
