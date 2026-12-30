// Tests for planOrigin() (js/plan.js): where the rendered plan's data came from.
// Run with: node --test tests/plan-origin.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { planOrigin } from "../js/plan.js";

const NOW = Date.UTC(2026, 6, 1, 12);

test("planOrigin: replay data gives replay", () => {
  assert.equal(planOrigin({ isReplay: true, isSample: false }, NOW), "replay");
});

test("planOrigin: plain sample gives sample", () => {
  assert.equal(planOrigin({ isSample: true, isReplay: false, fallbackFor: null }, NOW), "sample");
});

test("planOrigin: sample shown because a lookup failed gives sampleFallback", () => {
  assert.equal(planOrigin({ isSample: true, fallbackFor: { name: "Mesa, AZ" } }, NOW), "sampleFallback");
});

test("planOrigin: fresh fetch (no cachedAt) gives fresh", () => {
  assert.equal(planOrigin({ isSample: false, isReplay: false, cachedAt: null, cacheFallback: false }, NOW), "fresh");
});

test("planOrigin: saved copy within the 30 min reuse window gives saved", () => {
  const d = { isSample: false, isReplay: false, cachedAt: NOW - 12 * 60e3, cacheFallback: false };
  assert.equal(planOrigin(d, NOW), "saved");
  // Exactly at 30 min still counts as saved.
  const edge = { ...d, cachedAt: NOW - 30 * 60e3 };
  assert.equal(planOrigin(edge, NOW), "saved");
  // Just past 30 min is no longer "saved" by the reuse window (it is older data).
  const past = { ...d, cachedAt: NOW - 31 * 60e3 };
  assert.equal(planOrigin(past, NOW), "fresh");
});

test("planOrigin: saved copy standing in after a live error gives savedAfterError", () => {
  const d = { isSample: false, isReplay: false, cachedAt: NOW - 45 * 60e3, cacheFallback: true };
  assert.equal(planOrigin(d, NOW), "savedAfterError");
});

test("planOrigin: null or missing data gives sample (safe default)", () => {
  assert.equal(planOrigin(null, NOW), "sample");
  assert.equal(planOrigin(undefined, NOW), "sample");
});

test("planOrigin: replay takes precedence over sample flags", () => {
  assert.equal(planOrigin({ isReplay: true, isSample: true }, NOW), "replay");
});
