import { describe, expect, it } from "vitest";
import { createOperator } from "../../src/operator.ts";

const T0 = 20788 * 86_400;
const setup = (o: { queued?: number; sweep?: Error } = {}) => {
  const alarms: number[] = [];
  const log: Record<string, unknown>[] = [];
  let now = T0;
  let sweeps = 0;
  const operator = createOperator({
    submitNote: async () => ({ status: "QUEUED", reason: "ANALYST_UNAVAILABLE" }),
    retryPending: async () => ({ resolved: 0, voided: 0, dropped: 0, kept: 0, failed: 0 }),
    sweep: async () => {
      sweeps += 1;
      if (o.sweep) throw o.sweep;
      return { expired: 2, failed: 0 };
    },
    queued: async () => o.queued ?? 0,
    dripGas: async () => ({ status: "ENOUGH" }),
    networkSecret: async () => "s",
    clock: { now: () => now },
    scheduleAlarm: async (ms) => {
      alarms.push(ms);
    },
    log: (e) => log.push(e),
  });
  return {
    operator,
    alarms,
    log,
    sweeps: () => sweeps,
    at: (s: number) => {
      now = T0 + s;
    },
  };
};

describe("уборка просроченных попыток по будильнику", () => {
  it("пустая очередь: уборка раз в 10 минут, будильник стоит всегда", async () => {
    const s = setup();
    await s.operator.alarm();
    expect([s.sweeps(), s.alarms]).toEqual([1, [600_000]]);
    expect(JSON.stringify(s.log)).toContain('"expired":2');
  });
  it("непустая очередь: повтор раз в минуту, уборка не чаще раза в 10 минут", async () => {
    const s = setup({ queued: 1 });
    await s.operator.alarm();
    s.at(60);
    await s.operator.alarm();
    s.at(599);
    await s.operator.alarm();
    expect(s.sweeps()).toBe(1);
    s.at(600);
    await s.operator.alarm();
    expect(s.sweeps()).toBe(2);
    expect(s.alarms).toEqual([60_000, 60_000, 60_000, 60_000]);
  });
  it("уборка сорвалась: причина в журнале, следующий будильник стоит", async () => {
    const s = setup({ sweep: new TypeError("секрет") });
    await s.operator.alarm();
    expect(s.alarms).toEqual([600_000]);
    expect(JSON.stringify(s.log)).toContain("TypeError");
    expect(JSON.stringify(s.log)).not.toContain("секрет");
  });
});
