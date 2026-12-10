import { expect, it } from "vitest";
import { createApp } from "../../src/app.ts";

const app = createApp({
  operator: () => ({
    submit: async () => ({ status: "BAD_NOTE" }),
    drip: async () => ({ status: "ENOUGH" }),
  }),
  log: () => {},
});
it("страница заранее узнаёт, закрыты ли действия в регионе", async () => {
  const get = async (country?: string) => {
    const r = await app.request("/api/access", country ? { headers: { "cf-ipcountry": country } } : {});
    return [r.status, await r.json(), r.headers.get("cache-control")];
  };
  expect(await get("US")).toEqual([200, { actions: false }, "no-store"]);
  expect(await get("PT")).toEqual([200, { actions: true }, "no-store"]);
  expect(await get()).toEqual([200, { actions: true }, "no-store"]);
});
