import type { Fact, PinnedTags } from "@footnote/domain";

export type Hex = `0x${string}`;

/** Что модель решила и на какие цифры сослалась. Цифры необязательны. */
export type AnalystAnswer = {
  readonly decision: "BUY" | "PASS";
  readonly reason: string;
  readonly growthPct?: number;
  readonly currentValue?: number;
  readonly priorValue?: number;
};

export type AnalystRun = {
  readonly answer: AnalystAnswer;
  readonly modelId: string;
  readonly promptId: string;
  /** Сырой ответ модели, его хеш уходит в сеть. */
  readonly transcript: string;
};

/** Модель недоступна или дважды ответила не по схеме. Попытка остаётся в ожидании. */
export class AnalystUnavailable extends Error {
  override readonly name = "AnalystUnavailable";
}

export interface AnalystModel {
  analyse(input: { readonly company: string; readonly note: string }): Promise<AnalystRun>;
}

export type AttemptView = {
  readonly id: bigint;
  readonly player: Hex;
  readonly cik: number;
  readonly commitment: Hex;
  readonly committedAt: number;
  readonly status: "NONE" | "PENDING" | "RESOLVED" | "VOID";
};

/** null значит «факт не найден»: в контракт уходит нулевой факт с пустым доказательством. */
export type EvidenceBundle = {
  readonly current: Fact | null;
  readonly prior: Fact | null;
  readonly opCurrent: Fact | null;
  readonly opPrior: Fact | null;
  readonly currentProof: readonly Hex[];
  readonly priorProof: readonly Hex[];
  readonly opCurrentProof: readonly Hex[];
  readonly opPriorProof: readonly Hex[];
  readonly claimedBps: bigint | null;
};

export type Resolution = {
  readonly id: bigint;
  readonly player: Hex;
  readonly cik: number;
  readonly commitment: Hex;
  readonly modelHash: Hex;
  readonly promptHash: Hex;
  readonly transcriptHash: Hex;
  readonly decision: "BUY" | "PASS";
  readonly evidenceHash: Hex;
  /** Версия отчёта, по которой собрано доказательство. Сменилась в реестре: контракт отклонит решение. */
  readonly accession: string;
  readonly version: number;
  readonly deadline: number;
};

/** Контракт ответил StaleFiling: в реестре уже другая версия отчёта, попытка осталась в ожидании. */
export class StaleFiling extends Error {
  override readonly name = "StaleFiling";
}

/** Транзакция подписана и могла уйти в сеть, но исход неизвестен. */
export class UnconfirmedTransaction extends Error {
  readonly hash: Hex;
  constructor(hash: Hex, options?: ErrorOptions) {
    super(`No receipt for transaction ${hash}`, options);
    this.hash = hash;
  }
}

export interface ArenaGateway {
  attempt(id: bigint): Promise<AttemptView>;
  resolve(resolution: Resolution, evidence: EvidenceBundle, signature: Hex): Promise<Hex>;
}

export interface ResolutionSigner {
  sign(resolution: Resolution): Promise<Hex>;
}

export interface ArenaHasher {
  commitment(player: Hex, salt: Hex, note: string): Hex;
  text(value: string): Hex;
  evidence(evidence: EvidenceBundle): Hex;
}

export interface Clock {
  /** Секунды от 1970-01-01. */
  now(): number;
}

export interface CompanyDirectory {
  /** null, если компания не поддерживается. Теги те же, что закреплены в FactRegistry. */
  find(cik: number): { readonly name: string; readonly tags: PinnedTags } | null;
}
