import {
  type Clock,
  type DripGasResult,
  type Hex,
  type NoteStore,
  type PendingNote,
  type RetryPendingResult,
  type RunPendingAttempt,
  retryBatchSize,
  type SubmitNoteResult,
} from "@footnote/application";
import { bytesToHex } from "viem";
import type { Operator } from "./app.ts";
import { describeError, type Log } from "./logging.ts";

const retryDelayMs = 60_000;
const backlogDelayMs = 1_000;
const sweepIntervalSeconds = 600;
const submitTimeoutMs = 25_000;
const submitLimit = 40;
const attemptSubmitLimit = 3;
const temporaryFailure = { status: "QUEUED", reason: "TEMPORARY_FAILURE" } satisfies SubmitNoteResult;

type OnFailure = (id: bigint, error: unknown) => void;
type Sweep = () => Promise<{ expired: number; failed: number; more?: boolean }>;

class SubmitVerificationTimeout extends Error {}

export function createSerial() {
  let tail = Promise.resolve();
  return <T>(run: () => Promise<T>): Promise<T> => {
    const next = tail.then(run);
    tail = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  };
}

function networkOf(ip: string): string {
  if (!ip.includes(":")) return ip;
  if (!/^[0-9a-f:.]+$/i.test(ip)) throw new Error("Invalid source IP");

  const address = new URL(`http://[${ip}]/`).hostname.slice(1, -1);
  const [head = "", tail] = address.split("::");
  const words = head ? head.split(":") : [];
  if (tail !== undefined) {
    const end = tail ? tail.split(":") : [];
    while (words.length + end.length < 8) words.push("0");
    words.push(...end);
  }
  if (words.slice(0, 6).join(":") === "0:0:0:0:0:ffff") {
    return words
      .slice(6)
      .flatMap((word) => {
        const n = Number.parseInt(word, 16);
        return [n >> 8, n & 255];
      })
      .join(".");
  }
  return `${words.slice(0, 4).join(":")}/64`;
}

async function networkLabel(ip: string, secret: string | Uint8Array): Promise<string> {
  const encoder = new TextEncoder();
  const bytes = typeof secret === "string" ? encoder.encode(secret) : secret;
  const key = await crypto.subtle.importKey("raw", bytes, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const digest = await crypto.subtle.sign("HMAC", key, encoder.encode(networkOf(ip)));
  return bytesToHex(new Uint8Array(digest)).slice(2);
}

export function createOperator({
  submitNote,
  retryPending,
  sweep,
  lastSweepAt = -Infinity,
  sweepRemaining = false,
  notes,
  queued,
  hasUntried,
  dripGas,
  networkSecret,
  clock,
  scheduleAlarm,
  waitUntil = () => {},
  log,
}: {
  submitNote: (note: PendingNote, onFailure: OnFailure, onVerified: () => void) => Promise<SubmitNoteResult>;
  retryPending: (onFailure: OnFailure, withAttempt: RunPendingAttempt) => Promise<RetryPendingResult>;
  sweep?: Sweep;
  lastSweepAt?: number;
  sweepRemaining?: boolean;
  notes?: Pick<NoteStore, "save" | "remove"> &
    Partial<Pick<NoteStore, "tried">> & { has(id: bigint): boolean };
  queued: () => Promise<number>;
  hasUntried?: () => boolean;
  dripGas: (player: Hex, network: string, now: number) => Promise<DripGasResult>;
  networkSecret: (day: number) => Promise<string | Uint8Array>;
  clock: Clock;
  scheduleAlarm: (delayMs: number) => Promise<void>;
  waitUntil?: (task: Promise<unknown>) => void;
  log: Log;
}): Operator & {
  alarm(): Promise<void>;
  runIfIdle<T>(id: bigint, run: () => Promise<T>): Promise<T | undefined>;
} {
  const inFlight = new Map<string, Promise<SubmitNoteResult>>();
  const submissionsById = new Map<bigint, number>();
  const attempts = new Map<bigint, Promise<unknown>>();
  let sweeping = false;

  function runAttempt<T>(id: bigint, run: () => Promise<T>): Promise<T> {
    const previous = attempts.get(id) ?? Promise.resolve();
    const pending = previous.then(run, run).finally(() => {
      if (attempts.get(id) === pending) attempts.delete(id);
    });
    attempts.set(id, pending);
    return pending;
  }

  const onFailure: OnFailure = (id, error) =>
    log({ event: "submit", id: id.toString(), ...describeError(error) });

  async function retry() {
    try {
      let busy = 0;
      const result = await retryPending(
        (id, error) => log({ event: "retry", id: id.toString(), ...describeError(error) }),
        async (id, run) => {
          if (attempts.has(id)) {
            busy++;
            await notes?.tried?.(id, clock.now());
            return "kept";
          }
          if (notes && !notes.has(id)) return "dropped";
          return runAttempt(id, run);
        },
      );
      log({ event: "alarm", ...result });
      return (
        busy < retryBatchSize &&
        Object.values(result).reduce((total, count) => total + count, 0) >= retryBatchSize
      );
    } catch (error) {
      log({ event: "alarm", ...describeError(error) });
      return false;
    }
  }

  return {
    async runIfIdle(id, run) {
      if (attempts.has(id)) return undefined;
      return runAttempt(id, run);
    },
    submit(note) {
      const key = JSON.stringify([note.id.toString(), note.note, note.salt]);
      const existing = inFlight.get(key);
      if (existing) return existing;
      const submitted = submissionsById.get(note.id) ?? 0;
      if (inFlight.size >= submitLimit || submitted >= attemptSubmitLimit) {
        return Promise.resolve({ status: "BUSY" });
      }
      submissionsById.set(note.id, submitted + 1);
      const deadline = Promise.withResolvers<SubmitNoteResult>();
      let verified = false;
      let queuedAtDeadline: Promise<boolean> | undefined;
      const failDeadline = (error: unknown) => {
        onFailure(note.id, error);
        deadline.reject(error);
        return false;
      };
      const timer = setTimeout(() => {
        if (!verified || !notes) {
          failDeadline(new SubmitVerificationTimeout("Attempt verification exceeded 25 seconds"));
          return;
        }
        queuedAtDeadline = notes
          .save(note, clock.now())
          .then(() => {
            deadline.resolve(temporaryFailure);
            return scheduleAlarm(retryDelayMs);
          })
          .then(() => true, failDeadline);
      }, submitTimeoutMs);

      const pending = runAttempt(note.id, async () => {
        try {
          const result = await submitNote(note, onFailure, () => {
            verified = true;
          });
          clearTimeout(timer);
          // A deadline save can still be in progress when the resolution succeeds.
          const alreadyQueued = await queuedAtDeadline;
          if (result.status === "RESOLVED" && queuedAtDeadline) await notes?.remove(note.id, note.salt);
          if (result.status === "QUEUED" && !alreadyQueued) await scheduleAlarm(retryDelayMs);
          return result;
        } catch (error) {
          onFailure(note.id, error);
          throw error;
        } finally {
          clearTimeout(timer);
          await queuedAtDeadline;
        }
      }).finally(() => {
        inFlight.delete(key);
        const remaining = (submissionsById.get(note.id) ?? 1) - 1;
        if (remaining === 0) submissionsById.delete(note.id);
        else submissionsById.set(note.id, remaining);
      });
      const response = Promise.race([pending, deadline.promise]);
      inFlight.set(key, response);
      waitUntil(pending.catch(() => undefined));
      return response;
    },
    async drip(player, ip) {
      try {
        const now = clock.now();
        const day = Math.floor(now / 86_400);
        const network = await networkLabel(ip, await networkSecret(day));
        return await dripGas(player, network, now);
      } catch (error) {
        log({ event: "drip", ...describeError(error) });
        throw error;
      }
    },
    async alarm() {
      let fullBatch = false;
      try {
        fullBatch = await retry();
        if (!sweep || sweeping) return;
        const now = clock.now();
        const interval = sweepRemaining ? retryDelayMs / 1_000 : sweepIntervalSeconds;
        if (now < lastSweepAt + interval) return;
        lastSweepAt = now;
        sweeping = true;
        try {
          const result = await sweep();
          sweepRemaining = result.more ?? false;
          log({ event: "sweep", ...result });
        } catch (error) {
          log({ event: "sweep", ...describeError(error) });
        } finally {
          sweeping = false;
        }
      } finally {
        const count = await queued().catch((error: unknown) => {
          if (!sweep) throw error;
          log({ event: "alarm", ...describeError(error) });
          return 1;
        });
        if (count > 0 && fullBatch && hasUntried?.()) await scheduleAlarm(backlogDelayMs);
        else if (count > 0 || sweepRemaining) await scheduleAlarm(retryDelayMs);
        else if (sweep) await scheduleAlarm(sweepIntervalSeconds * 1_000);
      }
    },
  };
}
