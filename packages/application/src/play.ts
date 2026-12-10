import { isValidNote } from "./arena-note.ts";
import type { ArenaHasher, Clock } from "./arena-ports.ts";
import {
  type ArenaReader,
  type ArenaServer,
  type AttemptRecord,
  CommitRejected,
  type DraftStore,
  type PlayerDraft,
  type PlayerWallet,
  type PlayResult,
  type PlayStep,
  type SaltSource,
  type ServerStatus,
} from "./play-ports.ts";

export type PlayPorts = {
  wallet: PlayerWallet;
  hasher: Pick<ArenaHasher, "commitment">;
  salts: SaltSource;
  drafts: DraftStore;
  server: ArenaServer;
  reader: ArenaReader;
  clock: Clock;
  pause(ms: number): Promise<void>;
};

const retryDelaysMs = [500, 1_000, 2_000, 4_000];
const pollDelayMs = 1_500;
const pauseBudgetMs = 120_000;
const draftSearchPageSize = 200n;
const draftSearchPageLimit = 20;
const draftSearchClockSkew = 60;
const unmatchedDraftWait = 2 * 60 * 60;
const draftLifetime = 7 * 24 * 60 * 60;

function isFinalRefusal(status: ServerStatus): boolean {
  return (
    status === "COMMITMENT_MISMATCH" ||
    status === "UNKNOWN_COMPANY" ||
    status === "BAD_NOTE" ||
    status === "INVALID"
  );
}

function matchesDraft(record: AttemptRecord, draft: PlayerDraft): boolean {
  return (
    record.status !== "NONE" &&
    (draft.id === null || record.id === draft.id) &&
    record.player.toLowerCase() === draft.player.toLowerCase() &&
    record.cik === draft.cik &&
    record.commitment.toLowerCase() === draft.commitment.toLowerCase()
  );
}

async function finishDraft(
  { drafts }: PlayPorts,
  draft: PlayerDraft,
  record: AttemptRecord | undefined,
): Promise<PlayResult | undefined> {
  if ((record?.status === "RESOLVED" || record?.status === "VOID") && matchesDraft(record, draft)) {
    await drafts.remove(draft.commitment);
    return { status: record.status, record };
  }
  return undefined;
}

async function submitAndPoll(ports: PlayPorts, draft: PlayerDraft & { id: bigint }): Promise<PlayResult> {
  const { id, note, salt } = draft;
  let paused = 0;
  for (let send = 0; send <= retryDelaysMs.length; send++) {
    const status = await ports.server.submit({ id, note, salt }).catch((): ServerStatus => "ERROR");
    if (status === "REGION" || isFinalRefusal(status)) {
      return { status: "REFUSED", id, reason: status };
    }
    const delay = retryDelaysMs[send];
    if ((status !== "ERROR" && status !== "BUSY") || delay === undefined) break;
    await ports.pause(delay);
    paused += delay;
  }

  while (true) {
    const record = await ports.reader.attempt(id).catch(() => undefined);
    const result = await finishDraft(ports, draft, record);
    if (result) return result;
    if (paused + pollDelayMs > pauseBudgetMs) return { status: "WAITING", id };
    await ports.pause(pollDelayMs);
    paused += pollDelayMs;
  }
}

export async function playAttempt(
  ports: PlayPorts,
  { cik, note }: { cik: number; note: string },
  onStep: (step: PlayStep) => void,
): Promise<PlayResult> {
  if (!isValidNote(note)) return { status: "BAD_NOTE" };
  const { wallet, salts, hasher, drafts, clock } = ports;
  const player = wallet.address;
  const salt = salts.salt();
  const commitment = hasher.commitment(player, salt, note);
  const draft = { player, cik, note, salt, commitment, createdAt: clock.now(), id: null };
  await drafts.save(draft);

  onStep("SIGN");
  let id: bigint;
  try {
    ({ id } = await wallet.commit(cik, commitment));
  } catch (error) {
    if (error instanceof CommitRejected) await drafts.remove(commitment);
    throw error;
  }

  const committed = { ...draft, id };
  await drafts.save(committed);
  onStep("COMMITTED");
  onStep("THINKING");
  return submitAndPoll(ports, committed);
}

async function findCommittedDraft(
  reader: ArenaReader,
  draft: PlayerDraft,
): Promise<AttemptRecord | undefined> {
  const earliest = draft.createdAt - draftSearchClockSkew;
  let last = await reader.attemptCount();
  for (let page = 0; last > 0n && page < draftSearchPageLimit; page++) {
    const count = last < draftSearchPageSize ? last : draftSearchPageSize;
    const from = last - count + 1n;
    const records = await reader.range(from, count);
    const match = records.find((record) => matchesDraft(record, draft));
    if (match) return match;
    if (
      records.length &&
      records.every((record) => record.status !== "NONE" && record.committedAt < earliest)
    ) {
      break;
    }
    last = from - 1n;
  }
  return undefined;
}

async function resumeDraft(ports: PlayPorts, draft: PlayerDraft): Promise<PlayResult | undefined> {
  const { drafts, reader, clock } = ports;
  const record = draft.id === null ? await findCommittedDraft(reader, draft) : await reader.attempt(draft.id);
  const match = record && matchesDraft(record, draft) ? record : undefined;
  const age = clock.now() - draft.createdAt;
  if (age >= draftLifetime && match?.status !== "RESOLVED" && match?.status !== "VOID") {
    await drafts.remove(draft.commitment);
    return undefined;
  }
  if (!match) {
    if (draft.id !== null && age < unmatchedDraftWait) return { status: "WAITING", id: draft.id };
    return undefined;
  }

  const committed = { ...draft, id: match.id };
  if (draft.id === null) await drafts.save(committed);
  return (await finishDraft(ports, committed, match)) ?? submitAndPoll(ports, committed);
}

export async function resumeDrafts(ports: PlayPorts): Promise<PlayResult[]> {
  const player = ports.wallet.address;
  const normalizedPlayer = player.toLowerCase();
  const results: PlayResult[] = [];
  for (const draft of await ports.drafts.list(player)) {
    if (draft.player.toLowerCase() !== normalizedPlayer) continue;
    const result = await resumeDraft(ports, draft).catch(() => undefined);
    if (result) results.push(result);
  }
  return results;
}
