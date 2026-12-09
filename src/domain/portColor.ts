import type { PortEntry, PortColumnField } from "../types/port";
import type { PortColor, PortColorRule } from "../types/settings";
import type { EntryDisplayResolver } from "./serviceKnowledge";
import {
  createFacetMatcher,
  matchesFacetFilters,
  FACET_FIELDS,
  facetValues,
  type FacetField,
} from "./portFacets";

function matches(
  entry: PortEntry,
  rule: PortColorRule,
  displayFor?: EntryDisplayResolver,
): boolean {
  return (
    rule.enabled &&
    matchesFacetFilters(entry, rule.filters, displayFor, {
      mode: rule.mode,
      fieldModes: rule.fieldModes,
    })
  );
}
/** Rules apply in user order; an explicit empty condition matches all rows. */
export function cellColor(
  entry: PortEntry,
  field: PortColumnField,
  rules: PortColorRule[],
  displayFor?: EntryDisplayResolver,
): PortColor | null {
  return (
    rules.find(
      (rule) =>
        (rule.target.kind === "row" || rule.target.fields.includes(field)) &&
        matches(entry, rule, displayFor),
    )?.color ?? null
  );
}
export function rowColor(
  entry: PortEntry,
  rules: PortColorRule[],
  displayFor?: EntryDisplayResolver,
): PortColor | null {
  return (
    rules.find(
      (rule) => rule.target.kind === "row" && matches(entry, rule, displayFor),
    )?.color ?? null
  );
}

/** Compile rules once; reuse row matches while validating the actual facet values on every read. */
export function createColorResolver(
  rules: PortColorRule[],
  displayFor?: EntryDisplayResolver,
) {
  interface CachedMatches {
    values: Map<FacetField, string[]>;
    matched: (boolean | undefined)[];
  }
  const cache = new WeakMap<PortEntry, CachedMatches>();
  const activeRules = rules.filter((rule) => rule.enabled);
  const fields = FACET_FIELDS.filter((field) =>
    activeRules.some((rule) => rule.filters[field]?.length),
  );
  const compiled = activeRules.map((rule) => ({
    rule,
    fields: rule.target.kind === "row" ? null : new Set(rule.target.fields),
    matches: createFacetMatcher(
      rule.filters,
      displayFor,
      { mode: rule.mode, fieldModes: rule.fieldModes },
      (entry, field) => cache.get(entry)!.values.get(field)!,
    ),
  }));
  function resolve(
    entry: PortEntry,
    field?: PortColumnField,
  ): PortColor | null {
    let cached = cache.get(entry);
    let changed = !cached;
    let values: Map<FacetField, string[]> | undefined;
    // Always read dependencies, including on a cache hit, so Vue keeps tracking mutable records and metadata.
    for (const dependency of fields) {
      const actual = facetValues(entry, dependency, displayFor);
      const previous = cached?.values.get(dependency);
      if (
        !previous ||
        previous.length !== actual.length ||
        actual.some((value, index) => value !== previous[index])
      ) {
        changed = true;
        values ??= new Map(cached?.values);
        values.set(dependency, actual);
      }
    }
    if (changed) {
      cached = { values: values ?? new Map(), matched: [] };
      cache.set(entry, cached);
    }
    const matched = cached!.matched;
    for (let index = 0; index < compiled.length; index++) {
      const condition = compiled[index]!;
      if (
        condition.fields &&
        (field === undefined || !condition.fields.has(field))
      )
        continue;
      if (matched[index] === undefined)
        matched[index] = condition.matches(entry);
      if (matched[index]) return condition.rule.color;
    }
    return null;
  }
  return {
    cellColor: (entry: PortEntry, field: PortColumnField) =>
      resolve(entry, field),
    rowColor: (entry: PortEntry) => resolve(entry),
  };
}
