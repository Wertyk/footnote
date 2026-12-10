import type { ReactNode } from "react";

export function TableScroll({
  "aria-label": label,
  children,
}: {
  "aria-label": string;
  children: ReactNode;
}) {
  return (
    // biome-ignore lint/a11y/noNoninteractiveTabindex: Keyboard users need to scroll wide tables.
    <section className="table-scroll" tabIndex={0} aria-label={label}>
      {children}
    </section>
  );
}
