export { describeError, type ErrorSummary, errorClass } from "@footnote/infrastructure";

export type Log = (event: Record<string, unknown>) => void;
export const logEvent: Log = (event) => console.log(JSON.stringify(event));
