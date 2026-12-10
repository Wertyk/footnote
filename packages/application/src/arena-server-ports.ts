import type { EvidenceBundle, Hex, Resolution } from "./arena-ports.ts";

export interface ArenaExpirer {
  expire(id: bigint): Promise<Hex>;
}

export type PendingNote = { readonly id: bigint; readonly note: string; readonly salt: Hex };

/** Заметки, которые сервер принял, но ещё не решил. */
export interface NoteStore {
  /**
   * Варианты с одним id и разной солью живут рядом: после реорганизации верным может оказаться любой (M2b-02).
   * Повторное сохранение той же пары id и соли не меняет её savedAt.
   */
  save(note: PendingNote, savedAt: number): Promise<void>;
  /** Не больше limit. По времени последней попытки, а если её не было, по времени сохранения, затем по id (M2b-09). */
  list(limit: number): Promise<readonly (PendingNote & { readonly savedAt: number })[]>;
  /** Отмечает все варианты этого id. */
  tried(id: bigint, at: number): Promise<void>;
  /** Без соли удаляет все варианты id. */
  remove(id: bigint, salt?: Hex): Promise<void>;
}

export type SignedDecision = {
  readonly resolution: Resolution;
  readonly evidence: EvidenceBundle;
  readonly signature: Hex;
};

/** Решение сохраняется до отправки: повтор доставляет его же, а не спрашивает модель снова (M2-06). */
export interface DecisionStore {
  /** Решения разных вариантов одного id не мешают друг другу (M2b-02). */
  load(id: bigint, commitment: Hex): Promise<SignedDecision | null>;
  save(decision: SignedDecision): Promise<void>;
  /** Без commitment удаляет решения всех вариантов. */
  remove(id: bigint, commitment?: Hex): Promise<void>;
}

/** Отправка оставила бы на решения меньше запаса. Ничего не подписано. */
export class ReserveTooLow extends Error {
  override readonly name = "ReserveTooLow";
}

/** Транзакция в блоке и откатилась: газ уже потрачен. */
export class TransactionReverted extends Error {
  override readonly name = "TransactionReverted";
  readonly hash: Hex;

  constructor(hash: Hex, options?: ErrorOptions) {
    super(`Transaction ${hash} reverted`, options);
    this.hash = hash;
  }
}

/** Резерв истёк или отдан другому: рассылать нельзя. */
export class ReservationLost extends Error {
  override readonly name = "ReservationLost";
}

/** Кошелёк, с которого игроки получают тестовый ETH на газ. Он же платит за решения попыток. */
export interface GasTank {
  balanceOf(player: Hex): Promise<bigint>;
  ownBalance(): Promise<bigint>;
  /**
   * До подписи проверяет, что после номинала, полной комиссии и ещё не подтверждённых отправок останется keepWei,
   * иначе ReserveTooLow. onSigned вызывается с хешем до рассылки: если бросил, рассылки нет.
   * Неизвестный исход бросает UnconfirmedTransaction, откат в блоке TransactionReverted.
   */
  send(
    player: Hex,
    amount: { readonly amountWei: bigint; readonly keepWei: bigint },
    onSigned: (hash: Hex) => Promise<void>,
  ): Promise<Hex>;
}

export type DripReservation =
  | { readonly status: "OK"; readonly token: string }
  | { readonly status: "ALREADY" | "LIMIT" };

export interface DripLedger {
  /**
   * Атомарно. ALREADY: адрес получал раньше, в любой день, или его выдача ещё идёт.
   * LIMIT: выданы все dailyLimit за этот день.
   * Брошенным считается резерв без подписи старше ttl.reserved секунд и подписанный, но не завершённый, старше ttl.signed:
   * место занимает новый резерв с новым token, прежний token больше ничего не может.
   */
  reserve(
    player: Hex,
    day: number,
    dailyLimit: number,
    now: number,
    ttl: { readonly reserved: number; readonly signed: number },
  ): Promise<DripReservation>;
  /** Бросает ReservationLost, если token уже не владеет резервом. */
  signed(token: string, hash: Hex): Promise<void>;
  /** Судьба транзакции известна, повторной выдачи не будет. Чужой token ничего не меняет. */
  settled(token: string): Promise<void>;
  /** Только если транзакция точно не уходила. Чужой token ничего не меняет. */
  release(token: string): Promise<void>;
}
