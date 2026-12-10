import { describe, expect, it } from "vitest";
import { createOperator } from "../../src/operator.ts";

describe("повтор из очереди", () => {
  it("заметка исчезла между списком и повтором: второе решение не начинается", async () => {
    const ran: string[] = [];
    const outcomes: string[] = [];
    const operator = createOperator({
      submitNote: async () => ({ status: "BAD_NOTE" }),
      retryPending: async (_onFailure, withAttempt) => {
        for (const id of [1n, 2n]) {
          outcomes.push(
            await withAttempt(id, async () => {
              ran.push(String(id));
              return "resolved";
            }),
          );
        }
        return { resolved: 1, voided: 0, dropped: 1, kept: 0, failed: 0 };
      },
      notes: { save: async () => {}, remove: async () => {}, tried: async () => {}, has: (id) => id === 2n },
      queued: async () => 0,
      dripGas: async () => ({ status: "ENOUGH" }),
      networkSecret: async () => "s",
      clock: { now: () => 0 },
      scheduleAlarm: async () => {},
      log: () => {},
    });
    await operator.alarm();
    expect([ran, outcomes]).toEqual([["2"], ["dropped", "resolved"]]);
  });
  it("M2b-09: занятая заметка отмечена как опробованная, очередь идёт дальше неё", async () => {
    const tried: [bigint, number][] = [];
    let release = () => {};
    const operator = createOperator({
      submitNote: () =>
        new Promise((resolve) => {
          release = () => resolve({ status: "BAD_NOTE" });
        }),
      retryPending: async (_onFailure, withAttempt) => {
        expect(await withAttempt(1n, async () => "resolved")).toBe("kept");
        return { resolved: 0, voided: 0, dropped: 0, kept: 1, failed: 0 };
      },
      notes: {
        save: async () => {},
        remove: async () => {},
        tried: async (id, at) => {
          tried.push([id, at]);
        },
        has: () => true,
      },
      queued: async () => 1,
      dripGas: async () => ({ status: "ENOUGH" }),
      networkSecret: async () => "s",
      clock: { now: () => 500 },
      scheduleAlarm: async () => {},
      log: () => {},
    });
    const submitting = operator.submit({ id: 1n, note: "x", salt: `0x${"ab".repeat(32)}` });
    await operator.alarm();
    expect(tried).toEqual([[1n, 500]]);
    release();
    await submitting;
  });
});
