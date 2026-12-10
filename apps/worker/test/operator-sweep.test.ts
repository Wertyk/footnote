import { type PendingNote, retryBatchSize } from "@footnote/application";
import { expect, it, vi } from "vitest";
import { createOperator } from "../src/operator.ts";

const note: PendingNote = { id: 1n, note: "Circle", salt: "0xaa" };
const deps = {
  retryPending: async () => ({ resolved: 0, voided: 0, dropped: 0, kept: 0, failed: 0 }),
  queued: async () => 0,
  dripGas: async () => ({ status: "ENOUGH" as const }),
  networkSecret: async () => "s",
  clock: { now: () => 1_000 },
  scheduleAlarm: async () => {},
  log: () => {},
};

it("даёт уборке пропустить id, пока отправка заметки ещё выполняется", async () => {
  const submission = Promise.withResolvers<{ status: "BAD_NOTE" }>();
  const expire = vi.fn(async () => "0xaa");
  const operator: ReturnType<typeof createOperator> = createOperator({
    ...deps,
    submitNote: () => submission.promise,
    sweep: async () => {
      await operator.runIfIdle(note.id, expire);
      await operator.runIfIdle(note.id + 1n, expire);
      return { expired: 1, failed: 0 };
    },
  });
  const submitted = operator.submit(note);
  try {
    await operator.alarm();
    expect(expire).toHaveBeenCalledTimes(1);
  } finally {
    submission.resolve({ status: "BAD_NOTE" });
    await submitted;
  }
});

it("после перезапуска соблюдает интервал от сохранённой уборки", async () => {
  const sweep = vi.fn(async () => ({ expired: 0, failed: 0 }));
  const scheduleAlarm = vi.fn(async (_delay: number) => {});
  const operator = createOperator({
    ...deps,
    submitNote: async () => ({ status: "BAD_NOTE" }),
    lastSweepAt: 401,
    sweep,
    scheduleAlarm,
  });
  await operator.alarm();
  expect(sweep).not.toHaveBeenCalled();
  expect(scheduleAlarm).toHaveBeenCalledExactlyOnceWith(600_000);
});

it("продолжает уборку через 60 секунд, когда остались страницы", async () => {
  let now = 1_000;
  const sweep = vi
    .fn(async () => ({ expired: 0, failed: 0, more: false }))
    .mockResolvedValueOnce({ expired: 0, failed: 0, more: true });
  const scheduleAlarm = vi.fn(deps.scheduleAlarm);
  const operator = createOperator({
    ...deps,
    submitNote: async () => ({ status: "BAD_NOTE" }),
    clock: { now: () => now },
    sweep,
    scheduleAlarm,
  });
  await operator.alarm();
  now += 60;
  await operator.alarm();
  expect(sweep).toHaveBeenCalledTimes(2);
  expect(scheduleAlarm.mock.calls).toEqual([[60_000], [600_000]]);
});

it("ускоряет будильник, если после полной пачки остались непройденные заметки", async () => {
  const scheduleAlarm = vi.fn(async (_delay: number) => {});
  const operator = createOperator({
    ...deps,
    submitNote: async () => ({ status: "BAD_NOTE" }),
    retryPending: async () => ({ resolved: 20, voided: 0, dropped: 0, kept: 0, failed: 0 }),
    queued: async () => 1,
    hasUntried: () => true,
    scheduleAlarm,
  });
  await operator.alarm();
  expect(scheduleAlarm.mock.calls[0]?.[0]).toBeLessThan(60_000);
});

it("ждёт минуту, если вся пачка занята, даже когда остались непройденные заметки", async () => {
  const scheduleAlarm = vi.fn(deps.scheduleAlarm);
  const tried = vi.fn(async (_id: bigint, _at: number) => {});
  const finish = Promise.withResolvers<{ status: "BAD_NOTE" }>();
  const ids = Array.from({ length: retryBatchSize }, (_, index) => BigInt(index + 1));
  const operator = createOperator({
    ...deps,
    submitNote: () => finish.promise,
    async retryPending(_onFailure, withAttempt) {
      for (const id of ids) expect(await withAttempt(id, async () => "resolved")).toBe("kept");
      return { resolved: 0, voided: 0, dropped: 0, kept: ids.length, failed: 0 };
    },
    queued: async () => ids.length + 1,
    notes: { save: async () => {}, remove: async () => {}, tried, has: () => true },
    hasUntried: () => true,
    scheduleAlarm,
  });
  const submissions = ids.map((id) => operator.submit({ ...note, id }));
  try {
    await operator.alarm();
    expect(tried.mock.calls).toEqual(ids.map((id) => [id, 1_000]));
    expect(scheduleAlarm).toHaveBeenCalledExactlyOnceWith(60_000);
  } finally {
    finish.resolve({ status: "BAD_NOTE" });
    await Promise.all(submissions);
  }
});
