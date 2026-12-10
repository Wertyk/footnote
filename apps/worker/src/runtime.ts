import { dripGas, retryPending, submitNote, sweepExpired } from "@footnote/application";
import { BASE_SEPOLIA } from "@footnote/contracts-abi";
import { findCompany } from "@footnote/domain";
import {
  createArenaGateway,
  createArenaHasher,
  createArenaReader,
  createContractSender,
  createGasTank,
  createMerkleTreeBuilder,
  createOllamaAnalyst,
  createRegistryReader,
  createResolutionSigner,
  createSnapshotSource,
} from "@footnote/infrastructure";
import { type Hex, isHex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { describeError, type Log } from "./logging.ts";
import { createOperator } from "./operator.ts";
import {
  createDecisionStore,
  createDripLedger,
  createNetworkSecretStore,
  createNoteStore,
  createSweepStore,
  resetArenaState,
  type Sql,
} from "./stores.ts";

type RuntimeConfig = {
  rpcUrl: string;
  privateKey: Hex;
  ollamaApiKey: string;
  ollamaModel: string;
};

type RuntimeVariable = "BASE_SEPOLIA_RPC_URL" | "ANALYST_PRIVATE_KEY" | "OLLAMA_API_KEY" | "OLLAMA_MODEL";

export class ConfigurationError extends Error {
  constructor(variable: string) {
    super(`Invalid or missing ${variable}`);
  }
}

function requiredVariable(value: string | undefined, variable: RuntimeVariable): string {
  const trimmed = value?.trim();
  if (!trimmed) throw new ConfigurationError(variable);
  return trimmed;
}

export function readRuntimeConfig(env: Partial<Record<RuntimeVariable, string>>): RuntimeConfig {
  const rpcUrl = requiredVariable(env.BASE_SEPOLIA_RPC_URL, "BASE_SEPOLIA_RPC_URL");
  if (!URL.canParse(rpcUrl) || !["http:", "https:"].includes(new URL(rpcUrl).protocol)) {
    throw new ConfigurationError("BASE_SEPOLIA_RPC_URL");
  }
  const privateKey = requiredVariable(env.ANALYST_PRIVATE_KEY, "ANALYST_PRIVATE_KEY");
  if (!isHex(privateKey, { strict: true }) || privateKey.length !== 66) {
    throw new ConfigurationError("ANALYST_PRIVATE_KEY");
  }
  const ollamaApiKey = requiredVariable(env.OLLAMA_API_KEY, "OLLAMA_API_KEY");
  const ollamaModel = requiredVariable(env.OLLAMA_MODEL, "OLLAMA_MODEL");
  return { rpcUrl, privateKey, ollamaApiKey, ollamaModel };
}

function analystAccount(privateKey: Hex) {
  try {
    return privateKeyToAccount(privateKey);
  } catch {
    throw new ConfigurationError("ANALYST_PRIVATE_KEY");
  }
}

/** Свой узел первым. Публичный ставится на место из общего списка: sepolia.base.org из облака отвечает 429. */
export function rpcUrls(configured: string): string[] {
  const shared: readonly string[] = BASE_SEPOLIA.publicRpcUrls;
  return shared.includes(configured) ? [...shared] : [configured, ...shared];
}

export function createRuntime({
  config,
  sql,
  loadSnapshot,
  scheduleAlarm,
  waitUntil = () => {},
  log,
}: {
  config: RuntimeConfig;
  sql: Sql;
  loadSnapshot: (cik: number) => Promise<unknown>;
  scheduleAlarm: (delayMs: number) => Promise<void>;
  waitUntil?: (task: Promise<unknown>) => void;
  log: Log;
}) {
  const { rpcUrl, privateKey, ollamaApiKey, ollamaModel } = config;
  const account = analystAccount(privateKey);
  const sender = createContractSender({
    rpcUrl: rpcUrls(rpcUrl),
    privateKey,
  });
  const clock = { now: () => Math.floor(Date.now() / 1_000) };
  const { chainId, arena: arenaAddress, factRegistry } = BASE_SEPOLIA;
  const notes = createNoteStore(sql);
  const decisions = createDecisionStore(sql);
  const networkSecret = createNetworkSecretStore(sql);
  const sweepStore = createSweepStore(sql);
  resetArenaState(sql, arenaAddress);
  const sweepState = sweepStore.load();
  let { cursor, more, revisit } = sweepState;
  const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
  const chainReads = {
    readContract: sender.readContract,
    getChainId: sender.getChainId,
    expectedChainId: chainId,
  };
  const reader = createArenaReader({ address: arenaAddress, ...chainReads });
  const ports = {
    arena: createArenaGateway({
      address: arenaAddress,
      ...chainReads,
      send: sender.send,
      pause,
    }),
    registry: createRegistryReader({ address: factRegistry, ...chainReads }),
    signer: createResolutionSigner({ account, arena: arenaAddress, chainId }),
    source: createSnapshotSource({ load: loadSnapshot }),
    trees: createMerkleTreeBuilder(),
    analyst: createOllamaAnalyst({
      apiKey: ollamaApiKey,
      model: ollamaModel,
      baseUrl: "https://ollama.com",
      fetch: (input, init) => globalThis.fetch(input, init),
    }),
    hasher: createArenaHasher(),
    companies: { find: findCompany },
    clock,
    pause,
    notes,
    decisions,
  };
  const tank = createGasTank({
    address: sender.address,
    getBalance: sender.getBalance,
    sendTransaction: sender.sendValue,
  });

  const operator: ReturnType<typeof createOperator> = createOperator({
    submitNote: (note, onFailure, onVerified) => submitNote(ports, note, onFailure, onVerified),
    retryPending: (onFailure, withAttempt) => retryPending(ports, onFailure, withAttempt),
    lastSweepAt: sweepState.lastSweepAt ?? -Infinity,
    sweepRemaining: more ?? false,
    async sweep() {
      const startedAt = clock.now();
      sweepStore.save(cursor, startedAt, more, revisit);
      let savedPage = false;
      const result = await sweepExpired(
        {
          clock,
          reader,
          arena: {
            async expire(id) {
              const hash = await ports.arena.expire(id);
              const attempt = await ports.arena.attempt(id);
              if (attempt.status === "VOID") await decisions.remove(id, attempt.commitment);
              return hash;
            },
          },
          withAttempt: operator.runIfIdle,
          async onTerminal({ id, commitment }) {
            await operator.runIfIdle(id, () => decisions.remove(id, commitment));
          },
          revisit,
          saveCursor(next, hasMore, earliest) {
            sweepStore.save(next, startedAt, hasMore, earliest);
            cursor = next;
            more = hasMore ? true : undefined;
            revisit = earliest;
            savedPage = true;
          },
        },
        cursor,
        (id, error) => log({ event: "expire", id: id.toString(), ...describeError(error) }),
      );
      if (!savedPage && more) {
        sweepStore.save(result.cursor, startedAt);
        cursor = result.cursor;
        more = undefined;
        revisit = undefined;
      }
      return { expired: result.expired, failed: result.failed, more: result.more };
    },
    notes,
    queued: async () => notes.count(),
    hasUntried: notes.hasUntried,
    dripGas: (player, network, now) =>
      dripGas(
        {
          clock: { now: () => now },
          tank,
          ledger: createDripLedger(sql, { network, networkLimit: 5 }),
        },
        player,
      ),
    networkSecret,
    clock,
    scheduleAlarm,
    waitUntil,
    log,
  });
  return operator;
}
