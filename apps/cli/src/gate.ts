import {
  checkClaim,
  type GrowthClaim,
  type Hex,
  TransactionReverted,
  UnconfirmedTransaction,
} from "@footnote/application";
import { BASE_SEPOLIA } from "@footnote/contracts-abi";
import { COMPANIES, findCompany } from "@footnote/domain";
import {
  createArenaDirect,
  createContractSender,
  createEdgarSource,
  createMerkleTreeBuilder,
  createReadClient,
  createRegistryReader,
  createSnapshotSource,
  createThesisGateReader,
} from "@footnote/infrastructure";
import { CliError, formatCliError } from "./errors.ts";
import { createSecFetch, printJson, requiredEnv, secUserAgent } from "./services.ts";

export const gateUsage =
  "  node apps/cli/src/index.ts gate check|submit <TICKER> <current> <prior> [--growth <pct>] [--sec]";

function amount(value: string): number {
  const parsed = Number(value);
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(parsed) || parsed <= 0) {
    throw new CliError("Current and prior amounts must be positive safe integers written with digits only.");
  }
  return parsed;
}

function parseGateArgs(args: readonly string[]) {
  const [command, ticker, current, prior, ...flags] = args;
  if ((command !== "check" && command !== "submit") || !ticker || !current || !prior) {
    throw new CliError(gateUsage.trim());
  }
  const company = COMPANIES.find((entry) => entry.ticker === ticker.toUpperCase());
  if (!company) throw new CliError("Unsupported Gate ticker.");
  const currentValue = amount(current);
  const priorValue = amount(prior);

  let sec = false;
  let growthPct: number | undefined;
  for (let index = 0; index < flags.length; index++) {
    if (flags[index] === "--sec" && !sec) {
      sec = true;
      continue;
    }
    if (flags[index] !== "--growth" || growthPct !== undefined) throw new CliError(gateUsage.trim());
    const raw = flags[++index];
    growthPct = Number(raw);
    // Процент из заявки уходит в доказательство как int256 базисных пунктов: держим его в разумных пределах.
    if (!raw?.trim() || !Number.isFinite(growthPct) || Math.abs(growthPct) > 1_000_000) {
      throw new CliError("--growth requires a number between -1000000 and 1000000.");
    }
  }

  const claim: GrowthClaim = {
    cik: company.cik,
    currentValue,
    priorValue,
    ...(growthPct === undefined ? {} : { growthPct }),
  };
  return { command, ticker: company.ticker, claim, sec };
}

export async function runGateCommand(args: readonly string[]): Promise<number> {
  const { command, ticker, claim, sec } = parseGateArgs(args);
  const { cik } = claim;
  const site = (process.env.FOOTNOTE_SITE ?? "https://play.nofootnote.workers.dev").replace(/\/+$/, "");
  const rpcUrl = process.env.BASE_SEPOLIA_RPC_URL?.trim() || BASE_SEPOLIA.publicRpcUrls;
  const sender =
    command === "submit"
      ? createContractSender({ rpcUrl, privateKey: requiredEnv("PLAYER_PRIVATE_KEY") })
      : null;
  const reads = sender ?? createReadClient({ rpcUrl });
  const source = sec
    ? createEdgarSource({
        fetchJson: createSecFetch(secUserAgent()),
        today: () => Math.floor(Date.now() / 86_400_000),
      })
    : createSnapshotSource({
        async load(cik) {
          const response = await fetch(`${site}/filings/${cik}.json`, {
            signal: AbortSignal.timeout(30_000),
          });
          if (!response.ok) throw new CliError(`Snapshot request failed (HTTP ${response.status}).`);
          return response.json();
        },
      });
  const result = await checkClaim(
    {
      source,
      trees: createMerkleTreeBuilder(),
      registry: createRegistryReader({ ...reads, address: BASE_SEPOLIA.factRegistry }),
      companies: { find: findCompany },
      gate: createThesisGateReader({ ...reads, address: BASE_SEPOLIA.thesisGate }),
    },
    claim,
  );
  if (!result.ok) {
    printJson({ ok: false, ticker, cik, reason: result.reason });
    return 1;
  }

  const { accession, version, mask, reason, actualBps, pair, exact, evidence } = result;
  const checked = { mask, reason, actualBps, accession, version };
  const output = {
    ok: true,
    ticker,
    cik,
    current: pair?.current ?? null,
    prior: pair?.prior ?? null,
    exact,
    gate: BASE_SEPOLIA.thesisGate,
  };
  if (!sender) {
    printJson({ ...output, ...checked });
    return 0;
  }

  const arena = createArenaDirect({ ...sender, address: BASE_SEPOLIA.arena });
  let tx: Hex | undefined;
  try {
    tx = await arena.submitDirect(cik, evidence);
    const receipt = await sender.getTransactionReceipt(tx);
    const stored = await arena.resolvedDirectAttempt(receipt, sender.address, cik);
    printJson({
      ...output,
      mask: stored.mask,
      reason: stored.reason,
      actualBps: stored.actualBps,
      accession: stored.accession,
      version: stored.version,
      checked,
      tx,
      attempt: stored.id.toString(),
      receipt: `${site}/a/${stored.id}`,
    });
  } catch (error) {
    if (error instanceof UnconfirmedTransaction || error instanceof TransactionReverted) tx ??= error.hash;
    if (!tx) throw error;
    printJson({ ok: false, ticker, cik, tx, attempt: null, receipt: null, error: formatCliError(error) });
    return 1;
  }
  return 0;
}
