import { describe, expect, it, vi } from "vitest";
import { createApp } from "../src/app.ts";

const salt = `0x${"ab".repeat(32)}`;
const player = `0x${"12".repeat(20)}`;

function setup() {
  const submit = vi.fn(async () => ({ status: "NOT_PENDING" as const }));
  const drip = vi.fn(async () => ({ status: "ENOUGH" as const }));
  const log = vi.fn();
  const app = createApp({ operator: () => ({ submit, drip }), log });
  const post = (body: string, headers: Record<string, string> = {}) =>
    app.request("/api/attempts?hidden=query-secret", {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body,
    });
  return { submit, post, log };
}

describe("HTTP action boundary", () => {
  it("uses the actual UTF-8 bytes and allows a body of exactly 16 KiB", async () => {
    const { post, submit } = setup();
    const make = (padding: string) =>
      JSON.stringify({ id: "1", note: "Revenue grew", salt, player, padding });
    const size = 16_384 - Buffer.byteLength(make(""));
    const body = make("я".repeat(Math.floor(size / 2)) + "x".repeat(size % 2));
    expect((await post(body, { "content-length": "50000" })).status).toBe(409);
    expect((await post(`${body} `, { "content-length": "1" })).status).toBe(413);
    expect(submit).toHaveBeenCalledTimes(1);
  });

  it("checks region, origin, content type, size and form in that order", async () => {
    const { post, submit } = setup();
    const badBody = "{".repeat(16_385);
    const badType = { "content-type": "text/plain" };
    const badOrigin = { origin: "http://localhost:8787" };
    expect((await post(badBody, { ...badType, ...badOrigin, "cf-ipcountry": "US" })).status).toBe(451);
    expect((await post(badBody, { ...badType, ...badOrigin })).status).toBe(403);
    expect((await post(badBody, badType)).status).toBe(415);
    expect((await post(badBody)).status).toBe(413);
    expect((await post("{")).status).toBe(400);
    expect(submit).not.toHaveBeenCalled();
  });

  it("logs only the path, method and error class", async () => {
    const { post, submit, log } = setup();
    submit.mockRejectedValueOnce(new TypeError("secret message"));
    expect((await post(JSON.stringify({ id: "1", note: "secret note", salt }))).status).toBe(500);
    expect(log).toHaveBeenCalledExactlyOnceWith({
      path: "/api/attempts",
      method: "POST",
      error: "TypeError",
    });
  });
});
