import type { PendingNote } from "@footnote/application";
import { expect, it } from "vitest";
import { createOperator } from "../../src/operator.ts";

const salt = `0x${"ab".repeat(32)}` as const;
const setup = (dripGas: () => Promise<{ status: "ENOUGH" }> = async () => ({ status: "ENOUGH" })) => {
  let open = () => {};
  const closed = new Promise<void>((resolve) => {
    open = resolve;
  });
  const seen: bigint[] = [];
  const operator = createOperator({
    submitNote: async (n: PendingNote) => {
      seen.push(n.id);
      await closed;
      return { status: "RESOLVED", tx: "0xbeef" };
    },
    retryPending: async () => ({ resolved: 0, voided: 0, dropped: 0, kept: 0, failed: 0 }),
    queued: async () => 0,
    dripGas,
    networkSecret: async () => "s",
    clock: { now: () => 0 },
    scheduleAlarm: async () => {},
    log: () => {},
  });
  return { operator, seen, open: () => open() };
};
const n = (id: bigint, note = "x"): PendingNote => ({ id, note, salt });

it("M2-07: одновременно не больше 40 заявок, лишняя получает BUSY сразу и не занимает память", async () => {
  const s = setup();
  const running = Array.from({ length: 40 }, (_, i) => s.operator.submit(n(BigInt(i + 1))));
  expect(await s.operator.submit(n(99n))).toEqual({ status: "BUSY" });
  expect(s.seen).not.toContain(99n);
  s.open();
  await Promise.all(running);
  expect(await s.operator.submit(n(99n))).toMatchObject({ status: "RESOLVED" });
});
it("M2-07: на один номер не больше трёх разных заявок в очереди", async () => {
  const s = setup();
  const running = ["a", "b", "c"].map((t) => s.operator.submit(n(1n, t)));
  expect(await s.operator.submit(n(1n, "d"))).toEqual({ status: "BUSY" });
  expect(await Promise.race([s.operator.submit(n(1n, "a")), Promise.resolve("ждёт")])).toBe("ждёт");
  s.open();
  await Promise.all(running);
});
it("зависшая выдача одному игроку не держит остальных", async () => {
  let release = () => {};
  const stuck = new Promise<void>((resolve) => {
    release = resolve;
  });
  let first = true;
  const s = setup(async () => {
    if (first) {
      first = false;
      await stuck;
    }
    return { status: "ENOUGH" };
  });
  const slow = s.operator.drip(`0x${"aa".repeat(20)}`, "203.0.113.7");
  while (first) await new Promise((resolve) => setTimeout(resolve, 1));
  expect(await s.operator.drip(`0x${"bb".repeat(20)}`, "203.0.113.8")).toEqual({ status: "ENOUGH" });
  release();
  await slow;
});
