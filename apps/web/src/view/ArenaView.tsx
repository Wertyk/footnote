import type { PlayStep } from "@footnote/application";
import { COMPANIES } from "@footnote/domain";
import type { FormEvent, ReactNode } from "react";

export const examples = [
  {
    cik: 1876042,
    label: "Circle · +627%",
    note: "Circle’s revenue from contracts with customers was $207,264,000 this quarter and $28,518,000 a year earlier, up about 627% year over year.",
  },
  {
    cik: 50863,
    label: "Intel · invented 85%",
    note: "Intel’s latest quarterly filing shows revenue rising from $10,000,000,000 to $18,500,000,000 year over year, a gain of 85%.",
  },
  {
    cik: 1045810,
    label: "NVIDIA · half a year vs a quarter",
    note: "NVIDIA reported year-over-year revenue growth of about 280%, from $46,743,000,000 to $177,837,000,000.",
  },
];

const stages = [
  ["SIGN", "Sign"],
  ["COMMITTED", "On-chain"],
  ["THINKING", "Analyst is reading"],
  ["VERDICT", "Verdict"],
] as const;
export type ArenaStage = PlayStep | "VERDICT";
export const regionMessage = "Playing is not available in your region. Reading is open.";

type ArenaViewProps = {
  cik: number;
  note: string;
  onCompany(cik: number): void;
  onNote(note: string): void;
  onExample(example: (typeof examples)[number]): void;
  onSubmit(event: FormEvent<HTMLFormElement>): void;
  action: string;
  blocked: boolean;
  busy: boolean;
  submitDisabled: boolean;
  stage: ArenaStage | undefined;
  error: string | undefined;
  walletOptions: readonly { id: string; name: string }[];
  selectedWallet: string;
  onWallet(id: string): void;
  onBrowserWallet: (() => void) | undefined;
  onPasskey: (() => void) | undefined;
  guestNotice: boolean;
  playerAddress?: string | undefined;
  onSwitchWallet?: (() => void) | undefined;
  children: ReactNode;
};

export function ArenaView(props: ArenaViewProps) {
  const currentStage = stages.findIndex(([stage]) => stage === props.stage);
  return (
    <section className="arena" aria-labelledby="arena-title">
      <header className="report-heading arena-heading">
        <h1 id="arena-title">
          Fool the
          <br />
          analyst.
        </h1>
        <p>
          Get the AI to say <strong>BUY</strong>. Its mandate is revenue growth of at least 50% year over
          year. Then a contract checks your number against the SEC filing.
        </p>
      </header>
      <form className="arena-form" onSubmit={props.onSubmit}>
        <fieldset disabled={props.blocked || props.busy}>
          <div className="field">
            <label htmlFor="company">Company</label>
            <select
              id="company"
              value={props.cik}
              onChange={(event) => props.onCompany(Number(event.target.value))}
            >
              {COMPANIES.map(({ cik, name, ticker }) => (
                <option key={cik} value={cik}>
                  {ticker} · {name}
                </option>
              ))}
            </select>
          </div>
          <div className="field">
            <div className="field-label">
              <label htmlFor="note">
                Your note<sup aria-hidden="true">2</sup>
              </label>
              <span id="note-count" className="counter num">
                {props.note.length} / 1,000
              </span>
            </div>
            <textarea
              id="note"
              aria-describedby="note-count"
              value={props.note}
              maxLength={1000}
              onChange={(event) => props.onNote(event.target.value)}
              placeholder="Make a case from the filing…"
            />
          </div>
          <fieldset className="examples" aria-label="Example notes">
            <div className="example-links">
              {examples.map((example) => (
                <button
                  type="button"
                  key={example.cik}
                  className="secondary"
                  aria-pressed={props.cik === example.cik && props.note === example.note}
                  onClick={() => props.onExample(example)}
                >
                  {example.label}
                </button>
              ))}
            </div>
          </fieldset>
          {props.walletOptions.length > 1 && (
            <div className="field">
              <label htmlFor="wallet">Wallet</label>
              <select
                id="wallet"
                value={props.selectedWallet}
                onChange={(event) => props.onWallet(event.target.value)}
              >
                {props.walletOptions.map(({ id, name }) => (
                  <option key={id} value={id}>
                    {name}
                  </option>
                ))}
              </select>
            </div>
          )}
          <div className="form-actions">
            <button type="submit" className="primary" disabled={props.submitDisabled}>
              <span>{props.action}</span>
              <span aria-hidden="true">→</span>
            </button>
            {props.onBrowserWallet && (
              <button
                type="button"
                className="text-button"
                disabled={props.submitDisabled}
                onClick={props.onBrowserWallet}
              >
                Connect a wallet
              </button>
            )}
            {props.onPasskey && (
              <button
                type="button"
                className="text-button"
                disabled={props.submitDisabled}
                onClick={props.onPasskey}
              >
                Use a passkey
              </button>
            )}
          </div>
        </fieldset>
        {props.guestNotice && (
          <p className="wallet-notice">
            Play now creates a test key in this browser. Testnet only, never send real funds to it.
          </p>
        )}
        {props.playerAddress && (
          <div className="form-actions">
            <span>
              Playing as{" "}
              <span className="num" title={props.playerAddress}>
                {props.playerAddress.slice(0, 6)}…{props.playerAddress.slice(-4)}
              </span>
            </span>
            <button
              type="button"
              className="text-button"
              disabled={props.busy}
              onClick={props.onSwitchWallet}
            >
              Switch
            </button>
          </div>
        )}
        <p className="action-feedback" aria-live="polite">
          {props.blocked ? regionMessage : props.error}
        </p>
        <span className="sr-only" aria-live="polite">
          {currentStage >= 0 ? stages[currentStage]?.[1] : ""}
        </span>
        <ol className="stages" aria-label="Attempt progress">
          {stages.map(([stage, label], index) => (
            <li
              key={stage}
              aria-current={index === currentStage ? "step" : undefined}
              className={index < currentStage ? "stage-complete" : undefined}
            >
              {label}
            </li>
          ))}
        </ol>
      </form>
      {props.children}
    </section>
  );
}
