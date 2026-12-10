import { DurableObject } from "cloudflare:workers";
import type { Hex, PendingNote } from "@footnote/application";
import { createApp } from "./app.ts";
import { logEvent } from "./logging.ts";
import { createSerial } from "./operator.ts";
import { createRuntime, readRuntimeConfig } from "./runtime.ts";
import { trustedRequest } from "./trusted-request.ts";

export class ArenaOperator extends DurableObject<Env> {
  readonly #operator: ReturnType<typeof createRuntime>;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    const serial = createSerial();
    this.#operator = createRuntime({
      config: readRuntimeConfig(env),
      sql: ctx.storage.sql,
      async loadSnapshot(cik) {
        const response = await env.ASSETS.fetch(`https://assets/filings/${cik}.json`);
        if (!response.ok) throw new Error("Cannot read filing snapshot");
        return response.json();
      },
      scheduleAlarm: (delayMs) =>
        serial(async () => {
          const target = Date.now() + delayMs;
          const scheduled = await ctx.storage.getAlarm();
          if (scheduled === null || scheduled > target) await ctx.storage.setAlarm(target);
        }),
      waitUntil: (task) => ctx.waitUntil(task),
      log: logEvent,
    });
    void ctx.blockConcurrencyWhile(async () => {
      if ((await ctx.storage.getAlarm()) === null) await ctx.storage.setAlarm(Date.now());
    });
  }

  submit(note: PendingNote) {
    return this.#operator.submit(note);
  }

  drip(player: Hex, ip: string) {
    return this.#operator.drip(player, ip);
  }

  override alarm() {
    return this.#operator.alarm();
  }
}

type WorkerEnv = Omit<Env, "OPERATOR"> & { OPERATOR: DurableObjectNamespace<ArenaOperator> };
const app = createApp<WorkerEnv>({
  operator: (env) => env.OPERATOR.get(env.OPERATOR.idFromName("arena")),
  log: logEvent,
});

export default {
  fetch(request, env) {
    const { pathname } = new URL(request.url);
    if (pathname === "/api" || pathname.startsWith("/api/")) {
      return app.fetch(trustedRequest(request, request.cf?.country), env);
    }
    return env.ASSETS.fetch(request);
  },
} satisfies ExportedHandler<WorkerEnv>;
