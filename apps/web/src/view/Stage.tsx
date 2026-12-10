import type { ReactNode } from "react";
import { beforeVerdict, type Reveal, type Scene } from "./scene.ts";

const stamps = { pass: "PASSED", fail: "FAILED", skipped: "NOT REACHED" };

export function figureSize(value: string) {
  const length = value.length;
  if (length <= 5) return "figure-short";
  if (length <= 7) return "figure-medium";
  if (length <= 9) return "figure-long";
  if (length <= 14) return "figure-extra-long";
  if (length <= 28) return "figure-dense";
  return "figure-max";
}

function Strike({ active, children }: { active: boolean; children: ReactNode }) {
  return active ? <s>{children}</s> : <span>{children}</span>;
}

export function Stage({
  scene,
  reveal,
  wide = false,
}: {
  scene: Scene;
  reveal?: readonly Reveal[] | undefined;
  wide?: boolean;
}) {
  const final = reveal === undefined || reveal.includes("footnote");
  const decision = final || reveal?.includes("decision") ? scene.decision : null;
  const verdict = final && scene.outcome !== null && scene.phase !== "pending";
  const struck = verdict && scene.struck;
  const reading = scene.phase === "reading";
  const animated = reading || reveal !== undefined;
  const footnote = final
    ? scene.footnote
    : decision || reveal?.length
      ? "The contract opens the filing."
      : beforeVerdict.reading;
  const claimLabel =
    scene.phase === "direct" ? "Submitted figures" : decision ? scene.claimLabel : "The note says";
  const claim = scene.claim ?? scene.claimWords;
  const description = `Claim: ${claim}${decision ? `, with a ${decision} decision from the analyst` : ""}${struck ? " that the contract stopped" : ""}.`;
  const outcome = final ? scene.outcome : null;
  return (
    <section
      className={`claim-stage${wide ? " claim-stage-wide" : ""}${verdict ? " claim-stage-final" : ""}${decision ? " claim-stage-decided" : ""}${reading ? " claim-stage-reading" : ""}${animated ? " claim-stage-animated" : ""}`}
      aria-label="Claim and footnote"
    >
      <figure className="claim-panel" aria-label={description}>
        <div className="claim-caption" aria-hidden="true">
          <span>{claimLabel}</span>
          {scene.ticker && <span className="num">{scene.ticker}</span>}
        </div>
        <div className="claim-values" aria-hidden="true">
          <div className={`claim-number ${scene.claim ? figureSize(scene.claim) : "claim-words"}`}>
            <Strike active={struck && scene.claim !== null}>{claim}</Strike>
            {scene.claim && <sup>1</sup>}
          </div>
          {decision && (
            <div className="claim-decision">
              <Strike active={struck}>{decision}</Strike>
            </div>
          )}
        </div>
        <span className="claim-scan" aria-hidden="true" />
      </figure>
      <div className="stage-footnote">
        <div className="stage-ruler" aria-hidden="true" />
        <p className="stage-reason">
          <sup aria-hidden="true">1</sup>{" "}
          <span aria-hidden={outcome === footnote || undefined}>{footnote}</span>
          {final && scene.filing && (
            <>
              {" "}
              <a href={scene.filing.url}>SEC filing</a>
            </>
          )}
        </p>
        <div className="stage-truth">
          {final && scene.truth && (
            <>
              <span>{scene.truth.label}</span>
              <strong className={`truth-number ${figureSize(scene.truth.value)}`}>{scene.truth.value}</strong>
              <span className="num">{scene.truth.detail}</span>
            </>
          )}
        </div>
        <ol className="stage-checks" aria-label="Contract checks">
          {scene.levels.map(({ id, label, state }) => {
            const visible = verdict || (state !== "skipped" && reveal?.includes(id));
            return (
              <li key={id} className={`stage-slot stage-slot-${id.toLowerCase()}`}>
                <span aria-hidden={visible && state !== "skipped" ? true : undefined}>
                  {id} {label}
                </span>
                {visible && state === "skipped" && <strong>{stamps[state]}</strong>}
                {visible && state !== "skipped" && (
                  <span className={`stage-stamp stage-stamp-${state}`}>
                    <span>
                      {id} {label}
                    </span>
                    <strong>{stamps[state]}</strong>
                  </span>
                )}
              </li>
            );
          })}
        </ol>
        <p className="stage-outcome" aria-live="polite">
          {outcome === footnote ? <span className="sr-only">{outcome}</span> : outcome}
        </p>
      </div>
    </section>
  );
}
