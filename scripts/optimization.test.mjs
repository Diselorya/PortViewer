import assert from "node:assert/strict";
import { test } from "node:test";
import { createHash } from "node:crypto";
import { execFileSync, spawnSync, spawn } from "node:child_process";
import http from "node:http";
import {
  mkdtemp,
  mkdir,
  readFile,
  readdir,
  rm,
  stat,
  utimes,
  writeFile,
  copyFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { downloadAsset, readZipEntries } from "./release-assets.mjs";
import { validateWindowsArchiveRuntime } from "./release-runtime.mjs";
import { GitHubClient } from "./release-github.mjs";
import { waitForHealth } from "./test-lan-interfaces.mjs";

const repository = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);
async function temporary(t) {
  const root = await mkdtemp(
    path.join(os.tmpdir(), "portviewer-optimization-test-"),
  );
  t.after(async () => {
    assert.equal(path.dirname(root), path.resolve(os.tmpdir()));
    assert(path.basename(root).startsWith("portviewer-optimization-test-"));
    await rm(root, { recursive: true });
  });
  return root;
}

async function identityProject(t) {
  const root = await temporary(t);
  for (const directory of ["scripts", "src", "public", "dist"])
    await mkdir(path.join(root, directory));
  for (const file of [
    "index.html",
    "package-lock.json",
    "vite.config.ts",
    "tsconfig.json",
    "tsconfig.app.json",
    "tsconfig.node.json",
  ])
    await writeFile(path.join(root, file), "fixture");
  await writeFile(
    path.join(root, "package.json"),
    JSON.stringify({ version: "1.5.0" }),
  );
  await writeFile(
    path.join(root, "src/source.ts"),
    "export const value = 1;\n",
  );
  await copyFile(
    path.join(repository, "scripts/generate-build-identity.mjs"),
    path.join(root, "scripts/generate-build-identity.mjs"),
  );
  return root;
}
const generate = (root, args = []) =>
  execFileSync(
    process.execPath,
    [path.join(root, "scripts/generate-build-identity.mjs"), ...args],
    { cwd: root, stdio: "pipe" },
  );

test("should preserve generated identity bytes and mtimes when source is unchanged", async (t) => {
  const root = await identityProject(t);
  generate(root);
  const files = [
    "src/generated/buildIdentity.ts",
    "public/portviewer-build-identity.json",
  ];
  const before = [];
  for (const file of files) {
    await utimes(
      path.join(root, file),
      new Date("2001-01-01T00:00:00Z"),
      new Date("2001-01-01T00:00:00Z"),
    );
    before.push({
      contents: await readFile(path.join(root, file), "utf8"),
      mtimeMs: (await stat(path.join(root, file))).mtimeMs,
    });
  }
  generate(root);
  for (const [index, file] of files.entries()) {
    assert.equal(
      await readFile(path.join(root, file), "utf8"),
      before[index].contents,
    );
    assert.equal(
      (await stat(path.join(root, file))).mtimeMs,
      before[index].mtimeMs,
    );
  }
});

test("should update source identity when actual source bytes change", async (t) => {
  const root = await identityProject(t);
  generate(root);
  const before = JSON.parse(
    await readFile(
      path.join(root, "public/portviewer-build-identity.json"),
      "utf8",
    ),
  );
  await writeFile(
    path.join(root, "src/source.ts"),
    "export const value = 2;\n",
  );
  generate(root);
  const after = JSON.parse(
    await readFile(
      path.join(root, "public/portviewer-build-identity.json"),
      "utf8",
    ),
  );
  assert.notEqual(after.sourceHash, before.sourceHash);
  assert.equal(after.productVersion, "1.5.0");
});

test("should preserve finalized dist identity mtime when output assets are unchanged", async (t) => {
  const root = await identityProject(t);
  generate(root);
  const manifest = path.join(root, "dist/portviewer-build-identity.json");
  await copyFile(
    path.join(root, "public/portviewer-build-identity.json"),
    manifest,
  );
  await writeFile(
    path.join(root, "dist/index.html"),
    "<!doctype html><title>fixture</title>",
  );
  generate(root, ["--finalize"]);
  const before = await readFile(manifest, "utf8");
  await utimes(
    manifest,
    new Date("2001-01-01T00:00:00Z"),
    new Date("2001-01-01T00:00:00Z"),
  );
  const mtime = (await stat(manifest)).mtimeMs;
  generate(root, ["--finalize"]);
  assert.equal(await readFile(manifest, "utf8"), before);
  assert.equal((await stat(manifest)).mtimeMs, mtime);
});

test("should reject a stale Cargo lockfile with locked offline validation without changing it", async (t) => {
  const root = await temporary(t);
  await mkdir(path.join(root, "src"));
  await writeFile(path.join(root, "src/main.rs"), "fn main() {}\n");
  const manifest = path.join(root, "Cargo.toml");
  await writeFile(
    manifest,
    '[package]\nname = "portviewer-lock-contract-fixture"\nversion = "0.1.0"\nedition = "2021"\n',
  );
  const options = {
    cwd: root,
    encoding: "utf8",
    env: { ...process.env, CARGO_TARGET_DIR: path.join(root, "target") },
  };
  const generated = spawnSync(
    "cargo",
    ["generate-lockfile", "--manifest-path", manifest, "--offline"],
    options,
  );
  assert.equal(generated.error, undefined);
  assert.equal(generated.status, 0, generated.stderr);
  const before = await readFile(path.join(root, "Cargo.lock"));
  await writeFile(
    manifest,
    '[package]\nname = "portviewer-lock-contract-fixture"\nversion = "0.2.0"\nedition = "2021"\n',
  );
  const checked = spawnSync(
    "cargo",
    ["check", "--manifest-path", manifest, "--locked", "--offline"],
    options,
  );
  assert.equal(checked.error, undefined);
  assert.notEqual(
    checked.status,
    0,
    "stale lockfile must fail before compilation",
  );
  assert.match(checked.stderr, /--locked/);
  assert.deepEqual(await readFile(path.join(root, "Cargo.lock")), before);
});

function zip(entries) {
  const locals = [],
    central = [];
  let offset = 0;
  for (const entry of entries) {
    const name = Buffer.from(entry.name),
      contents = entry.contents ?? Buffer.from([0]);
    const local = Buffer.alloc(30),
      directory = Buffer.alloc(46);
    local.writeUInt32LE(0x04034b50);
    local.writeUInt16LE(entry.method ?? 0, 8);
    local.writeUInt32LE(contents.length, 18);
    local.writeUInt32LE(entry.size ?? contents.length, 22);
    local.writeUInt16LE(name.length, 26);
    directory.writeUInt32LE(0x02014b50);
    directory.writeUInt16LE(entry.method ?? 0, 10);
    directory.writeUInt32LE(contents.length, 20);
    directory.writeUInt32LE(entry.size ?? contents.length, 24);
    directory.writeUInt16LE(name.length, 28);
    directory.writeUInt32LE(offset, 42);
    locals.push(local, name, contents);
    central.push(directory, name);
    offset += local.length + name.length + contents.length;
  }
  const footer = Buffer.alloc(22);
  footer.writeUInt32LE(0x06054b50);
  footer.writeUInt16LE(entries.length, 8);
  footer.writeUInt16LE(entries.length, 10);
  footer.writeUInt32LE(Buffer.concat(central).length, 12);
  footer.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, ...central, footer]);
}

test("should reject aggregate ZIP expansion above 512 MiB before inflating any entry", () => {
  const data = zip(
    Array.from({ length: 17 }, (_, index) => ({
      name: `file-${index}`,
      method: 8,
      size: 32 * 1024 ** 2,
      contents: Buffer.from([0]),
    })),
  );
  assert.throws(() => readZipEntries(data), /ZIP 解压总大小超过预算/);
});

test("should preserve the single-entry 32 MiB ZIP limit", () => {
  assert.throws(
    () => readZipEntries(zip([{ name: "large", size: 32 * 1024 ** 2 + 1 }])),
    /超大/,
  );
});

test("should preserve small uncompressed ZIP contents and entry order", () => {
  const result = readZipEntries(
    zip([
      { name: "b.txt", contents: Buffer.from("second") },
      { name: "a.txt", contents: Buffer.from("first") },
    ]),
  );
  assert.deepEqual([...result.keys()], ["b.txt", "a.txt"]);
  assert.equal(result.get("a.txt").contents.toString(), "first");
});

test("should cancel an unconsumed download body after rejecting response headers", async (t) => {
  const root = await temporary(t);
  let cancellations = 0;
  const bytes = Buffer.from("trusted bytes");
  await assert.rejects(
    downloadAsset({
      asset: {
        name: "fixture.bin",
        size: bytes.length,
        digest: "sha256:" + createHash("sha256").update(bytes).digest("hex"),
        browser_download_url:
          "https://github.com/fixture/repo/releases/download/v1.5.0/fixture.bin",
      },
      destination: path.join(root, "fixture.bin"),
      attempts: 1,
      fetchImpl: async () =>
        new Response(
          new ReadableStream({
            cancel() {
              cancellations++;
            },
          }),
          { status: 206, headers: { "content-range": "bytes 1-2/3" } },
        ),
    }),
    /重试耗尽/,
  );
  assert.equal(cancellations, 1);
});

test("should preserve failed Range validation and empty partial bytes when body cancellation also fails", async (t) => {
  const root = await temporary(t);
  const bytes = Buffer.from("trusted bytes");
  let cancelled = 0;
  const destination = path.join(root, "fixture.bin");
  await assert.rejects(
    downloadAsset({
      asset: {
        name: "fixture.bin",
        size: bytes.length,
        digest: "sha256:" + createHash("sha256").update(bytes).digest("hex"),
        browser_download_url:
          "https://github.com/fixture/repo/releases/download/v1.5.0/fixture.bin",
      },
      destination,
      attempts: 1,
      fetchImpl: async () =>
        new Response(
          new ReadableStream({
            cancel() {
              cancelled++;
              throw new Error("cancel cleanup failure");
            },
          }),
          { status: 206, headers: { "content-range": "bytes 1-2/3" } },
        ),
    }),
    (error) =>
      /重试耗尽/.test(error.message) &&
      !error.message.includes("cancel cleanup failure"),
  );
  assert.equal(cancelled, 1);
  assert.equal((await readFile(destination + ".part")).length, 0);
  await assert.rejects(readFile(destination), { code: "ENOENT" });
});

test(
  "should bound a hanging real HTTP health request by its overall short deadline",
  { timeout: 2500 },
  async () => {
    let requests = 0;
    const server = http.createServer(() => {
      requests++;
    });
    await new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", resolve);
    });
    try {
      const started = performance.now();
      await assert.rejects(
        waitForHealth(`http://127.0.0.1:${server.address().port}`, null, {
          timeoutMs: 200,
        }),
        /did not become healthy/,
      );
      assert(requests > 0, "fixture must receive the hanging request");
      assert(
        performance.now() - started < 800,
        "single-request timeout must not exceed the overall deadline",
      );
    } finally {
      server.closeAllConnections();
      await new Promise((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      );
    }
  },
);

test("should immediately reject a health wait after its real child process exited", async () => {
  const child = spawn(process.execPath, ["-e", "process.exit(7)"], {
    stdio: "ignore",
    windowsHide: true,
  });
  await new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("close", resolve);
  });
  const started = performance.now();
  await assert.rejects(
    waitForHealth("http://127.0.0.1:1", child, { timeoutMs: 200 }),
    /process exited before health/,
  );
  assert(performance.now() - started < 100);
});

test("should cancel a permitted 404 API response body", async () => {
  let cancellations = 0;
  const client = new GitHubClient({
    repository: "fixture/repo",
    token: "fixture-token",
    fetchImpl: async () =>
      new Response(
        new ReadableStream({
          cancel() {
            cancellations++;
          },
        }),
        { status: 404 },
      ),
  });
  assert.equal(await client.api("releases/missing", { allow404: true }), null);
  assert.equal(cancellations, 1);
});

test("should cancel a rejected non-retryable API response body", async () => {
  let cancellations = 0;
  const client = new GitHubClient({
    repository: "fixture/repo",
    token: "fixture-token",
    fetchImpl: async () =>
      new Response(
        new ReadableStream({
          cancel() {
            cancellations++;
          },
        }),
        { status: 403 },
      ),
  });
  await assert.rejects(client.api("releases/forbidden"), /HTTP 403/);
  assert.equal(cancellations, 1);
});

test("should cancel the body of a rejected upload response", async () => {
  let cancellations = 0;
  const client = new GitHubClient({
    repository: "fixture/repo",
    token: "fixture-token",
    fetchImpl: async () =>
      new Response(
        new ReadableStream({
          cancel() {
            cancellations++;
          },
        }),
        { status: 422 },
      ),
  });
  await assert.rejects(
    client.upload(1, "fixture.bin", Buffer.from("fixture")),
    /HTTP 422/,
  );
  assert.equal(cancellations, 1);
});

for (const [name, entries, expected] of [
  [
    "invalid identity",
    new Map([
      [
        "web-assets/portviewer-build-identity.json",
        { contents: Buffer.from("{}") },
      ],
    ]),
    /静态版本不符/,
  ],
  [
    "archive traversal",
    new Map([["../outside.txt", { contents: Buffer.from("escape") }]]),
    /解包路径越界/,
  ],
  [
    "runtime start failure",
    new Map([
      [
        "web-assets/portviewer-build-identity.json",
        { contents: Buffer.from('{"productVersion":"1.5.0"}') },
      ],
    ]),
    /无法启动/,
  ],
]) {
  test(
    `should remove only its owned runtime directory after ${name}`,
    { skip: process.platform !== "win32" },
    async (t) => {
      const root = await temporary(t);
      await writeFile(
        path.join(root, "sentinel.txt"),
        "keep this release asset",
      );
      await assert.rejects(
        validateWindowsArchiveRuntime(entries, {
          version: "1.5.0",
          directory: root,
        }),
        expected,
      );
      assert.equal(
        await readFile(path.join(root, "sentinel.txt"), "utf8"),
        "keep this release asset",
      );
      assert.deepEqual(await readdir(root), ["sentinel.txt"]);
    },
  );
}
