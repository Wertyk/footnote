export class SecError extends Error {}

export function errorClass(error: unknown): string {
  return error instanceof Error ? error.constructor.name : "UnknownError";
}

export type ErrorSummary = { errors: string[]; status?: number; revert?: string; kind?: string };

const runtimeFailures = [
  [/too many subrequests/i, "SUBREQUEST_LIMIT"],
  [/network connection lost/i, "CONNECTION_LOST"],
  [/exceeded its? (?:cpu|memory)/i, "RESOURCE_LIMIT"],
] as const;

/** Только классы ошибок, HTTP-код и имя отказа контракта: в текстах viem бывают адрес RPC и данные вызова. */
export function describeError(error: unknown): ErrorSummary {
  const summary: ErrorSummary = { errors: [] };
  let current = error;
  do {
    summary.errors.push(errorClass(current));
    if (!(current instanceof Error)) break;
    if ("status" in current && typeof current.status === "number") summary.status = current.status;
    if (
      "data" in current &&
      typeof current.data === "object" &&
      current.data &&
      "errorName" in current.data
    ) {
      summary.revert = String(current.data.errorName);
    }
    const { message } = current;
    const kind = runtimeFailures.find(([pattern]) => pattern.test(message))?.[1];
    if (kind) summary.kind = kind;
    current = current.cause;
  } while (current !== undefined && summary.errors.length < 8);
  return summary;
}
