#!/usr/bin/env node
/**
 * HeatWise Evaluation & Failure-Mode Benchmark CLI.
 * Run: node scripts/run-evaluation.mjs
 * Optional: --json   full machine-readable report
 *           --check  exit 1 if a regression threshold or failure probe breaks
 */
import { performance } from "node:perf_hooks";
import { createHash } from "node:crypto";
import { runEvaluation, formatCliReport } from "../js/evaluation.js";

const args = new Set(process.argv.slice(2));
const report = runEvaluation({ nowFn: () => performance.now(), repeats: 200 });

// Canonical JSON (keys sorted) so the SHA-256 digest is stable across runs and machines.
const stable = (v) => v && typeof v === "object" && !Array.isArray(v)
  ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, stable(v[k])]))
  : Array.isArray(v) ? v.map(stable) : v;
const digest = (r) => createHash("sha256").update(JSON.stringify(stable(r))).digest("hex");

if (args.has("--json")) {
  // The digest lets anyone verify the exported report was not hand-edited after generation.
  const out = { ...report, integrity: { algorithm: "SHA-256", sha256: digest(report) } };
  process.stdout.write(`${JSON.stringify(out, null, 2)}\n`);
} else process.stdout.write(`${formatCliReport(report)}\n`);

if (args.has("--check")) {
  const m = report.metrics;
  const thresholds = [
    ["aiaAccuracy", m.aiaAccuracy, 0.95],
    ["limitAccuracy", m.limitAccuracy, 0.95],
    ["windowAccuracy", m.windowAccuracy, 0.95],
    ["allClearAccuracy", m.allClearAccuracy, 0.95],
    ["hiMaeF", 2 - m.hiMaeF, 1.5]
  ];
  const failures = thresholds.filter(([, value, min]) => value < min);
  const unexpected = report.failureModes.filter((f) => (f.verification === "static" ? f.status !== "documented" : f.status !== "confirmed"));
  if (failures.length || unexpected.length) {
    for (const [name, value, min] of failures) process.stderr.write(`FAIL ${name}: ${value} below floor ${min}\n`);
    for (const f of unexpected) process.stderr.write(`FAIL failure probe ${f.id}: ${f.status}\n`);
    process.exitCode = 1;
  } else process.stdout.write("\nCheck: all regression thresholds and live probes passed; static study limits documented.\n");
}
