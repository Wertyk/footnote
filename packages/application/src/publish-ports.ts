import type { Filing, PinnedTags } from "@footnote/domain";
import type { Hex } from "./arena-ports.ts";
import type { PublishedFiling, RegistryReader } from "./ports.ts";

/** Отчёт, который сторона сама посчитала по данным SEC. */
export type ComputedFiling = Filing & { readonly root: Hex; readonly sourceHash: Hex };

export interface RegistryState extends RegistryReader {
  /** Предложенная и ещё не подтверждённая версия. */
  pending(accession: string): Promise<PublishedFiling | null>;
  /** keccak256 закреплённых тегов, null пока оба ключа не согласились. */
  tagHashes(cik: number): Promise<{ readonly revenue: Hex; readonly operatingIncome: Hex } | null>;
}

/** Каждая запись ждёт квитанцию и бросает, если транзакция откатилась. */
export interface RegistryPublisher {
  propose(filing: ComputedFiling): Promise<Hex>;
  proposeTags(cik: number, tags: PinnedTags): Promise<Hex>;
}

export interface RegistryAttestor {
  confirm(filing: ComputedFiling): Promise<Hex>;
  confirmTags(cik: number, tags: PinnedTags): Promise<Hex>;
}
