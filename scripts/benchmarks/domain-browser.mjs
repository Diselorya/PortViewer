import {
  port,
  profile,
  host,
} from "/src/domain/__tests__/workbenchFixtures.ts";
import { queryEntries } from "/src/domain/portQuery.ts";
import { groupEntries, facetOptions } from "/src/domain/portFacets.ts";
import * as coloring from "/src/domain/portColor.ts";
import { displayEntry } from "/src/domain/serviceKnowledge.ts";
import { DEFAULT_VISIBLE_COLUMNS } from "/src/types/settings.ts";
import { entryKey } from "/src/types/port.ts";
import { createPinia } from "pinia";
import { useAppStore } from "/src/stores/app.ts";

const seed = 15020261018;
let entries, displayFor, rules, profiles, hosts, cases;
const fnv = (text) => {
  let result = 2166136261;
  for (let index = 0; index < text.length; index++)
    result = Math.imul(result ^ text.charCodeAt(index), 16777619);
  return (result >>> 0).toString(16).padStart(8, "0");
};
async function resultDigest(value) {
  const text = value[0]?.entries
    ? value
        .map((group) => group.key + ":" + group.entries.map(entryKey).join(";"))
        .join("|")
    : value[0]?.protocol
      ? value.map(entryKey).join(";")
      : JSON.stringify(value);
  const sha256 = Array.from(
    new Uint8Array(
      await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)),
    ),
    (byte) => byte.toString(16).padStart(2, "0"),
  ).join("");
  return { length: value.length, ordered: fnv(text), sha256 };
}
window.portviewerBenchmark = {
  get caseNames() {
    return Object.keys(cases);
  },
  async prepare(size) {
    let random = seed;
    const next = () =>
      (random = (Math.imul(random, 1664525) + 1013904223) >>> 0);
    profiles = new Map(
      Array.from({ length: 32 }, (_, i) => [
        `profile-${i}`,
        profile({
          id: `profile-${i}`,
          original_name: `workload-${i}`,
          display_name_zh: `服务 ${i}`,
          summary: `业务接口描述 ${i}`,
          software_summary: `Runtime for workload ${i}`,
        }),
      ]),
    );
    hosts = new Map([
      ["", host({ machine_name: "test-machine" })],
      ...Array.from({ length: 256 }, (_, i) => [
        `10.2.0.${i}`,
        host({
          address: `10.2.0.${i}`,
          machine_name: `peer-${i}`,
          is_local: false,
          kind: "private",
        }),
      ]),
    ]);
    entries = Array.from({ length: size }, (_, index) => {
      const value = next(),
        udp = index % 5 === 0,
        listening = !udp && index % 3 === 0;
      const workload = `project-${index % 41}`;
      return port({
        pid: 100 + (index % 997),
        local_port: 1024 + (value % 62000),
        protocol: udp ? "Udp" : "Tcp",
        state: udp ? null : listening ? "Listen" : "Established",
        remote_address: listening ? null : `10.2.0.${index % 256}`,
        remote_port: listening ? null : [80, 443, 5432, 6379][index % 4],
        process_name: [
          "node.exe",
          "python.exe",
          "nginx",
          "postgres",
          "redis-server",
        ][index % 5],
        process_path: `C:\\projects\\${workload}\\server-${index % 7}.exe`,
        process_created_at: new Date(
          1700000000000 + index * 1000,
        ).toISOString(),
        service_profile_ids: [`profile-${index % 32}`],
        service_manager: index % 2 ? "Docker" : "Systemd",
        attributions: [
          {
            kind: index % 2 ? "DockerContainer" : "SystemdService",
            name: workload,
            description: `Application ${workload} API`,
            confidence: "Exact",
            source: "fixture",
            facts: [
              { label: "path", value: `/srv/${workload}` },
              {
                label: "mode",
                value: index % 2 ? "production" : "development",
              },
              { label: "image", value: `example/image:${index % 11}` },
            ],
          },
          {
            kind: index % 5 ? "NodeApplication" : "PythonApplication",
            name: `runtime-${index % 13}`,
            description: `Runtime ${index % 13}`,
            confidence: "High",
            source: "fixture",
            facts: [
              { label: "root", value: `/srv/${workload}` },
              {
                label: "command",
                value: `server --port ${1024 + (value % 62000)}`,
              },
              { label: "purpose", value: `HTTP endpoint ${index % 17}` },
            ],
          },
        ],
      });
    });
    const cache = new WeakMap();
    displayFor = (entry) => {
      let display = cache.get(entry);
      if (!display) {
        display = displayEntry(entry, profiles, hosts, "zh-CN");
        cache.set(entry, display);
      }
      return display;
    };
    const store = useAppStore(createPinia());
    store.serviceProfiles = profiles;
    store.hostContexts = hosts;
    store.updateSettings({ language: "zh-CN", refreshIntervalMs: 0 });
    rules = Array.from({ length: 20 }, (_, index) => ({
      id: `r-${index}`,
      enabled: true,
      filters:
        index === 19
          ? {}
          : {
              protocol: ["Tcp"],
              local_port: [String(65535 - index)],
              attribution_kind: ["DockerContainer", "NodeApplication"],
            },
      mode: "all",
      fieldModes: { attribution_kind: "all" },
      target:
        index % 2
          ? { kind: "row" }
          : { kind: "columns", fields: [...DEFAULT_VISIBLE_COLUMNS] },
      color: ["blue", "green", "amber", "red", "purple", "gray"][index % 6],
    }));
    const query = (text, sorts = [], facets = {}, options = {}) =>
      queryEntries(entries, text, [], [], sorts, facets, displayFor, options);
    cases = {
      "query.empty": () => query(""),
      "query.pid-exact": () => query("pid:807"),
      "query.process": () => query("process:node"),
      "query.three-tokens": () =>
        query("process:python protocol:tcp service:project"),
      "query.free-text-rank": () => query("80"),
      "facets.all": () =>
        query(
          "",
          [],
          {
            protocol: ["Tcp"],
            attribution_kind: ["DockerContainer", "NodeApplication"],
          },
          { mode: "all", fieldModes: { attribution_kind: "all" } },
        ),
      "facets.any": () =>
        query(
          "",
          [],
          {
            protocol: ["Udp"],
            attribution_kind: ["DockerContainer", "NodeApplication"],
          },
          { mode: "any", fieldModes: { attribution_kind: "any" } },
        ),
      "sort.numeric-stable": () =>
        query("", [
          { field: "pid", order: 1 },
          { field: "local_port", order: -1 },
        ]),
      "sort.string-stable": () =>
        query("", [
          { field: "process_name", order: 1 },
          { field: "attribution", order: -1 },
        ]),
      "group.protocol": () => groupEntries(entries, "protocol", displayFor),
      "group.remote-address": () =>
        groupEntries(entries, "remote_address", displayFor),
      "facet-options.remote-address": () =>
        facetOptions(entries, "remote_address", [], displayFor),
      "color.13-columns-20-rules-100-rows": () =>
        entries
          .slice(0, 100)
          .flatMap((entry) =>
            DEFAULT_VISIBLE_COLUMNS.map((field) =>
              coloring.cellColor(entry, field, rules, displayFor),
            ),
          ),
      "color.render-snapshot-13-columns-20-rules-100-rows": () => {
        const resolver = coloring.createColorResolver?.(rules, displayFor);
        return entries
          .slice(0, 100)
          .flatMap((entry) =>
            DEFAULT_VISIBLE_COLUMNS.map((field) =>
              resolver
                ? resolver.cellColor(entry, field)
                : coloring.cellColor(entry, field, rules, displayFor),
            ),
          );
      },
      "display.cold": () =>
        entries
          .map((entry) => displayEntry(entry, profiles, hosts, "zh-CN"))
          .map((value) => value.serviceName),
      "display.cached": () =>
        entries.map((entry) => displayFor(entry).serviceName),
      "display.actual-store-steady": () =>
        entries.map((entry) => store.displayFor(entry).serviceName),
      "display.actual-store-unrelated-profile-update": () => {
        store.serviceProfiles = new Map([
          ...store.serviceProfiles,
          [
            "unrelated-benchmark-profile",
            profile({ id: "unrelated-benchmark-profile" }),
          ],
        ]);
        return entries.map((entry) => store.displayFor(entry).serviceName);
      },
    };
    const raw = new TextEncoder().encode(JSON.stringify(entries));
    return {
      size,
      seed,
      attributionCountPerEntry: 2,
      factsPerAttribution: 3,
      sha256: Array.from(
        new Uint8Array(await crypto.subtle.digest("SHA-256", raw)),
        (byte) => byte.toString(16).padStart(2, "0"),
      ).join(""),
    };
  },
  async measure(name, warmups, repeats) {
    for (let index = 0; index < warmups; index++) cases[name]();
    const samples = [];
    let digest;
    for (let index = 0; index < repeats; index++) {
      const start = performance.now();
      const value = cases[name]();
      samples.push(performance.now() - start);
      const nextDigest = await resultDigest(value);
      if (digest && JSON.stringify(digest) !== JSON.stringify(nextDigest))
        throw new Error(`Nondeterministic ${name}`);
      digest = nextDigest;
    }
    const sorted = [...samples].sort((a, b) => a - b);
    return {
      warmups,
      repeats,
      samplesMs: samples,
      medianMs: sorted[Math.floor(sorted.length / 2)],
      p95Ms: sorted[Math.ceil(sorted.length * 0.95) - 1],
      digest,
    };
  },
};
