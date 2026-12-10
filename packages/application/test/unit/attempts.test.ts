import { expect, it, vi } from "vitest";
import { type ArenaReader, type AttemptRecord, sweepExpired } from "../../src/index.ts";

const pending: AttemptRecord = {
  id: 1n,
  player: "0xaa",
  cik: 1876042,
  committedAt: 0,
  status: "PENDING",
  decision: "PASS",
  direct: false,
  mask: 0,
  reason: "OK",
  actualBps: 0n,
  accession: null,
  version: null,
  commitment: "0xbb",
  modelHash: "0x00",
  promptHash: "0x00",
  transcriptHash: "0x00",
};

it("сохраняет курсор перед занятой попыткой и закрывает следующую", async () => {
  const expire = vi.fn(async (): Promise<`0x${string}`> => "0x01");
  const result = await sweepExpired(
    {
      clock: { now: () => 3601 },
      reader: readerWith([pending, { ...pending, id: 2n }]),
      arena: { expire },
      withAttempt: async (id, run) => (id === pending.id ? undefined : run()),
    },
    1n,
  );
  expect(result).toEqual({ expired: 1, failed: 0, cursor: pending.id });
  expect(expire).toHaveBeenCalledExactlyOnceWith(2n);
});

it("не перескакивает страницу, если RPC ещё не видит объявленное число попыток", async () => {
  const expire = vi.fn(async (): Promise<`0x${string}`> => "0x01");
  const reader = { ...readerWith([]), attemptCount: async () => 1n };
  await expect(sweepExpired({ clock: { now: () => 3601 }, reader, arena: { expire } }, 1n)).rejects.toThrow();
  expect(expire).not.toHaveBeenCalled();
});

it("читает четыре страницы, сохраняет каждую и возвращается к занятой попытке после конца прохода", async () => {
  const records = Array.from(
    { length: 205 },
    (_, i): AttemptRecord => ({
      ...pending,
      id: BigInt(i + 1),
      status: i === 0 ? "PENDING" : "RESOLVED",
    }),
  );
  const range = vi.fn(async (from: bigint, count: bigint) =>
    records.slice(Number(from - 1n), Number(from + count - 1n)),
  );
  const saveCursor = vi.fn();
  const ports = {
    clock: { now: () => 3601 },
    reader: { ...readerWith(records), range },
    arena: { expire: async (): Promise<`0x${string}`> => "0x01" },
    withAttempt: async () => undefined,
    saveCursor,
  };
  expect(await sweepExpired(ports, 1n)).toEqual({ expired: 0, failed: 0, cursor: 201n, more: true });
  expect(range.mock.calls.map(([from]) => from)).toEqual([1n, 51n, 101n, 151n]);
  expect(saveCursor.mock.calls).toEqual([
    [51n, true, 1n],
    [101n, true, 1n],
    [151n, true, 1n],
    [201n, true, 1n],
  ]);
  expect(await sweepExpired({ ...ports, revisit: 1n }, 201n)).toEqual({
    expired: 0,
    failed: 0,
    cursor: 1n,
    more: false,
  });
  expect(saveCursor).toHaveBeenLastCalledWith(1n, false, undefined);
});

function readerWith(records: readonly AttemptRecord[]): ArenaReader {
  return {
    attempt: async () => pending,
    attemptCount: async () => BigInt(records.length),
    range: async () => records,
  };
}
