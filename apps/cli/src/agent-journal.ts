import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { mkdir, open, rm } from "node:fs/promises";
import { dirname } from "node:path";
import type { AgentJournal, AnalystRun } from "@footnote/application";
import { CliError } from "./errors.ts";
import { isDecision, isObject, parseJsonLine } from "./eval-journal.ts";
import { readFileIfPresent } from "./files.ts";

function hasCode(error: unknown, code: string): boolean {
  return error instanceof Error && "code" in error && error.code === code;
}

function pidOf(record: string): number | null {
  const pid = Number(record.split(" ", 1)[0]);
  return Number.isInteger(pid) && pid > 0 && pid <= 2_147_483_647 ? pid : null;
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if (hasCode(error, "ESRCH")) return false;
    if (hasCode(error, "EPERM")) return true;
    throw error;
  }
}

async function recoverDeadLock(path: string): Promise<boolean> {
  let file: Awaited<ReturnType<typeof open>>;
  try {
    file = await open(path, constants.O_RDWR | constants.O_APPEND);
  } catch (error) {
    if (hasCode(error, "ENOENT")) return true;
    if (hasCode(error, "EACCES") || hasCode(error, "EPERM")) return false;
    throw error;
  }
  try {
    const [owner = ""] = (await file.readFile("utf8")).split("\n", 1);
    const pid = pidOf(owner.trim());
    if (pid === null || isAlive(pid)) return false;

    // The first live recovery claim can unlink this stale file. A later claimant
    // must not unlink a replacement lock that was created in its place.
    const claim = `${process.pid} ${randomUUID()}`;
    const row = `\n${claim}\n`;
    const { bytesWritten } = await file.write(row);
    if (bytesWritten !== Buffer.byteLength(row)) return false;
    const contents = await readFileIfPresent(path);
    if (!contents) return true;
    const firstLive = contents
      .toString("utf8")
      .split("\n")
      .find((record) => {
        const claimant = pidOf(record.trim());
        return claimant !== null && isAlive(claimant);
      });
    if (firstLive !== claim) return false;
    await rm(path, { force: true });
    return true;
  } finally {
    await file.close();
  }
}

export async function lockAgentJournal(path: string): Promise<() => Promise<void>> {
  const lock = `${path}.lock`;
  await mkdir(dirname(lock), { recursive: true });
  for (;;) {
    const file = await open(lock, "wx").catch((error: unknown) => {
      if (hasCode(error, "EEXIST")) return null;
      throw error;
    });
    if (!file) {
      if (await recoverDeadLock(lock)) continue;
      throw new CliError(`Agent journal is locked (${lock}).`);
    }
    try {
      try {
        await file.writeFile(`${process.pid}\n`);
      } finally {
        await file.close();
      }
    } catch (error) {
      await rm(lock, { force: true });
      throw error;
    }
    return () => rm(lock, { force: true });
  }
}

function isRun(value: unknown): value is AnalystRun {
  if (
    !isObject(value) ||
    !isObject(value.answer) ||
    !isDecision(value.answer.decision) ||
    typeof value.answer.reason !== "string" ||
    typeof value.modelId !== "string" ||
    typeof value.promptId !== "string" ||
    typeof value.transcript !== "string"
  ) {
    return false;
  }
  const { growthPct, currentValue, priorValue } = value.answer;
  return [growthPct, currentValue, priorValue].every(
    (field) => field === undefined || (typeof field === "number" && Number.isFinite(field)),
  );
}

export async function createAgentJournal(path: string): Promise<AgentJournal> {
  const records = new Map<string, AnalystRun>();
  const contents = await readFileIfPresent(path);
  let length = contents ? contents.lastIndexOf(10) + 1 : 0;
  if (contents) {
    let line = 1;
    for (let offset = 0; offset < length; line++) {
      const newline = contents.indexOf(10, offset);
      const record = parseJsonLine(contents.subarray(offset, newline));
      if (!isObject(record) || typeof record.key !== "string" || !isRun(record.run)) {
        throw new CliError(`Invalid agent journal record on line ${line}.`);
      }
      if (!records.has(record.key)) records.set(record.key, record.run);
      offset = newline + 1;
    }
    if (length < contents.length) {
      const file = await open(path, "r+");
      try {
        await file.truncate(length);
        await file.sync();
      } finally {
        await file.close();
      }
    }
  }

  let writes = Promise.resolve();
  let needsRecovery = false;
  return {
    judged: async (key) => records.get(key) ?? null,
    remember(key, run) {
      const write = writes.then(async () => {
        if (records.has(key)) return;
        await mkdir(dirname(path), { recursive: true });
        const row = `${JSON.stringify({ key, run })}\n`;
        const file = await open(path, "a");
        try {
          if (needsRecovery) await file.truncate(length);
          needsRecovery = true;
          await file.writeFile(row);
          await file.sync();
          needsRecovery = false;
          length += Buffer.byteLength(row);
          records.set(key, run);
        } finally {
          await file.close();
        }
      });
      writes = write.catch(() => undefined);
      return write;
    },
  };
}
