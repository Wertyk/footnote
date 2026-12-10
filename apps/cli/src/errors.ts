import { UnconfirmedTransaction } from "@footnote/application";
import { describeError, SecError } from "@footnote/infrastructure";

export class CliError extends Error {}

export function formatCliError(error: unknown): string {
  if (error instanceof CliError || error instanceof SecError || error instanceof UnconfirmedTransaction) {
    return error.message;
  }

  const { errors, status, revert } = describeError(error);
  const parts = [errors.join(" -> ")];
  if (status !== undefined) parts.push(`(HTTP ${status})`);
  if (revert && /^[A-Za-z_$][\w$]*$/.test(revert)) parts.push(`(${revert})`);
  return parts.join(" ");
}
