import type { PendingNote, RetryPendingResult, SubmitNoteResult } from "@footnote/application";
import { describe, expect, it } from "vitest";
import { createOperator, createSerial } from "../../src/operator.ts";

const salt = `0x${"ab".repeat(32)}` as const;
const player = `0x${"ab".repeat(20)}` as const;
const n = (id: bigint): PendingNote => ({ id, note: "x", salt });
const gate = () => {
  let open = () => {};
  const closed = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { open, closed };
};
const setup = (
  o: {
    submit?: (n: PendingNote) => Promise<SubmitNoteResult>;
    retry?: RetryPendingResult | Error;
    left?: number;
  } = {},
) => {
  const log: unknown[] = [];
  const alarms: number[] = [];
  const networks: string[] = [];
  let submits = 0;
  const operator = createOperator({
    submitNote: async (note) => {
      submits += 1;
      return o.submit ? o.submit(note) : { status: "RESOLVED", tx: "0xbeef" };
    },
    retryPending: async () => {
      const r = o.retry ?? { resolved: 0, voided: 0, dropped: 0, kept: 0, failed: 0 };
      if (r instanceof Error) throw r;
      return r;
    },
    queued: async () => o.left ?? 0,
    dripGas: async (_player, network) => {
      networks.push(network);
      return { status: "SENT", tx: "0xfeed" };
    },
    networkSecret: async (day) => `secret-${day}`,
    clock: { now: () => 20788 * 86_400 },
    scheduleAlarm: async (delayMs) => {
      alarms.push(delayMs);
    },
    log: (event) => log.push(event),
  });
  return { operator, log, alarms, networks, submits: () => submits };
};

describe("createSerial", () => {
  it("строго по одному, в порядке прихода, ошибка не ломает очередь", async () => {
    const serial = createSerial();
    const order: string[] = [];
    const first = gate();
    const a = serial(async () => {
      order.push("a1");
      await first.closed;
      order.push("a2");
      throw new Error("a");
    });
    const b = serial(async () => {
      order.push("b");
      return 5;
    });
    await Promise.resolve();
    expect(order).toEqual(["a1"]);
    first.open();
    await expect(a).rejects.toThrow("a");
    expect(await b).toBe(5);
    expect(order).toEqual(["a1", "a2", "b"]);
  });
});

describe("оператор арены", () => {
  it("один id одновременно решается один раз, оба ответа одинаковы; потом снова можно", async () => {
    const wait = gate();
    const s = setup({
      submit: async () => {
        await wait.closed;
        return { status: "RESOLVED", tx: "0xbeef" };
      },
    });
    const both = Promise.all([s.operator.submit(n(1n)), s.operator.submit(n(1n))]);
    wait.open();
    expect(await both).toEqual([
      { status: "RESOLVED", tx: "0xbeef" },
      { status: "RESOLVED", tx: "0xbeef" },
    ]);
    expect(s.submits()).toBe(1);
    await s.operator.submit(n(1n));
    expect(s.submits()).toBe(2);
  });
  it("другая заметка с тем же id не получает чужой ответ", async () => {
    const wait = gate();
    const s = setup({
      submit: async (note) => {
        await wait.closed;
        return note.note === "x" ? { status: "RESOLVED", tx: "0xbeef" } : { status: "COMMITMENT_MISMATCH" };
      },
    });
    const both = Promise.all([s.operator.submit(n(1n)), s.operator.submit({ ...n(1n), note: "чужая" })]);
    wait.open();
    expect(await both).toEqual([{ status: "RESOLVED", tx: "0xbeef" }, { status: "COMMITMENT_MISMATCH" }]);
  });
  it("разные id идут параллельно", async () => {
    const wait = gate();
    const s = setup({
      submit: async (note) => {
        if (note.id === 1n) await wait.closed;
        return { status: "RESOLVED", tx: "0xbeef" };
      },
    });
    const slow = s.operator.submit(n(1n));
    expect(await s.operator.submit(n(2n))).toMatchObject({ status: "RESOLVED" });
    wait.open();
    await slow;
  });
  it("QUEUED ставит будильник на минуту, решённая попытка нет", async () => {
    const s = setup({ submit: async () => ({ status: "QUEUED", reason: "ANALYST_UNAVAILABLE" }) });
    await s.operator.submit(n(1n));
    expect(s.alarms).toEqual([60_000]);
    const ok = setup();
    await ok.operator.submit(n(1n));
    expect(ok.alarms).toEqual([]);
  });
  it("сорвавшаяся попытка не блокирует id", async () => {
    let fail = true;
    const s = setup({
      submit: async () => {
        if (fail) throw new Error("rpc");
        return { status: "RESOLVED", tx: "0xbeef" };
      },
    });
    await expect(s.operator.submit(n(1n))).rejects.toThrow("rpc");
    fail = false;
    expect(await s.operator.submit(n(1n))).toMatchObject({ status: "RESOLVED" });
  });
  it("будильник: повторяет, пишет итог, ставит следующий, пока очередь не пуста", async () => {
    const retry = { resolved: 1, voided: 0, dropped: 0, kept: 1, failed: 0 };
    const s = setup({ retry, left: 1 });
    await s.operator.alarm();
    expect(s.alarms).toEqual([60_000]);
    expect(JSON.stringify(s.log)).toContain('"kept":1');
    const empty = setup({ left: 0 });
    await empty.operator.alarm();
    expect(empty.alarms).toEqual([]);
  });
  it("будильник сорвался: следующий всё равно поставлен, ошибка видна", async () => {
    const s = setup({ retry: new Error("rpc"), left: 1 });
    await s.operator.alarm();
    expect(s.alarms).toEqual([60_000]);
    expect(s.log).toHaveLength(1);
  });
  it("drip: адрес сети хранится только как метка с секретом дня", async () => {
    const s = setup();
    await s.operator.drip(player, "203.0.113.7");
    await s.operator.drip(player, "203.0.113.7");
    await s.operator.drip(player, "203.0.113.8");
    expect(s.networks[0]).toMatch(/^[0-9a-f]{64}$/);
    expect(s.networks[0]).toBe(s.networks[1]);
    expect(s.networks[2]).not.toBe(s.networks[0]);
  });
  it("drip: IPv6 одной подсети /64 это одна сеть", async () => {
    const s = setup();
    await s.operator.drip(player, "2001:db8:1:2:aaaa::1");
    await s.operator.drip(player, "2001:0db8:0001:0002:ffff:1:2:3");
    await s.operator.drip(player, "2001:db8:1:3::1");
    expect(s.networks[0]).toBe(s.networks[1]);
    expect(s.networks[2]).not.toBe(s.networks[0]);
  });
});
