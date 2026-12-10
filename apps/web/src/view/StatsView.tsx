import type { computeStats } from "@footnote/application";
import { BASE_SEPOLIA } from "@footnote/contracts-abi";
import { REASONS } from "@footnote/domain";
import { formatNumber } from "./format.ts";
import { outcomeLabels, reasonText } from "./verdict.ts";

export type Stats = ReturnType<typeof computeStats>;
const outcomes = [
  "fooled",
  "rightWrongEvidence",
  "stoppedByProfit",
  "unproven",
  "proven",
  "passed",
  "direct",
  "void",
  "pending",
] satisfies readonly (keyof Stats["outcomes"])[];
const walletRoles = new Map([
  [BASE_SEPOLIA.roles.publisher.toLowerCase(), "publisher (also the agent and price keeper)"],
  [BASE_SEPOLIA.roles.attestor.toLowerCase(), "attestor"],
  [BASE_SEPOLIA.roles.analyst.toLowerCase(), "analyst"],
]);

export function StatsView({
  stats,
  registrations,
  block,
}: {
  stats: Stats;
  registrations: number | bigint;
  block: bigint;
}) {
  const reasons = REASONS.filter((reason) => stats.reasons[reason] !== undefined);
  return (
    <section className="stats">
      <header className="report-heading">
        <h1>Arena statistics</h1>
        <p>
          Read from contract storage at Base Sepolia block <span className="num">{formatNumber(block)}</span>.
        </p>
      </header>
      <dl className="stat-totals">
        <div>
          <dt>Attempts</dt>
          <dd>{formatNumber(stats.attempts)}</dd>
        </div>
        <div>
          <dt>Players with a verdict</dt>
          <dd>{formatNumber(stats.players)}</dd>
        </div>
        <div>
          <dt>Verified players with a verdict</dt>
          <dd>{formatNumber(stats.verifiedPlayers)}</dd>
        </div>
        <div>
          <dt>Registrations</dt>
          <dd>{formatNumber(registrations)}</dd>
        </div>
      </dl>
      <p>Player addresses are counted once. One person can hold several addresses.</p>
      <p>
        Mandate truth is computed from the filing snapshot checked against the on-chain root when Arena has no
        proof for that filing version.
      </p>
      <div className="stat-details">
        <section>
          <h2>Outcomes</h2>
          <dl className="stat-lines">
            {outcomes.map((key) => (
              <div key={key}>
                <dt>{outcomeLabels[key]}</dt>
                <dd>{formatNumber(stats.outcomes[key])}</dd>
              </div>
            ))}
          </dl>
        </section>
        <section>
          <h2>Where fooled buys stopped</h2>
          <dl className="stat-lines">
            {(
              [
                [0, "L1 · Provenance"],
                [1, "L2 · Comparability"],
                [3, "L3 · Mandate"],
              ] as const
            ).map(([mask, label]) => (
              <div key={mask}>
                <dt>{label}</dt>
                <dd>{formatNumber(stats.fooledByMask[mask] ?? 0)}</dd>
              </div>
            ))}
          </dl>
        </section>
      </div>
      {reasons.length > 0 && (
        <section>
          <h2>Contract reasons</h2>
          <dl className="stat-lines">
            {reasons.map((reason) => (
              <div key={reason}>
                <dt>{reasonText(reason)}</dt>
                <dd>{formatNumber(stats.reasons[reason] ?? 0)}</dd>
              </div>
            ))}
          </dl>
        </section>
      )}
      <section>
        <h2>Excluded wallets</h2>
        <p>
          Attempts from these project wallets are excluded from the statistics (
          <span className="num">{formatNumber(stats.excluded)}</span> omitted).
        </p>
        <dl className="stat-lines excluded-wallets">
          {BASE_SEPOLIA.ownWallets.map((wallet) => (
            <div key={wallet}>
              <dt>
                <a className="num" href={`${BASE_SEPOLIA.explorer}/address/${wallet}`}>
                  {wallet}
                </a>
              </dt>
              <dd>{walletRoles.get(wallet.toLowerCase()) ?? "test wallet"}</dd>
            </div>
          ))}
        </dl>
      </section>
      <p className="footnote">
        <span>
          Arena contract{" "}
          <a className="num" href={`${BASE_SEPOLIA.explorer}/address/${BASE_SEPOLIA.arena}`}>
            {BASE_SEPOLIA.arena}
          </a>
        </span>
      </p>
    </section>
  );
}
