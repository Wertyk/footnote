import type { NoteStore, PendingNote, SubmitNoteResult } from "@footnote/application";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../src/app.ts";
import { createOperator } from "../src/operator.ts";

const note: PendingNote = { id: 7n, note: "Revenue grew", salt: `0x${"ab".repeat(32)}` };
const resolved: SubmitNoteResult = { status: "RESOLVED", tx: "0xbeef" };
const queued: SubmitNoteResult = { status: "QUEUED", reason: "TEMPORARY_FAILURE" };

type Submit = Parameters<typeof createOperator>[0]["submitNote"];

function setup(run: Submit) {
  const stored = new Map<bigint, PendingNote & { savedAt: number }>();
  const tasks: Promise<unknown>[] = [];
  const log = vi.fn<(event: Record<string, unknown>) => void>();
  const scheduleAlarm = vi.fn(async (_delayMs: number) => {});
  const submitNote = vi.fn(run);
  const retryResolution = vi.fn(async () => "resolved" as const);
  const notes: NoteStore & { has(id: bigint): boolean } = {
    save: async (entry, savedAt) => void stored.set(entry.id, { ...entry, savedAt }),
    list: async (limit) => [...stored.values()].slice(0, limit),
    tried: async () => {},
    remove: vi.fn<NoteStore["remove"]>(async (id) => void stored.delete(id)),
    has: (id) => stored.has(id),
  };
  const operator = createOperator({
    submitNote,
    async retryPending(_onFailure, withAttempt) {
      const result = { resolved: 0, voided: 0, dropped: 0, kept: 0, failed: 0 };
      for (const entry of await notes.list(20)) {
        const outcome = await withAttempt(entry.id, async () => {
          const status = await retryResolution();
          await notes.remove(entry.id);
          return status;
        });
        result[outcome]++;
      }
      return result;
    },
    notes,
    queued: async () => stored.size,
    dripGas: async () => ({ status: "ENOUGH" }),
    networkSecret: async () => "secret",
    clock: { now: () => 0 },
    scheduleAlarm,
    waitUntil: (task) => tasks.push(task),
    log,
  });
  const app = createApp({ operator: () => operator, log });
  const request = async () =>
    app.request("/api/attempts", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ...note, id: note.id.toString() }),
    });
  return { operator, request, notes, tasks, log, scheduleAlarm, submitNote, retryResolution };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("дедлайн HTTP для отправки заметки", () => {
  it("в 25 секунд возвращает 202, держит попытку в полёте и убирает заметку после успеха", async () => {
    const finish = Promise.withResolvers<SubmitNoteResult>();
    const s = setup(async (_note, _onFailure, onVerified) => {
      onVerified();
      return finish.promise;
    });
    const received = vi.fn<(response: Response) => void>();
    const response = s.request();
    void response.then(received);

    await vi.advanceTimersByTimeAsync(24_999);
    expect(received).not.toHaveBeenCalled();
    expect(await s.notes.list(20)).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(received).toHaveBeenCalledOnce();
    expect((await response).status).toBe(202);
    expect(await (await response).json()).toEqual(queued);
    expect(await s.notes.list(20)).toEqual([{ ...note, savedAt: 0 }]);
    expect(s.scheduleAlarm).toHaveBeenCalledExactlyOnceWith(60_000);

    await s.operator.alarm();
    expect(s.retryResolution).not.toHaveBeenCalled();
    await expect(s.operator.submit(note)).resolves.toEqual(queued);
    expect(s.submitNote).toHaveBeenCalledOnce();

    expect(s.tasks).toHaveLength(1);
    finish.resolve(resolved);
    await Promise.all(s.tasks);
    expect(await s.notes.list(20)).toEqual([]);
    expect(s.notes.remove).toHaveBeenCalledExactlyOnceWith(note.id, note.salt);
  });

  it("сохраняет заметку при сбое после дедлайна и журналирует причину один раз", async () => {
    const finish = Promise.withResolvers<void>();
    const s = setup(async (_note, onFailure, onVerified) => {
      onVerified();
      await finish.promise;
      onFailure(note.id, new TypeError("RPC failed"));
      return queued;
    });
    const response = s.operator.submit(note);
    await vi.advanceTimersByTimeAsync(25_000);
    await expect(response).resolves.toEqual(queued);
    finish.resolve();
    await Promise.all(s.tasks);

    expect(await s.notes.list(20)).toEqual([{ ...note, savedAt: 0 }]);
    expect(s.log).toHaveBeenCalledExactlyOnceWith({ event: "submit", id: "7", errors: ["TypeError"] });
    await s.operator.alarm();
    expect(s.retryResolution).toHaveBeenCalledOnce();
  });

  it("отвечает в дедлайн после сохранения заметки, пока ставится будильник", async () => {
    const finish = Promise.withResolvers<SubmitNoteResult>();
    const alarmScheduled = Promise.withResolvers<void>();
    const s = setup(async (_note, _onFailure, onVerified) => {
      onVerified();
      return finish.promise;
    });
    s.scheduleAlarm.mockReturnValueOnce(alarmScheduled.promise);
    const received = vi.fn<(result: SubmitNoteResult) => void>();
    void s.operator.submit(note).then(received);
    await vi.advanceTimersByTimeAsync(25_000);

    expect(await s.notes.list(20)).toEqual([{ ...note, savedAt: 0 }]);
    expect(received).toHaveBeenCalledExactlyOnceWith(queued);
    alarmScheduled.resolve();
    finish.resolve(resolved);
    await Promise.all(s.tasks);
  });

  it("не сохраняет непроверенную заметку по таймауту", async () => {
    const finish = Promise.withResolvers<SubmitNoteResult>();
    const s = setup(async () => finish.promise);
    const response = s.request();
    await vi.advanceTimersByTimeAsync(25_000);
    expect((await response).status).toBe(500);
    expect(await s.notes.list(20)).toEqual([]);
    expect(s.scheduleAlarm).not.toHaveBeenCalled();
    finish.resolve({ status: "COMMITMENT_MISMATCH" });
    await Promise.all(s.tasks);
  });

  it("ожидает активный повтор по тому же id перед новой попыткой", async () => {
    const finish = Promise.withResolvers<"resolved">();
    const s = setup(async () => ({ status: "NOT_PENDING" }));
    s.retryResolution.mockReturnValueOnce(finish.promise);
    await s.notes.save(note, 0);
    const alarm = s.operator.alarm();
    await vi.advanceTimersByTimeAsync(0);
    expect(s.retryResolution).toHaveBeenCalledOnce();

    const submitted = s.operator.submit(note);
    await vi.advanceTimersByTimeAsync(0);
    expect(s.submitNote).not.toHaveBeenCalled();
    finish.resolve("resolved");
    await alarm;
    await expect(submitted).resolves.toEqual({ status: "NOT_PENDING" });
  });
});
