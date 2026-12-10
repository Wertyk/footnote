import { AnalystUnavailable } from "@footnote/application";
import { describe, expect, it, vi } from "vitest";
import { createOllamaAnalyst } from "../../src/index.ts";

const apiKey = "test-secret";
const ask = { company: "Company", note: "Data" };

function setup(fetch: typeof globalThis.fetch, options: { timeoutMs?: number } = {}) {
  return createOllamaAnalyst({
    apiKey,
    model: "model",
    baseUrl: "https://ollama.example/",
    fetch,
    ...options,
  });
}

describe("createOllamaAnalyst", () => {
  it("повторяет запрос при неверном конверте, удаляет лишние поля и сохраняет сырой ответ", async () => {
    const transcript = '  {"decision":"BUY","reason":"r","growthPct":0,"priorValue":null,"extra":1}  ';
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(Response.json({ response: transcript }))
      .mockResolvedValueOnce(Response.json({ message: { content: transcript } }));

    const run = await setup(fetch).analyse(ask);
    expect(run.answer).toStrictEqual({ decision: "BUY", reason: "r", growthPct: 0 });
    expect(run.transcript).toBe(transcript);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(fetch).toHaveBeenCalledWith("https://ollama.example/api/chat", expect.any(Object));
    const body: unknown = JSON.parse(String(fetch.mock.calls[0]?.[1]?.body));
    expect(body).not.toHaveProperty("format");
  });

  it.each(["network", "HTTP", "body"])("не повторяет запрос при ошибке %s и скрывает ключ", async (kind) => {
    const transportError = new Error(`Bearer ${apiKey}`);
    const fetch = vi.fn<typeof globalThis.fetch>();
    if (kind === "network") {
      fetch.mockRejectedValueOnce(transportError);
    } else if (kind === "HTTP") {
      fetch.mockResolvedValueOnce(new Response(apiKey, { status: 503, statusText: apiKey }));
    } else {
      const body = new ReadableStream({ start: (controller) => controller.error(transportError) });
      fetch.mockResolvedValueOnce(new Response(body));
    }
    const error: unknown = await setup(fetch)
      .analyse(ask)
      .catch((error: unknown) => error);

    expect(error).toBeInstanceOf(AnalystUnavailable);
    expect(String(error)).not.toContain(apiKey);
    expect(error).not.toHaveProperty("cause");
    expect(fetch).toHaveBeenCalledOnce();
  });

  it.each([
    { options: {}, wait: 30_000 },
    { options: { timeoutMs: 20 }, wait: 20 },
  ])("соблюдает таймаут $wait мс даже при зависшем fetch и отменяет запрос", async ({ options, wait }) => {
    vi.useFakeTimers();
    try {
      const fetch = vi.fn<typeof globalThis.fetch>(() => new Promise(() => {}));
      const result = setup(fetch, options).analyse(ask);
      const rejection = expect(result).rejects.toBeInstanceOf(AnalystUnavailable);
      const signal = fetch.mock.calls[0]?.[1]?.signal;

      await vi.advanceTimersByTimeAsync(wait - 1);
      expect(signal?.aborted).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      await rejection;
      expect(signal?.aborted).toBe(true);
      expect(fetch).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  });
});
