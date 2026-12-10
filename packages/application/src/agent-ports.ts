import type { ReasonCode } from "@footnote/domain";
import type { AnalystRun, EvidenceBundle, Hex } from "./arena-ports.ts";

/** Цена в USD с 8 знаками. updatedAt в секундах. */
export type PriceRound = {
  readonly roundId: bigint;
  readonly answer: bigint;
  readonly updatedAt: number;
};

/** Фид Chainlink в Base mainnet, только чтение. */
export interface PriceFeed {
  /** null, если фида для компании нет. */
  latest(cik: number): Promise<PriceRound | null>;
}

/** Копия раундов в Base Sepolia. */
export interface PriceMirrorGateway {
  /** null, если ни один раунд ещё не скопирован. */
  current(cik: number): Promise<PriceRound | null>;
  mirror(cik: number, round: PriceRound): Promise<Hex>;
}

export type VaultPosition = {
  readonly id: bigint;
  readonly cik: number;
  readonly accession: string;
  readonly version: number;
};

export type Provenance = {
  readonly modelHash: Hex;
  readonly promptHash: Hex;
  readonly transcriptHash: Hex;
};

export interface Vault {
  isListed(cik: number): Promise<boolean>;
  openPosition(cik: number): Promise<VaultPosition | null>;
  /** ThesisGate.evaluate с порогом мандата. */
  preview(
    cik: number,
    evidence: EvidenceBundle,
  ): Promise<{ readonly mask: 0 | 1 | 3 | 7; readonly reason: ReasonCode }>;
  /** accession и version это отчёт, сверенный с SEC: если latest уже другой, контракт откажет (M3-03). */
  open(input: {
    readonly cik: number;
    readonly notionalWei: bigint;
    readonly accession: string;
    readonly version: number;
    readonly evidence: EvidenceBundle;
    readonly provenance: Provenance;
  }): Promise<Hex>;
  breakThesis(id: bigint, evidence: EvidenceBundle): Promise<Hex>;
}

/** Один отчёт модель судит один раз: повтор тика не даёт ей второй попытки. */
export interface AgentJournal {
  judged(key: string): Promise<AnalystRun | null>;
  remember(key: string, run: AnalystRun): Promise<void>;
}

export type AgentOutcome = { readonly cik: number } & (
  | { readonly action: "OPENED"; readonly tx: Hex; readonly note: string }
  | { readonly action: "BROKEN"; readonly tx: Hex; readonly reason: ReasonCode }
  | { readonly action: "HELD"; readonly reason: "SAME_FILING" | "THESIS_HOLDS" | "BREAK_NOT_PROVEN" }
  | {
      readonly action: "SKIPPED";
      readonly reason:
        | "NOT_LISTED"
        | "UNVERIFIED"
        | "NO_REVENUE"
        | "ANALYST_UNAVAILABLE"
        | "ANALYST_PASS"
        | "NO_EVIDENCE"
        | "EVIDENCE_REJECTED"
        | "NO_PRICE"
        | "STALE_PRICE"
        /** Копия спорит с раундом mainnet или обогнала его: сначала разобраться (M3-06). */
        | "PRICE_MISMATCH"
        /** Исход прошлой транзакции по этой компании ещё неизвестен (M3-07). */
        | "UNCONFIRMED";
    }
);
