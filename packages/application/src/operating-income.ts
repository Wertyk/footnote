import type { Fact } from "@footnote/domain";

export function operatingIncome(facts: readonly Fact[], tag: string, period: Fact): Fact | null {
  return (
    facts.find(
      (fact) => fact.tag === tag && fact.startDay === period.startDay && fact.endDay === period.endDay,
    ) ?? null
  );
}
