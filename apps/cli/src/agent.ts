import { setTimeout } from "node:timers/promises";
import { parseArgs } from "node:util";
import { type AgentPorts, runAgentTick } from "@footnote/application";
import { BASE_SEPOLIA } from "@footnote/contracts-abi";
import { COMPANIES, type Company, findCompany } from "@footnote/domain";
import {
  createArenaHasher,
  createBaseMainnetReadClient,
  createChainlinkFeed,
  createContractSender,
  createEdgarSource,
  createMerkleTreeBuilder,
  createPriceMirrorGateway,
  createReadClient,
  createRegistryReader,
  createVaultGateway,
} from "@footnote/infrastructure";
import { createAgentJournal, lockAgentJournal } from "./agent-journal.ts";
import { CliError, formatCliError } from "./errors.ts";
import { createCliAnalyst, createSecFetch, printJson, requiredEnv, secUserAgent } from "./services.ts";

export const agentUsage = [
  "  node apps/cli/src/index.ts agent tick [ticker…] [--journal <path>]",
  "  node apps/cli/src/index.ts agent watch <seconds> [ticker…] [--journal <path>]",
  "  node apps/cli/src/index.ts agent list <ticker…>",
  "  node apps/cli/src/index.ts agent verify-price <ticker…>",
].join("\n");

function selectCompanies(tickers: string[]): readonly Company[] {
  if (tickers.length === 0) return COMPANIES;
  return [...new Set(tickers.map((name) => name.toUpperCase()))].map((ticker) => {
    const company = COMPANIES.find((entry) => entry.ticker === ticker);
    if (!company) throw new CliError("Unsupported agent ticker.");
    return company;
  });
}

function parseAgentArgs(args: string[]) {
  const [command, ...rest] = args;
  if (command !== "tick" && command !== "watch" && command !== "list" && command !== "verify-price") {
    throw new CliError(agentUsage.trim());
  }

  const live = command === "tick" || command === "watch";
  const config = {
    args: rest,
    allowPositionals: true,
    options: { journal: { type: "string" } },
  } as const;
  let parsed: ReturnType<typeof parseArgs<typeof config>>;
  try {
    parsed = parseArgs(config);
  } catch (error) {
    throw new CliError(agentUsage.trim(), { cause: error });
  }

  const { positionals, values } = parsed;
  if ((!live && (values.journal !== undefined || positionals.length === 0)) || values.journal === "") {
    throw new CliError(agentUsage.trim());
  }

  let seconds = 0;
  if (command === "watch") {
    const value = positionals.shift();
    seconds = Number(value);
    if (!value || !/^\d+$/.test(value) || !Number.isSafeInteger(seconds) || seconds < 60) {
      throw new CliError("agent watch requires an interval of at least 60 seconds.");
    }
  }
  return {
    command,
    seconds,
    companies: selectCompanies(positionals),
    journal: values.journal ?? "agent-decisions.jsonl",
  };
}

function publisherClient(rpcUrl: string) {
  return createContractSender({ rpcUrl, privateKey: requiredEnv("PUBLISHER_PRIVATE_KEY") });
}

function mainnetClient() {
  const rpcUrl = process.env.BASE_MAINNET_RPC_URL?.trim() || "https://base-rpc.publicnode.com";
  return createBaseMainnetReadClient(rpcUrl);
}

function reportFailure(cik: number, error: unknown) {
  printJson({ cik, action: "ERROR", error: formatCliError(error) });
}

async function trade(
  contracts: Pick<AgentPorts, "vault" | "registry"> & {
    mirror: ReturnType<typeof createPriceMirrorGateway>;
    feed: ReturnType<typeof createChainlinkFeed>;
  },
  { seconds, companies, journal }: ReturnType<typeof parseAgentArgs>,
): Promise<number> {
  const stop = new AbortController();
  const interrupt = () => stop.abort();
  let release: (() => Promise<void>) | undefined;
  process.on("SIGINT", interrupt);
  try {
    release = await lockAgentJournal(journal);
    if (stop.signal.aborted) return 0;
    const ports = {
      ...contracts,
      clock: { now: () => Math.floor(Date.now() / 1_000) },
      companies: { find: findCompany },
      hasher: createArenaHasher(),
      analyst: createCliAnalyst(requiredEnv("OLLAMA_API_KEY"), requiredEnv("OLLAMA_MODEL")),
      source: createEdgarSource({
        fetchJson: createSecFetch(secUserAgent()),
        today: () => Math.floor(Date.now() / 86_400_000),
      }),
      trees: createMerkleTreeBuilder(),
      journal: await createAgentJournal(journal),
      unconfirmed: new Map<number, number>(),
    } satisfies AgentPorts;
    let code = 0;
    const failed = (cik: number, error: unknown) => {
      reportFailure(cik, error);
      code = 1;
    };
    do {
      for (const { cik, ticker } of companies) {
        if (stop.signal.aborted) break;
        try {
          if (await ports.vault.isListed(cik)) {
            const expected = ports.feed.feedAddress(cik);
            const actual = await ports.mirror.feedOf(cik);
            if (!expected || actual?.toLowerCase() !== expected.toLowerCase()) {
              throw new CliError(`Price mirror feed does not match Base mainnet for ${ticker}.`);
            }
          }
          const [outcome] = await runAgentTick(ports, [cik], failed);
          if (outcome) printJson(outcome);
        } catch (error) {
          failed(cik, error);
        }
      }
      if (seconds === 0 || stop.signal.aborted) break;
      try {
        // Node timers have a signed 32-bit millisecond limit.
        for (let remaining = seconds; remaining > 0; ) {
          const wait = Math.min(remaining, 2_147_483);
          await setTimeout(wait * 1_000, undefined, { signal: stop.signal });
          remaining -= wait;
        }
      } catch (error) {
        if (!stop.signal.aborted || !(error instanceof Error && error.name === "AbortError")) throw error;
      }
    } while (!stop.signal.aborted);
    return code;
  } finally {
    try {
      await release?.();
    } finally {
      process.off("SIGINT", interrupt);
    }
  }
}

async function reportCompanies(
  companies: readonly Company[],
  action: (company: Company) => Promise<{ ok: boolean }>,
): Promise<number> {
  let code = 0;
  for (const company of companies) {
    try {
      const result = await action(company);
      printJson({ cik: company.cik, ticker: company.ticker, ...result });
      if (!result.ok) code = 1;
    } catch (error) {
      reportFailure(company.cik, error);
      code = 1;
    }
  }
  return code;
}

export async function runAgentCommand(args: string[]): Promise<number> {
  const options = parseAgentArgs(args);
  const { command, companies } = options;
  const rpcUrl = requiredEnv("BASE_SEPOLIA_RPC_URL");
  const client = command === "verify-price" ? createReadClient({ rpcUrl }) : publisherClient(rpcUrl);
  const vault = createVaultGateway({ ...client, address: requiredEnv("FOOTNOTE_VAULT_ADDRESS") });
  const [isReplay, registryAddress, gateAddress] = await Promise.all([
    vault.isReplay(),
    vault.registryAddress(),
    vault.gateAddress(),
  ]);
  if (
    isReplay ||
    registryAddress.toLowerCase() !== BASE_SEPOLIA.factRegistry.toLowerCase() ||
    gateAddress.toLowerCase() !== BASE_SEPOLIA.thesisGate.toLowerCase()
  ) {
    throw new CliError(
      "Live vault must have isReplay=false and use the Base Sepolia FactRegistry and ThesisGate.",
    );
  }

  const mirror = createPriceMirrorGateway({ ...client, address: await vault.pricesAddress() });
  const feed = createChainlinkFeed(mainnetClient());
  if (command === "tick" || command === "watch") {
    const registry = createRegistryReader({ ...client, address: registryAddress });
    return trade({ vault, mirror, feed, registry }, options);
  }
  if (command === "list") {
    return reportCompanies(companies, async ({ cik, ticker }) => {
      const expected = feed.feedAddress(cik);
      if (!expected) return { ok: false, reason: "NO_FEED" };
      const current = await mirror.feedOf(cik);
      if (current && current.toLowerCase() !== expected.toLowerCase()) {
        return { ok: false, reason: "FEED_MISMATCH" };
      }
      if (!current && !(await feed.latest(cik))) return { ok: false, reason: "NO_FEED" };
      const mirrored = current ? null : await mirror.setFeed(cik, expected);
      const listed = (await vault.isListed(cik)) ? null : await vault.list(cik, ticker);
      return { ok: true, txs: [mirrored, listed].filter((tx) => tx !== null) };
    });
  }

  return reportCompanies(companies, async ({ cik }) => {
    const mirroredFeed = await mirror.feedOf(cik);
    if (!mirroredFeed) return { ok: false, reason: "NO_FEED" };
    if (mirroredFeed.toLowerCase() !== feed.feedAddress(cik)?.toLowerCase()) {
      return { ok: false, reason: "FEED_MISMATCH" };
    }
    const mirrored = await mirror.current(cik);
    if (!mirrored) return { ok: false, reason: "NO_MIRRORED_ROUND" };
    const mainnet = await feed.atRound(cik, mirrored.roundId);
    if (!mainnet || mainnet.answer !== mirrored.answer || mainnet.updatedAt !== mirrored.updatedAt) {
      return { ok: false, reason: "ROUND_MISMATCH", mirrored, mainnet };
    }
    return { ok: true, round: mirrored };
  });
}
