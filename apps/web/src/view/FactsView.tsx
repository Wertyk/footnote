import { type PinnedRevenue, type PublishedFiling, pinnedRevenue } from "@footnote/application";
import { COMPANIES, type Fact, type Filing, findCompany } from "@footnote/domain";
import { compareFiling } from "./compare-filing.ts";
import { Footnote, FootnoteMarker } from "./Footnote.tsx";
import { companyName, formatNumber, isoDay, revenueDetail } from "./format.ts";
import { figureSize } from "./Stage.tsx";
import { TableScroll } from "./TableScroll.tsx";
import { formatGrowth, secFilingUrl } from "./verdict.ts";

const forms = { 1: "10-Q", 2: "10-K", 3: "10-Q/A", 4: "10-K/A" };
const contractRevenueTag = "us-gaap:RevenueFromContractWithCustomerExcludingAssessedTax";

function RevenuePanel({
  label,
  detail,
  revenue,
  quoted = false,
}: {
  label: string;
  detail: string;
  revenue: PinnedRevenue;
  quoted?: boolean;
}) {
  const value = formatGrowth(revenue.growthBps);
  return (
    <div className={`revenue-panel${quoted ? " revenue-panel-quoted" : ""}`}>
      <h2>{label}</h2>
      <strong className={`revenue-figure ${figureSize(value)}`}>{value}</strong>
      <p>{detail}</p>
      <p className="num">{revenueDetail(revenue)}</p>
    </div>
  );
}

export function FactsView({
  cik,
  filing,
  facts,
  root,
  sourceHash,
  registered,
  registryError,
  retryRegistry,
  search,
  onSearch,
  onCompany,
  archived = false,
}: {
  cik: number;
  filing: Filing;
  facts: readonly Fact[];
  root: string;
  sourceHash: string;
  registered: PublishedFiling | null | undefined;
  registryError: boolean;
  retryRegistry(): void;
  search: string;
  onSearch(value: string): void;
  onCompany(cik: number): void;
  archived?: boolean;
}) {
  const filtered = facts.filter(({ tag }) => tag.toLowerCase().includes(search.trim().toLowerCase()));
  const footnote = "snapshot-filing";
  const mismatches = registered && compareFiling({ filing, root, sourceHash }, registered);
  if (mismatches && cik !== filing.cik && !mismatches.includes("cik")) mismatches.unshift("cik");
  const rootStatus = mismatches
    ? mismatches.length
      ? "MISMATCH"
      : "MATCH"
    : registered === null || registryError
      ? "UNAVAILABLE"
      : "CHECKING";
  const company = findCompany(cik);
  const revenue =
    rootStatus === "MATCH" && company ? pinnedRevenue({ filing, facts, tags: company.tags }) : null;
  const quote =
    rootStatus === "MATCH" && company?.cik === 1876042
      ? pinnedRevenue({ filing, facts, tags: { ...company.tags, revenue: contractRevenueTag } })
      : null;

  return (
    <section>
      <header className="facts-heading">
        <div>
          <h1>{companyName(filing.cik)}</h1>
          <p>
            {forms[filing.form]}, period ended <time className="num">{isoDay(filing.periodEndDay)}</time>
            <FootnoteMarker name={footnote} />
          </p>
        </div>
        <div className="registry-check">
          <div className={`registry-stamp registry-${rootStatus.toLowerCase()}`} role="status">
            <span>Filing checked in your browser</span>
            <strong>{rootStatus}</strong>
          </div>
          {mismatches && mismatches.length > 0 && <p>Filing mismatch: {mismatches.join(", ")}</p>}
          {registryError && registered !== undefined && <p>last checked earlier, registry unavailable now</p>}
          {registryError && (
            <button type="button" className="secondary" onClick={retryRegistry}>
              Retry registry read
            </button>
          )}
        </div>
      </header>
      {(quote || revenue) && (
        <section className="revenue-pair" aria-label="Revenue in the filing">
          {quote && (
            <RevenuePanel
              label="What a note can quote"
              detail="Revenue from contracts with customers"
              revenue={quote}
              quoted
            />
          )}
          {revenue && company && (
            <RevenuePanel
              label="What the mandate reads"
              detail={`${company.tags.revenue.replace(/^us-gaap:/, "")}, the tag pinned in the registry`}
              revenue={revenue}
            />
          )}
        </section>
      )}
      <div className="facts-body">
        <div className="fact-controls">
          <div className="field">
            <label htmlFor="fact-company">Company</label>
            <select id="fact-company" value={cik} onChange={(event) => onCompany(Number(event.target.value))}>
              {COMPANIES.map(({ cik, name, ticker }) => (
                <option key={cik} value={cik}>
                  {ticker} · {name}
                </option>
              ))}
            </select>
          </div>
          <div className="field">
            <label htmlFor="tag-search">Search by tag</label>
            <input
              type="search"
              id="tag-search"
              value={search}
              onChange={(event) => onSearch(event.target.value)}
            />
          </div>
        </div>
        <TableScroll aria-label="Filing facts table">
          <table className="striped-table facts-table">
            <caption>
              {formatNumber(filtered.length)} of {formatNumber(facts.length)} facts
            </caption>
            <thead>
              <tr>
                <th scope="col">Tag</th>
                <th scope="col">Start date</th>
                <th scope="col">End date</th>
                <th scope="col">USD</th>
              </tr>
            </thead>
            <tbody>
              {filtered.map(({ tag, startDay, endDay, value }, index) => (
                <tr key={`${tag}-${startDay}-${endDay}-${value}-${index}`}>
                  <th scope="row">{tag}</th>
                  <td>
                    <time>{isoDay(startDay)}</time>
                  </td>
                  <td>
                    <time>{isoDay(endDay)}</time>
                  </td>
                  <td>{formatNumber(value)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableScroll>
        {filtered.length === 0 && <p>No tags match your search.</p>}
        <dl className="root-details">
          <div>
            <dt>{archived ? "Filing version root in FactRegistry" : "Latest root in FactRegistry"}</dt>
            <dd className="num">{registered?.root ?? "Unavailable"}</dd>
          </div>
          <div>
            <dt>Snapshot root</dt>
            <dd className="num">{root}</dd>
          </div>
        </dl>
        <Footnote name={footnote}>
          SEC filing <a href={secFilingUrl(filing.cik, filing.accession)}>{filing.accession}</a>, filed{" "}
          <time className="num">{isoDay(filing.filedDay)}</time>.
        </Footnote>
      </div>
    </section>
  );
}
