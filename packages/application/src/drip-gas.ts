import { type Clock, type Hex, UnconfirmedTransaction } from "./arena-ports.ts";
import { type DripLedger, type GasTank, ReserveTooLow, TransactionReverted } from "./arena-server-ports.ts";

export const DRIP = {
  amountWei: 20_000_000_000_000n,
  enoughWei: 5_000_000_000_000n,
  dailyLimit: 150,
  keepWei: 6_000_000_000_000_000n,
  reservedFor: 600,
  signedFor: 3_600,
} as const;

const secondsPerDay = 86_400;

export type DripGasPorts = { clock: Clock; tank: GasTank; ledger: DripLedger };

export type DripGasResult = { status: "SENT"; tx: Hex } | { status: "ENOUGH" | "ALREADY" | "LIMIT" };

export async function dripGas({ clock, tank, ledger }: DripGasPorts, player: Hex): Promise<DripGasResult> {
  const address: Hex = `0x${player.slice(2).toLowerCase()}`;
  if ((await tank.balanceOf(address)) >= DRIP.enoughWei) return { status: "ENOUGH" };
  if ((await tank.ownBalance()) < DRIP.keepWei + DRIP.amountWei) return { status: "LIMIT" };

  const now = clock.now();
  const day = Math.floor(now / secondsPerDay);
  const reservation = await ledger.reserve(address, day, DRIP.dailyLimit, now, {
    reserved: DRIP.reservedFor,
    signed: DRIP.signedFor,
  });
  if (reservation.status !== "OK") return { status: reservation.status };
  const { token } = reservation;

  let tx: Hex;
  try {
    tx = await tank.send(address, { amountWei: DRIP.amountWei, keepWei: DRIP.keepWei }, (hash) =>
      ledger.signed(token, hash),
    );
  } catch (error) {
    if (error instanceof UnconfirmedTransaction) return { status: "SENT", tx: error.hash };
    await Promise.resolve()
      .then(() => (error instanceof TransactionReverted ? ledger.settled(token) : ledger.release(token)))
      .catch(() => undefined);
    if (error instanceof ReserveTooLow) return { status: "LIMIT" };
    throw error;
  }
  await Promise.resolve()
    .then(() => ledger.settled(token))
    .catch(() => undefined);
  return { status: "SENT", tx };
}
