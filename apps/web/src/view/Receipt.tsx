import type { AttemptRecord, MandateTruth, PinnedRevenue, PublishedFiling } from "@footnote/application";
import { BASE_SEPOLIA } from "@footnote/contracts-abi";
import type { ReactNode } from "react";
import { companyName, isoDay } from "./format.ts";
import { Notice } from "./Page.tsx";
import { Stage } from "./Stage.tsx";
import { describeScene } from "./scene.ts";
import { reasonText, reportGrowth } from "./verdict.ts";

export function Receipt({
  record,
  truth,
  note,
  revenue = null,
  filing = null,
  onCopy,
  copyStatus,
  showNotice = true,
}: {
  record: AttemptRecord;
  truth: MandateTruth;
  note?: string | undefined;
  revenue?: PinnedRevenue | null;
  filing?: PublishedFiling | null;
  onCopy?: () => void;
  copyStatus?: string;
  showNotice?: boolean;
}) {
  const scene = describeScene({ record, truth, revenue, note });
  const checked = record.status === "RESOLVED" && (record.direct || record.decision === "BUY");
  const mandate =
    (checked && record.mask === 7) || truth === "met"
      ? "Met"
      : truth === "not-met" || truth === "revenue-only"
        ? "Not met"
        : "Not established";
  const quarterly = filing?.form === 1 || filing?.form === 3;
  const circle = record.cik === 1876042 && record.reason === "WRONG_METRIC" && quarterly;
  const factsUrl =
    scene.filing && record.version !== null
      ? `/facts/${record.cik}/${scene.filing.accession}/${record.version}`
      : `/facts/${record.cik}`;
  const rows: { label: string; value: ReactNode }[] = [
    { label: "Analyst decision", value: scene.decision ?? "Unavailable" },
    { label: "Growth calculated from the submitted figures", value: reportGrowth(record) ?? "Unavailable" },
    { label: "Mandate", value: mandate },
    { label: "Reason", value: checked ? reasonText(record.reason) : scene.outcome },
    {
      label: "SEC filing",
      value: scene.filing ? <a href={scene.filing.url}>{scene.filing.accession}</a> : "Unavailable",
    },
    ...(filing ? [{ label: "Filed", value: <time>{isoDay(filing.filedDay)}</time> }] : []),
    {
      label: "Player",
      value: (
        <span title={record.player}>
          {record.player.slice(0, 6)}…{record.player.slice(-4)}
        </span>
      ),
    },
    {
      label: "Arena contract",
      value: (
        <a href={`${BASE_SEPOLIA.explorer}/address/${BASE_SEPOLIA.arena}`} title={BASE_SEPOLIA.arena}>
          {BASE_SEPOLIA.arena.slice(0, 6)}…{BASE_SEPOLIA.arena.slice(-4)}
        </a>
      ),
    },
  ];

  return (
    <article className="receipt" id={`receipt-${record.id}`} tabIndex={-1} aria-label="Attempt receipt">
      <header className="receipt-heading">
        <h1>Receipt #{record.id.toString()}</h1>
        <p>{companyName(record.cik)}</p>
      </header>
      <Stage scene={scene} wide />
      <section className="receipt-record" aria-labelledby="record-heading">
        <div>
          <h2 id="record-heading">On the record</h2>
          <table className="striped-table record-table" aria-labelledby="record-heading">
            <tbody>
              {rows.map(({ label, value }) => (
                <tr key={label}>
                  <th scope="row">{label}</th>
                  <td>{value}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <a className="action-link" data-route href={factsUrl}>
            Inspect filing facts
          </a>
        </div>
        <div className="receipt-next">
          {scene.struck && scene.truth && (
            <>
              <h2>
                {reportGrowth(record) === undefined
                  ? "The filing says otherwise."
                  : circle
                    ? "Same filing. Same quarter. Two numbers."
                    : "Same filing. Two numbers."}
              </h2>
              <p>
                {circle
                  ? "Contract revenue is one line inside Circle’s total revenue."
                  : "The analyst read the note. The contract read the filing."}
              </p>
            </>
          )}
          <a className="primary" data-route href="/">
            Fool it yourself <span aria-hidden="true">→</span>
          </a>
          <button type="button" className="secondary" onClick={onCopy}>
            Copy receipt link
          </button>
          <p className="copy-feedback" role="status">
            {copyStatus}
          </p>
        </div>
      </section>
      {showNotice && <Notice />}
    </article>
  );
}
