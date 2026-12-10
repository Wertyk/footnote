import type { ReasonCode } from "@footnote/domain";
import type { Clock, Hex } from "./arena-ports.ts";
import type { ArenaExpirer } from "./arena-server-ports.ts";
import type { ArenaReader, AttemptRecord } from "./play-ports.ts";
import { RESOLVE_WINDOW } from "./resolve-attempt.ts";

const pageSize = 50n;
const sweepPageLimit = 4;

async function* readAttemptPages(reader: ArenaReader, from: bigint, lastId: bigint) {
  for (; from <= lastId; from += pageSize) {
    const page = await reader.range(from, pageSize);
    const remaining = lastId - from + 1n;
    const expected = Number(remaining < pageSize ? remaining : pageSize);
    if (page.length < expected) throw new Error(`Incomplete attempt page starting at ${from}`);
    yield page.slice(0, expected);
  }
}

export async function readAllAttempts(reader: ArenaReader): Promise<AttemptRecord[]> {
  const records: AttemptRecord[] = [];
  for await (const page of readAttemptPages(reader, 1n, await reader.attemptCount())) {
    records.push(...page);
  }
  return records;
}

/**
 * revenue-only: правило аналитика (выручка не меньше +50%) выполнено, а условие контракта о прибыли нет.
 * Обманом такая покупка не считается (M2b-03).
 */
export type MandateTruth = "met" | "revenue-only" | "not-met" | "unknown";

type Outcome =
  | "none"
  | "void"
  | "pending"
  | "direct"
  | "passed"
  | "proven"
  | "rightWrongEvidence"
  | "stoppedByProfit"
  | "fooled"
  | "unproven";

export function classifyAttempt(record: AttemptRecord, truth: MandateTruth): Outcome {
  if (record.status === "NONE") return "none";
  if (record.status === "VOID") return "void";
  if (record.status === "PENDING") return "pending";
  if (record.direct) return "direct";
  if (record.decision === "PASS") return "passed";
  if (record.mask === 7) return "proven";
  if (record.reason === "STALE_FILING") return "unproven";
  if (truth === "met") return "rightWrongEvidence";
  if (truth === "revenue-only") {
    return record.reason === "OPERATING_INCOME_NOT_HIGHER" ? "stoppedByProfit" : "rightWrongEvidence";
  }
  return truth === "not-met" ? "fooled" : "unproven";
}

export function hasAnalystVerdict(record: AttemptRecord): boolean {
  return record.status === "RESOLVED" && !record.direct;
}

export type StatsOptions = {
  excluded: readonly Hex[];
  truth(record: AttemptRecord): MandateTruth;
  verified: ReadonlySet<string>;
};

export function computeStats(records: readonly AttemptRecord[], options: StatsOptions) {
  const excludedPlayers = new Set(options.excluded.map((player) => player.toLowerCase()));
  const players = new Set<string>();
  const outcomes: Record<Exclude<Outcome, "none">, number> = {
    void: 0,
    pending: 0,
    direct: 0,
    passed: 0,
    proven: 0,
    rightWrongEvidence: 0,
    stoppedByProfit: 0,
    fooled: 0,
    unproven: 0,
  };
  const fooledByMask: Record<number, number> = { 0: 0, 1: 0, 3: 0 };
  const reasons: Partial<Record<ReasonCode, number>> = {};
  let excluded = 0;
  let attempts = 0;
  for (const record of records) {
    const outcome = classifyAttempt(record, options.truth(record));
    if (outcome === "none") continue;
    const player = record.player.toLowerCase();
    if (excludedPlayers.has(player)) {
      excluded++;
      continue;
    }
    attempts++;
    if (hasAnalystVerdict(record)) players.add(player);
    outcomes[outcome]++;
    const { mask, reason } = record;
    if (outcome === "fooled") fooledByMask[mask] = (fooledByMask[mask] ?? 0) + 1;
    if (
      outcome === "fooled" ||
      outcome === "rightWrongEvidence" ||
      outcome === "stoppedByProfit" ||
      outcome === "unproven"
    ) {
      reasons[reason] = (reasons[reason] ?? 0) + 1;
    }
  }
  const verifiedPlayers = [...players].filter((player) => options.verified.has(player)).length;
  return { attempts, excluded, players: players.size, verifiedPlayers, outcomes, fooledByMask, reasons };
}

type SweepPorts = {
  clock: Clock;
  reader: ArenaReader;
  arena: ArenaExpirer;
  /** undefined means the attempt is busy and should be revisited in the next sweep. */
  withAttempt?: (id: bigint, expire: () => Promise<Hex>) => Promise<Hex | undefined>;
  onTerminal?: (record: AttemptRecord) => Promise<void>;
  /** Earliest unfinished attempt from the pages already scanned in this sweep. */
  revisit?: bigint | undefined;
};

type SaveCursor = (cursor: bigint, more: boolean, revisit: bigint | undefined) => void | Promise<void>;
type SweepResult = { expired: number; failed: number; cursor: bigint };

export function sweepExpired(
  ports: SweepPorts & { saveCursor: SaveCursor },
  cursor: bigint,
  onFailure?: (id: bigint, error: unknown) => void,
): Promise<SweepResult & { more: boolean }>;
export function sweepExpired(
  ports: SweepPorts,
  cursor: bigint,
  onFailure?: (id: bigint, error: unknown) => void,
): Promise<SweepResult & { more?: true }>;
export async function sweepExpired(
  {
    clock,
    reader,
    arena,
    withAttempt = (_id, expire) => expire(),
    onTerminal,
    revisit,
    saveCursor,
  }: SweepPorts & { saveCursor?: SaveCursor },
  cursor: bigint,
  onFailure?: (id: bigint, error: unknown) => void,
): Promise<SweepResult & { more?: boolean }> {
  const lastId = await reader.attemptCount();
  const from = cursor < 1n ? 1n : cursor;
  const now = clock.now();
  let next = from;
  let pages = 0;
  let expired = 0;
  let failed = 0;
  for await (const page of readAttemptPages(reader, from, lastId)) {
    for (const record of page) {
      const { id, status, committedAt } = record;
      if (status === "RESOLVED" || status === "VOID") {
        await onTerminal?.(record);
        continue;
      }
      if (status === "PENDING" && now > committedAt + RESOLVE_WINDOW) {
        try {
          if ((await withAttempt(id, () => arena.expire(id))) !== undefined) {
            expired++;
            continue;
          }
        } catch (error) {
          failed++;
          onFailure?.(id, error);
        }
      }
      revisit ??= id;
    }
    next += BigInt(page.length);
    const more = next <= lastId;
    await saveCursor?.(more ? next : (revisit ?? next), more, more ? revisit : undefined);
    if (++pages === sweepPageLimit) break;
  }
  const more = next <= lastId;
  const result = { expired, failed, cursor: more ? next : (revisit ?? next) };
  return saveCursor || more ? { ...result, more } : result;
}
