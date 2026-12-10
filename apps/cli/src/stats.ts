import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { readArenaStats } from "@footnote/application";
import { BASE_SEPOLIA } from "@footnote/contracts-abi";
import {
  computeFilingSnapshot,
  createArenaMandateReader,
  createArenaReader,
  createPlayerRegistryReader,
  createReadClient,
  createRegistryHistory,
  readSepoliaBlock,
} from "@footnote/infrastructure";
import { CliError } from "./errors.ts";
import { printJson } from "./services.ts";

export const statsUsage = "  node apps/cli/src/index.ts stats [--block <N>] [--filings <dir>]";
const defaultFilings = fileURLToPath(new URL("../../web/public/filings", import.meta.url));

function parseStatsArgs(args: readonly string[]) {
  let block: bigint | undefined;
  let filings: string | undefined;
  for (let index = 0; index < args.length; index += 2) {
    const flag = args[index];
    const value = args[index + 1];
    if (flag === "--block" && block === undefined) {
      if (!value || !/^\d+$/.test(value)) {
        throw new CliError("--block requires a nonnegative integer written with digits only.");
      }
      block = BigInt(value);
    } else if (flag === "--filings" && filings === undefined && value?.trim() && !value.startsWith("-")) {
      filings = value;
    } else {
      throw new CliError(statsUsage.trim());
    }
  }
  return { block, filings: filings ?? defaultFilings };
}

export async function runStatsCommand(args: readonly string[]): Promise<void> {
  const { block: requestedBlock, filings } = parseStatsArgs(args);
  const rpcUrl = process.env.BASE_SEPOLIA_RPC_URL?.trim() || BASE_SEPOLIA.publicRpcUrls;
  const client = createReadClient({ rpcUrl });
  const block = requestedBlock ?? (await readSepoliaBlock(client.readContract));
  const readContract: typeof client.readContract = (request) =>
    client.readContract({ ...request, blockNumber: block });
  const reads = { ...client, readContract };
  const arena = { ...reads, address: BASE_SEPOLIA.arena };
  const result = await readArenaStats({
    arena: createArenaReader(arena),
    players: createPlayerRegistryReader({ ...reads, address: BASE_SEPOLIA.playerRegistry }),
    truth: {
      ...createRegistryHistory({ ...reads, address: BASE_SEPOLIA.factRegistry }),
      ...createArenaMandateReader(arena),
      async readFilingSnapshot(accession, version) {
        const path = join(filings, `${accession}-v${version}.json`);
        return computeFilingSnapshot(JSON.parse(await readFile(path, "utf8")));
      },
      clock: { now: () => Math.floor(Date.now() / 1_000) },
    },
    excluded: BASE_SEPOLIA.ownWallets,
  });
  printJson({ block, ...result });
}
