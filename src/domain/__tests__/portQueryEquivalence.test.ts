import { describe, expect, it } from "vitest";
import { queryEntries } from "../portQuery";
import { groupEntries } from "../portFacets";
import { port } from "./workbenchFixtures";
import type { PortEntry, SortSpec } from "../../types/port";

const source = () => [
  port({
    pid: 1,
    local_port: 80,
    process_name: "alpha",
    process_path: "/srv/app-2/server",
    state: "Listen",
    remote_address: "192.0.2.8",
    remote_port: 9000,
  }),
  port({
    pid: 80,
    local_port: 8080,
    process_name: "Alpha",
    process_path: "/srv/app-10/server",
    state: "Established",
    remote_address: "192.0.2.9",
    remote_port: 443,
  }),
  port({
    pid: 3,
    local_port: 1234,
    process_name: "80",
    process_path: "/srv/app-3/server",
    state: "Established",
    remote_address: "192.0.2.9",
    remote_port: 80,
  }),
  port({
    pid: 4,
    local_port: 1800,
    process_name: "80",
    process_path: "/srv/app-3/server",
    protocol: "Udp",
    state: null,
    remote_address: null,
    remote_port: null,
  }),
  port({
    pid: 5,
    local_port: 0,
    process_name: null,
    process_path: null,
    process_status: "AccessDenied",
    state: "Closed",
    remote_address: null,
    remote_port: null,
  }),
  port({
    pid: 6,
    local_port: 65535,
    process_name: "节点",
    process_path: "/srv/项目/server",
    ip_version: "V6",
    local_address: "::1",
    state: "Listen",
  }),
];
const pids = (rows: PortEntry[]) => rows.map((row) => row.pid);

describe("query behavior preserved during whole-product optimization", () => {
  it.each([
    ["", [1, 80, 3, 4, 5, 6]],
    ["   \t\n", [1, 80, 3, 4, 5, 6]],
    ["pid:80", [80]],
    ["port:80", [3, 1]],
    ["process:APP-3", [3, 4]],
    ["process:alpha protocol:tcp", [1, 80]],
    ["state:established", [80, 3]],
    ["state:closed", [5]],
    ["ip:::1", [6]],
    ["protocol:u", [4]],
    ["80", [3, 1, 4, 80]],
    ["80 alpha", [1, 80]],
    ["alpha 80", [1, 80]],
    ["80 app-3", [3, 4]],
    ["80 443", [80]],
    ["80 unknown", [3, 1, 4, 80]],
    ["80 missing-final-token", []],
    ["pid:3 port:80 process:80", [3]],
    ["process:missing", []],
    ["unknown:value", []],
    ["port:0", [5]],
    ["port:65535", [6]],
    ["process:项目", [6]],
  ] as const)("should preserve ordered matches for %s", (query, expected) => {
    expect(pids(queryEntries(source(), query, [], [], []))).toEqual(expected);
  });

  it("should preserve raw peer search even when a listening row has no usable peer facet", () => {
    expect(
      pids(queryEntries(source(), "ip:192.0.2.8 port:9000", [], [], [])),
    ).toEqual([1]);
  });

  it("should allow explicit protocol and state arrays to replace their legacy facet selections", () => {
    expect(
      pids(
        queryEntries(source(), "", ["Tcp"], ["Established"], [], {
          protocol: ["Udp"],
          state: ["Closed"],
        }),
      ),
    ).toEqual([80, 3]);
  });

  it("should let explicit sorting override relevance while keeping ties in source order", () => {
    expect(
      pids(
        queryEntries(
          source(),
          "80",
          [],
          [],
          [{ field: "process_name", order: 1 }],
        ),
      ),
    ).toEqual([3, 4, 1, 80]);
  });

  it("should not mutate a frozen source, entries, or sort specifications", () => {
    const rows = source();
    for (const row of rows) Object.freeze(row);
    Object.freeze(rows);
    const sort: SortSpec[] = [{ field: "local_port", order: -1 }];
    Object.freeze(sort[0]);
    Object.freeze(sort);
    expect(pids(queryEntries(rows, "", [], [], sort))).toEqual([
      6, 80, 4, 3, 1, 5,
    ]);
    expect(pids(rows)).toEqual([1, 80, 3, 4, 5, 6]);
  });

  it("should retain stable order for strings equivalent under the existing numeric collator", () => {
    const rows = [
      port({ pid: 1, process_name: "app-02" }),
      port({ pid: 2, process_name: "APP-2" }),
      port({ pid: 3, process_name: "app-10" }),
    ];
    expect(
      pids(
        queryEntries(rows, "", [], [], [{ field: "process_name", order: -1 }]),
      ),
    ).toEqual([3, 1, 2]);
  });

  it("should keep grouping order and member order independent of source mutations", () => {
    const rows = source();
    const snapshot = structuredClone(rows);
    const groups = groupEntries(rows, "protocol", undefined, -1);
    expect(groups.map((group) => [group.values, pids(group.entries)])).toEqual([
      [["Udp"], [4]],
      [["Tcp"], [1, 80, 3, 5, 6]],
    ]);
    expect(rows).toEqual(snapshot);
  });
});
