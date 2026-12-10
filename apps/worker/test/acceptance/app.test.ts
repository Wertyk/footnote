import type { DripGasResult, SubmitNoteResult } from "@footnote/application";
import { describe, expect, it } from "vitest";
import { createApp, type Operator } from "../../src/app.ts";

const salt = `0x${"ab".repeat(32)}`;
const player = `0x${"AB".repeat(20)}`;
const setup = (o: { submit?: SubmitNoteResult | Error; drip?: DripGasResult | Error } = {}) => {
  const calls: unknown[][] = [];
  const logs: unknown[] = [];
  const operator: Operator = {
    submit: async (...args) => {
      calls.push(["submit", ...args]);
      const r = o.submit ?? { status: "RESOLVED", tx: "0xbeef" };
      if (r instanceof Error) throw r;
      return r;
    },
    drip: async (...args) => {
      calls.push(["drip", ...args]);
      const r = o.drip ?? { status: "SENT", tx: "0xfeed" };
      if (r instanceof Error) throw r;
      return r;
    },
  };
  const app = createApp({ operator: () => operator, log: (event) => logs.push(event) });
  const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
    app.request(path, {
      method: "POST",
      headers: { "content-type": "application/json", "cf-connecting-ip": "203.0.113.7", ...headers },
      body: typeof body === "string" ? body : JSON.stringify(body),
    });
  return { app, post, calls, logs };
};
const note = { id: "7", note: "Circle +627%", salt };

describe("POST /api/attempts", () => {
  const table: [SubmitNoteResult, number][] = [
    [{ status: "RESOLVED", tx: "0xbeef" }, 200],
    [{ status: "QUEUED", reason: "ANALYST_UNAVAILABLE" }, 202],
    [{ status: "BUSY" }, 429],
    [{ status: "BAD_NOTE" }, 400],
    [{ status: "COMMITMENT_MISMATCH" }, 403],
    [{ status: "NOT_PENDING" }, 409],
    [{ status: "TOO_LATE" }, 409],
    [{ status: "UNKNOWN_COMPANY" }, 422],
  ];
  for (const [result, code] of table) {
    it(`${result.status}: ${code}`, async () => {
      const s = setup({ submit: result });
      const r = await s.post("/api/attempts", note);
      expect([r.status, await r.json()]).toEqual([code, result]);
      expect(s.calls).toEqual([["submit", { id: 7n, note: note.note, salt }]]);
    });
  }
  const bad: [string, unknown][] = [
    ["не JSON", "{"],
    ["id числом", { ...note, id: 7 }],
    ["id ноль", { ...note, id: "0" }],
    ["id отрицательный", { ...note, id: "-1" }],
    ["id больше uint256", { ...note, id: (2n ** 256n).toString() }],
    ["id с пробелом", { ...note, id: " 7" }],
    ["соль короткая", { ...note, salt: "0xab" }],
    ["нет заметки", { id: "7", salt }],
    ["заметка не строка", { ...note, note: 5 }],
    ["массив", [note]],
  ];
  for (const [name, body] of bad) {
    it(`${name}: 400 INVALID, до оператора не доходит`, async () => {
      const s = setup();
      const r = await s.post("/api/attempts", body);
      expect([r.status, await r.json()]).toEqual([400, { status: "INVALID" }]);
      expect(s.calls).toEqual([]);
    });
  }
  it("M2-07: длинная и пустая заметка отклоняются до оператора и до сети", async () => {
    for (const text of ["я".repeat(1001), "   "]) {
      const s = setup();
      const r = await s.post("/api/attempts", { ...note, note: text });
      expect([r.status, await r.json()]).toEqual([400, { status: "BAD_NOTE" }]);
      expect(s.calls).toEqual([]);
    }
  });
  it("тело больше 16 КБ: 413", async () => {
    const s = setup();
    const r = await s.post("/api/attempts", { ...note, note: "я".repeat(20_000) });
    expect([r.status, await r.json()]).toEqual([413, { status: "TOO_LARGE" }]);
    expect(s.calls).toEqual([]);
  });
  it("сбой: 500 без подробностей, текст заметки и ключи в журнал не попадают", async () => {
    const s = setup({ submit: new Error("rpc https://x/secret-key Circle +627%") });
    const r = await s.post("/api/attempts", note);
    expect([r.status, await r.json()]).toEqual([500, { status: "ERROR" }]);
    const text = JSON.stringify(s.logs);
    expect(s.logs).toHaveLength(1);
    expect(text).toContain("/api/attempts");
    expect(text).not.toMatch(/secret-key|627|203\.0\.113\.7/);
  });
});

describe("POST /api/drip", () => {
  for (const [result, code] of [
    [{ status: "SENT", tx: "0xfeed" }, 200],
    [{ status: "ENOUGH" }, 200],
    [{ status: "ALREADY" }, 409],
    [{ status: "LIMIT" }, 429],
  ] as [DripGasResult, number][]) {
    it(`${result.status}: ${code}`, async () => {
      const s = setup({ drip: result });
      const r = await s.post("/api/drip", { player });
      expect([r.status, await r.json()]).toEqual([code, result]);
      expect(s.calls).toEqual([["drip", player, "203.0.113.7"]]);
    });
  }
  it("без адреса сети не выдаёт: 400", async () => {
    const s = setup();
    const r = await s.post("/api/drip", { player }, { "cf-connecting-ip": "" });
    expect(r.status).toBe(400);
    expect(s.calls).toEqual([]);
  });
  it("плохой адрес: 400", async () => {
    const s = setup();
    for (const bad of ["0x12", "vitalik.eth", `0x${"0".repeat(40)}`, 5]) {
      expect((await s.post("/api/drip", { player: bad })).status).toBe(400);
    }
    expect(s.calls).toEqual([]);
  });
});

describe("правила доступа", () => {
  for (const path of ["/api/attempts", "/api/drip"]) {
    it(`${path}: из США действия закрыты, 451`, async () => {
      const s = setup();
      const r = await s.post(path, { ...note, player }, { "cf-ipcountry": "US" });
      expect([r.status, await r.json()]).toEqual([451, { status: "REGION" }]);
      expect(s.calls).toEqual([]);
    });
    it(`${path}: чужой сайт отправить не может, 403`, async () => {
      const s = setup();
      const r = await s.post(path, { ...note, player }, { origin: "https://evil.example" });
      expect(r.status).toBe(403);
      expect(s.calls).toEqual([]);
    });
    it(`${path}: свой сайт может`, async () => {
      const s = setup();
      const r = await s.post(path, { ...note, player }, { origin: "http://localhost" });
      expect(r.status).toBe(200);
    });
    it(`${path}: не application/json, 415`, async () => {
      const s = setup();
      expect((await s.post(path, { ...note, player }, { "content-type": "text/plain" })).status).toBe(415);
      expect(s.calls).toEqual([]);
    });
    it(`${path}: GET не действие, 404 или 405`, async () => {
      expect([404, 405]).toContain((await setup().app.request(path)).status);
    });
  }
  it("чтение открыто отовсюду, включая США", async () => {
    const r = await setup().app.request("/api/health", { headers: { "cf-ipcountry": "US" } });
    expect([r.status, await r.json()]).toEqual([200, { ok: true }]);
  });
  it("неизвестный путь api: 404 JSON", async () => {
    const r = await setup().app.request("/api/nope");
    expect([r.status, await r.json()]).toEqual([404, { status: "NOT_FOUND" }]);
  });
  it("ответы api не кешируются", async () => {
    expect((await setup().post("/api/attempts", note)).headers.get("cache-control")).toBe("no-store");
  });
});
