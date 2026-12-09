import { createServer } from "vite";
import { chromium } from "@playwright/test";
import { readFile, writeFile, appendFile, mkdir } from "node:fs/promises";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import os from "node:os";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(process.argv[2] || resolve(here, "../.."));
const outputDirectory = resolve(here, "../../.tmp");
const label = process.argv[3] || "candidate";
const output = resolve(outputDirectory, `performance-${label}-150.json`);
const progress = resolve(outputDirectory, `performance-${label}-150.jsonl`);
await mkdir(outputDirectory, { recursive: true });
await writeFile(progress, "");
const browserSource = await readFile(
  resolve(here, "domain-browser.mjs"),
  "utf8",
);
const record = {
  protocol: "portviewer-equivalence-perf-v1",
  label,
  root,
  startedAt: new Date().toISOString(),
  runnerSha256: createHash("sha256").update(browserSource).digest("hex"),
  gitHead: execFileSync("git", ["rev-parse", "HEAD"], {
    cwd: root,
    encoding: "utf8",
  }).trim(),
  environment: {
    os: os.platform(),
    release: os.release(),
    cpu: os.cpus()[0]?.model,
    logicalCpus: os.cpus().length,
    node: process.version,
  },
  fixtures: [],
  cases: [],
};
const server = await createServer({
  root,
  cacheDir: resolve(outputDirectory, "benchmark-vite-single"),
  optimizeDeps: { noDiscovery: true, include: ["pinia", "vue"] },
  configFile: false,
  server: { host: "127.0.0.1", port: 0, strictPort: false },
  appType: "custom",
  plugins: [
    {
      name: "isolated-production-domain-benchmark",
      resolveId(id) {
        if (id === "/__bench.mjs") return "\0portviewer-benchmark";
      },
      load(id) {
        if (id === "\0portviewer-benchmark") return browserSource;
      },
      configureServer(vite) {
        vite.middlewares.use((request, response, next) => {
          const path = request.url?.split("?")[0];
          if (path === "/__bench") {
            response.setHeader("Content-Type", "text/html");
            response.end(
              '<!doctype html><meta charset="utf-8"><title>PortViewer isolated benchmark</title><script type="module" src="/__bench.mjs"></script>',
            );
          } else next();
        });
      },
    },
  ],
});
let browser;
await writeFile(output, JSON.stringify(record, null, 2) + "\n");
try {
  await server.listen();
  const url = `http://127.0.0.1:${server.httpServer.address().port}/__bench`;
  console.log(
    JSON.stringify({
      status: "running",
      pid: process.pid,
      label,
      url,
      root,
      output,
    }),
  );
  browser = await chromium.launch({ headless: true });
  record.environment.chromium = browser.version();
  const page = await browser.newPage();
  page.on("pageerror", (error) => console.error(error.stack));
  await page.goto(url);
  await page.waitForFunction(
    () => Boolean(window.portviewerBenchmark),
    undefined,
    {
      timeout: 60000,
    },
  );
  for (const size of [1000, 10000, 100000]) {
    const fixture = await page.evaluate(
      (size) => window.portviewerBenchmark.prepare(size),
      size,
    );
    record.fixtures.push(fixture);
    const names = await page.evaluate(
      () => window.portviewerBenchmark.caseNames,
    );
    for (const name of names) {
      const result = await page.evaluate(
        ({ name, size }) =>
          window.portviewerBenchmark.measure(name, size >= 100000 ? 1 : 2, 7),
        { name, size },
      );
      record.cases.push({ size, name, ...result });
      await appendFile(
        progress,
        JSON.stringify({ size, name, ...result }) + "\n",
      );
      await writeFile(output, JSON.stringify(record, null, 2) + "\n");
      console.log(
        JSON.stringify({
          size,
          name,
          medianMs: result.medianMs,
          p95Ms: result.p95Ms,
          digest: result.digest,
        }),
      );
    }
  }
  record.completedAt = new Date().toISOString();
  await writeFile(output, JSON.stringify(record, null, 2) + "\n");
  console.log(
    JSON.stringify({ status: "complete", output, cases: record.cases.length }),
  );
} finally {
  await browser?.close();
  await server.close();
}
