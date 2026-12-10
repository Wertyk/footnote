import { arenaAbi } from "@footnote/contracts-abi";
import {
  BaseError,
  ContractFunctionExecutionError,
  ContractFunctionRevertedError,
  encodeErrorResult,
  HttpRequestError,
} from "viem";
import { describe, expect, it } from "vitest";
import { describeError } from "../../src/logging.ts";
import { createOperator } from "../../src/operator.ts";

const http = new HttpRequestError({
  url: "https://rpc.example/secret-key",
  status: 429,
  body: { note: "заметка" },
});

describe("журнал причин без содержимого", () => {
  it("классы по цепочке cause и HTTP-код, без адреса, тела и текста", () => {
    const error = new BaseError("обёртка secret-key", { cause: http });
    const text = JSON.stringify(describeError(error));
    expect(describeError(error)).toEqual({ errors: ["BaseError", "HttpRequestError"], status: 429 });
    expect(text).not.toMatch(/secret-key|rpc\.example|заметка|обёртка/);
  });
  it("имя отказа контракта", () => {
    const data = encodeErrorResult({ abi: arenaAbi, errorName: "NotPending" });
    const revert = new ContractFunctionRevertedError({ abi: arenaAbi, data, functionName: "resolve" });
    const error = new ContractFunctionExecutionError(revert, {
      abi: arenaAbi,
      functionName: "resolve",
      args: [],
    });
    expect(describeError(error)).toEqual({
      errors: ["ContractFunctionExecutionError", "ContractFunctionRevertedError"],
      revert: "NotPending",
    });
  });
  it("лимит запросов Cloudflare назван по имени, текст не пишется", () => {
    const limit = new Error("Too many subrequests by single Worker invocation. secret-key");
    const error = new HttpRequestError({ url: "https://rpc.example/secret-key", cause: limit });
    expect(describeError(error)).toEqual({ errors: ["HttpRequestError", "Error"], kind: "SUBREQUEST_LIMIT" });
  });
  it("обычная ошибка, не ошибка, бесконечная цепочка", () => {
    expect(describeError(new TypeError("secret"))).toEqual({ errors: ["TypeError"] });
    expect(describeError("secret")).toEqual({ errors: ["UnknownError"] });
    const loop = new Error("secret");
    loop.cause = loop;
    expect(describeError(loop).errors.length).toBeLessThanOrEqual(8);
  });
});

describe("оператор пишет причину сбоя сам: через границу Durable Object класс ошибки теряется", () => {
  const setup = () => {
    const log: Record<string, unknown>[] = [];
    const operator = createOperator({
      submitNote: async () => {
        throw http;
      },
      retryPending: async (onFailure) => {
        onFailure(7n, http);
        return { resolved: 0, voided: 0, dropped: 0, kept: 0, failed: 1 };
      },
      queued: async () => 0,
      dripGas: async () => {
        throw http;
      },
      networkSecret: async () => "s",
      clock: { now: () => 0 },
      scheduleAlarm: async () => {},
      log: (event) => log.push(event),
    });
    return { operator, log };
  };
  const reason = { errors: ["HttpRequestError"], status: 429 };
  it("submit", async () => {
    const s = setup();
    await expect(
      s.operator.submit({ id: 7n, note: "заметка", salt: `0x${"ab".repeat(32)}` }),
    ).rejects.toThrow();
    expect(s.log).toEqual([{ event: "submit", id: "7", ...reason }]);
  });
  it("drip: адрес игрока и IP не пишет", async () => {
    const s = setup();
    await expect(s.operator.drip(`0x${"ab".repeat(20)}`, "203.0.113.7")).rejects.toThrow();
    expect(s.log).toEqual([{ event: "drip", ...reason }]);
  });
  it("повтор из очереди", async () => {
    const s = setup();
    await s.operator.alarm();
    expect(s.log).toEqual([
      { event: "retry", id: "7", ...reason },
      { event: "alarm", resolved: 0, voided: 0, dropped: 0, kept: 0, failed: 1 },
    ]);
  });
});
