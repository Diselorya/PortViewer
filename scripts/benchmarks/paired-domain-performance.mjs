import assert from "node:assert/strict";
import { createServer } from "vite";
import { chromium } from "@playwright/test";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import path from "node:path";
import os from "node:os";

const repository = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../..",
);
const roots = process.argv.slice(2, 4).map((value) => path.resolve(value));
const label = process.argv[4] || "paired";
assert(/^[a-z0-9_-]+$/.test(label), "Invalid output label");
const selectedCases = process.argv[5]?.split(",");
assert.equal(
  roots.length,
  2,
  "Usage: node scripts/benchmarks/paired-domain-performance.mjs <baseline-root> <candidate-root>",
);
const output = path.join(repository, `.tmp/performance-${label}-150.json`);
await mkdir(path.dirname(output), { recursive: true });
const browserSource = await readFile(
  path.join(repository, "scripts/benchmarks/domain-browser.mjs"),
  "utf8",
);
const sources = [
  "src/domain/portQuery.ts",
  "src/domain/portFacets.ts",
  "src/domain/portColor.ts",
  "src/domain/serviceKnowledge.ts",
  "src/domain/attribution.ts",
  "src/domain/connectionRelation.ts",
  "src/types/port.ts",
  "src/types/settings.ts",
  "src/domain/__tests__/workbenchFixtures.ts",
  "src/stores/app.ts",
  "src/i18n/index.ts",
];
const metadata = await Promise.all(
  roots.map(async (root) => {
    const hash = createHash("sha256");
    for (const file of sources)
      hash.update(file).update(await readFile(path.join(root, file)));
    return {
      root,
      head: execFileSync("git", ["rev-parse", "HEAD"], {
        cwd: root,
        encoding: "utf8",
      }).trim(),
      measuredSourcesSha256: hash.digest("hex"),
    };
  }),
);
const record = {
  protocol: "portviewer-paired-domain-perf-v2",
  selectedCases: selectedCases ?? null,
  startedAt: new Date().toISOString(),
  runnerSha256: createHash("sha256").update(browserSource).digest("hex"),
  measuredSources: sources,
  baseline: metadata[0],
  candidate: metadata[1],
  environment: {
    os: os.platform(),
    release: os.release(),
    cpu: os.cpus()[0]?.model,
    logicalCpus: os.cpus().length,
    node: process.version,
  },
  ordering:
    "One Chromium process, two isolated pages; alternate baseline/candidate order each repeat. Result hashing is outside timed sections.",
  fixtures: [],
  cases: [],
};
const servers = [];
let browser;
await writeFile(output, JSON.stringify(record, null, 2) + "\n");
try {
  const urls = [];
  for (const [index, root] of roots.entries()) {
    const server = await createServer({
      root,
      cacheDir: path.join(repository, `.tmp/benchmark-vite-${index}`),
      optimizeDeps: { noDiscovery: true, include: ["pinia", "vue"] },
      configFile: false,
      server: { host: "127.0.0.1", port: 49250 + index, strictPort: false },
      appType: "custom",
      plugins: [
        {
          name: "isolated-paired-benchmark",
          resolveId(id) {
            if (id === "/__bench.mjs") return "\0portviewer-benchmark";
          },
          load(id) {
            if (id === "\0portviewer-benchmark") return browserSource;
          },
          configureServer(vite) {
            vite.middlewares.use((request, response, next) => {
              const url = request.url?.split("?")[0];
              if (url === "/__bench") {
                response.setHeader("Content-Type", "text/html");
                response.end(
                  '<!doctype html><title>Isolated PortViewer domain benchmark</title><script type="module" src="/__bench.mjs"></script>',
                );
              } else next();
            });
          },
        },
      ],
    });
    servers.push(server);
    await server.listen();
    urls.push(`http://127.0.0.1:${server.httpServer.address().port}/__bench`);
  }
  console.log(
    JSON.stringify({ status: "running", pid: process.pid, urls, output }),
  );
  browser = await chromium.launch({ headless: true });
  record.environment.chromium = browser.version();
  const pages = await Promise.all(
    urls.map(async (url) => {
      const page = await browser.newPage();
      page.on("pageerror", (error) => console.error(error.stack));
      page.on("console", (message) => {
        if (message.type() === "error") console.error(message.text());
      });
      await page.goto(url);
      await page.waitForFunction(
        () => Boolean(window.portviewerBenchmark),
        undefined,
        { timeout: 60000 },
      );
      return page;
    }),
  );
  const summary = (samples) => {
    const sorted = [...samples].sort((a, b) => a - b);
    return { samplesMs: samples, medianMs: sorted[3], p95Ms: sorted[6] };
  };
  for (const size of [1000, 10000, 100000]) {
    const fixtures = [];
    for (const page of pages)
      fixtures.push(
        await page.evaluate(
          (size) => window.portviewerBenchmark.prepare(size),
          size,
        ),
      );
    assert.deepEqual(fixtures[0], fixtures[1], "Fixture mismatch");
    record.fixtures.push(fixtures[0]);
    const allNames = await pages[0].evaluate(
      () => window.portviewerBenchmark.caseNames,
    );
    assert.deepEqual(
      allNames,
      await pages[1].evaluate(() => window.portviewerBenchmark.caseNames),
    );
    if (selectedCases)
      for (const name of selectedCases)
        assert(allNames.includes(name), `Unknown case: ${name}`);
    const names = selectedCases ?? allNames;
    for (const name of names) {
      for (const page of pages)
        await page.evaluate(
          (name) => window.portviewerBenchmark.measure(name, 2, 1),
          name,
        );
      const samples = [[], []];
      let digest;
      for (let repeat = 0; repeat < 7; repeat++) {
        for (const index of repeat % 2 ? [1, 0] : [0, 1]) {
          const measurement = await pages[index].evaluate(
            (name) => window.portviewerBenchmark.measure(name, 0, 1),
            name,
          );
          if (digest)
            assert.deepEqual(
              measurement.digest,
              digest,
              `Ordered result mismatch: ${size}/${name}`,
            );
          digest = measurement.digest;
          samples[index].push(measurement.samplesMs[0]);
        }
      }
      const baseline = summary(samples[0]),
        candidate = summary(samples[1]);
      record.cases.push({
        size,
        name,
        warmups: 3,
        repeats: 7,
        digest,
        baseline,
        candidate,
        speedup: candidate.medianMs
          ? baseline.medianMs / candidate.medianMs
          : null,
      });
      await writeFile(output, JSON.stringify(record, null, 2) + "\n");
      console.log(
        JSON.stringify({
          size,
          name,
          baselineMs: baseline.medianMs,
          candidateMs: candidate.medianMs,
          exactOrderedDigestEqual: true,
        }),
      );
    }
  }
  record.completedAt = new Date().toISOString();
  await writeFile(output, JSON.stringify(record, null, 2) + "\n");
  console.log(
    JSON.stringify({ status: "complete", cases: record.cases.length, output }),
  );
} finally {
  await browser?.close();
  for (const server of servers) await server.close();
}
