import { setTimeout } from "node:timers/promises";
import { createOllamaAnalyst, type FetchJson, SecError } from "@footnote/infrastructure";
import { CliError } from "./errors.ts";

export function createSecFetch(userAgent: string): FetchJson {
  let first = true;
  return async (url) => {
    if (!first) await setTimeout(250);
    first = false;
    const response = await fetch(url, {
      headers: { "User-Agent": userAgent },
      signal: AbortSignal.timeout(30_000),
    }).catch((error: unknown) => {
      throw new SecError("SEC request failed", { cause: error });
    });
    if (!response.ok) throw new SecError(`SEC request failed (HTTP ${response.status})`);
    return response.json().catch((error: unknown) => {
      throw new SecError("Invalid SEC JSON response", { cause: error });
    });
  };
}

export function secUserAgent() {
  const userAgent = process.env.SEC_USER_AGENT?.trim();
  if (!userAgent) throw new CliError("Set SEC_USER_AGENT to your SEC User-Agent (name and contact email).");
  return userAgent;
}

export function createCliAnalyst(apiKey: string, model: string) {
  return createOllamaAnalyst({
    apiKey,
    model,
    baseUrl: "https://ollama.com",
    timeoutMs: 60_000,
    fetch: (input, init) => fetch(input, { ...init, redirect: "error" }),
  });
}

export function requiredEnv(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) throw new CliError(`Set ${name}.`);
  return value;
}

export function printJson(value: unknown): void {
  console.log(
    JSON.stringify(value, (_key, field: unknown) => (typeof field === "bigint" ? field.toString() : field)),
  );
}
