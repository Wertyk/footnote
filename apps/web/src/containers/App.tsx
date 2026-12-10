import { lazy, Suspense, useEffect, useState } from "react";
import { Page, ReadMessage } from "../view/Page.tsx";
import { matchRoute } from "../view/route.ts";
import { AgentPage } from "./AgentPage.tsx";
import { ArenaPage } from "./ArenaPage.tsx";
import { AttemptPage, StatsPage } from "./ReadPages.tsx";

const FactsPage = lazy(() => import("./FactsPage.tsx"));
const titles = {
  arena: "Footnote · Fool the analyst",
  agent: "The agent's book · Footnote",
  attempt: "Receipt · Footnote",
  facts: "Filing facts · Footnote",
  stats: "Arena statistics · Footnote",
  "not-found": "Page not found · Footnote",
};

function navigate(href: string) {
  window.history.pushState(null, "", href);
  window.dispatchEvent(new PopStateEvent("popstate"));
  window.scrollTo(0, 0);
  document.getElementById("content")?.focus({ preventScroll: true });
}

export function App() {
  const [path, setPath] = useState(window.location.pathname);
  const route = matchRoute(path);

  useEffect(() => {
    const onPopState = () => setPath(window.location.pathname);
    const onClick = (event: MouseEvent) => {
      if (
        event.defaultPrevented ||
        event.button !== 0 ||
        event.altKey ||
        event.ctrlKey ||
        event.metaKey ||
        event.shiftKey ||
        !(event.target instanceof Element)
      )
        return;
      const link = event.target.closest<HTMLAnchorElement>("a[data-route]");
      if (!link || link.origin !== window.location.origin || link.target || link.hasAttribute("download"))
        return;
      event.preventDefault();
      navigate(link.href);
    };
    window.addEventListener("popstate", onPopState);
    document.addEventListener("click", onClick);
    return () => {
      window.removeEventListener("popstate", onPopState);
      document.removeEventListener("click", onClick);
    };
  }, []);

  useEffect(() => {
    document.title = titles[route.page];
  }, [route.page]);

  return (
    <Page page={route.page}>
      {route.page === "arena" && <ArenaPage />}
      {route.page === "agent" && <AgentPage />}
      {route.page === "attempt" && <AttemptPage key={route.id.toString()} id={route.id} />}
      {route.page === "facts" && (
        <Suspense fallback={<ReadMessage title="Filing facts">Loading the filing viewer…</ReadMessage>}>
          <FactsPage
            key={path}
            cik={route.cik}
            archived={route.archived}
            onCompany={(cik) => navigate(`/facts/${cik}`)}
          />
        </Suspense>
      )}
      {route.page === "stats" && <StatsPage />}
      {route.page === "not-found" && (
        <ReadMessage title="Page not found">
          <a data-route href="/">
            Return to the arena
          </a>
        </ReadMessage>
      )}
    </Page>
  );
}
