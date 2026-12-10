import { type Address, isAddress } from "viem";
import { z } from "zod";
import type { ContractCall } from "./read-client.ts";

export type ContractReads = {
  getChainId: () => Promise<number>;
  readContract: (request: ContractCall) => Promise<unknown>;
};

export const addressSchema = z.custom<Address>(
  (value) => typeof value === "string" && isAddress(value),
  "Expected a valid Ethereum address",
);

export async function checkChain(getChainId: ContractReads["getChainId"], expected: number) {
  const actual = await getChainId();
  if (actual !== expected) throw new Error(`Unexpected chain ID: expected ${expected}, received ${actual}`);
}
