// Tests for assessWindow() (js/plan.js): the decision-first scheduling helper.
// Run with: node --test tests/plan-decision.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { scoreHours, bestWindow, hourAllowed, localHour, cToF, fToC, AIA_EDGES } from "../js/heat.js";
import { assessWindow, coachPlan, replayHours, REPLAY } from "../js/plan.js";

const DAY = JSON.parse(fs.readFileSync(new URL("../data/validation/replay-phx-1990-06-26.json", import.meta.url)));
const AIA_FOOTBALL = { guideline: "aia", workload: "veryHeavy", acclimatized: false, clothing: "work" };

function replayScored(profile = AIA_FOOTBALL) {
  return scoreHours(replayHours(DAY), profile, REPLAY.place);
}

// Build a tiny synthetic scored day for controlled margin/level tests.
function syntheticScored(levels, { guideline = "aia" } = {}) {
  const base = Date.UTC(2026, 6, 1, 12); // 12:00 UTC
  return levels.map((lv, i) => {
    const t = base + i * 3600e3;
    if (guideline === "aia") {
      const wbgtF = { green: 80, yellow: 84, orange: 88, red: 91, black: 95 }[lv];
      const wbgtC = fToC(wbgtF);
      const maxHours = { green: Infinity, yellow: Infinity, orange: 2, red: 1, black: 0 }[lv];
      return { t, wbgt: wbgtC, effWbgt: wbgtC, margin: wbgtC - fToC(AIA_EDGES[0]), level: lv, maxHours, limit: fToC(AIA_EDGES[0]) };
    }
    const margin = { low: -3, caution: 0, high: 1, extreme: 3 }[lv];
    return { t, wbgt: 30, effWbgt: 30 + margin, margin, level: lv, maxHours: Infinity, limit: 30 };
  });
}

test("assessWindow: missing candidate gives noFit", () => {
  const scored = syntheticScored(["green", "green"]);
  const d = assessWindow(scored, null, { guideline: "aia", duration: 2 });
  assert.equal(d.status, "noFit");
  assert.equal(d.recommended, null);
  assert.equal(d.worst, null);
});

test("assessWindow: incomplete, nonfinite or nonconsecutive slices give unavailable", () => {
  const scored = syntheticScored(["green", "green", "green"]);
  // Out of bounds
  assert.equal(assessWindow(scored, { start: 0, end: 5 }, { guideline: "aia", duration: 2 }).status, "unavailable");
  assert.equal(assessWindow(scored, { start: -1, end: 1 }, { guideline: "aia", duration: 2 }).status, "unavailable");
  assert.equal(assessWindow(scored, { start: 2, end: 1 }, { guideline: "aia", duration: 2 }).status, "unavailable");
  // Non-integer indices
  assert.equal(assessWindow(scored, { start: 0.5, end: 1 }, { guideline: "aia", duration: 2 }).status, "unavailable");
  // Nonfinite margin
  const bad = syntheticScored(["green", "green"]);
  bad[1].margin = NaN;
  assert.equal(assessWindow(bad, { start: 0, end: 1 }, { guideline: "aia", duration: 2 }).status, "unavailable");
  // Nonconsecutive timestamps (a gap)
  const gap = syntheticScored(["green", "green"]);
  gap[1].t += 3600e3; // 2-hour gap
  assert.equal(assessWindow(gap, { start: 0, end: 1 }, { guideline: "aia", duration: 2 }).status, "unavailable");
});

test("assessWindow: AIA fits returns recommended interval and worst hour", () => {
  const scored = syntheticScored(["green", "green", "yellow"]);
  const d = assessWindow(scored, { start: 0, end: 1 }, { guideline: "aia", duration: 2 });
  assert.equal(d.status, "fits");
  assert.ok(d.recommended);
  assert.equal(d.recommended.startT, scored[0].t);
  assert.equal(d.recommended.endT, scored[1].t + 3600e3);
  assert.equal(d.worst.level, "green");
});

test("assessWindow: AIA black zone gives halt with cap 0", () => {
  const scored = syntheticScored(["green", "black"]);
  const d = assessWindow(scored, { start: 0, end: 1 }, { guideline: "aia", duration: 2 });
  assert.equal(d.status, "halt");
  assert.equal(d.cap, 0);
  assert.equal(d.recommended, null);
});

test("assessWindow: AIA duration above cap gives shorten", () => {
  // Orange caps at 2 h; a 3 h duration over an orange hour shortens.
  const scored = syntheticScored(["green", "orange", "orange", "green"]);
  const d = assessWindow(scored, { start: 1, end: 3 }, { guideline: "aia", duration: 3 });
  assert.equal(d.status, "shorten");
  assert.equal(d.cap, 2);
  assert.equal(d.recommended, null);
  // Red caps at 1 h; duration 2 shortens to cap 1.
  const scoredRed = syntheticScored(["green", "red", "green"]);
  const d2 = assessWindow(scoredRed, { start: 0, end: 2 }, { guideline: "aia", duration: 2 });
  assert.equal(d2.status, "shorten");
  assert.equal(d2.cap, 1);
  // Duration exactly at cap fits.
  const d3 = assessWindow(scored, { start: 1, end: 2 }, { guideline: "aia", duration: 2 });
  assert.equal(d3.status, "fits");
});

test("assessWindow: AIA uses the smallest maxHours across the slice", () => {
  // green (Inf), orange (2), red (1) -> cap is 1 (the strictest hour governs).
  const scored = syntheticScored(["green", "orange", "red"]);
  const d = assessWindow(scored, { start: 0, end: 2 }, { guideline: "aia", duration: 2 });
  assert.equal(d.status, "shorten");
  assert.equal(d.cap, 1);
});

test("assessWindow: OSHA positive worst margin gives overLimit; zero stays fits", () => {
  const over = syntheticScored(["low", "high"], { guideline: "osha" });
  const d = assessWindow(over, { start: 0, end: 1 }, { guideline: "osha", duration: 2 });
  assert.equal(d.status, "overLimit");
  assert.equal(d.recommended, null);
  // margin exactly 0 (caution) is not over the limit
  const zero = syntheticScored(["low", "caution"], { guideline: "osha" });
  const d2 = assessWindow(zero, { start: 0, end: 1 }, { guideline: "osha", duration: 2 });
  assert.equal(d2.status, "fits");
  // margin +0.01 C is over
  const tiny = syntheticScored(["low", "low"], { guideline: "osha" });
  tiny[1].margin = 0.01;
  const d3 = assessWindow(tiny, { start: 0, end: 1 }, { guideline: "osha", duration: 2 });
  assert.equal(d3.status, "overLimit");
});

test("assessWindow: replay football 6-21 duration 2 gives fits, 6-8 AM green, 77.3 F worst", () => {
  const scored = replayScored();
  const allowed = (h) => hourAllowed(localHour(h.t, DAY.tz), 6, 21);
  const best = bestWindow(scored, 2, allowed);
  const d = assessWindow(scored, best, { guideline: "aia", duration: 2 });
  assert.equal(d.status, "fits");
  assert.ok(d.recommended);
  assert.equal(localHour(d.recommended.startT, DAY.tz), 6);
  assert.equal(d.worst.level, "green");
  assert.ok(Math.abs(cToF(d.worst.wbgt) - 77.3) < 0.15, `worst WBGT ${cToF(d.worst.wbgt).toFixed(2)} ~ 77.3 F`);
});

test("assessWindow: replay 12-17 gives halt even though the raw candidate starts at noon", () => {
  const scored = replayScored();
  const allowed = (h) => hourAllowed(localHour(h.t, DAY.tz), 12, 17);
  const best = bestWindow(scored, 2, allowed);
  assert.ok(best, "a raw candidate exists");
  const d = assessWindow(scored, best, { guideline: "aia", duration: 2 });
  assert.equal(d.status, "halt");
  assert.equal(d.cap, 0);
  assert.equal(d.recommended, null);
});

test("assessWindow: replay 10-12 duration 2 gives shorten with cap 1; 10-11 duration 2 gives noFit", () => {
  const scored = replayScored();
  // 10-12: the best 2 h run includes a red hour (cap 1), so duration 2 shortens.
  const allowedA = (h) => hourAllowed(localHour(h.t, DAY.tz), 10, 12);
  const bestA = bestWindow(scored, 2, allowedA);
  const dA = assessWindow(scored, bestA, { guideline: "aia", duration: 2 });
  assert.equal(dA.status, "shorten");
  assert.equal(dA.cap, 1);
  // 10-11: only 1 hour allowed, duration 2 cannot fit -> noFit (bestWindow returns null).
  const allowedB = (h) => hourAllowed(localHour(h.t, DAY.tz), 10, 11);
  const bestB = bestWindow(scored, 2, allowedB);
  const dB = assessWindow(scored, bestB, { guideline: "aia", duration: 2 });
  assert.equal(dB.status, "noFit");
});

test("assessWindow: one red hour at duration 1 fits; orange at duration 2 fits, at 3 shortens", () => {
  const red = syntheticScored(["red"]);
  assert.equal(assessWindow(red, { start: 0, end: 0 }, { guideline: "aia", duration: 1 }).status, "fits");
  assert.equal(assessWindow(red, { start: 0, end: 0 }, { guideline: "aia", duration: 2 }).status, "shorten");
  const orange = syntheticScored(["orange", "orange"]);
  assert.equal(assessWindow(orange, { start: 0, end: 1 }, { guideline: "aia", duration: 2 }).status, "fits");
  const orange3 = syntheticScored(["orange", "orange", "orange"]);
  assert.equal(assessWindow(orange3, { start: 0, end: 2 }, { guideline: "aia", duration: 3 }).status, "shorten");
});

test("assessWindow: roofing heavy unacclimatized work clothes 4h replay 6-21 gives overLimit", () => {
  const profile = { guideline: "osha", workload: "heavy", acclimatized: false, clothing: "work" };
  const scored = replayScored(profile);
  const allowed = (h) => hourAllowed(localHour(h.t, DAY.tz), 6, 21);
  const best = bestWindow(scored, 4, allowed);
  const d = assessWindow(scored, best, { guideline: "osha", duration: 4 });
  assert.equal(d.status, "overLimit");
  assert.equal(d.recommended, null);
});

test("assessWindow: effective WBGT (with clothing) is used once for OSHA", () => {
  // With vapor-barrier clothing (+11 C), even a cool hour goes over the limit.
  const profile = { guideline: "osha", workload: "light", acclimatized: true, clothing: "vapor" };
  const scored = replayScored(profile);
  const allowed = (h) => hourAllowed(localHour(h.t, DAY.tz), 6, 21);
  const best = bestWindow(scored, 2, allowed);
  const d = assessWindow(scored, best, { guideline: "osha", duration: 2 });
  // effWbgt already includes the clothing adjustment from scoreHours; assessWindow reads margin directly.
  assert.ok(d.worst.margin > 0, "clothing-adjusted margin is positive");
  assert.equal(d.status, "overLimit");
});

test("assessWindow: overnight hours and a gap are handled", () => {
  // Overnight window: hours 22, 23, 0, 1 local. Build a scored list crossing midnight UTC.
  const base = Date.UTC(2026, 6, 1, 22);
  const scored = [0, 1, 2, 3].map((i) => ({
    t: base + i * 3600e3, wbgt: 25, effWbgt: 25, margin: -5, level: "green", maxHours: Infinity, limit: fToC(82),
  }));
  const d = assessWindow(scored, { start: 0, end: 3 }, { guideline: "aia", duration: 4 });
  assert.equal(d.status, "fits");
  // A gap in the middle breaks it.
  const gapped = scored.map((h) => ({ ...h }));
  gapped[2].t += 3600e3;
  assert.equal(assessWindow(gapped, { start: 0, end: 3 }, { guideline: "aia", duration: 4 }).status, "unavailable");
});

test("coachPlan: decision is computed for the selected day, independent of best", () => {
  const scored = replayScored();
  const plan = coachPlan(scored, { tz: DAY.tz, day: REPLAY.day, duration: 2, earliest: 6, latest: 21, guideline: "aia" });
  assert.ok(plan.decision);
  assert.equal(plan.decision.status, "fits");
  assert.ok(plan.best, "raw best is preserved for diagnostics");
  assert.ok(plan.decision.recommended, "fits carries a recommended interval");
  // A blocked day: 12-17
  const blocked = coachPlan(scored, { tz: DAY.tz, day: REPLAY.day, duration: 2, earliest: 12, latest: 17, guideline: "aia" });
  assert.equal(blocked.decision.status, "halt");
  assert.ok(blocked.best, "raw best still preserved even when blocked");
  assert.equal(blocked.decision.recommended, null);
});

test("coachPlan: selected day different from the overall winner still gets its own decision", () => {
  const scored = replayScored();
  // Multi-day synthetic: two days, day 1 hot, day 2 cool.
  const day1 = Date.UTC(2026, 6, 1, 0);
  const mk = (t, wbgtF) => {
    const wbgtC = fToC(wbgtF);
    return { t, wbgt: wbgtC, effWbgt: wbgtC, margin: wbgtC - fToC(82), level: wbgtF >= 92 ? "black" : wbgtF >= 82 ? "yellow" : "green", maxHours: wbgtF >= 92 ? 0 : Infinity, limit: fToC(82) };
  };
  const twoDays = [];
  for (let i = 0; i < 24; i++) twoDays.push(mk(day1 + i * 3600e3, 95)); // day 1: all black
  for (let i = 0; i < 24; i++) twoDays.push(mk(day1 + 86400e3 + i * 3600e3, 75)); // day 2: all green
  const planDay1 = coachPlan(twoDays, { tz: "UTC", day: "2026-07-01", duration: 2, earliest: 0, latest: 24, guideline: "aia" });
  const planDay2 = coachPlan(twoDays, { tz: "UTC", day: "2026-07-02", duration: 2, earliest: 0, latest: 24, guideline: "aia" });
  assert.equal(planDay1.decision.status, "halt");
  assert.equal(planDay2.decision.status, "fits");
});
