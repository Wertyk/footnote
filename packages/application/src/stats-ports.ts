import type { Fact, Filing } from "@footnote/domain";
import type { Clock, Hex } from "./arena-ports.ts";
import type { MandateTruth } from "./attempts.ts";
import type { ArenaReader, AttemptRecord } from "./play-ports.ts";
import type { RegistryHistory } from "./ports.ts";

/** Снимок фактов версии отчёта с пересчитанными корнем и хешем источника (сайт: /filings, CLI: файлы). */
export type FilingSnapshotRoot = {
  readonly filing: Filing;
  readonly facts: readonly Fact[];
  readonly root: Hex;
  readonly sourceHash: Hex;
};

/** Чтения для правды мандата по неизменяемой версии отчёта (M2b-10). */
export type TruthPorts = RegistryHistory & {
  mandateProven(accession: string, version: number): Promise<boolean>;
  /** Отказ или чужой отчёт: правда остаётся unknown. */
  readFilingSnapshot(accession: string, version: number): Promise<FilingSnapshotRoot>;
  clock: Clock;
};

/** PlayerRegistry: регистрации через Base Verify. */
export interface PlayerRegistryReader {
  verifiedCount(): Promise<bigint>;
  isVerified(player: Hex): Promise<boolean>;
}

type FilingRef = Pick<AttemptRecord, "cik" | "accession" | "version">;

/**
 * Всё, что читает статистика арены. Один блок для всех чтений закрепляет вызывающий (сайт и CLI одинаково).
 * remember: долгая память установленной правды между обновлениями страницы; без неё правда читается заново.
 */
export type ArenaStatsPorts = {
  readonly arena: ArenaReader;
  readonly players: PlayerRegistryReader;
  readonly truth: TruthPorts;
  readonly excluded: readonly Hex[];
  readonly remember?: (
    input: FilingRef,
    read: (input: FilingRef) => Promise<MandateTruth>,
  ) => Promise<MandateTruth>;
};
