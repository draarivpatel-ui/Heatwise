// Run with: node tests/heat.test.mjs   (Node 18+; no dependencies)
import assert from "node:assert/strict";
import fs from "node:fs";
import {
  heatIndexF, wbgtApprox, vaporPressure, limitFor, riskLevel, scoreHours, bestWindow, hourAllowed, allClear,
  hydrationPlan, acclimatizationSchedule, sampleHours, cToF, fToC, aiaFlag, AIA_MAX_HOURS,
  globeTemp, wetBulbTemp, wbgtLiljegren, solarPosition, solarParams, estimateWbgt, localHour, SAMPLE_PLACE,
  AIA_EDGES, WORKLOADS, CLOTHING,
} from "../js/heat.js";
import { STRINGS, PRESETS } from "../js/i18n.js";
import {
  durationHours, expandSeries, isValidC, errorStats, correlation, compareHeatIndex, compareWbgt, forecastRows,
  replayDay, histogram, NWS_COLS,
} from "../js/validation.js";
import { computeAll } from "../js/validation-ui.js";
import {
  inNwsArea, fetchOpenMeteo, nwsHourly, mergeInputs, nwsOnlyHours, rhFromDewpoint, getForecast, fetchNwsGrid, NWS_USER_AGENT, NWS_MAX_AGE_MS,
} from "../js/forecast.js";
import { REPLAY, replayHours, dayKey, planDays, coachPlan, coachPlanText } from "../js/plan.js";
import { getForecastCached, CACHE_TTL_MS, zoneLabel } from "../js/forecast.js";
import { parseQuery, rankPlaces, autoPick, searchPlaces, US_STATES } from "../js/places.js";

let passed = 0;
function test(name, fn) {
  try { fn(); passed++; console.log("  ok  " + name); }
  catch (e) { console.error("  FAIL " + name + "\n       " + e.message); process.exitCode = 1; }
}
const near = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg}: got ${Number(a).toFixed(3)}, expected ${b} ±${tol}`);
const REF = JSON.parse(fs.readFileSync(new URL("./fixtures/liljegren_reference.json", import.meta.url)));

console.log("HeatWise tests");

// ---------- basic conversions and simple formulas ----------
test("unit conversion round-trips", () => {
  near(cToF(30), 86, 1e-9, "30C");
  near(fToC(cToF(17.3)), 17.3, 1e-9, "round trip");
});

// NWS heat index chart: 90°F at 50% RH ≈ 95°F; 100°F at 40% ≈ 109°F; 80°F at 40% ≈ 80°F.
test("NWS heat index matches published chart values", () => {
  near(heatIndexF(90, 50), 95, 1.5, "90F/50%");
  near(heatIndexF(100, 40), 109, 1.5, "100F/40%");
  near(heatIndexF(80, 40), 80, 1.5, "80F/40%");
});

// Primary-source audit (team-b r6, Oct 11 2026; AIA table re-audited Dec 29 2026): the whole NWS chart,
// the NWS pages' own worked examples, and the OSHA/NIOSH and AIA tables exactly as published.
test("NWS heat index: all 135 cells of the NWS chart (weather.gov/tsa/heatindex) + 4 NWS worked examples", () => {
  const F = JSON.parse(fs.readFileSync(new URL("./fixtures/nws-heat-index-chart.json", import.meta.url), "utf8"));
  assert.equal(F.cells_T_RH_HI.length, 135);
  let exact = 0;
  for (const [T, RH, HI] of F.cells_T_RH_HI) {
    const d = Math.round(heatIndexF(T, RH)) - HI;
    if (d === 0) exact++;
    // The chart is Steadman's table; the NWS regression + its own >85 % RH adjustment (80-87 °F) runs up to ~2 °F
    // above it in the humid corner. Everywhere else the regression lands within 1 °F of the chart.
    const humidCorner = RH > 85 && T <= 87;
    assert.ok(Math.abs(d) <= (humidCorner ? 2 : 1), `${T} °F / ${RH} %: ${heatIndexF(T, RH).toFixed(2)} vs chart ${HI}`);
  }
  assert.ok(exact >= 126, `rounded value equals the chart in ${exact}/135 cells`);
  for (const e of F.examples) assert.equal(Math.round(heatIndexF(e.T, e.RH)), e.HI, `${e.T} °F / ${e.RH} % -> ${e.HI} (${e.source})`);
});

test("NWS heat index: Rothfusz coefficients, both NWS adjustments and the simple-formula switch exactly as on the WPC page", () => {
  const roth = (T, R) => -42.379 + 2.04901523 * T + 10.14333127 * R - 0.22475541 * T * R - 0.00683783 * T * T - 0.05481717 * R * R + 0.00122874 * T * T * R + 0.00085282 * T * R * R - 0.00000199 * T * T * R * R;
  near(heatIndexF(95, 50), roth(95, 50), 1e-9, "plain regression");
  near(heatIndexF(100, 10), roth(100, 10) - ((13 - 10) / 4) * Math.sqrt((17 - 5) / 17), 1e-9, "RH < 13 % adjustment subtracted");
  near(heatIndexF(84, 95), roth(84, 95) + ((95 - 85) / 10) * ((87 - 84) / 5), 1e-9, "RH > 85 % adjustment added");
  near(heatIndexF(113, 10), roth(113, 10), 1e-9, "no dry adjustment above 112 °F");
  near(heatIndexF(88, 95), roth(88, 95), 1e-9, "no humid adjustment above 87 °F");
  const simple = (T, R) => (0.5 * (T + 61 + (T - 68) * 1.2 + R * 0.094) + T) / 2;
  near(heatIndexF(75, 50), simple(75, 50), 1e-9, "below 80 °F the averaged simple formula is used");
  assert.ok(simple(75, 50) < 80);
});

test("OSHA Table 2 (NIOSH 2016) limits, clothing factors and the BoM formula match the published pages exactly", () => {
  // https://www.osha.gov/heat-exposure/hazards, re-read Oct 11 2026
  assert.deepEqual(WORKLOADS, { light: { unacclimatized: 28, acclimatized: 30 }, moderate: { unacclimatized: 25, acclimatized: 28 },
    heavy: { unacclimatized: 23, acclimatized: 26 }, veryHeavy: { unacclimatized: 21, acclimatized: 25 } });
  assert.deepEqual(CLOTHING, { work: 0, cloth: 0, sms: 0.5, polyolefin: 1, double: 3, vapor: 11 });
  // https://www.bom.gov.au/info/thermal_stress/: WBGT = 0.567 Ta + 0.393 e + 3.94, e = rh/100 * 6.105 exp(17.27 Ta / (237.7 + Ta))
  const e = (35 / 100) * 6.105 * Math.exp((17.27 * 33) / (237.7 + 33));
  near(wbgtApprox(33, 35), 0.567 * 33 + 0.393 * e + 3.94, 1e-12, "BoM formula");
  // BoM / ISO 7243 outdoor weighting: WBGT = 0.7 Tnwb + 0.2 Tg + 0.1 Ta
  const w = wbgtLiljegren({ tempC: 33, rh: 50, pressure: 1010, wind10: 3, solar: 800, cza: 0.8 });
  near(w.wbgt, 0.7 * w.tnwb + 0.2 * w.tg + 0.1 * 33, 1e-12, "outdoor WBGT weights");
});

test("AIA WBGT activity table (Article 43, Arizona Region 3): every published edge lands in the right zone", () => {
  const T = [[81.9, "green"], [82.0, "yellow"], [86.9, "yellow"], [87.0, "orange"], [90.0, "orange"], [90.1, "red"], [91.9, "red"], [92.0, "black"]];
  for (const [f, flag] of T) assert.equal(aiaFlag(fToC(f)), flag, `${f} °F`);
  assert.deepEqual(AIA_EDGES, [82.0, 87.0, 90.1, 92.0]);
  assert.deepEqual(AIA_MAX_HOURS, { green: Infinity, yellow: Infinity, orange: 2, red: 1, black: 0 });
});

// BoM worked example: Brisbane January, 29.4°C and 59% RH -> WBGT about 30°C.
test("simple (BoM) WBGT matches BoM worked example", () => {
  near(wbgtApprox(29.4, 59), 30, 0.5, "Brisbane example");
});

test("vapour pressure is sane (saturation ~42 hPa at 30°C)", () => {
  near(vaporPressure(30, 100), 42.4, 0.5, "e_sat(30C)");
});

// ---------- Liljegren physics model vs. the open-source reference (pywbgt) ----------
test(`Liljegren globe + natural wet-bulb match pywbgt on ${REF.components.length} random cases (±0.05 °C)`, () => {
  for (const c of REF.components) {
    const tk = c.tempC + 273.15;
    near(globeTemp(tk, c.rh / 100, c.pressure, c.speed, c.solar, c.fdir, c.cza), c.tg, 0.05, "Tg");
    near(wetBulbTemp(tk, c.rh / 100, c.pressure, c.speed, c.solar, c.fdir, c.cza, true), c.tnwb, 0.05, "Tnwb");
  }
});

test(`Liljegren end-to-end WBGT (sun position, solar adjustment, 10→2 m wind) matches pywbgt on ${REF.full.length} cases (±0.05 °C)`, () => {
  for (const c of REF.full) {
    const sun = solarPosition(c.utcMs - 30e3, c.lat, c.lon); // pywbgt centres 1-min averages: t − 30 s
    const r = wbgtLiljegren({ tempC: c.tempC, rh: c.rh, pressure: c.pressure, wind10: c.wind10, solar: c.solar, cza: sun.cza, distFactor: sun.distFactor });
    near(r.wbgt, c.wbgt, 0.05, `WBGT at ${new Date(c.utcMs).toISOString()}`);
    near(r.speed, c.speed2m, 0.02, "2 m wind");
  }
});

test(`sun position agrees with NREL SPA (pvlib) on ${REF.sun.length} random times/places (cos zenith ±0.01)`, () => {
  for (const c of REF.sun) near(solarPosition(c.utcMs, c.lat, c.lon).cza, c.cza, 0.01, `cza ${c.lat.toFixed(1)},${c.lon.toFixed(1)}`);
});

test("Liljegren behaves physically: sun raises WBGT, wind lowers it in sun, night has no solar load", () => {
  const base = { tempC: 33, rh: 50, pressure: 1010, cza: 0.85, distFactor: 1 };
  const shade = wbgtLiljegren({ ...base, solar: 0, wind10: 2 }).wbgt;
  const sun = wbgtLiljegren({ ...base, solar: 900, wind10: 2 }).wbgt;
  const windy = wbgtLiljegren({ ...base, solar: 900, wind10: 8 }).wbgt;
  assert.ok(sun > shade + 2, `sun ${sun.toFixed(2)} should exceed no-sun ${shade.toFixed(2)} by >2 °C`);
  assert.ok(windy < sun, "wind should cool the globe in full sun");
  assert.deepEqual(solarParams(500, -0.2), { solar: 0, fdir: 0 });
});

test("estimateWbgt falls back to the simple formula when radiation is missing", () => {
  const h = { t: Date.UTC(2026, 6, 15, 20), tempC: 30, rh: 60 };
  assert.equal(estimateWbgt(h, { lat: 33.45, lon: -112.07 }).model, "bom");
  assert.equal(estimateWbgt({ ...h, radiation: 700, wind10: 3 }, { lat: 33.45, lon: -112.07 }).model, "liljegren");
  assert.equal(estimateWbgt({ ...h, radiation: 700 }, null).model, "bom");
});

// ---------- guidelines ----------
test("OSHA/NIOSH limits by workload and acclimatization (OSHA Table 2)", () => {
  assert.equal(limitFor("light", false), 28);
  assert.equal(limitFor("light", true), 30);
  assert.equal(limitFor("moderate", true), 28);
  assert.equal(limitFor("heavy", false), 23);
  assert.equal(limitFor("veryHeavy", false), 21);
  assert.equal(limitFor("veryHeavy", true), 25);
  assert.throws(() => limitFor("nap", true));
});

test("risk bands around the limit", () => {
  assert.equal(riskLevel(-5), "low");
  assert.equal(riskLevel(-1), "caution");
  assert.equal(riskLevel(1.5), "high");
  assert.equal(riskLevel(4), "extreme");
});

test("AIA zones at the published °F edges (fail-closed at the unassigned 82.0 and 92.0 boundaries)", () => {
  const f = (F) => aiaFlag(fToC(F));
  assert.equal(f(81.9), "green");
  assert.equal(f(82.0), "yellow");
  assert.equal(f(86.9), "yellow");
  assert.equal(f(87.0), "orange");
  assert.equal(f(90.0), "orange");
  assert.equal(f(90.1), "red");
  assert.equal(f(91.9), "red");
  assert.equal(f(92.0), "black");
  assert.equal(f(100.0), "black");
  assert.equal(aiaFlag(NaN), "black", "an unreadable reading fails closed");
});

test("AIA practice caps: orange 2 h, red 1 h, black none", () => {
  assert.equal(AIA_MAX_HOURS.orange, 2);
  assert.equal(AIA_MAX_HOURS.red, 1);
  assert.equal(AIA_MAX_HOURS.black, 0);
  assert.equal(AIA_MAX_HOURS.green, Infinity);
});

test("clothing factor raises effective WBGT (OSHA: vapor barrier +11 °C)", () => {
  const h = [{ tempC: 30, rh: 50 }];
  const base = scoreHours(h, { guideline: "osha", workload: "moderate", acclimatized: true, clothing: "work" })[0];
  const vapor = scoreHours(h, { guideline: "osha", workload: "moderate", acclimatized: true, clothing: "vapor" })[0];
  near(vapor.effWbgt - base.effWbgt, 11, 1e-9, "vapor barrier");
});

test("AIA scoring ignores clothing and uses raw WBGT vs the green-zone edge", () => {
  const h = [{ tempC: 30, rh: 50 }];
  const a = scoreHours(h, { guideline: "aia", workload: "moderate", clothing: "vapor" })[0];
  near(a.effWbgt, a.wbgt, 1e-9, "no clothing adj");
  near(a.limit, fToC(82), 1e-9, "green edge");
  assert.ok(["green", "yellow", "orange", "red", "black"].includes(a.level));
});

// ---------- safest window ----------
test("best window picks the coolest contiguous stretch (minimax)", () => {
  const scored = [5, 4, -3, -2, -1, 3, -4, 6].map((margin, i) => ({ margin, t: i * 3600e3 }));
  assert.deepEqual(bestWindow(scored, 3), { start: 2, end: 4, worstMargin: -1 });
  assert.deepEqual(bestWindow(scored, 1), { start: 6, end: 6, worstMargin: -4 });
});

test("best window respects disallowed hours; ties go earliest; too-long returns null", () => {
  const scored = [0, 0, 0, 0].map((margin, i) => ({ margin, t: i * 3600e3 }));
  assert.deepEqual(bestWindow(scored, 2), { start: 0, end: 1, worstMargin: 0 });
  assert.deepEqual(bestWindow(scored, 2, (_, i) => i !== 1), { start: 2, end: 3, worstMargin: 0 });
  assert.equal(bestWindow(scored, 5), null);
  assert.equal(bestWindow([], 1), null);
});

test("best window agrees with brute force on 500 random cases", () => {
  let seed = 7;
  const rand = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
  for (let trial = 0; trial < 500; trial++) {
    const n = 1 + Math.floor(rand() * 48);
    const d = 1 + Math.floor(rand() * 6);
    const scored = Array.from({ length: n }, (_, i) => ({ margin: Math.round((rand() * 20 - 10) * 10) / 10, t: i * 3600e3 }));
    const okMask = scored.map(() => rand() > 0.15);
    let brute = null;
    for (let s = 0; s + d <= n; s++) {
      let ok = true, worst = -Infinity;
      for (let k = s; k < s + d; k++) { if (!okMask[k]) { ok = false; break; } worst = Math.max(worst, scored[k].margin); }
      if (ok && (brute === null || worst < brute.worstMargin)) brute = { start: s, end: s + d - 1, worstMargin: worst };
    }
    assert.deepEqual(bestWindow(scored, d, (_, i) => okMask[i]), brute, `trial ${trial}`);
  }
});

test("a missing forecast hour breaks a window instead of bridging adjacent rows", () => {
  const start = Date.UTC(2026, 6, 1, 8);
  const rows = [0, 2, 3].map((hour, i) => ({ t: start + hour * 3600e3, margin: [-9, -8, 2][i] }));
  assert.equal(bestWindow(rows.slice(0, 2), 2), null);
  assert.deepEqual(bestWindow(rows, 2), { start: 1, end: 2, worstMargin: 2 });
  assert.equal(bestWindow(rows, 3), null);
});

test("duplicate, reversed and invalid timestamps break candidate runs", () => {
  const row = (t) => ({ t, margin: 0 });
  assert.deepEqual(bestWindow([row(0), row(0), row(3600e3)], 2), { start: 1, end: 2, worstMargin: 0 });
  assert.equal(bestWindow([row(3600e3), row(0)], 2), null);
  assert.equal(bestWindow([row(0), row(NaN), row(7200e3)], 2), null);
  assert.equal(bestWindow([{ margin: 0 }], 1), null);
});

test("consecutive timestamps remain contiguous across midnight", () => {
  const start = Date.UTC(2026, 6, 1, 23);
  assert.deepEqual(bestWindow([{ t: start, margin: -1 }, { t: start + 3600e3, margin: -2 }], 2), { start: 0, end: 1, worstMargin: -1 });
});

test("window gap handling agrees with brute force on 100 irregular timestamp series", () => {
  let seed = 19;
  const random = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
  for (let trial = 0; trial < 100; trial++) {
    let t = 0;
    const rows = Array.from({ length: 24 }, () => ({ t: t += random() < 0.3 ? 7200e3 : 3600e3, margin: Math.round(random() * 12) - 6 }));
    const allowed = rows.map(() => random() > 0.2);
    const duration = 1 + Math.floor(random() * 5);
    let expected = null;
    for (let start = 0; start + duration <= rows.length; start++) {
      const end = start + duration - 1;
      let valid = true, worst = -Infinity;
      for (let i = start; i <= end; i++) {
        if (!allowed[i] || (i > start && rows[i].t - rows[i - 1].t !== 3600e3)) { valid = false; break; }
        worst = Math.max(worst, rows[i].margin);
      }
      if (valid && (expected === null || worst < expected.worstMargin)) expected = { start, end, worstMargin: worst };
    }
    assert.deepEqual(bestWindow(rows, duration, (_, i) => allowed[i]), expected, `series ${trial}`);
  }
});

test("allowed hours: normal, overnight, and whole-day windows", () => {
  assert.equal(hourAllowed(6, 6, 21), true);
  assert.equal(hourAllowed(20, 6, 21), true);
  assert.equal(hourAllowed(21, 6, 21), false); // must FINISH by 9 pm, so the 9 pm hour is out
  assert.equal(hourAllowed(5, 6, 21), false);
  assert.equal(hourAllowed(23, 20, 6), true);  // overnight shift 8 pm - 6 am
  assert.equal(hourAllowed(3, 20, 6), true);
  assert.equal(hourAllowed(12, 20, 6), false);
  assert.equal(hourAllowed(12, 0, 24), true);
  assert.equal(hourAllowed(12, 7, 7), true);
  assert.equal(hourAllowed(23, 6, 24), true);
});

// ---------- hydration, acclimatization ----------
test("hydration plan follows NIOSH (1 cup every 15-20 min, ≤48 oz/h, electrolytes for longer sweating)", () => {
  const p = hydrationPlan(1);
  assert.equal(p.cupsLow, 3);
  assert.equal(p.cupsHigh, 4);
  assert.equal(p.maxOzPerHour, 48);
  assert.ok(p.ozHigh <= 48, "never exceeds 48 oz per hour");
  assert.equal(p.electrolytes, false);
  assert.equal(hydrationPlan(2).electrolytes, true);
});

test("acclimatization schedules follow NIOSH percentages", () => {
  assert.deepEqual(acclimatizationSchedule(100, true).map((d) => d.pct), [20, 40, 60, 80, 100]);
  assert.deepEqual(acclimatizationSchedule(120, false).map((d) => d.minutes), [60, 72, 96, 120]);
});

// ---------- time zones, sample data ----------
test("local hour is DST-aware (New York: EDT before Nov 1 2026, EST after; Phoenix has no DST)", () => {
  assert.equal(localHour(Date.UTC(2026, 9, 31, 16), "America/New_York"), 12); // EDT = UTC−4
  assert.equal(localHour(Date.UTC(2026, 10, 2, 17), "America/New_York"), 12); // EST = UTC−5
  assert.equal(localHour(Date.UTC(2026, 9, 31, 19), "America/Phoenix"), 12); // MST = UTC−7 all year
});

test("sample data: 48 contiguous hourly points, sun only in daytime, valid humidity", () => {
  const s = sampleHours(Date.UTC(2026, 6, 15, 17, 25));
  assert.equal(s.length, 48);
  assert.equal(s[0].t, Date.UTC(2026, 6, 15, 17));
  assert.ok(s.every((h, i) => i === 0 || h.t - s[i - 1].t === 3600e3));
  assert.ok(s.every((h) => h.rh > 0 && h.rh <= 100));
  const night = s.find((h) => localHour(h.t, SAMPLE_PLACE.tz) === 2);
  const noon = s.find((h) => localHour(h.t, SAMPLE_PLACE.tz) === 13);
  assert.equal(night.radiation, 0);
  assert.ok(noon.radiation > 600);
});

test("sample afternoon is hot enough to show a non-green AIA zone, and dawn is cooler", () => {
  const s = scoreHours(sampleHours(Date.UTC(2026, 6, 15, 5)), { guideline: "aia" }, SAMPLE_PLACE);
  const byHour = (hr) => s.find((h) => localHour(h.t, SAMPLE_PLACE.tz) === hr);
  assert.ok(byHour(15).wbgt > byHour(6).wbgt + 3, "afternoon much hotter than dawn");
  assert.notEqual(byHour(15).level, "green");
});

// ---------- i18n completeness ----------
test("Spanish strings keep the same {placeholders} and function types as English", () => {
  for (const k of Object.keys(STRINGS.en)) {
    const a = STRINGS.en[k], b = STRINGS.es[k];
    assert.equal(typeof b, typeof a, k);
    if (typeof a === "string") {
      const ph = (t) => (t.match(/\{\w+\}/g) || []).sort().join(",");
      assert.equal(ph(b), ph(a), "placeholders differ: " + k);
    }
  }
});

test("every English string has a Spanish translation (and vice versa)", () => {
  const en = Object.keys(STRINGS.en).sort(), es = Object.keys(STRINGS.es).sort();
  assert.deepEqual(es, en);
  assert.deepEqual(Object.keys(STRINGS.es.presets).sort(), Object.keys(STRINGS.en.presets).sort());
  assert.deepEqual(Object.keys(PRESETS).sort(), Object.keys(STRINGS.en.presets).sort());
  for (const k of en) if (typeof STRINGS.en[k] === "string") assert.ok(STRINGS.es[k].trim().length > 0, k);
});

test("index.html only references i18n keys that exist", () => {
  const html = fs.readFileSync(new URL("../index.html", import.meta.url), "utf8");
  const keys = [...html.matchAll(/data-i18n(?:-placeholder)?="([^"]+)"/g)].map((m) => m[1]);
  assert.ok(keys.length > 30);
  for (const k of keys) assert.ok(k in STRINGS.en && k in STRINGS.es, `missing key ${k}`);
});

test("the plan defines WBGT in plain words, in both languages, right under the source line", () => {
  const html = fs.readFileSync(new URL("../index.html", import.meta.url), "utf8");
  assert.ok(html.indexOf('id="forecastSource"') < html.indexOf('id="wbgtHelp"'));
  assert.match(html, /id="wbgtHelp"[^>]*data-i18n="wbgtHelp"/);
  assert.match(STRINGS.en.wbgtHelp, /wet-bulb globe temperature/);
  assert.match(STRINGS.es.wbgtHelp, /globo y bulbo húmedo/);
  assert.match(STRINGS.es.wbgtHelp, /AIA/);
});

// ---------- the words on screen agree with the numbers in the code ----------
test("'How the math works' (EN and ES) quotes the same AIA edges and OSHA/NIOSH limits as heat.js", () => {
  const html = fs.readFileSync(new URL("../index.html", import.meta.url), "utf8");
  for (const lang of ["en", "es"]) {
    const block = html.split(`data-show-lang="${lang}"`)[1].split("</div>")[0];
    for (const f of AIA_EDGES) assert.ok(block.includes(f.toFixed(1)), `${lang}: AIA edge ${f}`);
    for (const [k, v] of Object.entries(WORKLOADS)) assert.ok(block.includes(`${v.unacclimatized}/${v.acclimatized}`), `${lang}: ${k} limit`);
  }
});

test("guidance strings match the sources' numbers in both languages", () => {
  for (const lang of ["en", "es"]) {
    const S = STRINGS[lang];
    assert.ok(S.waterMax.includes(String(hydrationPlan(1).maxOzPerHour)), `${lang}: 48 oz/h (NIOSH)`);
    assert.ok(S.waterCool.includes("59") && S.waterCool.includes("15"), `${lang}: water < 15 °C / 59 °F (NIOSH)`);
    assert.ok(S.aiaPlanningNote.includes("80") && S.aiaPlanningNote.includes("30"), `${lang}: AIA monitoring rule`);
    assert.ok(S.signsStroke.includes("911") && S.signsRule.includes("911"), `${lang}: call 911 (OSHA)`);
    assert.ok(S.signsStroke.includes("103"), `${lang}: heat stroke > 103 °F (NWS)`);
    assert.ok(S.acclIntro.includes("7") && S.acclIntro.includes("14"), `${lang}: 7-14 days (NIOSH)`);
    assert.ok(/SYNTHETIC|SINTÉTICO/.test(S.errApi) && /SYNTHETIC|SINTÉTICO/.test(S.sampleBanner), `${lang}: fallback is labelled as not real`);
    assert.ok(S.windowTooLong(2).includes("2") && S.windowTooLong(1).includes("1"), `${lang}: AIA practice caps`);
  }
});

// ---------- validation study (Phoenix: NWS PSR snapshot + July 2023 archive + 1990 replay) ----------
const VDATA = (f) => JSON.parse(fs.readFileSync(new URL(`../data/validation/${f}`, import.meta.url)));
const NWS = VDATA("nws-psr.json"), OM = VDATA("openmeteo.json"), HEAT = VDATA("phx-heat-2023-07.json"), DAY = VDATA("replay-phx-1990-06-26.json");

test("ISO durations and NWS series expansion", () => {
  assert.equal(durationHours("PT1H"), 1);
  assert.equal(durationHours("PT6H"), 6);
  assert.equal(durationHours("P1D"), 24);
  assert.equal(durationHours("P1DT3H"), 27);
  assert.throws(() => durationHours("6 hours"));
  const m = expandSeries([
    { validTime: "2026-10-10T15:00:00+00:00/PT1H", value: 25 },
    { validTime: "2026-10-10T16:00:00+00:00/PT3H", value: 26 },
  ]);
  assert.equal(m.size, 4);
  assert.equal(m.get(Date.parse("2026-10-10T18:00:00Z")), 26);
  assert.equal(m.get(Date.parse("2026-10-10T19:00:00Z")), undefined);
});

test("NWS missing values (null, -120 °F = -84.4 °C) are rejected", () => {
  assert.ok(isValidC(30) && isValidC(-10));
  assert.ok(!isValidC(null) && !isValidC(-84.44) && !isValidC(NaN) && !isValidC(undefined));
});

test("error statistics: bias, MAE, RMSE, within-1/2 and correlation", () => {
  const s = errorStats([1, -1, 2, 0]);
  near(s.bias, 0.5, 1e-12, "bias"); near(s.mae, 1, 1e-12, "mae"); near(s.rmse, Math.sqrt(1.5), 1e-12, "rmse");
  near(s.within1, 0.75, 1e-12, "within1"); near(s.within2, 1, 1e-12, "within2"); assert.equal(s.maxAbs, 2);
  near(correlation([1, 2, 3], [2, 4, 6]), 1, 1e-12, "r");
  const h = histogram([-0.2, 0.1, 0.3, 5], 0.5, 1);
  assert.equal(h.over, 1); assert.equal(h.bins.reduce((a, b) => a + b.n, 0), 3);
});

test("heat index comparison: exact copies agree, <80 °F, missing and pre-issue hours are excluded", () => {
  const row = (iso, tF, rh, hiF) => [iso, fToC(tF), null, rh, hiF == null ? -84.44 : fToC(hiF), null, 10];
  const ds = { points: [{ id: "x", updateTime: "2026-07-01T12:00:00+00:00", rows: [
    row("2026-07-01T11:00Z", 95, 50, 200),            // before issue time: excluded
    row("2026-07-01T12:00Z", 95, 50, heatIndexF(95, 50)),
    row("2026-07-01T13:00Z", 100, 40, heatIndexF(100, 40)),
    row("2026-07-01T14:00Z", 75, 60, 75),             // below 80 °F: excluded
    row("2026-07-01T15:00Z", 92, 55, null),           // missing heat index: excluded
  ] }] };
  assert.deepEqual(NWS_COLS, ["t", "tC", "tdC", "rh", "hiC", "wbgtC", "windKmh"]);
  assert.equal(forecastRows(ds.points[0]).length, 4);
  const { stats } = compareHeatIndex(ds);
  assert.equal(stats.n, 2);
  near(stats.mae, 0, 1e-9, "exact copy");
});

test("archived July 2023 Sky Harbor reports: HeatWise heat index matches IEM's independent calculation", () => {
  const { stats } = compareHeatIndex(HEAT);
  assert.equal(stats.points, 1);
  assert.equal(stats.n, 738, `n = ${stats.n}`);
  assert.ok(Math.abs(stats.bias) < 0.05, `bias ${stats.bias}`);
  assert.ok(stats.mae < 0.1, `MAE ${stats.mae}`);
  assert.equal(stats.within2, 1);
  assert.ok(stats.roundedExact > 0.9, `rounded exact ${stats.roundedExact}`);
});

test("live NWS Phoenix (PSR) snapshot: WBGT agreement with the same weather inputs", () => {
  const w = compareWbgt(NWS, OM, { mode: "same" });
  assert.ok(w.stats.n >= 1000, `n = ${w.stats.n}`);
  assert.ok(w.night.mae < 2, `night MAE ${w.night.mae}`);      // no sun: both models reduce to near the wet bulb
  assert.ok(w.stats.flagAgree > 0.85, `zone agreement ${w.stats.flagAgree}`);
  assert.ok(w.stats.flagWithinOne > 0.98, `within one zone ${w.stats.flagWithinOne}`);
  assert.ok(w.day.bias > 0, "HeatWise's in-sun WBGT runs warmer (more cautious) than the NWS by day");
  const app = compareWbgt(NWS, OM, { mode: "fallback" });
  assert.equal(app.stats.n, w.stats.n, "both WBGT comparisons use the same hours");
});

test("1990 replay: KPHX Jun 26 hits 122 °F, heat index matches IEM, safest window is early morning", () => {
  const rp = replayDay(DAY);
  assert.equal(rp.rows.length, 24);
  assert.equal(Math.max(...DAY.rows.map((r) => r[1])), 122, "record 122 °F (NWS Phoenix record data)");
  for (let i = 0; i < 24; i++) near(rp.rows[i].hiF, DAY.iemHeatIndexF[i], 0.15, `HI vs IEM, row ${i}`);
  assert.ok(rp.rows.every((r) => r.model === "liljegren"));
  assert.ok(rp.flagHours.black >= 1, "reaches the AIA black zone");
  assert.ok(rp.rows.filter((r) => r.flag === "black").every((r) => r.hour >= 12 && r.hour <= 17), "black only in the afternoon");
  assert.ok(rp.best && rp.rows[rp.best.start].hour >= 6 && rp.rows[rp.best.end].hour < 10, "window in the morning");
  assert.ok(rp.bestRows.every((r) => r.flag === "green"));
});

test("documentation claims: every validation and replay number re-computed from the shipped code", () => {
  const R = computeAll(NWS, OM, HEAT, DAY), f = (x, d) => x.toFixed(d);
  // Heat index vs archived July 2023 Sky Harbor reports: "MAE 0.03 °F, bias +0.00 °F over 738 hours (100.0% within 1 °F; r = 1.000)"
  assert.equal(R.hi.stats.n, 738); assert.equal(f(R.hi.stats.mae, 2), "0.03"); assert.equal(f(R.hi.stats.bias, 2), "0.00");
  assert.equal(f(R.hi.stats.within1 * 100, 1), "100.0"); assert.equal(f(R.hi.stats.r, 3), "1.000");
  // "8 Phoenix-area points ... (1,360 point-hours)"; "Open-Meteo 1.9 °F warmer and 19.8 humidity points drier"
  assert.equal(R.window.points, 8); assert.equal(R.window.totalHours, 1360);
  assert.equal(f(R.inputs.dT, 1), "1.9"); assert.equal(f(R.inputs.dRH, 1), "-19.8");
  // "bias +0.54 °F end to end vs -0.40 °F on the backup path (MAE 2.16 vs 2.39 °F)"
  assert.equal(f(R.app.stats.bias, 2), "0.54"); assert.equal(f(R.fallback.stats.bias, 2), "-0.40");
  assert.equal(f(R.app.stats.mae, 2), "2.16"); assert.equal(f(R.fallback.stats.mae, 2), "2.39");
  // "AIA zone matched in 100.0% of 1,360 hours; this cool-season issue produced no zone disagreements"
  assert.equal(R.app.stats.n, 1360); assert.equal(f(R.app.stats.flagAgree * 100, 1), "100.0");
  assert.deepEqual(R.cautious, { higher: 0, total: 0 });
  // Replay: "heat index peaked at 120 °F, WBGT in the sun at 93.9 °F, black for 5 hours and red for 3 more, safest 2-hour window 6-8 AM (green)"
  const rp = R.replay;
  assert.equal(Math.round(rp.peakHi.hiF), 120); assert.equal(f(rp.peakWbgt.wbgtF, 1), "93.9");
  assert.equal(rp.flagHours.black, 5); assert.equal(rp.flagHours.red, 3);
  assert.equal(rp.rows[rp.best.start].hour, 6); assert.equal(rp.rows[rp.best.end].hour + 1, 8);
  assert.ok(rp.bestRows.every((r) => r.flag === "green"));
  // "matched the Iowa Environmental Mesonet's independent calculation for all 24 reports within 0.12 °F"
  assert.equal(rp.rows.length, 24); assert.equal(f(R.iemDiff, 2), "0.12");
  assert.equal(R.heatWindow.hours, 738);
});

test("validation section: numbers computed once, consistent, and the section sits after 'How the math works'", () => {
  const R = computeAll(NWS, OM, HEAT, DAY);
  assert.ok(R.cautious.higher <= R.cautious.total);
  assert.ok(R.inputs.n > 0 && Number.isFinite(R.inputs.dT));
  assert.ok(R.iemDiff < 0.15);
  assert.equal(R.perPoint.length, 8);
  const html = fs.readFileSync(new URL("../index.html", import.meta.url), "utf8");
  assert.ok(html.indexOf('id="validation"') > html.indexOf('id="mathTitle"'));
  assert.ok(html.includes('href="#validation"'));
  for (const f of ["nws-psr.json", "openmeteo.json", "phx-heat-2023-07.json", "replay-phx-1990-06-26.json"]) {
    assert.ok(fs.statSync(new URL(`../data/validation/${f}`, import.meta.url)).size < 90_000, `${f} must stay under the 90 KB push limit`);
  }
});

// ---------- forecast inputs: NWS grid for U.S. places, Open-Meteo for sunshine and as the fallback ----------
const atests = [];
const atest = (name, fn) => atests.push([name, fn]);
const GRID = JSON.parse(fs.readFileSync(new URL("./fixtures/nws-grid-Phoenix.json", import.meta.url)));
const POINTS_FX = JSON.parse(fs.readFileSync(new URL("./fixtures/nws-points-Phoenix.json", import.meta.url)));
const H = 3600e3, T21 = Date.parse("2026-12-28T23:00:00Z"); // the Phoenix fixture grid's issue hour

test("NWS area check: U.S. states and territories in, other countries out (the /points 404 decides near borders)", () => {
  for (const [lat, lon, name] of [[33.4484, -112.0740, "Phoenix"], [61.22, -149.9, "Anchorage"], [21.31, -157.86, "Honolulu"], [18.47, -66.11, "San Juan"], [13.44, 144.79, "Guam"], [47.61, -122.33, "Seattle"], [25.76, -80.19, "Miami"]])
    assert.ok(inNwsArea(lat, lon), name);
  for (const [lat, lon, name] of [[51.5, -0.12, "London"], [19.43, -99.13, "Mexico City"], [-33.87, 151.21, "Sydney"], [28.61, 77.21, "Delhi"], [20.68, -103.35, "Guadalajara"]])
    assert.ok(!inNwsArea(lat, lon), name);
});

test("NWS grid parser on a real api.weather.gov response (Phoenix): units, multi-hour values, pre-issue hours", () => {
  const m = nwsHourly(GRID.properties);
  assert.ok(!m.has(T21 - H), "hours before the issue hour (23Z) are skipped");
  near(m.get(T21).tempC, 22.7778, 1e-3, "23Z temperature");
  near(m.get(T21 + H).tempC, 21.6667, 1e-3, "00Z temperature (multi-hour values expand to hourly steps)");
  assert.equal(m.get(T21).rh, 11);
  near(m.get(T21 + 28 * H).windKmh, 1.852, 1e-9, "wind from a multi-hour value");
  assert.ok(m.size >= 48, `at least 48 hours, got ${m.size}`);
  for (const v of m.values()) assert.ok(v.tempC > -50 && v.tempC < 60 && v.rh >= 0 && v.rh <= 100);
});

test("NWS grid parser: °F and m/s units, -120 °F missing values, RH from dewpoint when RH is missing", () => {
  near(rhFromDewpoint(25, 25), 100, 1e-9, "T = Td");
  near(rhFromDewpoint(30, 20), 55, 1, "30/20 °C ≈ 55%");
  const v = (t, value, d = "PT1H") => ({ validTime: `${new Date(t).toISOString().replace(".000Z", "+00:00")}/${d}`, value });
  const props = {
    updateTime: new Date(T21 + 5 * 60e3).toISOString(),
    temperature: { uom: "wmoUnit:degF", values: [v(T21 - H, 99), v(T21, 95), v(T21 + H, -120), v(T21 + 2 * H, 90)] },
    dewpoint: { uom: "wmoUnit:degF", values: [v(T21, 75, "PT3H")] },
    relativeHumidity: { uom: "wmoUnit:percent", values: [v(T21, 52)] },
    windSpeed: { uom: "wmoUnit:m_s-1", values: [v(T21, 2, "PT3H")] },
  };
  const m = nwsHourly(props);
  assert.deepEqual([...m.keys()], [T21, T21 + 2 * H], "pre-issue hour and the -120 °F hour are dropped");
  near(m.get(T21).tempC, 35, 1e-9, "95 °F");
  near(m.get(T21).windKmh, 7.2, 1e-9, "2 m/s");
  near(m.get(T21 + 2 * H).rh, rhFromDewpoint(fToC(90), fToC(75)), 1e-9, "RH from dewpoint");
});

test("merge: NWS temperature/humidity/wind replace Open-Meteo's; sunshine, pressure, day/night stay; gaps keep Open-Meteo", () => {
  const om = [0, 1, 2].map((i) => ({ t: T21 + i * H, tempC: 20, rh: 40, radiation: 500 - i, wind10: 3, pressure: 1010, isDay: 1 }));
  const nws = new Map([[T21, { tempC: 25, rh: 70, windKmh: 18 }], [T21 + H, { tempC: 26, rh: 65, windKmh: NaN }]]);
  const out = mergeInputs(om, nws);
  assert.deepEqual(out[0], { t: T21, tempC: 25, rh: 70, radiation: 500, wind10: 5, pressure: 1010, isDay: 1, src: "nws" });
  assert.equal(out[1].wind10, 3, "no NWS wind -> Open-Meteo wind");
  assert.equal(out[1].src, "nws");
  assert.deepEqual(out[2], { ...om[2], src: "open-meteo" });
  assert.equal(om[0].tempC, 20, "input not mutated");
  const only = nwsOnlyHours(nws);
  assert.equal(only.length, 2);
  assert.ok(only.every((h) => h.radiation === undefined && h.src === "nws"), "NWS-only hours have no sunshine (heat.js uses the simple formula)");
  assert.equal(estimateWbgt(only[0], SAMPLE_PLACE).model, "bom");
});

// A fake fetch that answers api.weather.gov and Open-Meteo from the fixtures (or fails on demand).
function fakeFetch({ points = "ok", grid = "ok", om = "ok", updateTime } = {}) {
  const calls = [];
  const reply = (status, body) => Promise.resolve({ ok: status >= 200 && status < 300, status, json: () => Promise.resolve(body) });
  const omBody = () => {
    const time = [], t = [], rh = [], rad = [], w = [], p = [], d = [];
    for (let i = -2; i < 70; i++) { time.push((T21 + i * H) / 1000); t.push(22); rh.push(45); rad.push(i % 24 < 3 ? 600 : 0); w.push(2.5); p.push(1012); d.push(1); }
    return { timezone: "America/Phoenix", timezone_abbreviation: "MST", hourly: { time, temperature_2m: t, relative_humidity_2m: rh, shortwave_radiation: rad, wind_speed_10m: w, surface_pressure: p, is_day: d } };
  };
  const plan = { points: [].concat(points), grid: [].concat(grid) };
  const next = (k) => (plan[k].length > 1 ? plan[k].shift() : plan[k][0]);
  const f = (url, opts = {}) => {
    calls.push({ url, headers: opts.headers || {} });
    if (url.startsWith("https://api.open-meteo.com/")) return om === "ok" ? reply(200, omBody()) : reply(om, { error: true, reason: "Daily API request limit exceeded" });
    if (url.startsWith("https://api.weather.gov/points/")) {
      const r = next("points");
      if (r === "hang") return new Promise((_, rej) => opts.signal?.addEventListener("abort", () => rej(new Error("aborted"))));
      return r === "ok" ? reply(200, POINTS_FX) : reply(r, { title: "Data Unavailable For Requested Point", status: r });
    }
    if (url.startsWith("https://api.weather.gov/gridpoints/")) {
      const r = next("grid");
      const body = updateTime ? { properties: { ...GRID.properties, updateTime } } : GRID;
      return r === "ok" ? reply(200, body) : reply(r, { title: "Unexpected Problem", status: r });
    }
    return reply(404, {});
  };
  f.calls = calls;
  return f;
}
const NOW = T21 + 30 * 60e3; // 23:30Z, half an hour after the fixture grid was issued

atest("forecast, U.S. place: NWS temperature/humidity/wind + Open-Meteo sunshine, labelled 'nws'", async () => {
  const f = fakeFetch();
  const r = await getForecast(33.4484, -112.0740, { fetchImpl: f, now: NOW });
  assert.equal(r.source.inputs, "nws");
  assert.equal(r.source.office, "PSR");
  assert.ok(f.calls.some((c) => c.url === "https://api.weather.gov/points/33.4484,-112.0740"), "coordinates rounded to 4 decimals (no 301 redirect)");
  const nwsCall = f.calls.find((c) => c.url.includes("api.weather.gov"));
  assert.equal(nwsCall.headers.Accept, "application/geo+json");
  assert.equal(nwsCall.headers["User-Agent"], NWS_USER_AGENT, "Node sends an identifying User-Agent (NWS API rule)");
  const h = r.hours.find((x) => x.t === T21);
  near(h.tempC, 22.7778, 1e-3, "temperature from NWS");
  assert.equal(h.rh, 11, "RH from NWS");
  assert.equal(h.pressure, 1012, "pressure from Open-Meteo");
  assert.equal(h.radiation, 600, "sunshine from Open-Meteo");
  assert.equal(r.hours.find((x) => x.t === T21 - H).src, "open-meteo", "hour before the NWS issue time keeps Open-Meteo");
  assert.ok(r.source.nwsHours >= 48 && r.source.nwsHours <= r.source.totalHours);
  assert.equal(r.tz, "America/Phoenix");
});

atest("forecast fallback: NWS error (500 on /points) -> every input from Open-Meteo, labelled 'error'", async () => {
  const r = await getForecast(33.4484, -112.0740, { fetchImpl: fakeFetch({ points: 500 }), now: NOW });
  assert.equal(r.source.inputs, "open-meteo");
  assert.equal(r.source.reason, "error");
  assert.ok(r.hours.every((h) => h.tempC === 22 && h.rh === 45 && h.src === "open-meteo"));
});

atest("forecast fallback: NWS grid 503 once is retried; twice falls back", async () => {
  const once = fakeFetch({ grid: [503, "ok"] });
  const r1 = await getForecast(33.4484, -112.0740, { fetchImpl: once, now: NOW, retryDelayMs: 1 });
  assert.equal(r1.source.inputs, "nws");
  assert.equal(once.calls.filter((c) => c.url.includes("/gridpoints/")).length, 2);
  const r2 = await getForecast(33.4484, -112.0740, { fetchImpl: fakeFetch({ grid: [503, 503] }), now: NOW, retryDelayMs: 1 });
  assert.deepEqual([r2.source.inputs, r2.source.reason], ["open-meteo", "error"]);
});

atest("forecast fallback: outside the U.S. no NWS request is made; a /points 404 near the border also means 'outside'", async () => {
  const f = fakeFetch();
  const r = await getForecast(51.5, -0.12, { fetchImpl: f, now: NOW });
  assert.deepEqual([r.source.inputs, r.source.reason], ["open-meteo", "outside"]);
  assert.ok(!f.calls.some((c) => c.url.includes("weather.gov")), "London: api.weather.gov not called");
  const r2 = await getForecast(43.65, -79.38, { fetchImpl: fakeFetch({ points: 404 }), now: NOW });
  assert.deepEqual([r2.source.inputs, r2.source.reason], ["open-meteo", "outside"], "Toronto: inside the rough box, NWS says 404");
});

atest("forecast fallback: stale NWS grid and NWS timeout -> Open-Meteo", async () => {
  const stale = await getForecast(33.4484, -112.0740, { fetchImpl: fakeFetch(), now: T21 + NWS_MAX_AGE_MS + 2 * H });
  assert.deepEqual([stale.source.inputs, stale.source.reason], ["open-meteo", "stale"]);
  const t0 = Date.now();
  const slow = await getForecast(33.4484, -112.0740, { fetchImpl: fakeFetch({ points: "hang" }), now: NOW, timeoutMs: 50 });
  assert.deepEqual([slow.source.inputs, slow.source.reason], ["open-meteo", "error"]);
  assert.ok(Date.now() - t0 < 2000, "gives up on the NWS quickly");
});

atest("forecast: Open-Meteo down but NWS up -> NWS-only plan (simple WBGT); both down -> error for the sample fallback", async () => {
  const r = await getForecast(33.4484, -112.0740, { fetchImpl: fakeFetch({ om: 429 }), now: NOW });
  assert.equal(r.source.inputs, "nws-only");
  assert.equal(r.tz, "America/Phoenix", "time zone from the NWS /points answer");
  assert.equal(r.tzAbbr, "MST", r.tzAbbr);
  assert.ok(r.hours.length >= 48 && r.hours.every((h) => h.radiation === undefined));
  await assert.rejects(getForecast(33.4484, -112.0740, { fetchImpl: fakeFetch({ om: 500, points: 500 }), now: NOW }));
  await assert.rejects(getForecast(51.5, -0.12, { fetchImpl: fakeFetch({ om: 500 }), now: NOW }), "outside the U.S. with Open-Meteo down");
});

test("validation: the app's U.S. path (forecast.js) reproduces the NWS-weather result and beats the backup path", () => {
  const same = compareWbgt(NWS, OM, { mode: "same" });
  const app = compareWbgt(NWS, OM, { mode: "app" });
  const fb = compareWbgt(NWS, OM, { mode: "fallback" });
  assert.equal(app.stats.n, same.stats.n);
  assert.equal(fb.stats.n, same.stats.n, "all three use the same hours");
  near(app.stats.bias, same.stats.bias, 1e-9, "merged path = NWS weather straight from the snapshot");
  near(app.stats.mae, same.stats.mae, 1e-9, "MAE");
  assert.ok(app.pairs.every((p) => p.src === "nws"), "every compared hour used NWS inputs");
  assert.ok(Math.abs(app.stats.bias) < 1, `U.S. path bias ${app.stats.bias}`);
  assert.ok(app.stats.bias > 0, "U.S. path errs warm (cautious), not cold");
  assert.ok(fb.stats.bias < 0 && Math.abs(fb.stats.bias) > 0.2, `Open-Meteo-only bias ${fb.stats.bias} (the Phoenix backup reads low)`);
  assert.ok(app.stats.mae < fb.stats.mae, `app MAE ${app.stats.mae} vs backup MAE ${fb.stats.mae}`);
  const R = computeAll(NWS, OM, HEAT, DAY);
  near(R.app.stats.bias, app.stats.bias, 1e-12, "section shows the U.S. path");
  near(R.fallback.stats.bias, fb.stats.bias, 1e-12, "and the fallback");
});

test("source labels: in both languages, and the backup warning quotes the measured fallback bias", () => {
  for (const k of ["sourceNws", "sourceOm", "sourceOmOutside", "sourceOmError", "sourceNwsOnly", "sourceSample", "nwsLink"])
    for (const lang of ["en", "es"]) assert.ok(typeof STRINGS[lang][k] === "string" && STRINGS[lang][k].length > 5, `${lang}.${k}`);
  assert.match(STRINGS.en.sourceNws, /National Weather Service/);
  assert.match(STRINGS.es.sourceNws, /Servicio Meteorológico Nacional/);
  assert.match(STRINGS.en.sourceNwsPartial(40, 48), /40 of 48/);
  assert.match(STRINGS.es.sourceNwsPartial(40, 48), /40 de 48/);
  const fbBias = Math.abs(compareWbgt(NWS, OM, { mode: "fallback" }).stats.bias).toFixed(1);
  assert.ok(STRINGS.en.sourceOmError.includes(`about ${fbBias}°F low`), "EN warning matches the study");
  assert.ok(STRINGS.es.sourceOmError.includes(`unos ${fbBias}°F más bajo`), "ES warning matches the study");
  const html = fs.readFileSync(new URL("../index.html", import.meta.url), "utf8");
  assert.ok(html.includes('id="forecastSource"'));
  const app = fs.readFileSync(new URL("../js/app.js", import.meta.url), "utf8");
  assert.ok(app.includes('from "./forecast.js"') && !app.includes("api.open-meteo.com/v1/forecast"), "the app fetches the forecast only through forecast.js");
});

// ---------- one-click replay of Phoenix's record day + one-page coach plan ----------
const AIA_PROFILE = { guideline: "aia", workload: "veryHeavy", acclimatized: false, clothing: "work" };
const fmtFor = (lang, tz) => {
  const loc = lang === "es" ? "es-US" : "en-US";
  return {
    date: (ms) => new Intl.DateTimeFormat(loc, { timeZone: tz, dateStyle: "full" }).format(new Date(ms)),
    time: (ms) => new Intl.DateTimeFormat(loc, { timeZone: tz, hour: "numeric", minute: "2-digit" }).format(new Date(ms)),
  };
};

test("replay: the plan view's hours reproduce the validation replay exactly (same WBGT, flags, 24 h)", () => {
  const hours = replayHours(DAY);
  assert.equal(hours.length, 24);
  const scored = scoreHours(hours, AIA_PROFILE, REPLAY.place);
  const rp = replayDay(DAY);
  scored.forEach((h, i) => {
    near(cToF(h.wbgt), rp.rows[i].wbgtF, 1e-9, `WBGT row ${i}`);
    assert.equal(h.level, rp.rows[i].flag, `flag row ${i}`);
  });
  assert.equal(dayKey(hours[0].t, DAY.tz), REPLAY.day, "first hour is midnight Jun 26 in Phoenix");
  assert.equal(dayKey(hours[23].t, DAY.tz), REPLAY.day, "last hour is 11 PM Jun 26");
  assert.deepEqual(planDays(hours, DAY.tz).map((d) => [d.key, d.n]), [[REPLAY.day, 24]]);
  assert.equal(REPLAY.place.lat, DAY.lat); assert.equal(REPLAY.place.lon, DAY.lon); assert.equal(REPLAY.place.tz, DAY.tz);
});

test("coach plan on the record day: 6 AM-8 AM green window, black zone hours inside practice hours, same as the replay", () => {
  const scored = scoreHours(replayHours(DAY), AIA_PROFILE, REPLAY.place);
  const plan = coachPlan(scored, { tz: DAY.tz, day: REPLAY.day, duration: 2, earliest: 6, latest: 21 });
  const rp = replayDay(DAY);
  assert.equal(plan.rows.length, 15, "6 AM through 8 PM");
  assert.equal(localHour(plan.rows[0].t, DAY.tz), 6);
  assert.equal(plan.best.startT, rp.rows[rp.best.start].t, "same window as the validation replay");
  assert.equal(localHour(plan.best.startT, DAY.tz), 6);
  assert.equal(plan.best.endT - plan.best.startT, 2 * 3600e3);
  assert.equal(plan.worst.level, "green");
  assert.equal(plan.peak.level, "black");
  assert.equal(plan.flagHours.black, rp.flagHours.black, "every black zone hour falls inside practice hours");
  assert.deepEqual(plan.levels, [...plan.levels].sort((a, b) => ["green", "yellow", "orange", "red", "black"].indexOf(a) - ["green", "yellow", "orange", "red", "black"].indexOf(b)));
  assert.ok(plan.levels.includes("green") && plan.levels.includes("black"));
  assert.equal(plan.partial, false);
});

test("coach plan edge cases: no window, whole-day hours, a forecast that spans two days (DST-aware day keys)", () => {
  const scored = scoreHours(replayHours(DAY), AIA_PROFILE, REPLAY.place);
  assert.equal(coachPlan(scored, { tz: DAY.tz, day: REPLAY.day, duration: 5, earliest: 6, latest: 9 }).best, null, "5 h can't fit in 6-9 AM");
  const whole = coachPlan(scored, { tz: DAY.tz, day: REPLAY.day, duration: 2, earliest: 7, latest: 7 });
  assert.equal(whole.rows.length, 24, "same start and finish = whole day");
  const outside = coachPlan(scored, { tz: DAY.tz, day: "1990-06-27", duration: 2, earliest: 6, latest: 21 });
  assert.equal(outside.rows.length, 0); assert.equal(outside.best, null);
  // 48 sample hours starting on the day DST ends elsewhere: three local days, keyed in Phoenix time (no DST).
  const from = Date.UTC(2026, 10, 1, 20); // Nov 1 2026, 1 PM MST
  const days = planDays(sampleHours(from), SAMPLE_PLACE.tz);
  assert.deepEqual(days.map((d) => d.key), ["2026-11-01", "2026-11-02", "2026-11-03"]);
  assert.equal(days.reduce((a, d) => a + d.n, 0), 48);
  assert.equal(days[1].n, 24);
  const p = coachPlan(scoreHours(sampleHours(from), AIA_PROFILE, SAMPLE_PLACE), { tz: SAMPLE_PLACE.tz, day: "2026-11-02", duration: 2, earliest: 6, latest: 21 });
  assert.equal(p.rows.length, 15); assert.ok(p.best); assert.equal(p.partial, false);
  assert.equal(dayKey(Date.UTC(2026, 10, 2, 4, 30), "America/New_York"), "2026-11-01", "11:30 PM EST is still Nov 1");
});

test("coach plan text: English and Spanish, every hour, the window, 911 and the replay label", () => {
  const scored = scoreHours(replayHours(DAY), AIA_PROFILE, REPLAY.place);
  const plan = coachPlan(scored, { tz: DAY.tz, day: REPLAY.day, duration: 2, earliest: 6, latest: 21, guideline: "aia" });
  for (const lang of ["en", "es"]) {
    const S = STRINGS[lang], f = fmtFor(lang, DAY.tz);
    const txt = coachPlanText(plan, S, { ...f, place: DAY.name, activity: S.presets.football, guideline: S.gl_aia, aia: true, originNote: S.sheetReplayNote, duration: 2, water: hydrationPlan(2), url: "https://aariv.xyz/Heatwise/?replay=phx1990" });
    assert.ok(txt.startsWith(S.sheetTitle), lang);
    assert.ok(txt.includes(S.sheetReplayNote), `${lang}: labelled as a historical replay`);
    assert.ok(plan.decision.status === "fits" && plan.decision.recommended, `${lang}: decision fits with a recommended interval`);
    assert.ok(txt.includes(`${f.time(plan.decision.recommended.startT)} - ${f.time(plan.decision.recommended.endT)}`), `${lang}: window`);
    assert.ok(txt.includes("911"), `${lang}: 911`);
    assert.ok(txt.includes(S.aia_green), `${lang}: the window's AIA rule`);
    for (const h of plan.rows) assert.ok(txt.includes(f.time(h.t)), `${lang}: hour ${f.time(h.t)}`);
    assert.ok(txt.includes(S.level_black), `${lang}: black zone listed`);
    assert.ok(txt.includes("?replay=phx1990"));
  }
  const es = coachPlanText(plan, STRINGS.es, { ...fmtFor("es", DAY.tz), place: DAY.name, activity: "x", guideline: "y", aia: true, originNote: STRINGS.es.sheetReplayNote, duration: 2, water: hydrationPlan(2) });
  for (const w of ["Green", "Black", "Safest", "Water", "Before practice"]) assert.ok(!es.includes(w), `Spanish text has no English "${w}"`);
  assert.match(es, /a\.\s?m\./, "Spanish times use a. m.");
  // A too-long practice on a hot window gets the AIA cap decision (halt = black zone, no outdoor workouts).
  const late = coachPlan(scored, { tz: DAY.tz, day: REPLAY.day, duration: 2, earliest: 13, latest: 17, guideline: "aia" });
  const warn = coachPlanText(late, STRINGS.en, { ...fmtFor("en", DAY.tz), place: "", activity: "", guideline: "", aia: true, duration: 2, water: hydrationPlan(2) });
  assert.ok(late.decision.status === "halt", "cap decision when the window is black (AIA: no outdoor workouts)");
  assert.ok(warn.includes(STRINGS.en.decisionHalt), "localized halt action leads the text when the window is black");
});

test("page wiring: replay button sits above the form, coach plan card + print-only sheet CSS, zip removed", () => {
  const html = fs.readFileSync(new URL("../index.html", import.meta.url), "utf8");
  const css = fs.readFileSync(new URL("../styles.css", import.meta.url), "utf8");
  const app = fs.readFileSync(new URL("../js/app.js", import.meta.url), "utf8");
  assert.ok(html.indexOf('id="replayBtn"') > 0 && html.indexOf('id="replayBtn"') < html.indexOf('id="planForm"'), "replay button before the form");
  for (const id of ["replayBanner", "coachCard", "planDay", "sheetLang", "coachPrintBtn", "coachShareBtn", "coachSheet"]) assert.ok(html.includes(`id="${id}"`), id);
  assert.match(css, /body\.print-coach #results > \*:not\(#coachCard\)/);
  assert.match(css, /\.sheet \+ \.sheet \{ break-before: page; \}/, "each language prints on its own page");
  assert.ok(app.includes('from "./plan.js"') && app.includes("isReplay"));
  assert.ok(STRINGS.en.replayBtn.includes("Jun 26, 1990") && STRINGS.es.replayBtn.includes("26 jun 1990"));
  assert.match(STRINGS.en.replayBanner, /HISTORICAL REPLAY, not a forecast/);
  assert.match(STRINGS.es.replayBanner, /REPETICIÓN HISTÓRICA, no es un pronóstico/);
  for (const lang of ["en", "es"]) {
    assert.ok(STRINGS[lang].sheetCheck3.includes("911") && STRINGS[lang].sheetMeasure.includes("80") && STRINGS[lang].sheetMeasure.includes("30"), lang);
    assert.match(STRINGS[lang].chartAriaReplay("78°F", "94°F", "6 AM - 8 AM"), /1990/);
  }
  assert.ok(!fs.existsSync(new URL("../heatwise.zip", import.meta.url)), "stale heatwise.zip removed");
});

// ---------- place search (js/places.js): synthetic Open-Meteo-style geocoding answers (Phoenix, AZ area) ----------
const G = (name, admin1, cc, population, lat = 33.45, lon = -112.07) => ({ name, admin1, country_code: cc, population, latitude: lat, longitude: lon });
const GEO_FX = {
  Phoenix: [G("Phoenix", "Arizona", "US", 1608139), G("Phoenix", "New York", "US", 2200), G("Phoenix", "Oregon", "US", 4538)],
  Mesa: [G("Mesa", "Arizona", "US", 504258), G("Mesa", "Arizona", "US", 504258), G("Mesa", "Colorado", "US", 500)],
  Glendale: [G("Glendale", "Arizona", "US", 248325), G("Glendale", "California", "US", 196543), G("Glendale", "Wisconsin", "US", 2900)],
};

test("place search: parseQuery splits the state/country hint off the name", () => {
  assert.deepEqual(parseQuery("Mesa, AZ"), { main: "Mesa", hint: "az" });
  assert.deepEqual(parseQuery("  85004 "), { main: "85004", hint: "" });
  assert.deepEqual(parseQuery("Glendale, California, US"), { main: "Glendale", hint: "california us" });
  assert.equal(Object.keys(US_STATES).length, 52, "50 states + DC + Puerto Rico");
});

test("place search: Phoenix-area towns open straight away; truly ambiguous names still ask", () => {
  // A big clear winner opens straight away (one less tap on a phone).
  for (const q of ["Phoenix", "Mesa"]) {
    const pick = autoPick(rankPlaces(GEO_FX[q]));
    assert.ok(pick, q + " auto-picks");
    assert.equal(pick.name, `${q}, Arizona, US`);
  }
  // Glendale AZ vs CA are about the same size: show the list, Arizona first (bigger).
  const gl = rankPlaces(GEO_FX.Glendale);
  assert.equal(autoPick(gl), null);
  assert.equal(gl[0].name, "Glendale, Arizona, US");
  // A state hint decides it, whole-word only.
  assert.equal(autoPick(rankPlaces(GEO_FX.Glendale, "california")).name, "Glendale, California, US");
  assert.equal(autoPick(rankPlaces(GEO_FX.Glendale, "wi")).name, "Glendale, Wisconsin, US");
  assert.equal(rankPlaces(GEO_FX.Phoenix, "arizona")[0].score, 1);
  assert.equal(rankPlaces(GEO_FX.Phoenix, "maze").every((r) => r.score === 0), true, "'az' inside another word is not a hint");
  // Edge cases: nothing, one result, tiny places with no population never auto-pick on size alone.
  assert.equal(autoPick(rankPlaces([])), null);
  assert.equal(autoPick(rankPlaces([G("Mesa", "Arizona", "US", 504258)])).name, "Mesa, Arizona, US");
  assert.equal(autoPick(rankPlaces([G("A", "Arizona", "US", 500), G("A", "Ohio", "US")])), null);
  assert.ok(rankPlaces(GEO_FX.Phoenix.concat(GEO_FX.Mesa)).length <= 5);
});

test("shared-link table: ?lang/?preset/?wl/?cl accept only the app's own keys (never Object.prototype names like constructor/toString)", () => {
  const app = fs.readFileSync(new URL("../js/app.js", import.meta.url), "utf8");
  const src = app.match(/function own\(obj, k\) \{[^\n]+\}/);
  assert.ok(src, "app.js defines own()");
  const own = new Function(`${src[0]}; return own;`)();
  const TABLE = [ // [map, value from the URL, accepted?]
    [STRINGS, "es", true], [STRINGS, "en", true], [STRINGS, "fr", false], [STRINGS, "constructor", false], [STRINGS, "toString", false],
    [STRINGS, "__proto__", false], [STRINGS, null, false], [STRINGS, "", false],
    [PRESETS, "football", true], [PRESETS, "roofing", true], [PRESETS, "constructor", false], [PRESETS, "hasOwnProperty", false], [PRESETS, "valueOf", false],
    [WORKLOADS, "moderate", true], [WORKLOADS, "toString", false], [WORKLOADS, "__proto__", false], [WORKLOADS, "isPrototypeOf", false],
    [CLOTHING, "work", true], [CLOTHING, "hasOwnProperty", false], [CLOTHING, "propertyIsEnumerable", false],
  ];
  for (const [map, v, want] of TABLE) assert.equal(own(map, v), want, `${JSON.stringify(v)} -> ${want}`);
  // every key lookup on these maps in app.js goes through own(), never the prototype-walking `in`
  assert.doesNotMatch(app, /\bin (STRINGS|PRESETS|WORKLOADS|CLOTHING)\b/);
});

test("every outside link on the page and in the guidance strings is https (no insecure http:// source links)", () => {
  const html = fs.readFileSync(new URL("../index.html", import.meta.url), "utf8");
  const hrefs = [...html.matchAll(/href="([^"]+)"/g)].map((m) => m[1]).filter((u) => /^[a-z]+:/i.test(u) && !u.startsWith("data:"));
  assert.ok(hrefs.length >= 5, "source links found");
  for (const u of hrefs) assert.match(u, /^(https:|mailto:|tel:)/, u);
  const strings = JSON.stringify(STRINGS);
  assert.doesNotMatch(strings, /http:\/\/(?!www\.w3\.org)/);
});

test("link preview: Open Graph + large Twitter card point at the committed 1200x630 preview PNG", () => {
  const html = fs.readFileSync(new URL("../index.html", import.meta.url), "utf8");
  const meta = (k) => (html.match(new RegExp(`<meta (?:property|name)="${k}" content="([^"]+)"`)) || [])[1];
  const image = "https://aariv.xyz/Heatwise/docs/og-preview.png";
  assert.equal(meta("og:url"), "https://aariv.xyz/Heatwise/");
  assert.equal(meta("og:image"), image);
  assert.equal(meta("twitter:image"), image);
  assert.equal(meta("twitter:card"), "summary_large_image");
  assert.equal(meta("og:image:type"), "image/png");
  assert.deepEqual([meta("og:image:width"), meta("og:image:height")], ["1200", "630"]);
  for (const k of ["og:title", "og:description", "og:image:alt", "twitter:image:alt"]) assert.ok((meta(k) || "").length > 20, k);
  const png = fs.readFileSync(new URL("../docs/og-preview.png", import.meta.url));
  assert.equal(png.subarray(1, 4).toString(), "PNG");
  assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [1200, 630]);
  assert.ok(png.length > 1000 && png.length < 300e3, "present, not a stub, and small enough for chat previews");
});

test("README hero shows the finished record-day plan, and every number in its caption is re-computed from the replay", () => {
  const readme = fs.readFileSync(new URL("../README.md", import.meta.url), "utf8");
  const top = readme.slice(0, readme.indexOf("\n## "));
  const m = top.match(/!\[([^\]]+)\]\(docs\/hero\.png\)/);
  assert.ok(m, "README opens with docs/hero.png before its first section");
  const alt = m[1];
  assert.match(top, /historical replay, not a forecast/i, "README caption labels the replay");
  const rp = replayDay(DAY);
  const peak = rp.rows.reduce((a, r) => (r.wbgtF > a.wbgtF ? r : a));
  const hr12 = (h) => `${h % 12 || 12} ${h < 12 ? "AM" : "PM"}`;
  for (const cap of [alt, m[1]]) {
    assert.match(cap, /historical replay/, "labelled as a replay, not a forecast");
    assert.ok(cap.includes("Jun 26, 1990"), cap);
    assert.ok(cap.includes(`hottest hour ${hr12(peak.hour)} at the ${peak.flag} zone`), cap);
    assert.ok(cap.includes(`WBGT ${peak.wbgtF.toFixed(1)} °F`), cap);
    assert.ok(cap.includes(`safest window ${hr12(rp.rows[rp.best.start].hour)} to ${hr12(rp.rows[rp.best.end].hour + 1)}, green`), cap);
  }
  assert.ok(rp.bestRows.every((r) => r.flag === "green"));
  assert.equal(peak.hour, 16); assert.equal(peak.flag, "black");
});

test("place search: state-hint table on real Open-Meteo answers (a longer state name never also matches the shorter one inside it)", () => {
  const FX = JSON.parse(fs.readFileSync(new URL("./fixtures/geocode-state-hints-2026-12-29.json", import.meta.url), "utf8"));
  const run = (q) => { const { main, hint } = parseQuery(q); const r = autoPick(rankPlaces(FX[main], hint)); return r ? r.name : null; };
  // query -> place it must open straight away (null = must show the picker)
  const TABLE = [
    ["Bluefield, West Virginia", "Bluefield, West Virginia, US"],   // 'virginia' inside 'west virginia' must not also match Bluefield, VA
    ["Bluefield, WV", "Bluefield, West Virginia, US"],
    ["Bluefield, Virginia", "Bluefield, Virginia, US"],
    ["Bluefield, VA", "Bluefield, Virginia, US"],
    ["Charleston, West Virginia", "Charleston, West Virginia, US"],
    ["Charleston, South Carolina", "Charleston, South Carolina, US"],
    ["Charleston, IL", "Charleston, Illinois, US"],
    ["Charleston, SC", "Charleston, South Carolina, US"],
    ["Salem, Oregon", "Salem, Oregon, US"],
    ["Salem, OR", "Salem, Oregon, US"],
    ["Salem, Massachusetts", "Salem, Massachusetts, US"],
    ["Salem, MA", "Salem, Massachusetts, US"],
    ["Salem, Virginia", "Salem, Virginia, US"],
    ["Salem, Tamil Nadu", "Salem, Tamil Nadu, IN"],
    ["Salem, India", "Salem, Tamil Nadu, IN"],
    ["Auburn, Alabama", "Auburn, Alabama, US"],
    ["Auburn, AL", "Auburn, Alabama, US"],
    ["Auburn, Washington", "Auburn, Washington, US"],
    ["Auburn, WA", "Auburn, Washington, US"],
    ["Auburn, California", "Auburn, California, US"],
    ["Auburn, CA", "Auburn, California, US"],
    ["Bluefield", null],
    ["Charleston", null],            // SC is under 10x WV: ask
    ["Salem", null],                 // Tamil Nadu is bigger than Oregon, but not 10x: ask
    ["Auburn", null],
  ];
  for (const [q, want] of TABLE) assert.equal(run(q), want, q);
  // The country 'Mexico' is only named when the hint says Mexico on its own, not inside 'New Mexico'.
  const nm = rankPlaces([{ name: "X", admin1: "Jalisco", country: "Mexico", country_code: "MX", latitude: 20, longitude: -103 }], "new mexico");
  assert.equal(nm[0].score, 0);
  assert.equal(rankPlaces([{ name: "X", admin1: "Jalisco", country: "Mexico", country_code: "MX", latitude: 20, longitude: -103 }], "mexico")[0].score, 1);
});

test("zone label: one abbreviation normally, both when the 48 h cross a clock change (DST-aware, from the IANA zone)", () => {
  const ms = (iso) => Date.parse(iso);
  assert.equal(zoneLabel("America/New_York", ms("2026-07-01T12:00Z"), ms("2026-07-03T11:00Z")), "EDT");
  assert.equal(zoneLabel("America/New_York", ms("2026-01-10T12:00Z"), ms("2026-01-12T11:00Z")), "EST");
  // Sun Nov 1, 2026 2:00 AM EDT -> 1:00 AM EST: a 48 h plan from Oct 31 shows both
  assert.equal(zoneLabel("America/New_York", ms("2026-10-31T15:00Z"), ms("2026-11-02T14:00Z")), "EDT \u2192 EST");
  assert.equal(zoneLabel("America/New_York", ms("2026-03-07T15:00Z"), ms("2026-03-09T14:00Z")), "EST \u2192 EDT");
  assert.equal(zoneLabel("America/Phoenix", ms("2026-10-31T15:00Z"), ms("2026-11-02T14:00Z")), "MST", "no DST in Arizona");
  assert.equal(zoneLabel("Not/AZone", 0, 1, "GMT+2"), "GMT+2", "bad zone falls back to the API's abbreviation");
  assert.equal(zoneLabel(undefined, 0, 1, ""), "");
  const app = fs.readFileSync(new URL("../js/app.js", import.meta.url), "utf8");
  assert.ok(app.includes("zoneLabel(state.data.tz, visible[0].t, visible[visible.length - 1].t, state.data.tzAbbr)"), "plan header uses the hours actually on screen");
});

test("place search: same-looking choices are told apart (county, else coordinates); labels are unique", () => {
  const sp = [
    { ...G("Springfield", "Missouri", "US", 169000, 37.2, -93.29), admin2: "Greene" },
    { ...G("Springfield", "Illinois", "US", 116000, 39.8, -89.64), admin2: "Sangamon" },
    { ...G("Springfield", "Missouri", "US", 900, 37.35, -92.9), admin2: "Webster" },
  ];
  assert.deepEqual(rankPlaces(sp).map((r) => r.name), ["Springfield, Greene, Missouri, US", "Springfield, Illinois, US", "Springfield, Webster, Missouri, US"]);
  const mesa = rankPlaces(GEO_FX.Mesa).map((r) => r.name);
  assert.deepEqual(mesa, ["Mesa, Arizona, US", "Mesa, Colorado, US"], "same name at the same spot is listed once: " + mesa.join(" | "));
  const mq = rankPlaces([G("Mesa", "Colorado", "US", 0, 39.0, -108.5), G("Mesa", "Colorado", "US", 0, 38.9, -108.7)]).map((r) => r.name);
  assert.deepEqual(mq, ["Mesa, Colorado, US (39.00°, -108.50°)", "Mesa, Colorado, US (38.90°, -108.70°)"], "no county: coordinates tell them apart");
  assert.equal(autoPick(rankPlaces(GEO_FX.Mesa)).name, "Mesa, Arizona, US", "unique names are unchanged");
  const css = fs.readFileSync(new URL("../styles.css", import.meta.url), "utf8");
  assert.ok(/\.results li button \{[^}]*overflow-wrap: anywhere/.test(css), "picker buttons wrap long names instead of widening the card");
});

atest("place search: a stalled connection times out instead of leaving 'Searching…' up forever", async () => {
  const hang = (url, { signal } = {}) => new Promise((_, reject) => signal?.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" }))));
  const t0 = Date.now();
  await assert.rejects(searchPlaces("Mesa", "en", { fetchImpl: hang, timeoutMs: 40 }));
  assert.ok(Date.now() - t0 < 1000, "gave up quickly");
  let seen = "";
  const ok = async (url) => { seen = url; return { ok: true, status: 200, json: async () => ({ results: GEO_FX.Mesa }) }; };
  const r = await searchPlaces("Mesa, AZ", "es", { fetchImpl: ok });
  assert.match(seen, /name=Mesa&count=8&language=es/);
  assert.equal(r.pick.name, "Mesa, Arizona, US");
  const bad = async () => ({ ok: false, status: 429, json: async () => ({ error: true, reason: "limit" }) });
  await assert.rejects(searchPlaces("Mesa", "en", { fetchImpl: bad }), /limit/);
  const empty = async () => ({ ok: true, status: 200, json: async () => ({ generationtime_ms: 0.1 }) });
  assert.deepEqual(await searchPlaces("zzzz", "en", { fetchImpl: empty }), { ranked: [], pick: null });
});

test("page wiring: on a phone the plan's answer (this hour + safest window) comes before the source and WBGT notes", () => {
  const html = fs.readFileSync(new URL("../index.html", import.meta.url), "utf8");
  const app = fs.readFileSync(new URL("../js/app.js", import.meta.url), "utf8");
  const at = (id) => html.indexOf(`id="${id}"`);
  assert.ok(at("replayBanner") < at("nowCard") && at("sampleBanner") < at("nowCard"), "replay/sample labels stay above the answer");
  assert.ok(at("bestCard") < at("forecastSource") && at("bestCard") < at("wbgtHelp"), "answer first");
  assert.ok(app.includes('from "./places.js"') && !app.includes("async function geocode"), "search goes through places.js");
});

test("all-clear: only when every allowed hour is green/lower risk (EN/ES strings exist)", () => {
  const mk = (levels) => levels.map((level, i) => ({ t: i * 3600e3, level }));
  assert.equal(allClear(mk(["green", "green", "low"])), true);
  assert.equal(allClear(mk(["green", "yellow", "green"])), false);
  assert.equal(allClear(mk(["green", "red", "green"]), (h, i) => i !== 1), true, "disallowed red hour is ignored");
  assert.equal(allClear(mk(["green"]), () => false), false, "no allowed hours is not all clear");
  assert.equal(allClear(mk(["caution"])), false);
  for (const lang of ["en", "es"]) for (const k of ["allClearAia", "allClearOsha"]) assert.ok(STRINGS[lang][k] && STRINGS[lang][k].length > 20, `${lang}.${k}`);
  assert.ok(fs.readFileSync(new URL("../js/app.js", import.meta.url), "utf8").includes("allClear(scored, allowed)"), "wired into the safest-window card");
});

{
  const mem = () => { const m = new Map(); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, v) }; };
  const om = { latitude: 33.45, longitude: -112.07, utc_offset_seconds: -25200, timezone: "America/Phoenix", timezone_abbreviation: "MST",
    hourly: { time: ["2026-10-11T12:00"], temperature_2m: [30], relative_humidity_2m: [50], wind_speed_10m: [10], shortwave_radiation: [500], direct_radiation: [400], diffuse_radiation: [100], surface_pressure: [1010], cloud_cover: [10] } };
  let calls = 0, mode = "ok";
  const f = async () => { calls++; if (mode === "429") return { ok: false, status: 429, json: async () => ({ reason: "rate" }) }; return { ok: true, status: 200, json: async () => om }; };
  atest("forecast cache: repeat lookup within 30 min makes no new requests", async () => {
    const st = mem(); const t0 = 1e12;
    const a = await getForecastCached(33.45, -112.07, { storage: st, now: t0, fetchImpl: f, useNws: false });
    assert.equal(a.cachedAt, null); const n = calls;
    const b = await getForecastCached(33.45, -112.07, { storage: st, now: t0 + 10 * 60e3, fetchImpl: f, useNws: false });
    assert.equal(calls, n); assert.equal(b.cachedAt, t0);
  });
  atest("forecast cache: 429 after expiry falls back to the saved answer up to 3 h, then throws", async () => {
    const st = mem(); const t0 = 1e12; mode = "ok";
    await getForecastCached(33.45, -112.07, { storage: st, now: t0, fetchImpl: f, useNws: false });
    mode = "429";
    const b = await getForecastCached(33.45, -112.07, { storage: st, now: t0 + CACHE_TTL_MS + 60e3, fetchImpl: f, useNws: false });
    assert.equal(b.cachedAt, t0);
    await assert.rejects(getForecastCached(33.45, -112.07, { storage: st, now: t0 + 4 * 3600e3, fetchImpl: f, useNws: false }));
    mode = "ok";
  });
  atest("forecast cache: no storage still works; EN/ES label has {n}", async () => {
    const r = await getForecastCached(33.45, -112.07, { fetchImpl: f, useNws: false, now: 2e12 });
    assert.equal(r.cachedAt, null);
    assert.ok(STRINGS.en.cachedAgo.includes("{n}") && STRINGS.es.cachedAgo.includes("{n}"));
  });
  atest("forecast cache: force (Refresh now) bypasses the 30-min reuse and saves the new answer", async () => {
    const st = mem(); const t0 = 1e12; mode = "ok";
    await getForecastCached(33.45, -112.07, { storage: st, now: t0, fetchImpl: f, useNws: false });
    const n = calls;
    const b = await getForecastCached(33.45, -112.07, { storage: st, now: t0 + 5 * 60e3, force: true, fetchImpl: f, useNws: false });
    assert.ok(calls > n, "force makes a live request"); assert.equal(b.cachedAt, null); assert.equal(b.cacheFallback, false);
    const c = await getForecastCached(33.45, -112.07, { storage: st, now: t0 + 6 * 60e3, fetchImpl: f, useNws: false });
    assert.equal(c.cachedAt, t0 + 5 * 60e3, "the refreshed answer is what later lookups reuse");
  });
  atest("forecast cache: forced refresh hit by 429 keeps the saved answer, flagged cacheFallback", async () => {
    const st = mem(); const t0 = 1e12; mode = "ok";
    await getForecastCached(33.45, -112.07, { storage: st, now: t0, fetchImpl: f, useNws: false });
    mode = "429";
    const b = await getForecastCached(33.45, -112.07, { storage: st, now: t0 + 12 * 60e3, force: true, fetchImpl: f, useNws: false });
    assert.equal(b.cachedAt, t0); assert.equal(b.cacheFallback, true);
    const c = await getForecastCached(33.45, -112.07, { storage: st, now: t0 + 13 * 60e3, fetchImpl: f, useNws: false });
    assert.equal(c.cacheFallback, false, "a plain repeat lookup within 30 min is a normal reuse");
    mode = "ok";
  });
  atest("offline (fetch throws, NWS + Open-Meteo): saved answer stands in, flagged cacheFallback; with nothing saved it rejects, never hangs", async () => {
    const st = mem(); const t0 = 1e12;
    await getForecastCached(33.45, -112.07, { storage: st, now: t0, fetchImpl: f, useNws: false });
    let offCalls = 0;
    const offline = async () => { offCalls++; throw new TypeError("Failed to fetch"); };
    const a = await getForecastCached(33.45, -112.07, { storage: st, now: t0 + 40 * 60e3, fetchImpl: offline });
    assert.ok(offCalls >= 1, "tried the network"); assert.equal(a.cachedAt, t0); assert.equal(a.cacheFallback, true);
    const b = await getForecastCached(33.45, -112.07, { storage: st, now: t0 + 5 * 60e3, force: true, fetchImpl: offline });
    assert.equal(b.cacheFallback, true, "Refresh now while offline keeps the saved answer");
    const t1 = Date.now();
    await assert.rejects(getForecastCached(33.45, -112.07, { storage: mem(), now: t0, fetchImpl: offline }));
    assert.ok(Date.now() - t1 < 5000, "fails fast offline");
  });
  test("offline message: EN/ES errOffline says offline + SYNTHETIC sample + reconnect; app picks it when navigator.onLine is false; errors re-worded on language switch", () => {
    assert.match(STRINGS.en.errOffline, /offline/i); assert.match(STRINGS.en.errOffline, /SYNTHETIC/); assert.match(STRINGS.en.errOffline, /Try again/);
    assert.match(STRINGS.es.errOffline, /conexión/); assert.match(STRINGS.es.errOffline, /SINTÉTICO/); assert.match(STRINGS.es.errOffline, /Intentar de nuevo/);
    assert.doesNotMatch(STRINGS.es.errOffline, /offline|Try again|sample/i, "no English left in the Spanish line");
    const app = fs.readFileSync(new URL("../js/app.js", import.meta.url), "utf8");
    assert.ok(app.includes('t(navigator.onLine === false ? "errOffline" : "errApi")'));
    const m = app.match(/const REWORD_KEYS = \[([^\]]+)\]/);
    assert.ok(m, "REWORD_KEYS list"); for (const k of ["refreshed", "errApi", "errOffline", "errNet", "needPlace"]) assert.ok(m[1].includes(`"${k}"`), k);
    for (const k of ["refreshed", "errApi", "errOffline", "errNet", "needPlace"]) assert.ok(STRINGS.en[k] && STRINGS.es[k] && STRINGS.en[k] !== STRINGS.es[k], k + " EN/ES");
  });
  test("language switch mid-flow: every one-line status the app can show (setStatus(t(...))) is re-worded, and acclimatization minutes are kept in 10-720", () => {
    const app = fs.readFileSync(new URL("../js/app.js", import.meta.url), "utf8");
    const listed = app.match(/const REWORD_KEYS = \[([^\]]+)\]/)[1];
    const keys = new Set();
    for (const m of app.matchAll(/setStatus\(t\(([^)]*)\)/g)) for (const k of m[1].matchAll(/"([A-Za-z]+)"/g)) keys.add(k[1]);
    assert.ok(keys.size >= 14, "found the status keys: " + [...keys]);
    keys.delete("pickPlace"); // has a count in it; re-worded by its own line in the switch handler
    assert.ok(app.includes('setStatus(t("pickPlace").replace("{n}", n))'), "picker line re-worded with its count");
    for (const k of keys) {
      assert.ok(listed.includes(`"${k}"`), `status "${k}" is re-worded on EN/ES switch`);
      assert.ok(STRINGS.en[k] && STRINGS.es[k], k + " has EN and ES");
    }
    assert.ok(app.includes('$("acclUsual").addEventListener("change"'), "acclimatization box shows the minutes actually used");
    assert.match(app, /Math\.min\(720, Math\.max\(10, n\)\)/);
  });
  atest("service worker: caches every file the page loads + the replay data, network first, own caches only, http(s) only", async () => {
    const vm = await import("node:vm");
    const src = fs.readFileSync(new URL("../sw.js", import.meta.url), "utf8");
    const html = fs.readFileSync(new URL("../index.html", import.meta.url), "utf8");
    const mk = (online, names = [], responder = null) => {
      const stores = {}; names.forEach((n) => { stores[n] = new Map(); }); const h = {};
      const key = (k) => (typeof k === "string" ? k : k.url);
      const sb = { URL, self: { addEventListener: (t, f) => { h[t] = f; }, location: { origin: "https://aariv.xyz" }, skipWaiting: async () => {}, clients: { claim: async () => {} } },
        caches: { open: async (n) => { stores[n] = stores[n] || new Map(); const m = stores[n]; return { addAll: async (l) => l.forEach((u) => m.set(u, "cached:" + u)), put: async (k, v) => m.set(key(k), v) }; },
          keys: async () => Object.keys(stores), delete: async (n) => delete stores[n],
          match: async (k) => { for (const m of Object.values(stores)) if (m.has(key(k))) return m.get(key(k)); } },
        fetch: async (r) => { if (!online) throw new TypeError("Failed to fetch"); if (responder) return responder(r); return { ok: true, status: 200, body: "net", clone() { return { body: "net" }; } }; } };
      vm.runInNewContext(src, sb); return { h, stores, ...vm.runInNewContext("({VERSION, CACHE, SHELL})", sb) };
    };
    const fire = (h, t, x) => { let r = null, w = null; h[t]({ ...x, respondWith: (p) => { r = p; }, waitUntil: (p) => { w = p; } }); return { r, w }; };
    const s = mk(true);
    const refs = [...html.matchAll(/<link rel="(?:stylesheet|modulepreload)" href="([^"]+)"/g)].map((m) => m[1]).concat([...html.matchAll(/<script type="module" src="([^"]+)"/g)].map((m) => m[1]));
    assert.ok(refs.length >= 9); refs.forEach((r) => assert.ok(s.SHELL.includes(r), "SHELL misses " + r));
    for (const f of fs.readdirSync(new URL("../js/", import.meta.url))) assert.ok(s.SHELL.includes("js/" + f), "SHELL misses js/" + f);
    assert.ok(s.SHELL.includes("data/validation/replay-phx-1990-06-26.json"), "replay works offline");
    s.SHELL.filter((f) => f !== "./").forEach((f) => assert.ok(fs.existsSync(new URL("../" + f, import.meta.url)), f + " exists"));
    assert.equal(s.CACHE, "heatwise-" + s.VERSION);
    const old = mk(true, ["heatwise-hw-0", "screentalk-st-1", "breatheeasy-be-1"]);
    await fire(old.h, "install").w; await fire(old.h, "activate").w;
    assert.deepEqual(Object.keys(old.stores).sort(), ["breatheeasy-be-1", old.CACHE, "screentalk-st-1"].sort());
    assert.equal((await fire(s.h, "fetch", { request: { method: "GET", url: "https://aariv.xyz/Heatwise/js/app.js", mode: "no-cors" } }).r).body, "net");
    const off = mk(false); await fire(off.h, "install").w;
    assert.equal(await fire(off.h, "fetch", { request: { method: "GET", url: "https://aariv.xyz/Heatwise/?lat=33.44&lon=-112.07", mode: "navigate" } }).r, "cached:index.html");
    const nav = mk(true);
    await fire(nav.h, "install").w;
    assert.equal(nav.stores[nav.CACHE].get("index.html"), "cached:index.html");
    await fire(nav.h, "fetch", { request: { method: "GET", url: "https://aariv.xyz/Heatwise/other-page", mode: "navigate" } }).r;
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(nav.stores[nav.CACHE].get("index.html"), "cached:index.html", "a non-index navigation must not overwrite the shell");
    const partial = mk(true, [], async () => ({ ok: true, status: 206, body: "partial", clone() { return { body: "partial" }; } }));
    await fire(partial.h, "install").w;
    await fire(partial.h, "fetch", { request: { method: "GET", url: "https://aariv.xyz/Heatwise/js/app.js", mode: "no-cors" } }).r;
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(partial.stores[partial.CACHE].has("https://aariv.xyz/Heatwise/js/app.js"), false, "a partial response is never cached");
    assert.equal(fire(s.h, "fetch", { request: { method: "GET", url: "https://api.open-meteo.com/v1/forecast", mode: "cors" } }).r, null, "weather APIs not intercepted");
    const app = fs.readFileSync(new URL("../js/app.js", import.meta.url), "utf8");
    assert.ok(app.includes('"serviceWorker" in navigator && /^https?:$/.test(location.protocol)') && app.includes('navigator.serviceWorker.register("sw.js")'));
  });
  test("Refresh now: EN/ES strings, a real <button> beside the status, wired to force", () => {
    for (const L of ["en", "es"]) {
      assert.ok(STRINGS[L].refreshNow && STRINGS[L].refreshing, L + " refresh strings");
      assert.ok(STRINGS[L].cachedFallback.includes("{n}"), L + " fallback label has {n}");
    }
    assert.notEqual(STRINGS.en.refreshNow, STRINGS.es.refreshNow);
    const html = fs.readFileSync(new URL("../index.html", import.meta.url), "utf8");
    assert.match(html, /<button type="button" id="refreshBtn" class="ghost" data-i18n="refreshNow" hidden>/);
    const app = fs.readFileSync(new URL("../js/app.js", import.meta.url), "utf8");
    assert.ok(app.includes("loadPlace(state.place, { force: true })"), "click handler forces a live fetch");
    assert.ok(/"retryBtn", "replayBtn", "refreshBtn"\]/.test(app), "disabled while busy");
  });
  test("keyboard + screen reader: refresh/picker results announced, focus restored, visible focus on status", () => {
    for (const L of ["en", "es"]) {
      assert.ok(STRINGS[L].refreshed && STRINGS[L].pickPlace.includes("{n}"), L + " refreshed / pickPlace strings");
    }
    assert.notEqual(STRINGS.en.refreshed, STRINGS.es.refreshed);
    const html = fs.readFileSync(new URL("../index.html", import.meta.url), "utf8");
    assert.match(html, /<p id="status" class="status" role="status" aria-live="polite" tabindex="-1">/);
    const app = fs.readFileSync(new URL("../js/app.js", import.meta.url), "utf8");
    assert.ok(app.includes('if (force && !cacheStatusText()) setStatus(t("refreshed"))'), "successful refresh says so in the live region");
    assert.ok(app.includes('if (force) restoreFocus(returnTo, $("status"))') && app.includes('if (force) restoreFocus(returnTo, $("retryBtn"))'), "focus put back after refresh");
    assert.ok(app.includes('setStatus(t("pickPlace").replace("{n}", results.length))'), "picker announced");
    const css = fs.readFileSync(new URL("../styles.css", import.meta.url), "utf8");
    assert.ok(/#status:focus-visible\s*\{/.test(css), "status line shows a focus ring when focused from the keyboard");
  });
}

atests.push(["filtering an absent weather value leaves a timestamp gap that cannot form a practice window", async () => {
  const start = Date.UTC(2026, 6, 1, 8);
  const fetchImpl = async () => ({ ok: true, json: async () => ({
    timezone: "UTC", timezone_abbreviation: "UTC",
    hourly: { time: [start, start + 3600e3, start + 7200e3].map((t) => t / 1000), temperature_2m: [25, null, 24], relative_humidity_2m: [50, 50, 50] }
  }) });
  const forecast = await fetchOpenMeteo(0, 0, { fetchImpl });
  assert.equal(forecast.hours.length, 2);
  assert.equal(forecast.hours[1].t - forecast.hours[0].t, 7200e3);
  const scored = forecast.hours.map((h) => ({ ...h, margin: -1 }));
  assert.equal(bestWindow(scored, 2), null);
}]);

atests.push(["fetchOpenMeteo clamps relative humidity to [0, 100] so a malformed rh cannot distort the BoM fallback", async () => {
  // The NWS path (nwsHourly) enforces 0-100 on rh; the Open-Meteo path previously passed
  // any finite rh through unclamped. A malformed rh=-50 or rh=150 would flow into scoreHours
  // and the BoM fallback wbgtApprox(tC, rh) does not clamp, reading dangerously low.
  const start = Date.UTC(2026, 6, 1, 8);
  const fetchImpl = async () => ({ ok: true, json: async () => ({
    timezone: "UTC", timezone_abbreviation: "UTC",
    hourly: {
      time: [start, start + 3600e3, start + 7200e3, start + 10800e3].map((t) => t / 1000),
      temperature_2m: [40, 40, 40, 40],
      relative_humidity_2m: [-50, 150, 50, null],
    }
  }) });
  const forecast = await fetchOpenMeteo(0, 0, { fetchImpl });
  // null rh is filtered out (not finite); -50 clamps to 0; 150 clamps to 100; 50 stays 50.
  assert.equal(forecast.hours.length, 3, "null rh hour is filtered out");
  assert.equal(forecast.hours[0].rh, 0, "rh=-50 clamps to 0");
  assert.equal(forecast.hours[1].rh, 100, "rh=150 clamps to 100");
  assert.equal(forecast.hours[2].rh, 50, "rh=50 unchanged");
  // Verify the BoM fallback now produces a safe (non-distorted) WBGT at the clamped values.
  const bomLow = estimateWbgt({ t: 0, tempC: 40, rh: forecast.hours[0].rh }, null);
  const bomHigh = estimateWbgt({ t: 0, tempC: 40, rh: forecast.hours[1].rh }, null);
  assert.ok(Number.isFinite(bomLow.wbgt) && Number.isFinite(bomHigh.wbgt), "BoM WBGT is finite at clamped rh");
  assert.ok(bomHigh.wbgt > bomLow.wbgt, "higher clamped rh gives higher BoM WBGT (not inverted)");
}]);

for (const [name, fn] of atests) {
  try { await fn(); passed++; console.log("  ok  " + name); }
  catch (e) { console.error("  FAIL " + name + "\n       " + e.message); process.exitCode = 1; }
}


console.log(`\n${passed} tests passed${process.exitCode ? " (with failures above)" : ""}.`);
