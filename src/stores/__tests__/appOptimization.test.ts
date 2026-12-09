import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createPinia, setActivePinia } from "pinia";
import { useAppStore, type PrivilegeStatus } from "../app";
import { host, port, profile } from "../../domain/__tests__/workbenchFixtures";
import type {
  KnowledgeConfiguration,
  ServiceProfilesResult,
} from "../../types/knowledge";
import type { AttributionResult, ScanResult } from "../../types/port";

const invokeMock = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({
  invoke: (...args: unknown[]) => invokeMock(...args),
}));
const configuration: KnowledgeConfiguration = {
  online_enabled: true,
  reverse_dns_enabled: true,
  ai_enabled: false,
  ai_configured: false,
  ai_provider: null,
  ai_model: null,
  can_configure: true,
};
const profilesResult = (): ServiceProfilesResult => ({
  profiles: [],
  pending_count: 0,
  online_enabled: true,
  ai_configured: false,
  ai_enabled: false,
});
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<T>((accept, fail) => {
    resolve = accept;
    reject = fail;
  });
  return { promise, resolve, reject };
}
let app: ReturnType<typeof useAppStore>;
beforeEach(() => {
  localStorage.clear();
  setActivePinia(createPinia());
  invokeMock.mockReset();
  invokeMock.mockImplementation(
    (command: string, args?: Record<string, unknown>) => {
      if (command === "get_host_context")
        return Promise.resolve(
          host({ address: String(args?.address ?? "local") }),
        );
      if (command === "get_service_profiles")
        return Promise.resolve(profilesResult());
      if (
        command === "get_knowledge_settings" ||
        command === "set_knowledge_settings"
      )
        return Promise.resolve({ ...configuration });
      throw new Error("Unexpected IPC: " + command);
    },
  );
  app = useAppStore();
});
afterEach(() => {
  app.stop();
  vi.useRealTimers();
});

describe("precise display cache invalidation", () => {
  it("should preserve the public display resolver function across metadata and locale updates", () => {
    const resolver = app.displayFor;
    app.serviceProfiles = new Map([["used", profile({ id: "used" })]]);
    app.updateSettings({ language: "en-US" });
    expect(app.displayFor).toBe(resolver);
  });

  it("should keep pure display reads outside Pinia actions", () => {
    const actions: string[] = [];
    const unsubscribe = app.$onAction(({ name }) => actions.push(name));
    app.displayFor(port());
    app.displayFor(port({ pid: 43 }));
    unsubscribe();
    expect(actions).toEqual([]);
  });

  it("should reuse display values after unrelated view settings change", () => {
    const row = port();
    const first = app.displayFor(row);
    app.updateSettings({
      density: "comfortable",
      query: "node",
      groupBy: "protocol",
    });
    expect(app.displayFor(row)).toBe(first);
  });

  it("should reuse a display when only an unrelated profile changes", () => {
    const row = port({ service_profile_ids: ["used"] });
    app.serviceProfiles = new Map([["used", profile({ id: "used" })]]);
    const first = app.displayFor(row);
    app.serviceProfiles = new Map([
      ...app.serviceProfiles,
      ["unrelated", profile({ id: "unrelated", summary: "changed elsewhere" })],
    ]);
    expect(app.displayFor(row)).toBe(first);
  });

  it("should reuse a display when only an unrelated host changes", () => {
    const row = port();
    app.hostContexts = new Map([["", host()]]);
    const first = app.displayFor(row);
    app.hostContexts = new Map([
      ...app.hostContexts,
      ["192.0.2.55", host({ address: "192.0.2.55", hostname: "unrelated" })],
    ]);
    expect(app.displayFor(row)).toBe(first);
  });

  it("should refresh display values when a referenced profile changes", () => {
    const row = port({ service_profile_ids: ["used"] });
    app.serviceProfiles = new Map([
      ["used", profile({ id: "used", summary: "before" })],
    ]);
    const first = app.displayFor(row);
    app.serviceProfiles = new Map([
      ["used", profile({ id: "used", summary: "after" })],
    ]);
    expect(app.displayFor(row).serviceDescription).toBe("after");
    expect(app.displayFor(row)).not.toBe(first);
  });

  it("should invalidate a previously missing profile after it becomes available", () => {
    const row = port({ service_profile_ids: ["used"] });
    const first = app.displayFor(row);
    app.serviceProfiles = new Map([
      ["used", profile({ id: "used", summary: "resolved" })],
    ]);
    expect(app.displayFor(row).serviceDescription).toBe("resolved");
    expect(app.displayFor(row)).not.toBe(first);
  });

  it("should refresh display values when the referenced peer host changes", () => {
    const row = port({
      state: "Established",
      remote_address: "192.0.2.8",
      remote_port: 443,
    });
    app.hostContexts = new Map([
      ["192.0.2.8", host({ address: "192.0.2.8", hostname: "before" })],
    ]);
    const first = app.displayFor(row);
    app.hostContexts = new Map([
      ["192.0.2.8", host({ address: "192.0.2.8", hostname: "after" })],
    ]);
    expect(app.displayFor(row).remoteHost).toBe("after");
    expect(app.displayFor(row)).not.toBe(first);
  });

  it("should refresh localized values when language changes", () => {
    const row = port();
    app.updateSettings({ language: "zh-CN" });
    const first = app.displayFor(row);
    app.updateSettings({ language: "en-US" });
    expect(app.displayFor(row).serviceName).toBe("node.exe");
    expect(app.displayFor(row)).not.toBe(first);
  });

  it.each([
    ["summary", "updated purpose", "serviceDescription", "updated purpose"],
    ["display_name_zh", "更新服务", "serviceName", "更新服务"],
    [
      "software_summary",
      "updated runtime",
      "softwareSummary",
      "updated runtime",
    ],
  ] as const)(
    "should refresh display after an in-place profile %s update",
    (field, value, output, expected) => {
      const row = port({ service_profile_ids: ["used"] });
      app.updateSettings({ language: "zh-CN" });
      app.serviceProfiles = new Map([["used", profile({ id: "used" })]]);
      const first = app.displayFor(row);
      app.serviceProfiles.get("used")![field] = value;
      expect(app.displayFor(row)[output]).toBe(expected);
      expect(app.displayFor(row)).not.toBe(first);
    },
  );
});

describe("knowledge request lifetime and coalescing", () => {
  it("should keep force-refreshed profiles when an older detail lookup finishes last", async () => {
    const pending = deferred<ServiceProfilesResult>();
    const row = port({ service_profile_ids: ["used"] });
    app.entries = [row];
    invokeMock.mockImplementation(
      (command: string, args?: Record<string, unknown>) => {
        if (command === "get_service_profiles")
          return args?.refresh
            ? Promise.resolve({
                ...profilesResult(),
                profiles: [profile({ id: "used", summary: "fresh purpose" })],
              })
            : pending.promise;
        return Promise.resolve(host());
      },
    );
    app.openDetail("service", row);
    await app.refreshKnowledge(true);
    pending.resolve({
      ...profilesResult(),
      profiles: [profile({ id: "used", summary: "stale purpose" })],
    });
    await Promise.resolve();
    expect(app.serviceProfiles.get("used")?.summary).toBe("fresh purpose");
  });

  it("should discard an older detail profile error after a force refresh", async () => {
    const pending = deferred<ServiceProfilesResult>();
    const row = port({ service_profile_ids: ["used"] });
    app.entries = [row];
    invokeMock.mockImplementation(
      (command: string, args?: Record<string, unknown>) => {
        if (command === "get_service_profiles")
          return args?.refresh
            ? Promise.resolve(profilesResult())
            : pending.promise;
        return Promise.resolve(host());
      },
    );
    app.openDetail("service", row);
    await app.refreshKnowledge(true);
    pending.reject(new Error("obsolete detail error"));
    await Promise.resolve();
    expect(app.knowledgeError).toBeNull();
  });
  it("should merge simultaneous lookups for the same address", async () => {
    const pending = deferred<ReturnType<typeof host>>();
    invokeMock.mockReturnValue(pending.promise);
    const first = app.loadHostContext("192.0.2.8");
    const second = app.loadHostContext("192.0.2.8");
    expect(invokeMock).toHaveBeenCalledTimes(1);
    pending.resolve(host({ address: "192.0.2.8", hostname: "shared-result" }));
    expect(await first).toEqual(await second);
    expect(app.hostContexts.get("192.0.2.8")?.hostname).toBe("shared-result");
  });

  it("should keep simultaneous lookups for different addresses independent", async () => {
    await Promise.all([
      app.loadHostContext("192.0.2.8"),
      app.loadHostContext("192.0.2.9"),
    ]);
    expect(invokeMock).toHaveBeenCalledTimes(2);
    expect(app.hostContexts.has("192.0.2.8")).toBe(true);
    expect(app.hostContexts.has("192.0.2.9")).toBe(true);
  });

  it("should discard hostname results after stop", async () => {
    const pending = deferred<ReturnType<typeof host>>();
    invokeMock.mockReturnValue(pending.promise);
    const loading = app.loadHostContext("192.0.2.8");
    app.stop();
    pending.resolve(host({ address: "192.0.2.8", hostname: "stale" }));
    await loading;
    expect(app.hostContexts.has("192.0.2.8")).toBe(false);
  });

  it("should discard hostname failures after stop", async () => {
    const pending = deferred<ReturnType<typeof host>>();
    invokeMock.mockReturnValue(pending.promise);
    const loading = app.loadHostContext("192.0.2.8");
    app.stop();
    pending.reject(new Error("stale DNS failure"));
    await loading;
    expect(app.knowledgeError).toBeNull();
  });

  it("should allow a fresh lookup after a failed shared request", async () => {
    invokeMock.mockRejectedValueOnce(new Error("temporary DNS failure"));
    await app.loadHostContext("192.0.2.8");
    invokeMock.mockResolvedValueOnce(
      host({ address: "192.0.2.8", hostname: "recovered" }),
    );
    await app.loadHostContext("192.0.2.8");
    expect(app.hostContexts.get("192.0.2.8")?.hostname).toBe("recovered");
    expect(invokeMock).toHaveBeenCalledTimes(2);
  });

  it("should discard a host lookup as soon as knowledge configuration starts changing", async () => {
    const pendingHost = deferred<ReturnType<typeof host>>();
    const pendingSettings = deferred<KnowledgeConfiguration>();
    app.knowledgeSettings = { ...configuration };
    invokeMock.mockImplementation(
      (command: string, args?: Record<string, unknown>) => {
        if (command === "get_host_context" && args?.address === "192.0.2.8")
          return pendingHost.promise;
        if (command === "set_knowledge_settings")
          return pendingSettings.promise;
        if (command === "get_host_context") return Promise.resolve(host());
        return Promise.resolve(profilesResult());
      },
    );
    const loading = app.loadHostContext("192.0.2.8");
    const updating = app.updateKnowledgeSettings({
      reverse_dns_enabled: false,
    });
    pendingHost.resolve(
      host({ address: "192.0.2.8", hostname: "old-configuration" }),
    );
    await loading;
    expect(app.hostContexts.has("192.0.2.8")).toBe(false);
    pendingSettings.resolve({ ...configuration, reverse_dns_enabled: false });
    await updating;
  });

  it("should discard an attribution failure after stop", async () => {
    const pending = deferred<AttributionResult>();
    const scan: ScanResult = {
      entries: [port()],
      total_count: 1,
      timestamp: "2026-10-18T00:00:00Z",
      scan_duration_ms: 1,
      is_partial: false,
      scopes: [],
      warnings: [],
      attribution_reports: [],
      attribution_deferred: true,
    };
    invokeMock.mockImplementation((command: string) => {
      if (command === "scan_all_ports") return Promise.resolve(scan);
      if (command === "enrich_ports") return pending.promise;
      if (command === "get_host_context") return Promise.resolve(host());
      return Promise.resolve(profilesResult());
    });
    const refreshing = app.refresh();
    await vi.waitFor(() =>
      expect(
        invokeMock.mock.calls.some(([command]) => command === "enrich_ports"),
      ).toBe(true),
    );
    app.stop();
    pending.reject(new Error("late attribution failure"));
    await refreshing;
    expect(app.attributionReports).toEqual([]);
    expect(app.scanError).toBeNull();
  });

  it("should continue queued knowledge polling under the accepted configuration after a failed settings write", async () => {
    vi.useFakeTimers();
    app.knowledgeSettings = { ...configuration };
    app.entries = [port({ service_profile_ids: ["used"] })];
    invokeMock.mockImplementation((command: string) => {
      if (command === "set_knowledge_settings")
        return Promise.reject(new Error("settings refused"));
      if (command === "get_service_profiles")
        return Promise.resolve({
          ...profilesResult(),
          profiles: [profile({ id: "used", enrichment_status: "queued" })],
          pending_count: 1,
        });
      return Promise.resolve(host());
    });
    await app.refreshKnowledge();
    await expect(
      app.updateKnowledgeSettings({ online_enabled: false }),
    ).rejects.toThrow("settings refused");
    const before = invokeMock.mock.calls.filter(
      ([command]) => command === "get_service_profiles",
    ).length;
    await vi.advanceTimersByTimeAsync(1500);
    expect(
      invokeMock.mock.calls.filter(
        ([command]) => command === "get_service_profiles",
      ).length,
    ).toBeGreaterThan(before);
    expect(app.knowledgeSettings.online_enabled).toBe(true);
  });

  it("should not restart queued knowledge after stop during a failed settings write", async () => {
    vi.useFakeTimers();
    const pending = deferred<KnowledgeConfiguration>();
    app.knowledgeSettings = { ...configuration };
    app.entries = [port({ service_profile_ids: ["used"] })];
    invokeMock.mockImplementation((command: string) =>
      command === "set_knowledge_settings"
        ? pending.promise
        : Promise.resolve(profilesResult()),
    );
    const updating = app.updateKnowledgeSettings({ online_enabled: false });
    app.stop();
    pending.reject(new Error("settings refused"));
    await expect(updating).rejects.toThrow("settings refused");
    await vi.advanceTimersByTimeAsync(10000);
    expect(
      invokeMock.mock.calls.filter(
        ([command]) => command === "get_service_profiles",
      ),
    ).toHaveLength(0);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("privilege status lifecycle isolation", () => {
  it.each(["success", "failure"] as const)(
    "should preserve the restarted session when an old privilege request settles with %s",
    async (outcome) => {
      const previous = deferred<PrivilegeStatus>();
      const accepted: PrivilegeStatus = {
        is_elevated: false,
        elevation_type: "Limited",
        integrity_level: "Medium",
        can_elevate: true,
        elevation_reason: "current session",
      };
      const manual: PrivilegeStatus = {
        ...accepted,
        elevation_type: "Default",
        elevation_reason: "manual refresh",
      };
      const otherCommands = invokeMock.getMockImplementation()!;
      const permissionRequests = [
        previous.promise,
        Promise.resolve(accepted),
        Promise.resolve(manual),
      ];
      invokeMock.mockImplementation(
        (command: string, args?: Record<string, unknown>) =>
          command === "get_privilege_status"
            ? permissionRequests.shift()
            : otherCommands(command, args),
      );
      app.updateSettings({ scanOnStartup: false, refreshIntervalMs: 0 });
      const previousStartup = app.start();
      app.stop();
      await app.start();
      expect(app.privilegeStatus).toEqual(accepted);
      expect(app.privilegeStatusError).toBeNull();

      if (outcome === "success")
        previous.resolve({
          ...accepted,
          is_elevated: true,
          elevation_reason: "obsolete session",
        });
      else previous.reject(new Error("obsolete privilege failure"));
      await previousStartup;
      expect(app.privilegeStatus).toEqual(accepted);
      expect(app.privilegeStatusError).toBeNull();

      await app.loadPrivilegeStatus();
      expect(app.privilegeStatus).toEqual(manual);
      expect(app.privilegeStatusError).toBeNull();
      expect(permissionRequests).toHaveLength(0);
      expect(
        invokeMock.mock.calls.some(([command]) => command === "scan_all_ports"),
      ).toBe(false);
    },
  );
});
