import { once } from "node:events";
import { readFile, stat } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createApp } from "./app.ts";
import { errorClass, logEvent } from "./logging.ts";
import { ConfigurationError, createRuntime, readRuntimeConfig } from "./runtime.ts";
import type { Sql } from "./stores.ts";

export function toRequest(incoming: IncomingMessage): Request {
  const host = incoming.headers.host ?? "127.0.0.1";
  const base = new URL(`http://${host}`);
  const target = incoming.url ?? "/";
  if (
    !target.startsWith("/") ||
    base.username ||
    base.password ||
    base.pathname !== "/" ||
    base.search ||
    base.hash
  ) {
    throw new Error("Invalid HTTP request target");
  }

  const headers = new Headers();
  for (const [name, value] of Object.entries(incoming.headers)) {
    if (name.toLowerCase().startsWith("cf-") || value === undefined) continue;
    for (const item of typeof value === "string" ? [value] : value) headers.append(name, item);
  }
  if (incoming.socket.remoteAddress) headers.set("cf-connecting-ip", incoming.socket.remoteAddress);

  const method = incoming.method ?? "GET";
  const init: RequestInit & { duplex: "half" } = { method, headers, duplex: "half" };
  if (method !== "GET" && method !== "HEAD") {
    const chunks = incoming.iterator({ destroyOnReturn: false });
    init.body = new ReadableStream<Uint8Array>(
      {
        async pull(controller) {
          const chunk: IteratorResult<unknown> = await chunks.next();
          if (chunk.done) controller.close();
          else if (chunk.value instanceof Uint8Array) controller.enqueue(chunk.value);
          else throw new TypeError("Invalid HTTP body chunk");
        },
        async cancel() {
          await chunks.return?.();
        },
      },
      { highWaterMark: 0 },
    );
  }
  return new Request(`${base.origin}${target}`, init);
}

function respondError(response: ServerResponse, code: number, status: string) {
  response.writeHead(code, { "content-type": "application/json", "cache-control": "no-store" });
  response.end(JSON.stringify({ status }));
}

async function serve(
  incoming: IncomingMessage,
  outgoing: ServerResponse,
  fetch: (request: Request) => Response | Promise<Response>,
) {
  let request: Request;
  try {
    request = toRequest(incoming);
  } catch {
    respondError(outgoing, 400, "INVALID");
    incoming.resume();
    return;
  }

  try {
    const response = await fetch(request);
    const body = Buffer.from(await response.arrayBuffer());
    response.headers.forEach((value, name) => {
      outgoing.setHeader(name, value);
    });
    outgoing.statusCode = response.status;
    outgoing.end(body);
  } catch (error) {
    logEvent({ path: new URL(request.url).pathname, method: request.method, error: errorClass(error) });
    if (outgoing.headersSent) outgoing.destroy();
    else respondError(outgoing, 500, "ERROR");
  } finally {
    incoming.resume();
  }
}

async function filingsDirectory(path: string | undefined) {
  if (!path) throw new ConfigurationError("FOOTNOTE_FILINGS");
  try {
    const directory = resolve(path);
    if ((await stat(directory)).isDirectory()) return directory;
  } catch {
    throw new ConfigurationError("FOOTNOTE_FILINGS");
  }
  throw new ConfigurationError("FOOTNOTE_FILINGS");
}

function openDatabase(path: string) {
  if (!path) throw new ConfigurationError("FOOTNOTE_DB");
  try {
    return new DatabaseSync(path);
  } catch {
    throw new ConfigurationError("FOOTNOTE_DB");
  }
}

async function start() {
  const env = process.env;
  const config = readRuntimeConfig(env);
  const port = Number(env.PORT ?? "8787");
  if (!/^\d+$/.test(env.PORT ?? "8787") || !Number.isInteger(port) || port < 1 || port > 65_535) {
    throw new ConfigurationError("PORT");
  }
  const directory = await filingsDirectory(env.FOOTNOTE_FILINGS);
  const db = openDatabase(env.FOOTNOTE_DB ?? ":memory:");
  let timer: ReturnType<typeof setTimeout> | undefined;
  let scheduled = Infinity;
  try {
    const sql: Sql = {
      exec(query, ...bindings) {
        const rows = db.prepare(query).all(...bindings);
        return { toArray: () => rows };
      },
    };
    const operator = createRuntime({
      config,
      sql,
      async loadSnapshot(cik) {
        return JSON.parse(await readFile(resolve(directory, `${cik}.json`), "utf8"));
      },
      scheduleAlarm,
      log: logEvent,
    });

    async function scheduleAlarm(delayMs: number): Promise<void> {
      const target = Date.now() + delayMs;
      if (scheduled <= target) return;
      clearTimeout(timer);
      scheduled = target;
      timer = setTimeout(() => {
        scheduled = Infinity;
        void operator.alarm().catch((error: unknown) => {
          logEvent({ event: "alarm", error: errorClass(error) });
          void scheduleAlarm(60_000);
        });
      }, delayMs);
      timer.unref();
    }

    const app = createApp({ operator: () => operator, log: logEvent });
    const server = createServer((incoming, outgoing) => {
      void serve(incoming, outgoing, app.fetch);
    });
    const address = "127.0.0.1";
    try {
      const listening = once(server, "listening");
      server.listen(port, address);
      await listening;
    } catch {
      throw new ConfigurationError("PORT");
    }
    server.once("close", () => {
      clearTimeout(timer);
      db.close();
    });
    if (scheduled === Infinity) await scheduleAlarm(0);
    console.log(`Listening on http://${address}:${port}`);
  } catch (error) {
    db.close();
    if (error instanceof Error && "code" in error && error.code === "ERR_SQLITE_ERROR") {
      throw new ConfigurationError("FOOTNOTE_DB");
    }
    throw error;
  }
}

if (import.meta.main) {
  try {
    await start();
  } catch (error) {
    console.error(
      error instanceof ConfigurationError ? error.message : `Worker startup failed (${errorClass(error)})`,
    );
    process.exitCode = 1;
  }
}
