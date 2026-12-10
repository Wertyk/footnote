import type { PlayerRegistryReader } from "@footnote/application";
import { playerRegistryAbi } from "@footnote/contracts-abi";
import { z } from "zod";
import { addressSchema, type ContractReads } from "./contract-access.ts";

const countSchema = z.bigint().nonnegative();
const verifiedSchema = z.boolean();

export function createPlayerRegistryReader({
  address,
  readContract,
}: Pick<ContractReads, "readContract"> & { address: string }): PlayerRegistryReader {
  const contract = { address: addressSchema.parse(address), abi: playerRegistryAbi };
  return {
    async verifiedCount() {
      return countSchema.parse(await readContract({ ...contract, functionName: "verifiedCount", args: [] }));
    },
    async isVerified(player) {
      return verifiedSchema.parse(
        await readContract({ ...contract, functionName: "isVerified", args: [player] }),
      );
    },
  };
}
