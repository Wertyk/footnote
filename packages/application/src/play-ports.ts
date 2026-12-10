import type { ReasonCode } from "@footnote/domain";
import type { Hex } from "./arena-ports.ts";

/** Попытка целиком, как она лежит в storage Arena. */
export type AttemptRecord = {
  readonly id: bigint;
  readonly player: Hex;
  readonly cik: number;
  readonly committedAt: number;
  readonly status: "NONE" | "PENDING" | "RESOLVED" | "VOID";
  readonly decision: "BUY" | "PASS";
  readonly direct: boolean;
  readonly mask: number;
  readonly reason: ReasonCode;
  readonly actualBps: bigint;
  /** null, пока попытка не решена. */
  readonly accession: string | null;
  /** Версия отчёта в реестре, null пока попытка не решена. */
  readonly version: number | null;
  readonly commitment: Hex;
  readonly modelHash: Hex;
  readonly promptHash: Hex;
  readonly transcriptHash: Hex;
};

export interface ArenaReader {
  attempt(id: bigint): Promise<AttemptRecord>;
  attemptCount(): Promise<bigint>;
  /** Попытки [from, from + count), лишнее обрезано. */
  range(from: bigint, count: bigint): Promise<readonly AttemptRecord[]>;
}

export type PlayerDraft = {
  readonly player: Hex;
  readonly cik: number;
  readonly note: string;
  readonly salt: Hex;
  readonly commitment: Hex;
  /** Секунды от 1970-01-01. */
  readonly createdAt: number;
  /** null, пока номер попытки неизвестен. */
  readonly id: bigint | null;
};

/** Черновик сохраняется до транзакции: без соли попытку не решить. */
export interface DraftStore {
  save(draft: PlayerDraft): Promise<void>;
  list(player: Hex): Promise<readonly PlayerDraft[]>;
  remove(commitment: Hex): Promise<void>;
}

/** Игрок отказался подписывать: транзакции точно нет. */
export class CommitRejected extends Error {
  override readonly name = "CommitRejected";
}

export interface PlayerWallet {
  readonly address: Hex;
  commit(cik: number, commitment: Hex): Promise<{ readonly id: bigint; readonly tx: Hex }>;
}

export type ServerStatus =
  | "RESOLVED"
  | "QUEUED"
  | "BAD_NOTE"
  | "COMMITMENT_MISMATCH"
  | "NOT_PENDING"
  | "TOO_LATE"
  | "UNKNOWN_COMPANY"
  | "REGION"
  | "INVALID"
  | "BUSY"
  | "ERROR";

export interface ArenaServer {
  /** Сетевой сбой бросает. */
  submit(input: { readonly id: bigint; readonly note: string; readonly salt: Hex }): Promise<ServerStatus>;
}

export interface SaltSource {
  salt(): Hex;
}

export type PlayStep = "SIGN" | "COMMITTED" | "THINKING";

export type PlayResult =
  | { readonly status: "RESOLVED" | "VOID"; readonly record: AttemptRecord }
  /** Решение ещё не готово, черновик сохранён. */
  | { readonly status: "WAITING"; readonly id: bigint }
  | { readonly status: "BAD_NOTE" }
  | { readonly status: "REFUSED"; readonly id: bigint; readonly reason: ServerStatus };
