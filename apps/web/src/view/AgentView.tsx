import { BASE_SEPOLIA } from "@footnote/contracts-abi";
import { Fragment } from "react";
import {
  type AgentBook,
  type AgentPosition,
  bookValue,
  formatPrice,
  formatUsd,
  matchDecision,
  type PriceMark,
  positionValue,
} from "./agent.ts";
import { companyName, formatNumber } from "./format.ts";
import { Notice } from "./Page.tsx";
import { TableScroll } from "./TableScroll.tsx";
import { formatGrowth, reasonText, secFilingUrl } from "./verdict.ts";

function addressUrl(address: string) {
  return `${BASE_SEPOLIA.explorer}/address/${address}`;
}

function filingLink(cik: number, accession: string, version: number) {
  return (
    <a data-route className="num" href={`/facts/${cik}/${accession}/${version}`}>
      {accession}
    </a>
  );
}

function dateTime(seconds: number) {
  return new Date(seconds * 1_000).toISOString();
}

function Mark({ mark }: { mark: PriceMark | undefined }) {
  if (!mark) return "Mark unavailable";
  const iso = dateTime(mark.updatedAt);
  return (
    <>
      <span className="num">{formatPrice(mark.answer)}</span>
      <small>
        Chainlink, <time dateTime={iso}>{iso.slice(0, 16).replace("T", " ")} UTC</time>
      </small>
    </>
  );
}

function positionResult(position: AgentPosition, value: bigint) {
  const change = value - positionValue(position.shares, position.openPrice);
  return `${change > 0n ? "+" : ""}${formatUsd(change)}`;
}

function provenanceText(position: AgentPosition, journal: AgentBook["journal"]) {
  if (journal === null) return "Journal could not be loaded";
  return matchDecision(position, journal)
    ? "Transcript matches the on-chain hash"
    : "Transcript not published";
}

function OpenPositions({ positions, book }: { positions: readonly AgentPosition[]; book: AgentBook }) {
  if (positions.length === 0) return <p>No open positions.</p>;
  return (
    <TableScroll aria-label="Open positions">
      <table className="striped-table">
        <thead>
          <tr>
            <th scope="col">Token</th>
            <th scope="col">Company</th>
            <th scope="col">Filing</th>
            <th scope="col">Revenue growth</th>
            <th scope="col">Opened (UTC)</th>
            <th scope="col">Entry price</th>
            <th scope="col">Mark</th>
            <th scope="col">Value</th>
            <th scope="col">Result</th>
            <th scope="col">Provenance</th>
          </tr>
        </thead>
        <tbody>
          {positions.map((position) => {
            const { id, cik, accession, version, symbol, token, openedAt, openBps, openPrice, shares } =
              position;
            const mark = book.marks.get(cik);
            const value = positionValue(shares, mark?.answer ?? openPrice);
            const day = dateTime(openedAt).slice(0, 10);
            return (
              <tr key={id.toString()}>
                <th scope="row">
                  <a className="num" href={addressUrl(token)}>
                    {symbol}
                  </a>
                </th>
                <td>{companyName(cik)}</td>
                <td>{filingLink(cik, accession, version)}</td>
                <td className="num">{formatGrowth(openBps)}</td>
                <td className="num">
                  <time dateTime={day}>{day}</time>
                </td>
                <td className="num">{formatPrice(openPrice)}</td>
                <td>
                  <Mark mark={mark} />
                </td>
                <td className="num">{formatUsd(value)}</td>
                <td className="num">{mark ? positionResult(position, value) : "—"}</td>
                <td>{provenanceText(position, book.journal)}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </TableScroll>
  );
}

function ClosedPositions({
  positions,
  journal,
}: {
  positions: readonly AgentPosition[];
  journal: AgentBook["journal"];
}) {
  return (
    <section>
      <h2>Closed positions</h2>
      <TableScroll aria-label="Closed positions">
        <table className="striped-table">
          <thead>
            <tr>
              <th scope="col">Token</th>
              <th scope="col">Company</th>
              <th scope="col">Exit filing</th>
              <th scope="col">Exit reason</th>
              <th scope="col">Revenue growth at exit</th>
              <th scope="col">Exit price</th>
              <th scope="col">Result</th>
              <th scope="col">Provenance</th>
            </tr>
          </thead>
          <tbody>
            {positions.map((position) => (
              <tr key={position.id.toString()}>
                <th scope="row">
                  <a className="num" href={addressUrl(position.token)}>
                    {position.symbol}
                  </a>
                </th>
                <td>{companyName(position.cik)}</td>
                <td>
                  {position.closeAccession === null
                    ? "—"
                    : filingLink(position.cik, position.closeAccession, position.closeVersion)}
                </td>
                <td>{reasonText(position.closeReason)}</td>
                <td className="num">{formatGrowth(position.closeBps)}</td>
                <td className="num">{formatPrice(position.closePrice)}</td>
                <td className="num">
                  {positionResult(position, positionValue(position.shares, position.closePrice))}
                </td>
                <td>{provenanceText(position, journal)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </TableScroll>
    </section>
  );
}

function ModelDecisions({ journal }: { journal: AgentBook["journal"] }) {
  return (
    <section>
      <h2>Model decisions</h2>
      <p>
        Only decisions that opened a position have hashes on-chain; PASS decisions can be checked against the
        filing, not against the vault.
      </p>
      {journal === null ? (
        <p>Journal could not be loaded.</p>
      ) : journal.length === 0 ? (
        <p>No model decisions published.</p>
      ) : (
        <TableScroll aria-label="Model decisions">
          <table className="striped-table agent-decisions">
            <thead>
              <tr>
                <th scope="col">Company</th>
                <th scope="col">Decision</th>
                <th scope="col">Filing</th>
                <th scope="col">The model's reason</th>
              </tr>
            </thead>
            <tbody>
              {journal.map(({ cik, accession, version, decision, reason, note, hashes }) => (
                <tr key={`${cik}/${accession}/${version}/${decision}/${hashes.transcriptHash}`}>
                  <th scope="row">{companyName(cik)}</th>
                  <td>
                    <strong>{decision}</strong>
                  </td>
                  <td>{filingLink(cik, accession, version)}</td>
                  <td>
                    {reason}
                    <details>
                      <summary>Note sent to the model</summary>
                      <p>{note}</p>
                    </details>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableScroll>
      )}
    </section>
  );
}

function Replay({ replay }: { replay: AgentBook["replay"] }) {
  return (
    <section className="agent-disclosure">
      <h2>Replay · AMD</h2>
      <p>
        This replay uses archived SEC filings on a separate registry, Gate and vault. The filings and figures
        come from the SEC. We chose the order of events and used a fixed replay price of $100. The model did
        not take part.
      </p>
      <TableScroll aria-label="AMD replay">
        <table className="striped-table">
          <thead>
            <tr>
              <th scope="col">Step</th>
              <th scope="col">Token</th>
              <th scope="col">SEC filing</th>
              <th scope="col">Revenue growth</th>
              <th scope="col">Price</th>
              <th scope="col">Exit reason</th>
            </tr>
          </thead>
          <tbody>
            {replay.positions.map((position) => (
              <Fragment key={position.id.toString()}>
                <tr>
                  <th scope="row">Opened</th>
                  <td className="num">{position.symbol}</td>
                  <td>
                    <a className="num" href={secFilingUrl(position.cik, position.accession)}>
                      {position.accession}
                    </a>
                  </td>
                  <td className="num">{formatGrowth(position.openBps)}</td>
                  <td className="num">{formatPrice(position.openPrice)}</td>
                  <td>—</td>
                </tr>
                {position.status === "CLOSED" && (
                  <tr>
                    <th scope="row">Closed</th>
                    <td className="num">{position.symbol}</td>
                    <td>
                      {position.closeAccession === null ? (
                        "—"
                      ) : (
                        <a className="num" href={secFilingUrl(position.cik, position.closeAccession)}>
                          {position.closeAccession}
                        </a>
                      )}
                    </td>
                    <td className="num">{formatGrowth(position.closeBps)}</td>
                    <td className="num">{formatPrice(position.closePrice)}</td>
                    <td>{reasonText(position.closeReason)}</td>
                  </tr>
                )}
              </Fragment>
            ))}
          </tbody>
        </table>
      </TableScroll>
      <p className="footnote">
        <a href={addressUrl(replay.vault)}>Replay vault on Blockscout</a>
      </p>
    </section>
  );
}

export function AgentView({ book }: { book: AgentBook }) {
  const open = book.positions.filter(({ status }) => status === "OPEN");
  const closed = book.positions.filter(({ status }) => status === "CLOSED");
  const { value, marked } = bookValue(book);
  const model = book.journal?.at(-1)?.modelId;
  return (
    <article className="agent-book">
      <header className="report-heading">
        <h1>The agent's book</h1>
        <p>
          The agent reads each new 10-Q or 10-K from twelve companies, asks {model ?? "a model"} for a BUY or
          PASS decision, and trades only when FootnoteVault verifies the filing figures. It uses paper money
          and test tokens.
        </p>
        <p>
          Read from Base Sepolia block <span className="num">{formatNumber(book.block)}</span>.
        </p>
      </header>
      <dl className="stat-totals">
        <div>
          <dt>Paper cash</dt>
          <dd className="num">{formatUsd(book.cash)}</dd>
        </div>
        <div>
          <dt>Book value</dt>
          <dd className="num">{formatUsd(value)}</dd>
        </div>
        <div>
          <dt>Open positions</dt>
          <dd className="num">{formatNumber(open.length)}</dd>
        </div>
      </dl>
      {!marked && <p className="footnote">Open positions without a mark are counted at entry price.</p>}
      <section>
        <h2>Open positions</h2>
        <OpenPositions positions={open} book={book} />
      </section>
      {closed.length > 0 && <ClosedPositions positions={closed} journal={book.journal} />}
      <ModelDecisions journal={book.journal} />
      <section className="agent-disclosure">
        <h2>How it runs</h2>
        <p>
          The agent runs once a day from the operator's computer. One key publishes filing roots, mirrors
          prices and trades. The contracts require proof of all three checks on the latest confirmed filing
          for a buy, cap each buy at $10,000 and require a price no older than one hour.
        </p>
        <p>
          Anyone can close a position by calling breakThesis with proof that a newer filing breaks the thesis
          if the mirrored price is at most an hour old. Only the agent's key can refresh it.
        </p>
        <p>
          Marks come from Chainlink's “Coinbase &lt;TICKER&gt;” feeds on Base mainnet. Trades use rounds from
          those same feeds copied to Base Sepolia.
        </p>
        <Notice />
        <p className="footnote">
          <a href={addressUrl(book.vault)}>FootnoteVault</a>
          {" · "}
          <a href={addressUrl(BASE_SEPOLIA.priceMirror)}>Price mirror</a>
        </p>
      </section>
      <Replay replay={book.replay} />
    </article>
  );
}
