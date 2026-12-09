import {
  primaryAttribution,
  attributionSearchText,
  serviceManager,
  serviceManagerLabel,
} from "./attribution";
import { analyzeConnection } from "./connectionRelation";
import {
  facetValues,
  hasRemoteEndpoint,
  type FacetFilters,
  createFacetMatcher,
  type FacetConditionOptions,
} from "./portFacets";
import type { PortColumnField, PortEntry, SortSpec } from "../types/port";
import { displayField, type EntryDisplayResolver } from "./serviceKnowledge";
export type QueryField =
  | "port"
  | "pid"
  | "process"
  | "attribution"
  | "ip"
  | "state"
  | "protocol"
  | "text";
export interface QueryToken {
  field: QueryField;
  value: string;
}
const aliases: Record<string, QueryField> = {
  port: "port",
  pid: "pid",
  process: "process",
  proc: "process",
  service: "attribution",
  owner: "attribution",
  workload: "attribution",
  container: "attribution",
  project: "attribution",
  mode: "attribution",
  ip: "ip",
  state: "state",
  protocol: "protocol",
  proto: "protocol",
};
export function parseQuery(query: string): QueryToken[] {
  return query
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map((raw) => {
      const i = raw.indexOf(":");
      if (i > 0) {
        const field = aliases[raw.slice(0, i).toLowerCase()],
          value = raw
            .slice(i + 1)
            .trim()
            .toLowerCase();
        if (field && value) return { field, value };
      }
      return { field: "text", value: raw.toLowerCase() };
    });
}
/** Build each searchable field at most once per row, only when the query needs it. */
function createQueryMatcher(
  tokens: QueryToken[],
  displayFor?: EntryDisplayResolver,
) {
  const groups = new Map<QueryField, string[]>();
  for (const token of tokens) {
    const values = groups.get(token.field);
    if (values) values.push(token.value);
    else groups.set(token.field, [token.value]);
  }
  // Text-only searches need the complete field set, without per-row lazy getter closures.
  if (groups.size === 1 && groups.has("text")) {
    const textTokens = groups
      .get("text")!
      .map((value) => ({ value, numeric: /^\d+$/.test(value) }));
    return (entry: PortEntry): boolean => {
      const localPort = String(entry.local_port),
        remotePort =
          entry.remote_port === null ? "" : String(entry.remote_port),
        pid = String(entry.pid);
      let fields: string[] | undefined;
      for (const token of textTokens) {
        if (
          token.numeric &&
          (localPort === token.value ||
            remotePort === token.value ||
            pid === token.value)
        )
          continue;
        if (!fields) {
          const display = displayFor?.(entry),
            manager = serviceManager(entry);
          fields = [
            localPort,
            remotePort,
            pid,
            (entry.process_name ?? "").toLowerCase(),
            (entry.process_path ?? "").toLowerCase(),
            (
              attributionSearchText(entry) +
              " " +
              manager +
              " " +
              serviceManagerLabel(manager) +
              " " +
              (display?.serviceName ?? "") +
              " " +
              (display?.serviceDescription ?? "") +
              " " +
              (display?.softwareSummary ?? "")
            ).toLowerCase(),
            (
              entry.local_address +
              " " +
              (entry.remote_address ?? "") +
              " " +
              (display?.localHost ?? "") +
              " " +
              (display?.remoteHost ?? "")
            ).toLowerCase(),
            (entry.state ?? "").toLowerCase(),
            entry.protocol.toLowerCase(),
          ];
        }
        let found = false;
        for (const field of fields) {
          if (field.includes(token.value)) {
            found = true;
            break;
          }
        }
        if (!found) return false;
      }
      return true;
    };
  }
  return (entry: PortEntry): boolean => {
    let display: ReturnType<EntryDisplayResolver> | undefined;
    const getDisplay = () => (display ??= displayFor?.(entry));
    let ports: string[] | undefined,
      process: string[] | undefined,
      attribution: string | undefined,
      ips: string | undefined;
    const getPorts = () =>
      (ports ??= [
        String(entry.local_port),
        entry.remote_port === null ? "" : String(entry.remote_port),
      ]);
    const getProcess = () =>
      (process ??= [
        (entry.process_name ?? "").toLowerCase(),
        (entry.process_path ?? "").toLowerCase(),
      ]);
    const getAttribution = () => {
      if (attribution === undefined) {
        const metadata = getDisplay(),
          manager = serviceManager(entry);
        attribution = (
          attributionSearchText(entry) +
          " " +
          manager +
          " " +
          serviceManagerLabel(manager) +
          " " +
          (metadata?.serviceName ?? "") +
          " " +
          (metadata?.serviceDescription ?? "") +
          " " +
          (metadata?.softwareSummary ?? "")
        ).toLowerCase();
      }
      return attribution;
    };
    const getIps = () => {
      if (ips === undefined) {
        const metadata = getDisplay();
        ips = (
          entry.local_address +
          " " +
          (entry.remote_address ?? "") +
          " " +
          (metadata?.localHost ?? "") +
          " " +
          (metadata?.remoteHost ?? "")
        ).toLowerCase();
      }
      return ips;
    };
    for (const [field, values] of groups) {
      switch (field) {
        case "port":
          if (!values.every((value) => getPorts().includes(value)))
            return false;
          break;
        case "pid":
          if (!values.every((value) => String(entry.pid) === value))
            return false;
          break;
        case "process":
          if (
            !values.every((value) =>
              getProcess().some((text) => text.includes(value)),
            )
          )
            return false;
          break;
        case "attribution":
          if (!values.every((value) => getAttribution().includes(value)))
            return false;
          break;
        case "ip":
          if (!values.every((value) => getIps().includes(value))) return false;
          break;
        case "state":
          if (
            entry.protocol !== "Tcp" ||
            !values.every((value) =>
              (entry.state ?? "").toLowerCase().includes(value),
            )
          )
            return false;
          break;
        case "protocol":
          if (
            !values.every((value) =>
              entry.protocol.toLowerCase().startsWith(value),
            )
          )
            return false;
          break;
        case "text": {
          const fields = [
            ...getPorts(),
            String(entry.pid),
            ...getProcess(),
            getAttribution(),
            getIps(),
            (entry.state ?? "").toLowerCase(),
            entry.protocol.toLowerCase(),
          ];
          if (
            !values.every((value) =>
              fields.some((text) => text.includes(value)),
            )
          )
            return false;
          break;
        }
      }
    }
    return true;
  };
}
function rank(e: PortEntry, tokens: QueryToken[]) {
  const localPort = String(e.local_port),
    remotePort = String(e.remote_port ?? ""),
    pid = String(e.pid),
    name = (e.process_name ?? "").toLowerCase();
  let score = 0;
  for (const token of tokens)
    score +=
      (localPort === token.value ? 4 : 0) +
      (remotePort === token.value ? 3 : 0) +
      (pid === token.value ? 2 : 0) +
      (name === token.value ? 3 : 0);
  return score;
}
const sortCollator = new Intl.Collator("zh-CN", {
  numeric: true,
  sensitivity: "base",
});
function compare(a: unknown, b: unknown) {
  return typeof a === "number" && typeof b === "number"
    ? a - b
    : sortCollator.compare(String(a ?? ""), String(b ?? ""));
}
export function fieldValue(
  entry: PortEntry,
  field: PortColumnField,
  displayFor?: EntryDisplayResolver,
): unknown {
  const displayValue = displayField(entry, field, displayFor);
  if (displayValue !== undefined) return displayValue;
  if (field === "attribution")
    return primaryAttribution(entry)?.name ?? entry.process_name ?? "";
  if (field === "service_manager") return serviceManager(entry);
  if (field === "role") return analyzeConnection(entry).role;
  if (
    (field === "remote_address" || field === "remote_port") &&
    !hasRemoteEndpoint(entry)
  )
    return null;
  if (field === "attribution_kind" || field === "attribution_confidence")
    return facetValues(entry, field).join(" + ");
  return (entry as unknown as Record<string, unknown>)[field];
}
export function queryEntries(
  entries: PortEntry[],
  query: string,
  protocols: string[],
  states: string[],
  sort: SortSpec[],
  facets: FacetFilters = {},
  displayFor?: EntryDisplayResolver,
  options: FacetConditionOptions = {},
): PortEntry[] {
  const tokens = parseQuery(query);
  const combined = { ...facets };
  if (protocols.length) combined.protocol = protocols;
  if (states.length) combined.state = states;
  const matchesFacets = createFacetMatcher(combined, displayFor, options);
  const matchesQuery = tokens.length
    ? createQueryMatcher(tokens, displayFor)
    : null;
  const filtered = entries.filter(
    (entry) => matchesFacets(entry) && (!matchesQuery || matchesQuery(entry)),
  );
  if (!sort.length && !tokens.length) return filtered;
  return filtered
    .map((entry, index) => ({
      entry,
      index,
      rank: sort.length ? 0 : rank(entry, tokens),
      sortValues: sort.map((spec) => fieldValue(entry, spec.field, displayFor)),
    }))
    .sort((a, b) => {
      if (!sort.length && a.rank !== b.rank) return b.rank - a.rank;
      for (let index = 0; index < sort.length; index++) {
        const c = compare(a.sortValues[index], b.sortValues[index]);
        if (c) return c * sort[index]!.order;
      }
      return a.index - b.index;
    })
    .map((x) => x.entry);
}
