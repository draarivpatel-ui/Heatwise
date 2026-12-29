// The in-page self-test runner (js/cooling-lab.js runSelfTests) is the same engine the
// browser panel uses; these tests pin its contract so the visible panel cannot rot.
import test from "node:test";
import assert from "node:assert/strict";
import { runSelfTests } from "../js/cooling-lab.js";

test("runSelfTests returns structured results", () => {
  const results = runSelfTests();
  assert.ok(Array.isArray(results) && results.length >= 20, `${results.length} checks`);
  for (const r of results) {
    assert.equal(typeof r.id, "string");
    assert.equal(typeof r.name, "string");
    assert.equal(typeof r.pass, "boolean");
    assert.equal(typeof r.detail, "string");
    assert.ok(r.detail.length > 0, r.id);
  }
});

test("runSelfTests: every check passes", () => {
  const results = runSelfTests();
  const failed = results.filter((r) => !r.pass);
  assert.deepEqual(failed.map((r) => `${r.id}: ${r.detail}`), []);
});

test("runSelfTests: check ids are unique", () => {
  const ids = runSelfTests().map((r) => r.id);
  assert.equal(new Set(ids).size, ids.length);
});

test("runSelfTests is deterministic across runs", () => {
  const a = runSelfTests().map((r) => [r.id, r.pass]);
  const b = runSelfTests().map((r) => [r.id, r.pass]);
  assert.deepEqual(a, b);
});

test("runSelfTests covers the required proof families", () => {
  const ids = new Set(runSelfTests().map((r) => r.id));
  for (const need of [
    "sha256-empty", "sha256-abc", "sha256-448",           // FIPS 180-4 known-answer vectors
    "hi-anchors",                                          // Rothfusz NOAA chart anchors
    "tw-bound",                                            // wet bulb <= dry bulb, RH<=100
    "non-worsening",                                       // cooling never makes it hotter
    "csv-injection", "tamper", "bookmark", "workrest-table",
  ]) {
    assert.ok(ids.has(need), `missing self-test ${need}`);
  }
});

test("runSelfTests finishes quickly enough to run in-page (under 2 s)", () => {
  const t0 = performance.now();
  runSelfTests();
  assert.ok(performance.now() - t0 < 2000);
});
