// Tests for zoneCoverage() and replaySensitivity() (js/validation.js): scientific credibility.
// Run with: node --test tests/validation-coverage.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { compareWbgt, compareHeatIndex, zoneCoverage, replaySensitivity, replayDay } from "../js/validation.js";
import { replayHours, REPLAY } from "../js/plan.js";
import { scoreHours, cToF, fToC, aiaFlag } from "../js/heat.js";

const root = new URL("../", import.meta.url);
const nws = JSON.parse(fs.readFileSync(new URL("data/validation/nws-psr.json", root), "utf8"));
const om = JSON.parse(fs.readFileSync(new URL("data/validation/openmeteo.json", root), "utf8"));
const heat = JSON.parse(fs.readFileSync(new URL("data/validation/phx-heat-2023-07.json", root), "utf8"));
const day = JSON.parse(fs.readFileSync(new URL("data/validation/replay-phx-1990-06-26.json", root), "utf8"));

test("zoneCoverage: 1,360 green reference and app hours, zero non-green, always-green agreement 1", () => {
  const app = compareWbgt(nws, om, { mode: "app" });
  const cov = zoneCoverage(app.pairs);
  assert.equal(cov.n, 1360);
  assert.equal(cov.nonGreen, 0, "zero non-green reference hours");
  assert.equal(cov.perLevel.green.reference, 1360, "all 1,360 reference hours are green");
  assert.equal(cov.perLevel.green.matched, 1360, "all 1,360 app hours match green");
  assert.equal(cov.alwaysGreenAgree, 1, "an always-green rule matches 100%");
  assert.equal(cov.actualAgree, 1, "actual agreement is also 100%");
  assert.ok(Number.isNaN(cov.nonGreenAgree), "empty non-green denominator gives NaN, not 100%");
});

test("zoneCoverage: maxima 65.0 F (NWS) and 68.7 F (HeatWise), app MAE 2.16 F", () => {
  const app = compareWbgt(nws, om, { mode: "app" });
  const cov = zoneCoverage(app.pairs);
  assert.ok(Math.abs(cov.maxNws - 65.0) < 0.05, `max NWS ${cov.maxNws.toFixed(2)} ~ 65.0 F`);
  assert.ok(Math.abs(cov.maxHw - 68.7) < 0.05, `max HeatWise ${cov.maxHw.toFixed(2)} ~ 68.7 F`);
  assert.ok(Math.abs(app.stats.mae - 2.16) < 0.01, `app MAE ${app.stats.mae.toFixed(3)} ~ 2.16 F`);
});

test("zoneCoverage: 738 July heat-index pairs, 0.03 F MAE, zero finite July reference WBGT", () => {
  const hi = compareHeatIndex(heat);
  assert.equal(hi.pairs.length, 738);
  assert.ok(Math.abs(hi.stats.mae - 0.03) < 0.01, `HI MAE ${hi.stats.mae.toFixed(3)} ~ 0.03 F`);
  // The July archive has no finite reference WBGT cells (it checks heat index only).
  const NWS_COLS = ["t", "tC", "tdC", "rh", "hiC", "wbgtC", "windKmh"];
  const wbgtIdx = NWS_COLS.indexOf("wbgtC");
  let finiteWbgt = 0;
  for (const p of heat.points) for (const r of p.rows) {
    const v = r[wbgtIdx];
    if (typeof v === "number" && Number.isFinite(v) && v > -50 && v < 60) finiteWbgt++;
  }
  assert.equal(finiteWbgt, 0, "July 2023 archive has zero finite reference WBGT cells");
});

test("zoneCoverage: one matching red pair in an all-green fixture keeps agreement perfect but nonGreen becomes 1", () => {
  const pairs = [
    { fNws: "green", fHw: "green", nws: 80, hw: 80 },
    { fNws: "green", fHw: "green", nws: 81, hw: 81 },
    { fNws: "red", fHw: "red", nws: 91, hw: 91 }, // one matching red pair
  ];
  const cov = zoneCoverage(pairs);
  assert.equal(cov.actualAgree, 1, "agreement stays perfect");
  assert.equal(cov.nonGreen, 1, "the untested warning condition (nonGreen === 0) no longer holds");
  assert.equal(cov.nonGreenAgree, 1);
  assert.equal(cov.perLevel.red.reference, 1);
  assert.equal(cov.perLevel.red.matched, 1);
});

test("zoneCoverage: a mismatching pair can lower actual agreement below the always-green baseline", () => {
  // App over-flags a green reference hour as yellow: actual misses, always-green still matches.
  const pairs = [
    { fNws: "green", fHw: "green", nws: 80, hw: 80 },
    { fNws: "green", fHw: "yellow", nws: 81, hw: 84 }, // app says yellow, reference says green
  ];
  const cov = zoneCoverage(pairs);
  assert.equal(cov.actualAgree, 0.5, "actual agreement drops on the over-flagged hour");
  assert.equal(cov.alwaysGreenAgree, 1, "always-green matches both (both references are green)");
  assert.ok(cov.actualAgree < cov.alwaysGreenAgree, "actual is below the always-green baseline");
  assert.equal(cov.nonGreen, 0);
});

test("zoneCoverage: a missed non-green hour lowers both actual and non-green agreement", () => {
  const pairs = [
    { fNws: "green", fHw: "green", nws: 80, hw: 80 },
    { fNws: "red", fHw: "green", nws: 91, hw: 80 }, // app says green, reference says red
  ];
  const cov = zoneCoverage(pairs);
  assert.equal(cov.actualAgree, 0.5);
  assert.equal(cov.alwaysGreenAgree, 0.5, "always-green also misses the red reference hour");
  assert.equal(cov.nonGreen, 1);
  assert.equal(cov.nonGreenAgree, 0, "the non-green hour was missed");
});

test("zoneCoverage: empty fixture gives NaN percentages, never 100%", () => {
  const cov = zoneCoverage([]);
  assert.equal(cov.n, 0);
  assert.ok(Number.isNaN(cov.actualAgree));
  assert.ok(Number.isNaN(cov.alwaysGreenAgree));
  assert.ok(Number.isNaN(cov.nonGreenAgree));
  assert.ok(Number.isNaN(cov.maxNws));
  assert.ok(Number.isNaN(cov.maxHw));
});

test("replaySensitivity: 24 aligned timestamps, 13 changed flags, same 6-8 AM choice", () => {
  const s = replaySensitivity(day);
  assert.equal(s.totalHours, 24, "all 24 hours are compared");
  assert.equal(s.rows.length, 24);
  assert.equal(s.changedFlags, 13, "13 of 24 replay flags change without sunshine data");
  // Both select the same 6-8 AM window.
  assert.ok(s.withSun.window && s.withoutSun.window, "both sides select a window");
  assert.equal(s.withSun.window.startT, s.withoutSun.window.startT, "same window start");
  assert.equal(s.withSun.window.endT, s.withoutSun.window.endT, "same window end");
});

test("replaySensitivity: with sun 77.3 F green vs without sun 82.3 F yellow on the worst hour", () => {
  const s = replaySensitivity(day);
  assert.equal(s.withSun.status, "fits");
  assert.equal(s.withoutSun.status, "fits");
  assert.equal(s.withSun.worst.level, "green");
  assert.ok(Math.abs(s.withSun.worst.wbgtF - 77.3) < 0.15, `with-sun worst ${s.withSun.worst.wbgtF.toFixed(2)} ~ 77.3 F`);
  assert.equal(s.withoutSun.worst.level, "yellow");
  assert.ok(Math.abs(s.withoutSun.worst.wbgtF - 82.3) < 0.15, `without-sun worst ${s.withoutSun.worst.wbgtF.toFixed(2)} ~ 82.3 F`);
});

test("replaySensitivity: 24 Liljegren rows with sun vs 24 BoM rows without", () => {
  const withSun = scoreHours(replayHours(day), { guideline: "aia", workload: "veryHeavy", acclimatized: false, clothing: "work" }, REPLAY.place);
  const withoutSun = scoreHours(
    replayHours(day).map((h) => { const { radiation, ...rest } = h; return rest; }),
    { guideline: "aia", workload: "veryHeavy", acclimatized: false, clothing: "work" }, REPLAY.place,
  );
  assert.equal(withSun.filter((h) => h.model === "liljegren").length, 24, "all 24 with-sun rows use Liljegren");
  assert.equal(withoutSun.filter((h) => h.model === "bom").length, 24, "all 24 without-sun rows use BoM");
});

test("replaySensitivity: radiation=0 is finite and still uses Liljegren (control case)", () => {
  const zeroRad = replayHours(day).map((h) => ({ ...h, radiation: 0 }));
  const scored = scoreHours(zeroRad, { guideline: "aia", workload: "veryHeavy", acclimatized: false, clothing: "work" }, REPLAY.place);
  assert.equal(scored.filter((h) => h.model === "liljegren").length, 24, "radiation=0 still invokes Liljegren");
});

test("replaySensitivity: deep-frozen input is untouched; replay recomputes identically before and after", () => {
  const frozen = JSON.parse(JSON.stringify(day));
  const deepFreeze = (o) => { Object.freeze(o); for (const k of Object.keys(o)) if (o[k] && typeof o[k] === "object") deepFreeze(o[k]); return o; };
  deepFreeze(frozen);
  const before = replayDay(frozen);
  replaySensitivity(frozen); // must not mutate the input
  const after = replayDay(frozen);
  assert.deepEqual(after.rows.map((r) => r.wbgtF), before.rows.map((r) => r.wbgtF), "replay WBGT unchanged");
  assert.deepEqual(after.flagHours, before.flagHours, "replay flag hours unchanged");
  assert.equal(after.flagHours.black, 5, "5 black hours preserved");
  assert.equal(after.flagHours.red, 3, "3 red hours preserved");
  // The original day object is also untouched.
  assert.equal(day.rows.length, 24);
});

test("replaySensitivity: production replayDay is independent of the sensitivity copies", () => {
  const s = replaySensitivity(day);
  const rp = replayDay(day);
  // The primary replay still shows 5 black + 3 red and the 6-8 AM green window up to 77.3 F.
  assert.equal(rp.flagHours.black, 5);
  assert.equal(rp.flagHours.red, 3);
  assert.ok(rp.best, "primary replay still picks a window");
  const bestMax = Math.max(...rp.bestRows.map((r) => r.wbgtF));
  assert.ok(Math.abs(bestMax - 77.3) < 0.15, `primary replay best window max ${bestMax.toFixed(2)} ~ 77.3 F`);
  // The sensitivity without-sun worst (82.3 yellow) does not leak into the primary replay.
  assert.ok(s.withoutSun.worst.wbgtF > bestMax, "sensitivity without-sun worst is higher than the primary best");
});
