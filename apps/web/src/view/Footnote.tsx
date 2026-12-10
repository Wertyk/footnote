import type { ReactNode } from "react";

export function FootnoteMarker({ name }: { name: string }) {
  return (
    <sup>
      <a id={`${name}-ref`} href={`#${name}`} aria-label="Filing footnote 1">
        ¹
      </a>
    </sup>
  );
}

export function Footnote({ name, children }: { name: string; children: ReactNode }) {
  return (
    <aside id={name} className="footnote" aria-label="Filing footnote 1" tabIndex={-1}>
      <a href={`#${name}-ref`} aria-label="Back to footnote reference">
        ¹
      </a>
      <span>{children}</span>
    </aside>
  );
}
