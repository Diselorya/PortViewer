import { describe, expect, it } from "vitest";
import { cellColor, rowColor, createColorResolver } from "../portColor";
import type { PortColorRule } from "../../types/settings";
import { port } from "./workbenchFixtures";

const rule = (patch: Partial<PortColorRule> = {}): PortColorRule => ({
  id: "rule",
  enabled: true,
  filters: {},
  target: { kind: "row" },
  color: "blue",
  ...patch,
});

describe("color rule precedence", () => {
  it("should apply the first matching rule in user order", () => {
    expect(
      cellColor(port(), "protocol", [
        rule({ color: "red" }),
        rule({ color: "blue" }),
      ]),
    ).toBe("red");
  });

  it("should ignore an earlier rule targeting another column", () => {
    const rules = [
      rule({ color: "red", target: { kind: "columns", fields: ["pid"] } }),
      rule({ color: "green" }),
    ];
    expect(cellColor(port(), "protocol", rules)).toBe("green");
  });

  it("should let an earlier column rule take precedence over a later row rule", () => {
    const rules = [
      rule({ color: "red", target: { kind: "columns", fields: ["pid"] } }),
      rule({ color: "green" }),
    ];
    expect(cellColor(port(), "pid", rules)).toBe("red");
  });

  it("should only apply row rules when resolving a whole-row color", () => {
    const rules = [
      rule({ color: "red", target: { kind: "columns", fields: ["pid"] } }),
      rule({ color: "green" }),
    ];
    expect(rowColor(port(), rules)).toBe("green");
  });

  it("should skip disabled rules even when they have no conditions", () => {
    expect(
      cellColor(port(), "protocol", [
        rule({ enabled: false, color: "red" }),
        rule({ color: "amber" }),
      ]),
    ).toBe("amber");
  });

  it("should return no color when all enabled conditions fail", () => {
    expect(
      cellColor(port(), "protocol", [rule({ filters: { protocol: ["Udp"] } })]),
    ).toBeNull();
  });

  it("should preserve empty condition groups as matching all entries", () => {
    expect(
      cellColor(port(), "pid", [
        rule({ mode: "any", filters: { protocol: [] } }),
      ]),
    ).toBe("blue");
  });

  it("should honor any field mode independently of all values within another field", () => {
    const row = port();
    expect(
      cellColor(row, "pid", [
        rule({
          mode: "any",
          fieldModes: { protocol: "all" },
          filters: { protocol: ["Tcp", "Udp"], state: ["Listen"] },
        }),
      ]),
    ).toBe("blue");
  });

  it("should not modify input entries, rules, filter arrays, or column targets", () => {
    const row = port();
    const rules = [
      rule({
        filters: { protocol: ["Tcp"] },
        target: { kind: "columns", fields: ["pid", "protocol"] },
      }),
    ];
    const before = structuredClone({ row, rules });
    cellColor(row, "pid", rules);
    rowColor(row, rules);
    expect({ row, rules }).toEqual(before);
  });

  it("should return no color for an empty rule list", () => {
    expect(cellColor(port(), "pid", [])).toBeNull();
  });
});

describe("compiled color snapshots", () => {
  it("should preserve first matching row and column precedence", () => {
    const resolver = createColorResolver([
      rule({ color: "red", target: { kind: "columns", fields: ["pid"] } }),
      rule({ color: "green" }),
    ]);
    const row = port();
    expect([
      resolver.cellColor(row, "pid"),
      resolver.cellColor(row, "protocol"),
      resolver.rowColor(row),
    ]).toEqual(["red", "green", "green"]);
  });

  it("should return no color after disabled and unmatched rules", () => {
    const resolver = createColorResolver([
      rule({ enabled: false }),
      rule({ filters: { protocol: ["Udp"] } }),
    ]);
    expect(resolver.cellColor(port(), "protocol")).toBeNull();
  });

  it("should observe updated rules through a fresh resolver snapshot", () => {
    const row = port();
    const first = createColorResolver([rule({ color: "red" })]);
    const next = createColorResolver([rule({ color: "purple" })]);
    expect([first.cellColor(row, "pid"), next.cellColor(row, "pid")]).toEqual([
      "red",
      "purple",
    ]);
  });

  it("should recheck the resolved display value across subsequent cell renders", () => {
    let serviceName = "service";
    const resolver = createColorResolver(
      [rule({ filters: { service_name: ["service"] } })],
      () => {
        return {
          serviceName,
          serviceDescription: "",
          softwareSummary: "",
          localHost: "",
          remoteHost: "",
          profiles: [],
        };
      },
    );
    const row = port();
    expect(resolver.cellColor(row, "pid")).toBe("blue");
    serviceName = "changed service";
    expect(resolver.cellColor(row, "protocol")).toBeNull();
    expect(resolver.rowColor(row)).toBeNull();
  });

  it("should refresh a cached entry after its state changes in place", () => {
    const row = port();
    const resolver = createColorResolver([
      rule({ filters: { state: ["Listen"] }, color: "blue" }),
      rule({ filters: { state: ["Established"] }, color: "red" }),
    ]);
    expect(resolver.cellColor(row, "pid")).toBe("blue");
    row.state = "Established";
    expect(resolver.cellColor(row, "pid")).toBe("red");
  });
});
