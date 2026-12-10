import type { Fact, ReasonCode } from "@footnote/domain";
import type { EvidenceBundle } from "./arena-ports.ts";
import type { PublishedVerification } from "./filing-root.ts";

/** Порог мандата L3 в базисных пунктах: рост выручки не меньше +50%. Тот же, что у Arena и FootnoteVault. */
export const MANDATE_BPS = 5_000n;

/** ThesisGate.evaluate: только чтение, газ не нужен. */
export interface ThesisGateReader {
  evaluate(
    cik: number,
    evidence: EvidenceBundle,
    minGrowthBps: bigint,
  ): Promise<{ readonly mask: 0 | 1 | 3 | 7; readonly reason: ReasonCode; readonly actualBps: bigint }>;
}

/** Заявка о росте: суммы в долларах за текущий и прошлогодний период, по желанию процент роста. */
export type GrowthClaim = {
  readonly cik: number;
  readonly currentValue: number;
  readonly priorValue: number;
  readonly growthPct?: number;
};

/**
 * Итог проверки заявки. ok: false, если компании нет в списке или отчёт не сверен с корнем в сети: тогда Gate
 * не вызывается. Иначе ответ Gate по последнему подтверждённому отчёту; pair null, если таких сумм в отчёте нет.
 */
export type ClaimCheck =
  | {
      readonly ok: false;
      readonly reason: "UNKNOWN_COMPANY" | Exclude<PublishedVerification, { ok: true }>["reason"];
    }
  | {
      readonly ok: true;
      readonly accession: string;
      readonly version: number;
      readonly mask: 0 | 1 | 3 | 7;
      readonly reason: ReasonCode;
      readonly actualBps: bigint;
      readonly pair: { readonly current: Fact; readonly prior: Fact } | null;
      /** Совпали ли суммы заявки с фактами отчёта точно; false — факт найден в пределах округления (M5-02). */
      readonly exact: { readonly current: boolean; readonly prior: boolean } | null;
      readonly evidence: EvidenceBundle;
    };
