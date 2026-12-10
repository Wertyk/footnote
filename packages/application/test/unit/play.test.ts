import { expect, it, vi } from "vitest";
import {
  type AttemptRecord,
  type PlayerDraft,
  type PlayPorts,
  playAttempt,
  resumeDrafts,
  type ServerStatus,
} from "../../src/index.ts";

const record: AttemptRecord = {
  id: 1n,
  player: "0xaa",
  cik: 1876042,
  committedAt: 0,
  status: "RESOLVED",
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
const input = { cik: record.cik, note: "Circle" };

function setup(status: ServerStatus) {
  const calls: string[] = [];
  const ports = {
    wallet: { address: record.player, commit: async () => ({ id: record.id, tx: "0xcc" }) },
    hasher: { commitment: () => record.commitment },
    salts: { salt: () => "0xdd" },
    drafts: { save: async () => {}, list: async () => [], remove: async () => {} },
    server: {
      submit: vi.fn(async () => {
        calls.push("submit");
        return status;
      }),
    },
    reader: {
      attempt: vi.fn(async () => {
        calls.push("attempt");
        return record;
      }),
      attemptCount: async () => 1n,
      range: async () => [],
    },
    clock: { now: () => 0 },
    pause: vi.fn(async (ms: number) => {
      calls.push(`pause ${ms}`);
    }),
  } satisfies PlayPorts;
  return { calls, ports };
}

it.each(["ERROR", "BUSY"] as const)(
  "%s: читает сеть после пятой отправки, затем опрашивает её через 1,5 с",
  async (status) => {
    const { calls, ports } = setup(status);
    ports.reader.attempt.mockImplementationOnce(async () => {
      calls.push("attempt");
      throw new Error("RPC");
    });
    await expect(playAttempt(ports, input, () => {})).resolves.toEqual({
      status: "RESOLVED",
      record,
    });
    expect(ports.server.submit).toHaveBeenCalledTimes(5);
    expect(calls.slice(-4)).toEqual(["submit", "attempt", "pause 1500", "attempt"]);
  },
);

it("не читает сеть после окончательного отказа сервера", async () => {
  const { ports } = setup("INVALID");
  await expect(playAttempt(ports, input, () => {})).resolves.toEqual({
    status: "REFUSED",
    id: record.id,
    reason: "INVALID",
  });
  expect(ports.reader.attempt).not.toHaveBeenCalled();
});

function recoverySetup(id: bigint | null) {
  const { ports } = setup("RESOLVED");
  const draft: PlayerDraft = {
    id,
    player: record.player,
    cik: record.cik,
    note: input.note,
    salt: ports.salts.salt(),
    commitment: record.commitment,
    createdAt: 100,
  };
  const remove = vi.fn(async () => {});
  const range = vi.fn(async (from: bigint, _count: bigint) => [
    { ...record, id: from, commitment: "0xee" as const, committedAt: 40 },
  ]);
  return {
    ...ports,
    drafts: { ...ports.drafts, list: async () => [draft], remove },
    reader: { ...ports.reader, attemptCount: async () => 4_500n, range },
    clock: { now: () => 10_000 },
  };
}

it("обрывает поиск после 20 страниц, включая записи на границе допуска в 60 секунд", async () => {
  const ports = recoverySetup(null);
  expect(await resumeDrafts(ports)).toEqual([]);
  expect(ports.reader.range).toHaveBeenCalledTimes(20);
  expect(ports.reader.range).toHaveBeenNthCalledWith(1, 4_301n, 200n);
  expect(ports.reader.range).toHaveBeenLastCalledWith(501n, 200n);
  expect(ports.drafts.remove).not.toHaveBeenCalled();
});

it("при восстановлении чужой commitment не означает, что известный черновик можно удалить", async () => {
  const ports = recoverySetup(record.id);
  ports.reader.attempt.mockResolvedValue({ ...record, commitment: "0xee" });
  expect(await resumeDrafts(ports)).toEqual([]);
  expect(ports.server.submit).not.toHaveBeenCalled();
  expect(ports.drafts.remove).not.toHaveBeenCalled();
});

it("удаляет недельный черновик после успешного чтения совпавшей открытой попытки", async () => {
  const ports = recoverySetup(record.id);
  ports.clock.now = () => 100 + 7 * 86_400;
  ports.reader.attempt.mockResolvedValue({ ...record, status: "PENDING" });
  expect(await resumeDrafts(ports)).toEqual([]);
  expect(ports.server.submit).not.toHaveBeenCalled();
  expect(ports.drafts.remove).toHaveBeenCalledExactlyOnceWith(record.commitment);
});
