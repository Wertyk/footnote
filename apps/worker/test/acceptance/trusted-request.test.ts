import { describe, expect, it } from "vitest";
import { createApp } from "../../src/app.ts";
import { trustedRequest } from "../../src/trusted-request.ts";

const request = (headers: Record<string, string> = {}) =>
  new Request("https://footnote.example/api/drip", {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify({ player: `0x${"ab".repeat(20)}` }),
  });
const app = createApp({
  operator: () => ({
    submit: async () => ({ status: "BAD_NOTE" }),
    drip: async () => ({ status: "ENOUGH" }),
  }),
  log: () => {},
});

describe("страна берётся у Cloudflare, а не у клиента", () => {
  it("клиент из США не может выдать себя за другую страну", async () => {
    const r = trustedRequest(request({ "cf-ipcountry": "PT", "cf-connecting-ip": "203.0.113.7" }), "US");
    expect(r.headers.get("cf-ipcountry")).toBe("US");
    expect((await app.fetch(r)).status).toBe(451);
  });
  it("клиент не может выдать соседа за жителя США: страна неизвестна, подделка стёрта", async () => {
    const r = trustedRequest(request({ "cf-ipcountry": "US", "cf-connecting-ip": "203.0.113.7" }), undefined);
    expect(r.headers.get("cf-ipcountry")).toBeNull();
    expect((await app.fetch(r)).status).toBe(200);
  });
  it("тело, метод и прочие заголовки целы", async () => {
    const r = trustedRequest(request({ "cf-connecting-ip": "203.0.113.7" }), "PT");
    expect([r.method, r.headers.get("cf-connecting-ip"), await r.json()]).toEqual([
      "POST",
      "203.0.113.7",
      { player: `0x${"ab".repeat(20)}` },
    ]);
  });
});
