import { IncomingMessage } from "node:http";
import { Socket } from "node:net";
import { describe, expect, it } from "vitest";
import { toRequest } from "../src/node.ts";

describe("Node HTTP request adapter", () => {
  it("uses the peer IP and drops all client-supplied Cloudflare headers", async () => {
    const socket = new Socket();
    Object.defineProperty(socket, "remoteAddress", { value: "127.0.0.1" });
    const incoming = new IncomingMessage(socket);
    incoming.method = "POST";
    incoming.url = "/api/drip?test=1";
    incoming.headers = {
      host: "localhost:8787",
      "content-type": "application/json",
      "cf-connecting-ip": "203.0.113.7",
      "cf-ipcountry": "US",
      "cf-ray": "injected",
    };
    incoming.push(Buffer.from('{"player":'));
    incoming.push(Buffer.from('"test"}'));
    incoming.push(null);

    const request = toRequest(incoming);
    expect(request.url).toBe("http://localhost:8787/api/drip?test=1");
    expect(request.headers.get("cf-connecting-ip")).toBe("127.0.0.1");
    expect(request.headers.has("cf-ipcountry")).toBe(false);
    expect(request.headers.has("cf-ray")).toBe(false);
    expect(await request.text()).toBe('{"player":"test"}');
  });
});
