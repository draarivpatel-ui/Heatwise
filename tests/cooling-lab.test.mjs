// Tests for the cooling lab engine (js/cooling-lab.js): Stull wet bulb, NWS/OSHA bands,
// ACGIH work/rest, the deterministic day scenarios, intervention deltas and the comparator.
import test from "node:test";
import assert from "node:assert/strict";
import {
  STULL_DOMAIN, stullTwC, wetBulbC, rhForWetBulbC, rhFromDewPointC,
  NWS_BANDS, NWS_BAND_INFO, nwsBand, OSHA_HI_BANDS, oshaHiBand,
  WORK_REST, WORK_REST_REGIMENS, workRestFor, hourHydration,
  LAB_PLACE, LAB_DAY_UTC, SCENARIOS, CUSTOM_RANGES, scenarioHours, scenarioSpec,
  hourMetrics, scoreDay, INTERVENTIONS, INTERVENTION_IDS, applyDeltas, applyIntervention,
  compareIntervention, recommendWithinBudget, safeWindows, csvTextCell,
} from "../js/cooling-lab.js";
import { wetBulbTemp, heatIndexF, cToF, fToC, WORKLOADS, CLOTHING } from "../js/heat.js";

const day = (sc) => scenarioHours(scenarioSpec(sc));
const scored = (sc) => scoreDay(day(sc));
const CTX = { workload: "moderate", acclimatized: false, clothing: "work", residents: 1500, budgetUsd: 300000 };

/* ------------------------------ Stull wet bulb ------------------------------ */

test("stullTwC reproduces Stull(2011) anchors within the stated error band", () => {
  // Values computed by the published gene-expression fit, cross-checked with the
  // psychrometric solver in heat.js (below).
  assert.ok(Math.abs(stullTwC(30, 50) - 22.30) < 0.05);
  assert.ok(Math.abs(stullTwC(20, 50) - 13.70) < 0.05);
  assert.ok(Math.abs(stullTwC(40, 50) - 30.89) < 0.05);
});

for (const t of [-20, -10, 0, 10, 20, 30, 40, 50]) {
  test(`wetBulbC never exceeds the dry bulb at T=${t}`, () => {
    for (let rh = 5; rh <= 99; rh += 1) assert.ok(wetBulbC(t, rh) <= t + 1e-9, `RH ${rh}`);
  });
  test(`wetBulbC is finite on its domain at T=${t}`, () => {
    for (let rh = 5; rh <= 99; rh += 7) assert.ok(Number.isFinite(wetBulbC(t, rh)));
  });
}

test("wetBulbC approaches the dry bulb near saturation", () => {
  for (const t of [0, 15, 25, 35, 45]) assert.ok(Math.abs(wetBulbC(t, 99) - t) < 0.6, `T ${t}`);
});

test("wetBulbC is monotonic non-decreasing in RH through the heat-stress domain", () => {
  // Stull's gene-expression fit wiggles by about a degree below freezing; the strict
  // monotonicity invariant holds everywhere heat stress actually matters (T >= 5 C).
  for (const t of [5, 10, 20, 30, 40, 50]) {
    let prev = -Infinity;
    for (let rh = 5; rh <= 99; rh += 5) {
      const tw = wetBulbC(t, rh);
      assert.ok(tw >= prev - 1e-9, `T ${t} RH ${rh}`);
      prev = tw;
    }
  }
});

test("below freezing the Stull fit stays within 1.5 C of monotonic", () => {
  for (const t of [-20, -15, -10, -5]) {
    let peak = -Infinity;
    for (let rh = 5; rh <= 99; rh += 5) {
      const tw = wetBulbC(t, rh);
      if (Number.isFinite(peak)) {
        assert.ok(tw <= peak + 1.5, `T ${t} RH ${rh}: ${tw} after peak ${peak}`);
      }
      peak = Math.max(peak, tw);
    }
  }
});

test("wetBulbC is monotonic non-decreasing in temperature at fixed RH", () => {
  for (const rh of [10, 50, 90]) {
    let prev = -Infinity;
    for (let t = -20; t <= 50; t += 5) {
      const tw = wetBulbC(t, rh);
      assert.ok(tw >= prev - 1e-9, `T ${t} RH ${rh}`);
      prev = tw;
    }
  }
});

test("dry air keeps the wet bulb far below the dry bulb", () => {
  assert.ok(wetBulbC(45, 17) < 45 - 15);
  assert.ok(wetBulbC(40, 20) < 40 - 12);
});

test("stullTwC clamps RH into its stated domain instead of extrapolating", () => {
  assert.equal(stullTwC(30, 200), stullTwC(30, STULL_DOMAIN.rhMax));
  assert.equal(stullTwC(30, -50), stullTwC(30, STULL_DOMAIN.rhMin));
});

test("wetBulbC returns NaN for non-finite input", () => {
  assert.ok(Number.isNaN(wetBulbC(NaN, 50)));
  assert.ok(Number.isNaN(wetBulbC(30, NaN)));
  assert.ok(Number.isNaN(wetBulbC(30, Infinity)));
});

test("Stull agrees with the Liljegren psychrometric solver over the valid domain", () => {
  // Two independent methods: the Stull empirical fit vs. the heat-balance solver in
  // heat.js (rad=false makes it the natural wet bulb). The solver cannot converge on a
  // saturated wick below ~0 C in dry air, so those cells are counted, not skipped.
  let finite = 0, total = 0;
  for (let t = -20; t <= 50; t += 5) {
    for (let rh = 5; rh <= 99; rh += 6) {
      total++;
      const psych = wetBulbTemp(t + 273.15, rh / 100, 1013.25, 4, 0, 0, 0, false);
      if (!Number.isFinite(psych)) continue;
      finite++;
      assert.ok(Math.abs(wetBulbC(t, rh) - psych) <= 2.0, `T ${t} RH ${rh}: ${wetBulbC(t, rh)} vs ${psych}`);
    }
  }
  assert.ok(finite / total > 0.85, `solver finite on ${finite}/${total} cells`);
});

test("Stull agrees with the psychrometric solver within 1.5 C in the heat-stress zone", () => {
  for (let t = 30; t <= 45; t += 5) {
    for (let rh = 30; rh <= 99; rh += 9) {
      const psych = wetBulbTemp(t + 273.15, rh / 100, 1013.25, 4, 0, 0, 0, false);
      assert.ok(Math.abs(wetBulbC(t, rh) - psych) <= 1.5, `T ${t} RH ${rh}: ${wetBulbC(t, rh)} vs ${psych}`);
    }
  }
});

test("rhForWetBulbC inverts wetBulbC over the grid", () => {
  for (const t of [10, 25, 35, 45]) {
    for (const rh of [10, 40, 70, 95]) {
      const tw = wetBulbC(t, rh);
      const back = rhForWetBulbC(t, tw);
      assert.ok(Math.abs(wetBulbC(t, back) - tw) < 0.05, `T ${t} RH ${rh} -> ${back}`);
    }
  }
});

test("rhForWetBulbC returns 99 when even saturation falls short", () => {
  assert.equal(rhForWetBulbC(10, 40), 99); // a 40 C wet bulb at 10 C air is impossible
});

test("rhFromDewPointC is 100% at the dew point and bounded", () => {
  assert.ok(Math.abs(rhFromDewPointC(30, 30) - 100) < 1e-9);
  assert.equal(rhFromDewPointC(30, 35), 100); // dew point above air is clamped
  assert.equal(rhFromDewPointC(30, -40), 1); // and never below 1%
  for (const t of [30, 38, 45]) {
    let prev = 0;
    for (let dp = 0; dp <= t; dp += 4) {
      const rh = rhFromDewPointC(t, dp);
      assert.ok(rh > prev && rh <= 100);
      prev = rh;
    }
  }
});

/* ------------------------------ band tables ------------------------------ */

test("NWS band edges land exactly at 80/90/103/125 F", () => {
  assert.equal(nwsBand(79.9), "below");
  assert.equal(nwsBand(80), "caution");
  assert.equal(nwsBand(89.9), "caution");
  assert.equal(nwsBand(90), "extremeCaution");
  assert.equal(nwsBand(102.9), "extremeCaution");
  assert.equal(nwsBand(103), "danger");
  assert.equal(nwsBand(124.9), "danger");
  assert.equal(nwsBand(125), "extremeDanger");
  assert.equal(nwsBand(140), "extremeDanger");
});

test("nwsBand fails closed on non-finite input", () => {
  assert.equal(nwsBand(NaN), "extremeDanger");
  assert.equal(nwsBand(Infinity), "extremeDanger");
});

test("NWS band table is sorted, contiguous, and carries the right severities", () => {
  let prevHi = -Infinity;
  NWS_BANDS.forEach((b, i) => {
    assert.equal(b.lo, prevHi === -Infinity ? -Infinity : prevHi);
    assert.equal(b.sev, i);
    prevHi = b.hi;
  });
  assert.equal(NWS_BAND_INFO.danger.hi, 125);
});

test("OSHA heat-tool band edges land exactly at 91/103/115 F", () => {
  assert.equal(oshaHiBand(90.9), "lower");
  assert.equal(oshaHiBand(91), "moderate");
  assert.equal(oshaHiBand(102.9), "moderate");
  assert.equal(oshaHiBand(103), "high");
  assert.equal(oshaHiBand(114.9), "high");
  assert.equal(oshaHiBand(115), "veryHigh");
  assert.equal(oshaHiBand(NaN), "veryHigh");
});

test("OSHA band table is sorted and contiguous", () => {
  let prevHi = -Infinity;
  for (const b of OSHA_HI_BANDS) {
    assert.equal(b.lo, prevHi === -Infinity ? -Infinity : prevHi);
    prevHi = b.hi;
  }
});

/* ------------------------------ ACGIH work/rest ------------------------------ */

const TLV_CASES = {
  light: { 100: 31.0, 75: 31.0, 50: 32.0, 25: 32.5 },
  moderate: { 100: 28.0, 75: 29.0, 50: 30.0, 25: 31.5 },
  heavy: { 100: null, 75: 27.5, 50: 29.0, 25: 30.5 },
  veryHeavy: { 100: null, 75: null, 50: 28.0, 25: 30.0 },
};
const AL_CASES = {
  light: { 100: 28.0, 75: 28.5, 50: 29.5, 25: 30.0 },
  moderate: { 100: 25.0, 75: 26.0, 50: 27.0, 25: 29.0 },
  heavy: { 100: null, 75: 24.0, 50: 25.5, 25: 28.0 },
  veryHeavy: { 100: null, 75: null, 50: 24.5, 25: 27.0 },
};

for (const wl of Object.keys(TLV_CASES)) {
  test(`ACGIH TLV cells match published values (${wl})`, () => {
    assert.deepEqual(WORK_REST.tlv[wl], TLV_CASES[wl]);
  });
  test(`ACGIH AL cells match published values (${wl})`, () => {
    assert.deepEqual(WORK_REST.al[wl], AL_CASES[wl]);
  });
}

test("workRestFor picks the regimen whose limit the WBGT stays under", () => {
  assert.equal(workRestFor(30.0, "light", true).workPct, 100);
  assert.equal(workRestFor(30.1, "light", true).workPct, 100); // still under the 31.0 cap
  assert.equal(workRestFor(31.1, "light", true).workPct, 50);
  assert.equal(workRestFor(32.1, "light", true).workPct, 25);
  assert.equal(workRestFor(32.6, "light", true).workPct, 0);
});

test("workRestFor boundary: at the exact limit the heavier regimen still holds", () => {
  assert.equal(workRestFor(31.0, "light", true).workPct, 100);
  assert.equal(workRestFor(28.0, "moderate", true).workPct, 100);
  assert.equal(workRestFor(24.0, "heavy", false).workPct, 75);
});

test("workRestFor caps workloads with no screening value at their first real regimen", () => {
  assert.equal(workRestFor(20, "veryHeavy", true).workPct, 50); // 100% and 75% are NR
  assert.equal(workRestFor(20, "veryHeavy", false).workPct, 50);
  assert.equal(workRestFor(20, "heavy", true).workPct, 75);
  assert.equal(workRestFor(28.1, "veryHeavy", true).workPct, 25);
});

test("workRestFor floors at rest-only above the lightest screening value", () => {
  assert.equal(workRestFor(33, "light", true).workPct, 0);
  assert.equal(workRestFor(31, "heavy", true).workPct, 0);
  assert.equal(workRestFor(30.1, "veryHeavy", true).workPct, 0);
});

test("workRestFor: AL is always at or below TLV for the same cell", () => {
  for (const wl of Object.keys(WORK_REST.tlv)) {
    for (const pct of WORK_REST_REGIMENS) {
      const al = WORK_REST.al[wl][pct], tlv = WORK_REST.tlv[wl][pct];
      if (al != null && tlv != null) assert.ok(al <= tlv, `${wl} ${pct}`);
      if (al == null) assert.equal(tlv, null, `${wl} ${pct} NR mismatch`);
    }
  }
});

test("workRestFor fails safe on bad input", () => {
  assert.equal(workRestFor(NaN, "light", true).workPct, 0);
  assert.equal(workRestFor(25, "nonsense", true).workPct, workRestFor(25, "moderate", true).workPct);
  assert.equal(workRestFor(30.6, "light", false).workPct, 0);
});

test("hourHydration follows the NIOSH cup rule and the 48 oz cap", () => {
  assert.deepEqual(hourHydration(100), { cupsLow: 3, cupsHigh: 4, maxOzPerHour: 48 });
  assert.deepEqual(hourHydration(50), { cupsLow: 2, cupsHigh: 2, maxOzPerHour: 48 });
  assert.deepEqual(hourHydration(25), { cupsLow: 1, cupsHigh: 1, maxOzPerHour: 48 });
  assert.deepEqual(hourHydration(0), { cupsLow: 1, cupsHigh: 1, maxOzPerHour: 48 });
  assert.deepEqual(hourHydration(-10), { cupsLow: 1, cupsHigh: 1, maxOzPerHour: 48 });
  assert.deepEqual(hourHydration(200), { cupsLow: 3, cupsHigh: 4, maxOzPerHour: 48 });
  assert.equal(hourHydration(33).cupsLow, 1); // ~20 min of work
});

/* ------------------------------ scenarios ------------------------------ */

for (const sc of Object.keys(SCENARIOS)) {
  test(`scenario ${sc}: 24 finite hours in its stated envelope`, () => {
    const hs = day(sc), spec = scenarioSpec(sc);
    assert.equal(hs.length, 24);
    hs.forEach((h, i) => {
      assert.equal(h.hour, i);
      assert.ok(Number.isFinite(h.tempC));
      assert.ok(h.tempC <= spec.peakC + 0.01 && h.tempC >= spec.minC - 0.01);
      assert.ok(h.rh >= 1 && h.rh <= 100);
      assert.ok(h.radiation >= 0 && h.radiation <= 1200);
      assert.ok(h.wind10 > 0 && h.pressure > 500);
    });
  });
  test(`scenario ${sc}: air temperature peaks at 15:00 and timestamps step hourly`, () => {
    const hs = day(sc);
    const peak = hs.reduce((a, h) => (h.tempC > a.tempC ? h : a));
    assert.equal(peak.hour, 15);
    for (let i = 1; i < 24; i++) assert.equal(hs[i].t - hs[i - 1].t, 3600e3);
    assert.equal(hs[0].t, LAB_DAY_UTC + 7 * 3600e3);
  });
  test(`scenario ${sc}: deterministic - two builds are identical`, () => {
    assert.deepEqual(day(sc), day(sc));
  });
  test(`scenario ${sc}: sun rises and sets (radiation is zero at night, positive midday)`, () => {
    const hs = day(sc);
    assert.equal(hs[0].radiation, 0);
    assert.equal(hs[23].radiation, 0);
    assert.ok(Math.max(...hs.map((h) => h.radiation)) > 500);
    assert.ok(hs[13].radiation > 0);
  });
  test(`scenario ${sc}: scored hours carry finite HI, Tw and WBGT`, () => {
    for (const h of scored(sc)) {
      assert.ok(Number.isFinite(h.hiF) && Number.isFinite(h.twC) && Number.isFinite(h.wbgtC));
      assert.ok(h.wbgtC > 0 && h.wbgtC < 70);
      assert.ok(h.twC <= h.tempC + 1e-9);
    }
  });
}

test("the tropical-night preset really does stay hot overnight", () => {
  const hs = day("night");
  const night = hs.filter((h) => h.hour <= 4 || h.hour >= 22);
  assert.ok(Math.min(...night.map((h) => h.tempC)) > 28, "overnight lows stay high");
  assert.ok(Math.min(...night.map((h) => h.rh)) > 70, "and the air stays wet");
});

test("the dry heatwave preset keeps humidity low at the peak", () => {
  const hs = day("extreme");
  assert.ok(hs[15].rh < 25, `RH at peak ${hs[15].rh}`);
  assert.ok(Math.max(...hs.map((h) => h.tempC)) > 44);
});

test("the monsoon preset is hot AND wet at the same time", () => {
  const hs = day("monsoon");
  assert.ok(hs[15].tempC > 37 && hs[15].rh > 40);
  const m = hourMetrics(hs[15]);
  assert.ok(m.hiF > cToF(hs[15].tempC) + 8, "the heat index should outrun the thermometer");
});

test("custom scenario clamps dew point to the peak temperature", () => {
  const spec = scenarioSpec("custom", { peakF: 100, dewF: 200, nightDropF: 10 });
  assert.ok(spec.dewpointC <= spec.peakC);
  assert.equal(spec.minC, spec.peakC - 10 * (5 / 9));
});

test("hourMetrics wires air temp through NWS Rothfusz and the planner's WBGT", () => {
  const h = day("monsoon")[15];
  const m = hourMetrics(h);
  assert.equal(m.hiF, heatIndexF(cToF(h.tempC), h.rh));
  assert.ok(Math.abs(m.wbgtF - cToF(m.wbgtC)) < 1e-9);
  assert.equal(m.twC, wetBulbC(h.tempC, h.rh));
});

test("hourMetrics on a humid afternoon makes HI exceed air temperature", () => {
  const m = hourMetrics(day("monsoon")[14]);
  assert.ok(m.hiF > cToF(day("monsoon")[14].tempC) + 8);
});

/* ------------------------------ interventions ------------------------------ */

for (const sc of Object.keys(SCENARIOS)) {
  for (const id of INTERVENTION_IDS) {
    test(`${id} on ${sc}: no modeled hour is made hotter (HI, Tw, WBGT)`, () => {
      const base = scored(sc);
      const after = applyIntervention(day(sc), id).map(hourMetrics);
      for (let h = 0; h < 24; h++) {
        assert.ok(after[h].hiF <= base[h].hiF + 1e-9, `hour ${h} HI`);
        assert.ok(after[h].twC <= base[h].twC + 1e-9, `hour ${h} Tw`);
        assert.ok(after[h].wbgtC <= base[h].wbgtC + 1e-9, `hour ${h} WBGT`);
      }
    });
    test(`${id} on ${sc}: air temperature never rises and RH stays physical`, () => {
      const base = day(sc);
      const after = applyIntervention(base, id);
      for (let h = 0; h < 24; h++) {
        assert.ok(after[h].tempC <= base[h].tempC + 1e-9, `hour ${h}`);
        assert.ok(after[h].rh >= 1 && after[h].rh <= 99);
        assert.ok(after[h].radiation <= base[h].radiation + 1e-9);
      }
    });
  }
}

test("misters are off outside the 11-19 window and cool inside it", () => {
  const hs = day("extreme");
  for (const h of [0, 8, 10, 21, 23]) {
    const { hour } = applyDeltas(hs[h], INTERVENTIONS.mist.deltas(hs[h]));
    assert.equal(hour.tempC, hs[h].tempC, `hour ${h}`);
  }
  const mid = applyDeltas(hs[15], INTERVENTIONS.mist.deltas(hs[15]));
  assert.ok(mid.hour.tempC < hs[15].tempC - 2 && mid.scale > 0.5);
});

test("misting in dry air conserves the wet bulb (evaporative cooling)", () => {
  const hs = day("extreme");
  const before = wetBulbC(hs[15].tempC, hs[15].rh);
  const { hour } = applyDeltas(hs[15], INTERVENTIONS.mist.deltas(hs[15]));
  const after = wetBulbC(hour.tempC, hour.rh);
  assert.ok(after <= before + 0.15, `Tw ${before.toFixed(2)} -> ${after.toFixed(2)}`);
  assert.ok(after >= before - 1.5, "it cools toward the wet bulb, not through it");
  assert.ok(hour.rh > hs[15].rh, "humidity rises as the air cools");
});

test("misting weakens as the air gets wetter", () => {
  const dry = applyDeltas(day("extreme")[15], INTERVENTIONS.mist.deltas(day("extreme")[15]));
  const wet = applyDeltas(day("night")[15], INTERVENTIONS.mist.deltas(day("night")[15]));
  const dDry = day("extreme")[15].tempC - dry.hour.tempC;
  const dWet = day("night")[15].tempC - wet.hour.tempC;
  assert.ok(dDry > dWet, `dry ${dDry.toFixed(2)} vs wet ${dWet.toFixed(2)}`);
});

test("cooling centers change access, not the weather", () => {
  const base = day("monsoon");
  const after = applyIntervention(base, "centers");
  assert.deepEqual(after, base.map((h) => ({ ...h })));
  assert.equal(INTERVENTIONS.centers.accessLiftPct, 25);
});

test("roofs do nothing at night and trees shade the midday sun", () => {
  const hs = day("monsoon");
  const d2 = INTERVENTIONS.roof.deltas(hs[2]);
  assert.ok(d2.dT === 0 && d2.dRh === 0 && d2.solarScale === 1);
  const d13 = INTERVENTIONS.trees.deltas(hs[13]);
  assert.ok(d13.solarScale < 1 && d13.dT < -2);
  assert.ok(INTERVENTIONS.trees.deltas(hs[3]).dT <= -0.3, "small overnight retention");
});

test("the bundle combines mechanisms and stays non-worsening", () => {
  const spec = scenarioSpec("monsoon");
  const base = scoreDay(scenarioHours(spec));
  const row = compareIntervention(base, applyIntervention(scenarioHours(spec), "bundle"), INTERVENTIONS.bundle, CTX);
  assert.ok(row.peakHiDropF > 5, `peak drop ${row.peakHiDropF}`);
  assert.equal(INTERVENTIONS.bundle.costUsd, INTERVENTIONS.roof.costUsd + INTERVENTIONS.trees.costUsd + INTERVENTIONS.mist.costUsd + INTERVENTIONS.centers.costUsd);
});

test("applyDeltas attenuates rather than warm: worst case scale is 0, never negative deltas flipped", () => {
  const hostile = { dT: -1, dRh: 60, solarScale: 1 }; // huge humidity spike
  const base = day("monsoon")[15];
  const { hour, scale } = applyDeltas(base, hostile);
  const mB = hourMetrics(base), mA = hourMetrics(hour);
  assert.ok(mA.hiF <= mB.hiF + 1e-9 && mA.twC <= mB.twC + 1e-9 && mA.wbgtC <= mB.wbgtC + 1e-9);
  assert.ok(scale >= 0 && scale <= 1);
});

test("applyIntervention rejects unknown ids", () => {
  assert.throws(() => applyIntervention(day("monsoon"), "__proto__"), /Unknown intervention/);
});

test("every intervention declares a positive cost and a sane access lift", () => {
  for (const id of INTERVENTION_IDS) {
    assert.ok(INTERVENTIONS[id].costUsd > 0);
    assert.ok(INTERVENTIONS[id].accessLiftPct >= 0 && INTERVENTIONS[id].accessLiftPct <= 95);
    assert.ok(typeof INTERVENTIONS[id].deltas === "function");
    assert.ok(INTERVENTIONS[id].unitNote.length > 20);
  }
});

/* ------------------------------ comparator ------------------------------ */

function cmpRow(sc, id, ctx = CTX) {
  const base = scored(sc);
  return compareIntervention(base, applyIntervention(day(sc), id), INTERVENTIONS[id], ctx);
}

test("comparator: interventions only reduce danger hours and risk hours", () => {
  for (const sc of Object.keys(SCENARIOS)) {
    for (const id of INTERVENTION_IDS) {
      const r = cmpRow(sc, id);
      assert.ok(r.dangerAvoided >= 0 && r.riskAvoided >= 0 && r.workMinRestored >= -1e-9);
      assert.ok(r.dangerHoursAvoidedPer100k >= 0);
      assert.ok(r.peakHiAfterF <= r.peakHiBeforeF + 1e-9);
      assert.ok(r.peakWbgtAfterF <= r.peakWbgtBeforeF + 1e-9);
    }
  }
});

test("comparator: trees beat roofs on drop and the bundle leads danger-hours on humid days", () => {
  const roof = cmpRow("monsoon", "roof"), trees = cmpRow("monsoon", "trees"), bundle = cmpRow("monsoon", "bundle");
  assert.ok(trees.peakHiDropF > roof.peakHiDropF);
  assert.ok(bundle.dangerAvoided >= trees.dangerAvoided);
  assert.ok(trees.dangerHoursAvoidedPer100k >= bundle.dangerHoursAvoidedPer100k - 1e-9, "value: trees cool more per dollar");
});

test("comparator: the per-100k metric is danger-hours avoided per $100k", () => {
  const r = cmpRow("monsoon", "trees");
  assert.ok(Math.abs(r.dangerHoursAvoidedPer100k - r.dangerAvoided / (r.costUsd / 1e5)) < 1e-9);
  assert.ok(Math.abs(r.residentDangerHoursAvoided - r.dangerAvoided * 1500) < 1e-9);
});

test("comparator: peak drops are measured at the baseline peak hour", () => {
  const base = scored("night");
  const after = applyIntervention(day("night"), "trees").map(hourMetrics);
  const peakBase = base.reduce((a, h) => (h.hiF > a.hiF ? h : a));
  const r = cmpRow("night", "trees");
  assert.ok(Math.abs(r.peakHiDropF - (peakBase.hiF - after[peakBase.hour].hiF)) < 1e-9);
  assert.equal(r.peakHour, peakBase.hour);
});

test("comparator: work minutes restored counts the ACGIH schedule difference", () => {
  const withWork = cmpRow("night", "bundle", { ...CTX, workload: "light", acclimatized: true });
  assert.ok(withWork.workMinRestored > 0);
  const centers = cmpRow("night", "centers", { ...CTX, workload: "light" });
  assert.equal(centers.workMinRestored, 0, "centers do not change the weather");
});

test("comparator: heavier clothing never increases restored work minutes", () => {
  const lightClothing = cmpRow("night", "trees", { ...CTX, clothing: "work" });
  const vapor = cmpRow("night", "trees", { ...CTX, clothing: "vapor" });
  assert.ok(vapor.workMinRestored <= lightClothing.workMinRestored + 1e-9);
});

test("recommendWithinBudget picks the best affordable value and respects the cap", () => {
  const spec = scenarioSpec("night");
  const base = scoreDay(scenarioHours(spec));
  const rows = INTERVENTION_IDS.map((id) => compareIntervention(base, applyIntervention(scenarioHours(spec), id), INTERVENTIONS[id], { ...CTX, budgetUsd: 100000 }));
  const rec = recommendWithinBudget(rows);
  assert.equal(rec.id, "trees");
  assert.ok(rec.costUsd <= 100000);
});

test("recommendWithinBudget returns null when nothing fits", () => {
  const spec = scenarioSpec("monsoon");
  const base = scoreDay(scenarioHours(spec));
  const rows = INTERVENTION_IDS.map((id) => compareIntervention(base, applyIntervention(scenarioHours(spec), id), INTERVENTIONS[id], { ...CTX, budgetUsd: 1000 }));
  assert.equal(recommendWithinBudget(rows), null);
  assert.ok(rows.every((r) => !r.affordable));
});

test("recommendWithinBudget: an open budget still prefers value per dollar", () => {
  const spec = scenarioSpec("night");
  const base = scoreDay(scenarioHours(spec));
  const rows = INTERVENTION_IDS.map((id) => compareIntervention(base, applyIntervention(scenarioHours(spec), id), INTERVENTIONS[id], { ...CTX, budgetUsd: null }));
  const rec = recommendWithinBudget(rows);
  assert.ok(rec && rows.every((r) => r.affordable));
  assert.ok(rec.dangerHoursAvoidedPer100k >= Math.max(...rows.map((r) => r.dangerHoursAvoidedPer100k)) - 1e-9);
});

test("safeWindows returns ordered non-overlapping windows whose hours all qualify", () => {
  for (const sc of Object.keys(SCENARIOS)) {
    const wins = safeWindows(scored(sc), "light", false);
    let prevEnd = 0;
    let inside = 0;
    for (const w of wins) {
      assert.ok(w.startHour >= 0 && w.endHour <= 24 && w.startHour < w.endHour);
      assert.ok(w.startHour >= prevEnd, "no overlap");
      prevEnd = w.endHour;
      inside += w.endHour - w.startHour;
    }
    const day = scored(sc);
    const qualifies = day.filter((h) => h.hiF < 90 && workRestFor(h.wbgtC, "light", false).workPct === 100).length;
    assert.equal(inside, qualifies, `${sc}: every qualifying hour sits inside a window`);
  }
});

test("safeWindows: a hotter workload shrinks the windows", () => {
  const day = scored("night");
  const light = safeWindows(day, "light", false);
  const vh = safeWindows(day, "veryHeavy", false);
  const span = (ws) => ws.reduce((a, w) => a + w.endHour - w.startHour, 0);
  assert.ok(span(vh) <= span(light));
});

test("scoreDay output is deterministic and carries every metric", () => {
  const a = scored("extreme"), b = scored("extreme");
  assert.deepEqual(a, b);
  for (const h of a) {
    for (const k of ["hiF", "twC", "wbgtC", "wbgtF", "tempC", "rh", "radiation", "hour"]) {
      assert.ok(k in h, k);
    }
  }
});

test("LAB_PLACE is a disclosed Phoenix planning block, not a claim about a real block", () => {
  assert.ok(LAB_PLACE.name.toLowerCase().includes("planning"));
  assert.ok(LAB_PLACE.lat > 33 && LAB_PLACE.lat < 34 && LAB_PLACE.lon > -113 && LAB_PLACE.lon < -111);
});

test("workload and clothing contexts come straight from the planner's tables", () => {
  assert.ok(Object.keys(WORKLOADS).every((w) => ["light", "moderate", "heavy", "veryHeavy"].includes(w)));
  assert.ok(CLOTHING.vapor === 11 && CLOTHING.work === 0);
});

test("fToC/cToF keep custom scenario math consistent", () => {
  const spec = scenarioSpec("custom", { peakF: 110, dewF: 70, nightDropF: 16 });
  assert.ok(Math.abs(cToF(spec.peakC) - 110) < 0.01);
  assert.ok(Math.abs((spec.peakC - spec.minC) - 16 / 1.8) < 1e-9);
});

test("scenarioHours fails safely on null, undefined and non-object input", () => {
  assert.deepEqual(scenarioHours(null), []);
  assert.deepEqual(scenarioHours(undefined), []);
  assert.deepEqual(scenarioHours("extreme"), []);
  assert.deepEqual(scenarioHours(42), []);
  assert.deepEqual(scenarioHours(true), []);
});

test("csvTextCell: full-width formula leads (U+FF1D/FF0B/FF0D/FF20) are quote-prefixed", () => {
  // Defense-in-depth: major spreadsheet apps do not execute full-width leads, but the audit
  // brief lists these codepoints, so they get the same leading-quote treatment as ASCII.
  // Results are wrapped in double quotes because the single-quote prefix changes the value.
  assert.equal(csvTextCell("\uFF1D1+1"), "\"'\uFF1D1+1\"");       // full-width equals
  assert.equal(csvTextCell("\uFF0B1+1"), "\"'\uFF0B1+1\"");       // full-width plus
  assert.equal(csvTextCell("\uFF0D2.5"), "\"'\uFF0D2.5\"");       // full-width minus
  assert.equal(csvTextCell("\uFF20SUM(1)"), "\"'\uFF20SUM(1)\""); // full-width at
  // Also behind leading whitespace / ZWSP / BOM, matching the ASCII behavior.
  assert.equal(csvTextCell(" \uFF1D1+1"), "\"' \uFF1D1+1\"");
  assert.equal(csvTextCell("\u200B\uFF1D1+1"), "\"'\u200B\uFF1D1+1\"");
  assert.equal(csvTextCell("\uFEFF\uFF0B1"), "\"'\uFEFF\uFF0B1\"");
  // ASCII leads still work as before.
  assert.equal(csvTextCell("=SUM(1,2)"), "\"'=SUM(1,2)\"");
  assert.equal(csvTextCell("+cmd"), "\"'+cmd\"");
});
