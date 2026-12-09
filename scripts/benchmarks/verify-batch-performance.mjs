import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const text = await readFile(process.argv[2] ?? "batch-performance.log", "utf8");
const records = text.split(/\r?\n/).flatMap((line) => {
  const start = line.indexOf("{");
  if (start < 0) return [];
  const record = JSON.parse(line.slice(start));
  return record.protocol === "portviewer-batch-index-v1" ? [record] : [];
});
assert.match(text, /test result: ok\. 1 passed; 0 failed;/);
assert.equal(records.length, 18, "Expected all 18 batch API measurements");
const keys = new Set();
for (const record of records) {
  assert.ok([1000, 10000, 100000].includes(record.size));
  assert.ok([1, 128, 1024].includes(record.requested));
  assert.equal(typeof record.detailed, "boolean");
  assert.equal(record.exactJsonEqual, true);
  assert.equal(record.repeats, 5);
  assert.equal(record.warmups, 1);
  for (const samples of [record.baselineMs, record.candidateMs]) {
    assert.equal(samples.length, 5);
    assert.ok(samples.every((value) => Number.isFinite(value) && value >= 0));
  }
  const key = [record.size, record.requested, record.detailed].join(":");
  assert.ok(!keys.has(key), "Duplicate batch API measurement");
  keys.add(key);
}
console.log("Verified 18 batch API equivalence and performance cases");
