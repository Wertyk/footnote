import { DatabaseSync } from "node:sqlite";
import { ReservationLost } from "@footnote/application";
import { describe, expect, it } from "vitest";
import { createDecisionStore, createDripLedger, createNoteStore, type Sql } from "../../src/stores.ts";

const salt = `0x${"ab".repeat(32)}` as const;
const a = `0x${"aa".repeat(20)}` as const;
const b = `0x${"bb".repeat(20)}` as const;
const open = (): Sql => {
  const db = new DatabaseSync(":memory:");
  return {
    exec: (query, ...bindings) => {
      const statement = db.prepare(query);
      const rows = statement.all(...bindings) as Record<string, unknown>[];
      return { toArray: () => rows };
    },
  };
};

describe("NoteStore в SQLite", () => {
  it("сохраняет, заменяет, savedAt не сдвигается, отдаёт по возрастанию id, удаляет", async () => {
    const s = createNoteStore(open());
    await s.save({ id: 10n, note: "десять", salt }, 100);
    await s.save({ id: 9n, note: "девять", salt }, 100);
    await s.save({ id: 10n, note: "десять'; DROP TABLE notes; --", salt }, 999);
    expect(await s.list(20)).toEqual([
      { id: 9n, note: "девять", salt, savedAt: 100 },
      { id: 10n, note: "десять'; DROP TABLE notes; --", salt, savedAt: 100 },
    ]);
    await s.remove(9n);
    expect((await s.list(20)).map((n) => n.id)).toEqual([10n]);
  });
  it("M2b-02: два варианта одного id живут рядом, удаляется только названный", async () => {
    const other = `0x${"cd".repeat(32)}` as const;
    const s = createNoteStore(open());
    await s.save({ id: 7n, note: "первая", salt }, 100);
    await s.save({ id: 7n, note: "вторая", salt: other }, 101);
    expect((await s.list(20)).map((n) => [n.note, n.savedAt])).toEqual([
      ["первая", 100],
      ["вторая", 101],
    ]);
    expect(s.count()).toBe(2);
    await s.remove(7n, other);
    expect((await s.list(20)).map((n) => n.note)).toEqual(["первая"]);
    await s.save({ id: 7n, note: "вторая", salt: other }, 102);
    await s.remove(7n);
    expect([await s.list(20), s.has(7n)]).toEqual([[], false]);
  });
  it("M2b-09: новые заметки не оттесняют те, что ждут дольше", async () => {
    const s = createNoteStore(open());
    await s.save({ id: 1n, note: "x", salt }, 10);
    await s.tried(1n, 20);
    for (const id of [2n, 3n, 4n]) await s.save({ id, note: "x", salt }, 30);
    expect((await s.list(1)).map((n) => n.id)).toEqual([1n]);
  });
  it("M2-08: давно не пробованные первыми, не больше limit", async () => {
    const s = createNoteStore(open());
    for (const id of [1n, 2n, 3n]) await s.save({ id, note: "x", salt }, 1);
    await s.tried(1n, 50);
    await s.tried(2n, 40);
    expect((await s.list(2)).map((n) => n.id)).toEqual([3n, 2n]);
  });
  it("переживает перезапуск, старая таблица без новых столбцов дополняется без потери заметок", async () => {
    const sql = open();
    sql.exec("CREATE TABLE notes (id TEXT PRIMARY KEY, note TEXT NOT NULL, salt TEXT NOT NULL)");
    sql.exec("INSERT INTO notes (id, note, salt) VALUES (?, ?, ?)", (2n ** 70n).toString(), "старая", salt);
    const [old] = await createNoteStore(sql).list(5);
    expect([old?.id, old?.note, typeof old?.savedAt]).toEqual([2n ** 70n, "старая", "number"]);
    expect(await createNoteStore(sql).list(5)).toHaveLength(1);
  });
});

describe("DecisionStore в SQLite", () => {
  const decision = {
    resolution: {
      id: 7n,
      player: a,
      cik: 1876042,
      commitment: salt,
      modelHash: salt,
      promptHash: salt,
      transcriptHash: salt,
      decision: "BUY",
      evidenceHash: salt,
      accession: "0001876042-26-000311",
      version: 3,
      deadline: 1_796_000_600,
    },
    evidence: {
      current: { tag: "us-gaap:X", unit: "USD", startDay: 1, endDay: 2, value: -(2n ** 100n) },
      prior: null,
      opCurrent: null,
      opPrior: null,
      currentProof: [salt],
      priorProof: [],
      opCurrentProof: [],
      opPriorProof: [],
      claimedBps: -7n,
    },
    signature: "0x5167",
  } as const;
  it("переживает перезапуск без потери точности, заменяется, удаляется", async () => {
    const sql = open();
    await createDecisionStore(sql).save(decision);
    expect(await createDecisionStore(sql).load(7n, salt)).toEqual(decision);
    expect(await createDecisionStore(sql).load(8n, salt)).toBeNull();
    await createDecisionStore(sql).save({ ...decision, signature: "0x99" });
    expect((await createDecisionStore(sql).load(7n, salt))?.signature).toBe("0x99");
    await createDecisionStore(sql).remove(7n);
    expect(await createDecisionStore(sql).load(7n, salt)).toBeNull();
  });
  it("M2b-02: решения двух вариантов одного id не затирают друг друга", async () => {
    const other = `0x${"cd".repeat(32)}` as const;
    const second = {
      ...decision,
      resolution: { ...decision.resolution, commitment: other, decision: "PASS" },
    } as const;
    const s = createDecisionStore(open());
    await s.save(decision);
    await s.save(second);
    expect([await s.load(7n, salt), await s.load(7n, other)]).toEqual([decision, second]);
    await s.remove(7n, other);
    expect([await s.load(7n, salt), await s.load(7n, other)]).toEqual([decision, null]);
    await s.save(second);
    await s.remove(7n);
    expect([await s.load(7n, salt), await s.load(7n, other)]).toEqual([null, null]);
  });
  it("таблица прошлого выпуска дополняется: сохранённое решение не теряется", async () => {
    const sql = open();
    sql.exec("CREATE TABLE decisions (id TEXT PRIMARY KEY, body TEXT NOT NULL)");
    const body = JSON.stringify(decision, (_k, v: unknown) => (typeof v === "bigint" ? v.toString() : v));
    sql.exec("INSERT INTO decisions (id, body) VALUES (?, ?)", "7", body);
    expect(await createDecisionStore(sql).load(7n, salt)).toEqual(decision);
    expect(await createDecisionStore(sql).load(7n, salt)).toEqual(decision);
  });
  it("испорченная запись это отсутствие решения, а не падение очереди", async () => {
    const sql = open();
    const store = createDecisionStore(sql);
    await store.save(decision);
    sql.exec("UPDATE decisions SET body = 'мусор'");
    expect(await store.load(7n, salt)).toBeNull();
  });
});

describe("DripLedger в SQLite", () => {
  const ttl = { reserved: 600, signed: 3_600 };
  const ledger = (sql: Sql, network = "n1") => createDripLedger(sql, { network, networkLimit: 2 });
  const reserve = async (
    l: ReturnType<typeof ledger>,
    player: `0x${string}`,
    day = 1,
    limit = 300,
    now = day * 86_400,
  ) => (await l.reserve(player, day, limit, now, ttl)).status;
  const token = async (l: ReturnType<typeof ledger>, player: `0x${string}`, now: number) => {
    const r = await l.reserve(player, 1, 300, now, ttl);
    if (r.status !== "OK") throw new Error(r.status);
    return r.token;
  };
  it("адрес получает один раз навсегда", async () => {
    const sql = open();
    const t = await token(ledger(sql), a, 86_400);
    await ledger(sql).signed(t, "0x01");
    await ledger(sql).settled(t);
    expect(await reserve(ledger(sql), a)).toBe("ALREADY");
    expect(await reserve(ledger(sql, "n2"), a, 99)).toBe("ALREADY");
  });
  it("M2-01: перезапуск между резервом и подписью не запирает адрес навсегда", async () => {
    const sql = open();
    await token(ledger(sql), a, 1_000);
    expect(await reserve(ledger(sql), a, 1, 300, 1_599)).toBe("ALREADY");
    expect(await reserve(ledger(sql), a, 1, 300, 1_600)).toBe("OK");
  });
  it("M2b-04: старый владелец после передачи резерва не подписывает, не снимает и не закрывает чужое", async () => {
    const sql = open();
    const old = await token(ledger(sql), a, 1_000);
    const fresh = await token(ledger(sql), a, 1_600);
    expect(fresh).not.toBe(old);
    await expect(ledger(sql).signed(old, "0x01")).rejects.toBeInstanceOf(ReservationLost);
    await ledger(sql).release(old);
    expect(await reserve(ledger(sql), a, 1, 300, 1_601)).toBe("ALREADY");
    await ledger(sql).settled(old);
    await ledger(sql).signed(fresh, "0x02");
    await ledger(sql).release(fresh);
    expect(await reserve(ledger(sql), a, 1, 300, 1_602)).toBe("OK");
  });
  it("M2b-04: резерв удалён уборкой: подписать нечего", async () => {
    const sql = open();
    const old = await token(ledger(sql), a, 1_000);
    await reserve(ledger(sql, "n2"), b, 1, 300, 5_000);
    await expect(ledger(sql).signed(old, "0x01")).rejects.toBeInstanceOf(ReservationLost);
  });
  it("M2b-05: подписано, но не дошло: через час адрес может получить снова, закрытое никогда", async () => {
    const sql = open();
    const t = await token(ledger(sql), a, 1_000);
    await ledger(sql).signed(t, "0x01");
    expect(await reserve(ledger(sql), a, 1, 300, 4_599)).toBe("ALREADY");
    const again = await token(ledger(sql), a, 4_600);
    await ledger(sql).signed(again, "0x02");
    await ledger(sql).settled(again);
    expect(await reserve(ledger(sql), a, 2, 300, 9_999_999)).toBe("ALREADY");
  });
  it("дневной лимит общий, на следующий день снова можно", async () => {
    const sql = open();
    expect(await reserve(ledger(sql, "n1"), a, 1, 1)).toBe("OK");
    expect(await reserve(ledger(sql, "n2"), b, 1, 1)).toBe("LIMIT");
    expect(await reserve(ledger(sql, "n2"), b, 2, 1)).toBe("OK");
  });
  it("лимит на сеть", async () => {
    const sql = open();
    const wallet = (i: number) => `0x${String(i).padStart(40, "0")}` as const;
    expect(await reserve(ledger(sql), wallet(1))).toBe("OK");
    expect(await reserve(ledger(sql), wallet(2))).toBe("OK");
    expect(await reserve(ledger(sql), wallet(3))).toBe("LIMIT");
    expect(await reserve(ledger(sql, "n2"), wallet(3))).toBe("OK");
    expect(await reserve(ledger(sql), wallet(4), 2)).toBe("OK");
  });
  it("release возвращает место и адрес", async () => {
    const sql = open();
    const one = ledger(sql);
    await one.release(await token(one, a, 86_400));
    expect(await reserve(one, a, 1, 1)).toBe("OK");
  });
  it("старые таблицы выдач дополняются, прежние получатели остаются получателями", async () => {
    const sql = open();
    sql.exec("CREATE TABLE drips (player TEXT PRIMARY KEY, day INTEGER NOT NULL, network TEXT)");
    sql.exec("INSERT INTO drips (player, day, network) VALUES (?, ?, ?)", a, 1, "n1");
    expect(await reserve(ledger(sql), a, 5)).toBe("ALREADY");
    const m2 = open();
    m2.exec(
      "CREATE TABLE drips (player TEXT PRIMARY KEY, day INTEGER NOT NULL, network TEXT, reserved_at INTEGER, hash TEXT)",
    );
    m2.exec("INSERT INTO drips VALUES (?, ?, ?, ?, ?)", a, 1, "n1", 1_000, "0x01");
    expect(await reserve(ledger(m2), a, 400)).toBe("ALREADY");
    expect(await reserve(ledger(m2), b, 400)).toBe("OK");
    const crashed = open();
    crashed.exec(
      "CREATE TABLE drips (player TEXT PRIMARY KEY, day INTEGER NOT NULL, network TEXT, reserved_at INTEGER, hash TEXT)",
    );
    crashed.exec("INSERT INTO drips VALUES (?, ?, ?, ?, NULL)", a, 1, "n1", 1_000);
    expect(await reserve(ledger(crashed), a, 1, 300, 1_599)).toBe("ALREADY"); // M2c-06: резерв без подписи истекает
    expect(await reserve(ledger(crashed), a, 1, 300, 1_600)).toBe("OK");
  });
  it("метки сетей прошлых дней стираются", async () => {
    const sql = open();
    const l = ledger(sql, "секрет-вчера");
    const t = await token(l, a, 86_400);
    await l.signed(t, "0x01");
    await l.settled(t);
    await reserve(ledger(sql, "n2"), b, 2);
    const tables = sql.exec("SELECT name FROM sqlite_master WHERE type='table'").toArray();
    const dump = tables.map((x) => JSON.stringify(sql.exec(`SELECT * FROM "${String(x.name)}"`).toArray()));
    expect(dump.join()).not.toContain("секрет-вчера");
    expect(await reserve(ledger(sql), a, 2)).toBe("ALREADY");
  });
});
