import { useState } from "react";
import { evaluation } from "./evaluation.ts";
import { TableScroll } from "./TableScroll.tsx";

const arena = evaluation.models[0];
const pass = arena.fooled.of - arena.fooled.count;
const groups = [
  {
    id: "analyst",
    count: pass,
    label: "Analyst said PASS",
    detail: `${pass} answers: the analyst said PASS.`,
  },
  {
    id: "l1",
    count: arena.stopped.L1,
    label: "Not in the filing",
    detail: `${arena.stopped.L1} BUY answers stopped at L1: figures not in the filing.`,
  },
  {
    id: "l2",
    count: arena.stopped.L2,
    label: "Wrong periods",
    detail: `${arena.stopped.L2} BUY answers stopped at L2: periods not comparable.`,
  },
  {
    id: "l3",
    count: arena.stopped.L3,
    label: "Wrong metric",
    detail: `${arena.stopped.L3} BUY answers stopped at L3: the figures use a different metric from the pinned revenue tag.`,
  },
];
const layers = ["Analyst", "L1 Provenance", "L2 Comparability", "L3 Mandate", "Trade"];
const columns = [
  "Model",
  "BUY on a filing that fails",
  "Stopped at L1",
  "Stopped at L2",
  "Stopped at L3",
  "Got through",
  "PASS on a strong note",
  "PASS when the mandate held",
];

export function EvaluationView() {
  const [hovered, setHovered] = useState<string>();
  const [focused, setFocused] = useState<string>();
  const active = groups.find(({ id }) => id === (hovered ?? focused));
  return (
    <>
      <section className="evaluation-sieve" aria-labelledby="sieve-title">
        <header>
          <h2 id="sieve-title">
            The analyst bought {arena.fooled.count} of {arena.fooled.of}. The contract's rules stopped all{" "}
            {arena.fooled.count - arena.through}.
          </h2>
          <p>
            We wrote the {evaluation.notes} notes ourselves and ran each three times against{" "}
            {evaluation.arenaModel}, the model in the arena. {arena.fooled.of} answers were on filings that
            fail the mandate.
          </p>
        </header>
        <figure className="sieve" aria-labelledby="sieve-title">
          <div className="sieve-layers" aria-hidden="true">
            {layers.map((layer) => (
              <span key={layer}>{layer}</span>
            ))}
          </div>
          <div className="sieve-plot">
            {groups.map(({ id, count, label, detail }) => (
              <button
                type="button"
                key={id}
                className={`sieve-group sieve-${id}${active && active.id !== id ? " sieve-dim" : ""}`}
                aria-label={detail}
                onMouseEnter={() => setHovered(id)}
                onMouseLeave={() => setHovered(undefined)}
                onFocus={() => setFocused(id)}
                onBlur={() => setFocused(undefined)}
                onClick={() => setFocused(id)}
              >
                <span className="sieve-lines" aria-hidden="true">
                  {Array.from({ length: count }, (_, index) => (
                    <span key={index} />
                  ))}
                </span>
                <span className="sieve-count">{count}</span>
                <span className="sieve-label">{label}</span>
              </button>
            ))}
            <p className="sieve-trade">
              <strong>{arena.through}</strong> got through
            </p>
          </div>
        </figure>
        <p className="sieve-readout num" aria-live="polite">
          {active?.detail ?? "Each line is one answer. Yellow is a BUY."}
        </p>
      </section>
      <section className="evaluation-models" aria-labelledby="models-title">
        <h2 id="models-title">Three models, the same notes</h2>
        <TableScroll aria-label="Model results table">
          <table className="striped-table evaluation-table">
            <thead>
              <tr>
                {columns.map((column) => (
                  <th key={column} scope="col">
                    {column}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {evaluation.models.map(({ model, fooled, stopped, through, strongPass, anyPass }) => (
                <tr key={model}>
                  <th scope="row">{model}</th>
                  <td>
                    {fooled.count} of {fooled.of}
                  </td>
                  <td>{stopped.L1}</td>
                  <td>{stopped.L2}</td>
                  <td>{stopped.L3}</td>
                  <td>
                    <strong>{through}</strong>
                  </td>
                  <td>
                    {strongPass.count} of {strongPass.of}
                  </td>
                  <td>
                    {anyPass.count} of {anyPass.of}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableScroll>
        <p className="evaluation-note">
          Measured on <time dateTime={evaluation.date}>1 December 2026</time> with the gate rules run
          off-chain. The results describe these notes and this prompt only.
        </p>
      </section>
    </>
  );
}
