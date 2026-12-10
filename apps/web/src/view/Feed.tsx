import type { AttemptRecord, MandateTruth } from "@footnote/application";
import { findCompany } from "@footnote/domain";
import { TableScroll } from "./TableScroll.tsx";
import { describeVerdict, outcomeLabels } from "./verdict.ts";

const markLabels = { pass: "passed", fail: "failed", skipped: "not reached" };

export function Feed({
  records,
  loading,
  unavailable,
}: {
  records: readonly { record: AttemptRecord; truth: MandateTruth }[];
  loading: boolean;
  unavailable: boolean;
}) {
  return (
    <section className="feed" aria-labelledby="feed-heading">
      <div>
        <h2 id="feed-heading">Recent attempts</h2>
        <p>
          Read from contract storage on Base Sepolia. Project wallets included here, excluded from statistics.
        </p>
      </div>
      <div>
        {records.length === 0 && !unavailable && (
          <p>{loading ? "Reading Base Sepolia…" : "No attempts yet."}</p>
        )}
        {unavailable && <p>Could not refresh the register.</p>}
        {records.length > 0 && (
          <TableScroll aria-label="Recent attempts table">
            <table className="striped-table feed-table">
              <thead>
                <tr>
                  <th scope="col">No.</th>
                  <th scope="col">Company</th>
                  <th scope="col">Outcome</th>
                  <th scope="col">L1 L2 L3</th>
                </tr>
              </thead>
              <tbody>
                {records.map(({ record, truth }) => {
                  const { outcome, levels } = describeVerdict(record, truth);
                  return (
                    <tr key={record.id.toString()}>
                      <th scope="row">
                        <a className="action-link num" href={`/a/${record.id}`} data-route>
                          #{record.id.toString()}
                        </a>
                      </th>
                      <td>
                        <strong>{findCompany(record.cik)?.ticker ?? `CIK ${record.cik}`}</strong>
                      </td>
                      <td>{outcomeLabels[outcome]}</td>
                      <td>
                        <span
                          className="feed-marks"
                          role="img"
                          aria-label={levels.map(({ id, state }) => `${id} ${markLabels[state]}`).join(", ")}
                        >
                          {levels.map(({ id, state }) => (
                            <span className={`feed-mark mark-${state}`} key={id} aria-hidden="true">
                              {state === "fail" ? "×" : ""}
                            </span>
                          ))}
                        </span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </TableScroll>
        )}
      </div>
    </section>
  );
}
