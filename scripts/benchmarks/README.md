# Domain performance and compatibility evidence

Run from the candidate checkout with its existing dependencies and Playwright Chromium installed. No package installation or backend process is started by these scripts.

```powershell
node scripts/benchmarks/paired-domain-performance.mjs C:/checkouts/PortViewer-v1.4.0 C:/checkouts/PortViewer-candidate
```

The paired runner starts two temporary loopback Vite servers and one headless Chromium process. It imports each checkout's production modules into separate pages, runs the same seeded fixtures, alternates measurement order, and verifies every ordered result digest. It closes its browser and servers in `finally`. Keep other builds, test runners and scanners idle during measurement.

The browser fixture contains 1,000, 10,000 and 100,000 endpoints, each with two attributions and three facts per attribution. Fixture SHA-256, source fingerprints, browser/CPU/runtime metadata, warmups, all seven samples, median and p95 are written incrementally to `.tmp/performance-paired-150.json`.

Cases cover empty, exact PID, process, mixed tokens and free-text ranked queries; ALL/ANY facets; stable numeric/text sorting; grouping; candidate options; 13 columns × 20 rules × 100 rendered rows; display construction; and actual store display-cache use. The actual store is instantiated with an explicit Pinia instance. Its startup, IPC scans, DNS and public metadata requests are never invoked.

The legacy color API remains a separate compatibility measurement. The `color.render-snapshot-*` case uses `createColorResolver` when the checkout exports it, and the old production `cellColor` path otherwise. Both execute identical cell/color requests and must produce the same result digest. Display-cache microbenchmarks are separate from DOM rendering; browser acceptance and component regressions verify rendering and reactive invalidation.

For one checkout, or an initial exploratory run:

```powershell
node scripts/benchmarks/domain-performance.mjs C:/checkouts/PortViewer-candidate candidate
```

Its output is `.tmp/performance-candidate-150.json` and `.jsonl`. Compare paired results when deciding whether a change improves performance. Separate runs can reflect unrelated machine load, and timings alone never establish functional compatibility.

To retain an earlier complete run while measuring a focused follow-up, append a safe output label and comma-separated exact case names:

```powershell
node scripts/benchmarks/paired-domain-performance.mjs C:/checkouts/PortViewer-v1.4.0 C:/checkouts/PortViewer-candidate post-export display.actual-store-steady,display.actual-store-unrelated-profile-update,color.render-snapshot-13-columns-20-rules-100-rows
```

This writes `.tmp/performance-post-export-150.json`. An output without `completedAt` is incomplete and must not be used as a successful acceptance result. The v1.5 evidence retains three runs: complete54, postExport9, and finalPrivilege9. The accepted 54 cases combine 45 unchanged-domain measurements from complete54 with the final nine actual-store/color measurements after the pure display getter export and permission lifecycle fixes. The permission-read function is outside all timed paths. Earlier app.ts fingerprints identify their own measured sources; the final nine carry the verified final source fingerprint. All original runs remain in `docs/qa/performance-150.json`.

The Rust batch-index comparison is an ignored test to keep ordinary CI deterministic and fast. Run it by itself after the normal locked correctness gates:

```powershell
cargo test --release --locked --manifest-path web-service/Cargo.toml ports::optimization_tests::should_measure_equivalent_batch_index_against_the_frozen_v140_algorithm -- --exact --ignored --nocapture --test-threads=1
```

It compares the complete serialized API responses against the frozen v1.4 algorithm before measuring 1k/10k/100k snapshots, 1/128/1024 requested ports, and basic/detailed responses. Each case prints a small JSON record with one warmup and five measured samples. It uses synthetic snapshots and performs no OS port scan.

CI runs this exact single test after the Linux release build, then validates all 18 unique cases, response equivalence and five finite samples with `verify-batch-performance.mjs`. The raw log is retained as an artifact bound to the public commit SHA. A zero-test filter match cannot satisfy this gate.
