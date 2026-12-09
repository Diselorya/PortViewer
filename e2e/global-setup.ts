import { readFile } from "node:fs/promises";
import path from "node:path";
import type { FullConfig } from "@playwright/test";
import { assertBuildIdentity } from "./build-identity.ts";

export default async function globalSetup(config: FullConfig) {
  const baseURL = config.projects[0]?.use.baseURL;
  if (!baseURL) throw new Error("E2E 未配置 baseURL");
  const expected = JSON.parse(
    await readFile(
      path.resolve(
        import.meta.dirname,
        "../dist/portviewer-build-identity.json",
      ),
      "utf8",
    ),
  );
  const response = await fetch(new URL("/api/v1/build-identity", baseURL), {
    signal: AbortSignal.timeout(5000),
  });
  if (!response.ok)
    throw new Error(`E2E 服务身份接口失败：HTTP ${response.status}`);
  assertBuildIdentity(expected, await response.json());
}
