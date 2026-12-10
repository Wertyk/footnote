import type { ArenaExpirer, NoteStore, PendingNote } from "./arena-server-ports.ts";
import {
  RESOLVE_WINDOW,
  type ResolveAttemptPorts,
  type ResolveAttemptResult,
  resolveAttempt,
} from "./resolve-attempt.ts";

export type SubmitNotePorts = ResolveAttemptPorts & { notes: NoteStore };

type QueueReason = "ANALYST_UNAVAILABLE" | "NOT_PUBLISHED" | "SOURCE_MISMATCH";

export type SubmitNoteResult =
  | Exclude<ResolveAttemptResult, { status: QueueReason }>
  | { status: "BUSY" }
  | { status: "QUEUED"; reason: QueueReason | "TEMPORARY_FAILURE" };

export async function submitNote(
  ports: SubmitNotePorts,
  note: PendingNote,
  onFailure?: (id: bigint, error: unknown) => void,
  onVerified?: () => void,
): Promise<SubmitNoteResult> {
  let verified = false;
  let result: ResolveAttemptResult;
  try {
    result = await resolveAttempt(ports, note, () => {
      verified = true;
      onVerified?.();
    });
  } catch (error) {
    if (!verified) throw error;
    onFailure?.(note.id, error);
    await ports.notes.save(note, ports.clock.now());
    return { status: "QUEUED", reason: "TEMPORARY_FAILURE" };
  }
  switch (result.status) {
    case "ANALYST_UNAVAILABLE":
    case "NOT_PUBLISHED":
    case "SOURCE_MISMATCH":
      await ports.notes.save(note, ports.clock.now());
      return { status: "QUEUED", reason: result.status };
    case "RESOLVED":
      await ports.notes.remove(note.id, note.salt);
      return result;
    default:
      return result;
  }
}

export type RetryPendingPorts = SubmitNotePorts & { arena: ArenaExpirer };

type RetryOutcome = "resolved" | "voided" | "dropped" | "kept";

export type RetryPendingResult = Record<RetryOutcome | "failed", number>;

export type RunPendingAttempt = (id: bigint, run: () => Promise<RetryOutcome>) => Promise<RetryOutcome>;

const noteLifetime = 7_200;
export const retryBatchSize = 20;

async function retryNote(
  ports: RetryPendingPorts,
  note: PendingNote & { savedAt: number },
): Promise<RetryOutcome> {
  const { arena, clock, decisions, hasher } = ports;
  const attempt = await arena.attempt(note.id);
  const now = clock.now();
  const tooOld = now - note.savedAt >= noteLifetime;
  if (attempt.status === "NONE") return tooOld ? "dropped" : "kept";
  const matches =
    hasher.commitment(attempt.player, note.salt, note.note).toLowerCase() ===
    attempt.commitment.toLowerCase();
  if (!matches) return tooOld ? "dropped" : "kept";
  if (attempt.status !== "PENDING") {
    await decisions.remove(note.id, attempt.commitment);
    return "dropped";
  }
  if (now > attempt.committedAt + RESOLVE_WINDOW) {
    await arena.expire(note.id);
    await decisions.remove(note.id, attempt.commitment);
    return "voided";
  }

  const result = await resolveAttempt(ports, note);
  switch (result.status) {
    case "RESOLVED":
      return "resolved";
    case "NOT_PENDING": {
      const latest = await arena.attempt(note.id);
      return (latest.status === "RESOLVED" || latest.status === "VOID") &&
        (tooOld ||
          (latest.player.toLowerCase() === attempt.player.toLowerCase() &&
            latest.commitment.toLowerCase() === attempt.commitment.toLowerCase()))
        ? "dropped"
        : "kept";
    }
    case "COMMITMENT_MISMATCH":
      return "kept";
    case "BAD_NOTE":
    case "UNKNOWN_COMPANY":
      await decisions.remove(note.id, attempt.commitment);
      return "dropped";
    default:
      return "kept";
  }
}

export async function retryPending(
  ports: RetryPendingPorts,
  onFailure: (id: bigint, error: unknown) => void = () => {},
  withAttempt: RunPendingAttempt = (_id, run) => run(),
): Promise<RetryPendingResult> {
  const { notes } = ports;
  const pending = (await notes.list(retryBatchSize)).slice(0, retryBatchSize);
  const result = { resolved: 0, voided: 0, dropped: 0, kept: 0, failed: 0 };
  for (const note of pending) {
    try {
      const outcome = await withAttempt(note.id, async () => {
        await notes.tried(note.id, ports.clock.now());
        const status = await retryNote(ports, note);
        if (status !== "kept") await notes.remove(note.id, note.salt);
        return status;
      });
      result[outcome]++;
    } catch (error) {
      result.failed++;
      onFailure(note.id, error);
    }
  }
  return result;
}
