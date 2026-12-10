import type { ReactNode } from "react";
import type { Route } from "./route.ts";

export function Notice() {
  return <p className="notice">Test tokens only. Not investment advice.</p>;
}

export function Page({ page, children }: { page: Route["page"]; children: ReactNode }) {
  return (
    <div className="sheet">
      <a className="skip-link" href="#content">
        Skip to content
      </a>
      <header className="masthead">
        <a className="wordmark" href="/" data-route aria-label="Footnote home">
          Footnote<sup aria-hidden="true">1</sup>
        </a>
        <nav aria-label="Main navigation">
          <a data-route href="/" aria-current={page === "arena" ? "page" : undefined}>
            Arena
          </a>
          <a data-route href="/agent" aria-current={page === "agent" ? "page" : undefined}>
            Agent
          </a>
          <a data-route href="/facts/1876042" aria-current={page === "facts" ? "page" : undefined}>
            Facts
          </a>
          <a data-route href="/stats" aria-current={page === "stats" ? "page" : undefined}>
            Stats
          </a>
        </nav>
      </header>
      <main id="content" tabIndex={-1}>
        {children}
      </main>
      <footer className="page-footer">
        <div className="footer-rule" aria-hidden="true" />
        <p>
          <sup aria-hidden="true">1</sup> No footnote, no trade.
        </p>
        {page === "arena" && (
          <p>
            <sup aria-hidden="true">2</sup> Notes never go on-chain, only a hash does.
          </p>
        )}
        <div className="footer-meta">
          <Notice />
          <span>
            Base Sepolia ·{" "}
            <a className="action-link" href="#font-licenses">
              Fonts
            </a>
          </span>
        </div>
        <div className="font-links" id="font-licenses" tabIndex={-1}>
          <a href="/licenses/roboto-serif-OFL.txt">Roboto Serif license</a>
          <a href="/licenses/courier-prime-OFL.txt">Courier Prime license</a>
        </div>
      </footer>
    </div>
  );
}

export function ReadMessage({
  title,
  children,
  retry,
}: {
  title: string;
  children: ReactNode;
  retry?: (() => void) | undefined;
}) {
  return (
    <section className="read-message">
      <h1>{title}</h1>
      <p role="status">{children}</p>
      {retry && (
        <button type="button" className="secondary" onClick={retry}>
          Retry
        </button>
      )}
    </section>
  );
}
