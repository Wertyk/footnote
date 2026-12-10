import type { GasTank, Hex } from "@footnote/application";

export function createGasTank({
  address,
  getBalance,
  sendTransaction,
}: {
  address: Hex;
  getBalance: (request: { address: Hex }) => Promise<bigint>;
  sendTransaction: (request: {
    to: Hex;
    value: bigint;
    keepWei: bigint;
    onSigned: (hash: Hex) => Promise<void>;
  }) => Promise<Hex>;
}): GasTank {
  return {
    balanceOf: (player) => getBalance({ address: player }),
    ownBalance: () => getBalance({ address }),
    send: (player, { amountWei, keepWei }, onSigned) =>
      sendTransaction({ to: player, value: amountWei, keepWei, onSigned }),
  };
}
