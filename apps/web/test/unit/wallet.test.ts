import { arenaAbi, BASE_SEPOLIA } from "@footnote/contracts-abi";
import { encodeEventTopics, type Hex, zeroHash } from "viem";
import { expect, it } from "vitest";
import { createPlayerWallet } from "../../src/adapters/wallet.ts";

it("matches the company and forwards an optional suffix when configured", async () => {
  const player = "0x0000000000000000000000000000000000000001";
  const logs = [1n, 2n].map((cik) => ({
    address: BASE_SEPOLIA.arena,
    topics: encodeEventTopics({ abi: arenaAbi, eventName: "Committed", args: { id: cik, player, cik } }),
    data: zeroHash,
  }));
  const suffixes: (Hex | undefined)[] = [];
  const wallet = createPlayerWallet({
    address: player,
    chainId: async () => BASE_SEPOLIA.chainId,
    switchChain: async () => undefined,
    write: async ({ dataSuffix }) => {
      suffixes.push(dataSuffix);
      return "0x01";
    },
    receipt: async () => ({ status: "success", logs }),
    dataSuffix: "0x1234",
  });

  expect(await wallet.commit(2, zeroHash)).toEqual({ id: 2n, tx: "0x01" });
  expect(suffixes).toEqual(["0x1234"]);
});
