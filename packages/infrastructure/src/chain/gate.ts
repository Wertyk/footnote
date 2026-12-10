import type { ThesisGateReader } from "@footnote/application";
import { thesisGateAbi } from "@footnote/contracts-abi";
import { REASONS } from "@footnote/domain";
import { baseSepolia } from "viem/chains";
import { z } from "zod";
import { addressSchema, type ContractReads, checkChain } from "./contract-access.ts";
import { toContractEvidence } from "./evidence.ts";

export const gateReasonSchema = z.int().transform((index, ctx) => {
  const reason = REASONS[index];
  if (reason !== undefined) return reason;
  ctx.issues.push({ code: "custom", message: "Invalid Gate reason", input: index });
  return z.NEVER;
});
const verdictSchema = z.tuple([z.literal([0, 1, 3, 7]), gateReasonSchema, z.bigint()]);

export function createThesisGateReader({
  address,
  getChainId,
  readContract,
}: ContractReads & { address: string }): ThesisGateReader {
  const contract = { address: addressSchema.parse(address), abi: thesisGateAbi };
  return {
    async evaluate(cik, evidence, minGrowthBps) {
      await checkChain(getChainId, baseSepolia.id);
      const [mask, reason, actualBps] = verdictSchema.parse(
        await readContract({
          ...contract,
          functionName: "evaluate",
          args: [BigInt(cik), toContractEvidence(evidence), minGrowthBps],
        }),
      );
      return { mask, reason, actualBps };
    },
  };
}
