import type { Fact, Filing } from "@footnote/domain";

/** Отчёты SEC. Реализация сама отбирает 10-Q, 10-K и поправки. */
export interface FilingSource {
  latestFiling(cik: number): Promise<Filing>;
  /** Только USD-факты с периодом, только из этого accession, без повторов, в стабильном порядке. */
  facts(filing: Filing): Promise<readonly Fact[]>;
}

export interface FactTree {
  readonly root: `0x${string}`;
  has(fact: Fact): boolean;
  /** Бросает, если факта нет в дереве. */
  proof(fact: Fact): readonly `0x${string}`[];
}

export interface TreeBuilder {
  build(filing: Filing, facts: readonly Fact[]): FactTree;
  /** sha256 канонического списка фактов: не зависит от порядка на входе. */
  digest(filing: Filing, facts: readonly Fact[]): `0x${string}`;
  leaf(filing: Filing, fact: Fact): `0x${string}`;
}

export type PublishedFiling = Filing & {
  readonly version: number;
  readonly root: `0x${string}`;
  readonly sourceHash: `0x${string}`;
};

/** Чтение FactRegistry из сети. */
export interface RegistryReader {
  /** null, если у компании нет подтверждённого отчёта. */
  latest(cik: number): Promise<PublishedFiling | null>;
}

/** Неизменяемая запись реестра: отчёт этой версии, даже если указатель latest уже ушёл дальше (M2b-10). */
export interface RegistryHistory {
  /** null, если такой версии нет. */
  filingAt(accession: string, version: number): Promise<PublishedFiling | null>;
}
