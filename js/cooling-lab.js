// HeatWise cooling lab. Pure functions, no DOM, so the same code runs in the browser and in
// Node tests. It models one deterministic summer day on a dense urban block, applies
// engineering interventions to that day, and scores each one with the same physics the
// planner uses (heat.js). Every rate below is a disclosed planning-model constant, not city
// telemetry; the UI and the exported brief say so plainly.
import {
  heatIndexF, wbgtApprox, estimateWbgt, solarPosition, cToF, fToC, hydrationPlan,
  WORKLOADS, CLOTHING,
} from "./heat.js";

/* ------------------------------------------------------------------------------------------
 * 1. Wet-bulb temperature: Stull (2011)
 *    Stull R. Wet-Bulb Temperature from Relative Humidity and Air Temperature.
 *    J Appl Meteor Climatol 50(11):2267-2269. Empirical gene-expression fit, valid for
 *    -20..50 °C and RH 5..99 % at sea-level pressure; stated error -1 to +0.65 °C.
 * ---------------------------------------------------------------------------------------- */

/** Stull's stated validity domain; inputs are clamped into it, never extrapolated. */
export const STULL_DOMAIN = { tMinC: -20, tMaxC: 50, rhMin: 5, rhMax: 99 };

/** Raw Stull (2011) wet-bulb temperature in °C. T in °C, RH in percent. */
export function stullTwC(tC, rh) {
  if (!Number.isFinite(tC) || !Number.isFinite(rh)) return NaN;
  const r = Math.min(STULL_DOMAIN.rhMax, Math.max(STULL_DOMAIN.rhMin, rh));
  return tC * Math.atan(0.151977 * Math.sqrt(r + 8.313659))
    + Math.atan(tC + r) - Math.atan(r - 1.676331)
    + 0.00391838 * Math.pow(r, 1.5) * Math.atan(0.023101 * r)
    - 4.686035;
}

/**
 * Wet-bulb temperature with the physical bound enforced: a wet wick can never read hotter
 * than the dry bulb while RH <= 100 %, so the result is capped at the air temperature.
 * (Stull's fit overshoots that bound by at most ~0.04 °C near the hot-saturated corner.)
 */
export function wetBulbC(tC, rh) {
  const tw = stullTwC(tC, rh);
  return Number.isFinite(tw) ? Math.min(tw, tC) : NaN;
}

/**
 * The relative humidity (%) at which wetBulbC(tC, rh) reaches a target wet bulb.
 * Evaporative cooling conserves the wet bulb, so this is what lets a mister turn a
 * temperature drop into the matching humidity rise. 40-step bisection on the monotonic
 * Stull curve; returns 99 if saturation still falls short of the target.
 */
export function rhForWetBulbC(tC, twTarget) {
  if (!Number.isFinite(tC) || !Number.isFinite(twTarget)) return NaN;
  let lo = 1, hi = 99;
  if (wetBulbC(tC, lo) >= twTarget) return lo;
  for (let i = 0; i < 40; i++) {
    const mid = (lo + hi) / 2;
    if (wetBulbC(tC, mid) < twTarget) lo = mid; else hi = mid;
  }
  return hi;
}

/* ------------------------------------------------------------------------------------------
 * 2. Humidity helpers and the NWS / OSHA heat-index band tables
 * ---------------------------------------------------------------------------------------- */

/** Saturation vapour pressure, hPa (same Magnus form and constants as heat.js vaporPressure). */
const satVp = (tC) => 6.105 * Math.exp((17.27 * tC) / (237.7 + tC));

/** Relative humidity (%) for a given dry-bulb temperature and dew point, both °C. */
export function rhFromDewPointC(tC, tdpC) {
  if (!Number.isFinite(tC) || !Number.isFinite(tdpC)) return NaN;
  return Math.min(100, Math.max(1, (100 * satVp(tdpC)) / satVp(tC)));
}

/**
 * NWS heat-index bands from the official chart (weather.gov/safety/heat-index):
 * below 80 none, 80-90 Caution, 90-103 Extreme Caution, 103-124 Danger, 125+ Extreme Danger.
 */
export const NWS_BANDS = [
  { id: "below", lo: -Infinity, hi: 80, sev: 0 },
  { id: "caution", lo: 80, hi: 90, sev: 1 },
  { id: "extremeCaution", lo: 90, hi: 103, sev: 2 },
  { id: "danger", lo: 103, hi: 125, sev: 3 },
  { id: "extremeDanger", lo: 125, hi: Infinity, sev: 4 },
];
export function nwsBand(hiF) {
  if (!Number.isFinite(hiF)) return "extremeDanger"; // fail closed like aiaFlag
  for (const b of NWS_BANDS) if (hiF >= b.lo && hiF < b.hi) return b.id;
  return "extremeDanger";
}
export const NWS_BAND_INFO = Object.fromEntries(NWS_BANDS.map((b) => [b.id, b]));

/**
 * OSHA-NIOSH Heat Safety Tool risk levels (built on the same NWS heat index):
 * <91 lower risk, 91-103 moderate, 103-115 high, >115 very high to extreme.
 * Source: OSHA "Using the Heat Index: A Guide for Employers" / the Heat Safety Tool app.
 */
export const OSHA_HI_BANDS = [
  { id: "lower", lo: -Infinity, hi: 91, sev: 0 },
  { id: "moderate", lo: 91, hi: 103, sev: 2 },
  { id: "high", lo: 103, hi: 115, sev: 3 },
  { id: "veryHigh", lo: 115, hi: Infinity, sev: 4 },
];
export function oshaHiBand(hiF) {
  if (!Number.isFinite(hiF)) return "veryHigh";
  for (const b of OSHA_HI_BANDS) if (hiF >= b.lo && hiF < b.hi) return b.id;
  return "veryHigh";
}

/* ------------------------------------------------------------------------------------------
 * 3. ACGIH work/rest allocation table (the schedule OSHA and NIOSH point employers to)
 *    Screening criteria in °C effective WBGT, by workload and the share of each hour spent
 *    working. Cells left null are "no screening value" (physiological strain too extreme to
 *    screen), so the schedule caps that workload at the next lighter regimen.
 *    TLV = acclimatized workers, AL = unacclimatized (Action Limit).
 *    Source: ACGIH TLVs and BEIs heat-stress table (as reproduced by OSHA/NIOSH guidance).
 * ---------------------------------------------------------------------------------------- */

export const WORK_REST = {
  tlv: {
    light:     { 100: 31.0, 75: 31.0, 50: 32.0, 25: 32.5 },
    moderate:  { 100: 28.0, 75: 29.0, 50: 30.0, 25: 31.5 },
    heavy:     { 100: null, 75: 27.5, 50: 29.0, 25: 30.5 },
    veryHeavy: { 100: null, 75: null, 50: 28.0, 25: 30.0 },
  },
  al: {
    light:     { 100: 28.0, 75: 28.5, 50: 29.5, 25: 30.0 },
    moderate:  { 100: 25.0, 75: 26.0, 50: 27.0, 25: 29.0 },
    heavy:     { 100: null, 75: 24.0, 50: 25.5, 25: 28.0 },
    veryHeavy: { 100: null, 75: null, 50: 24.5, 25: 27.0 },
  },
};
export const WORK_REST_REGIMENS = [100, 75, 50, 25];

/**
 * Work/rest allocation for one effective WBGT (°C). Returns the share of each hour that may be
 * worked (workPct, the rest is shaded recovery), the table limit used, and whether the day is
 * over the lightest screening level (workPct 0 = rest only).
 */
export function workRestFor(wbgtEffC, workload, acclimatized) {
  const table = WORK_REST[acclimatized ? "tlv" : "al"];
  const row = table[Object.hasOwn(table, workload) ? workload : "moderate"];
  if (!Number.isFinite(wbgtEffC)) return { workPct: 0, restPct: 100, limitC: null, workload, acclimatized };
  for (const pct of WORK_REST_REGIMENS) {
    const lim = row[pct];
    if (lim != null && wbgtEffC <= lim) return { workPct: pct, restPct: 100 - pct, limitC: lim, workload, acclimatized };
  }
  return { workPct: 0, restPct: 100, limitC: null, workload, acclimatized };
}

/**
 * NIOSH water plan for one hour: 1 cup (8 oz) every 15-20 minutes of work time, never more
 * than 48 oz/h. Returns cups per hour as a [low, high] pair for a given work share.
 * During a mandated rest hour the NIOSH guidance is still to keep drinking, so a
 * work share of 0 floors at one cup while the crew is on site.
 */
export function hourHydration(workPct) {
  const workMin = Math.min(100, Math.max(0, workPct)) * 0.6; // percent of a 60-minute hour
  if (workMin <= 0) return { cupsLow: 1, cupsHigh: 1, maxOzPerHour: 48 };
  return { cupsLow: Math.ceil(workMin / 20), cupsHigh: Math.ceil(workMin / 15), maxOzPerHour: 48 };
}

/* ------------------------------------------------------------------------------------------
 * 4. The deterministic lab day (scenario engine)
 *    One representative Phoenix summer day. Air temperature follows the same diurnal
 *    cosine the sample day uses (peak near 15:00); humidity comes from a fixed dew point,
 *    so RH rises and falls with temperature the way real air does; clear-sky sunshine and
 *    the solar position come from the same NOAA math as the planner.
 * ---------------------------------------------------------------------------------------- */

export const LAB_PLACE = { name: "Planning block, Phoenix urban summer", lat: 33.4484, lon: -112.0740 };
/** Mid-July planning date; hours are mapped so solar noon lands near 13:30 block time. */
export const LAB_DAY_UTC = Date.UTC(2026, 6, 15);
const UTC_OFFSET_H = 7; // block hour + 7 = UTC hour (MST), so solar noon at lon -112.07 is ~12:30 block time

export const SCENARIOS = {
  // A dry extreme heatwave: 113 °F peak, 86 °F overnight low, desert-dry dew point.
  extreme: { id: "extreme", peakC: 45, minC: 30, dewpointC: 14 },
  // A humid monsoon surge: 102 °F peak, 83 °F overnight low, monsoon-moist dew point.
  monsoon: { id: "monsoon", peakC: 38.5, minC: 28.5, dewpointC: 24 },
  // A hot night: only a 96 °F peak but the low never drops below 85 °F and the air stays wet.
  night: { id: "night", peakC: 35, minC: 29, dewpointC: 25.5 },
};

/** Limits for the custom scenario sliders, shared by the UI and the URL-hash decoder. */
export const CUSTOM_RANGES = { peakF: [90, 125], dewF: [45, 85], nightDropF: [4, 30], budgetK: [10, 600], residents: [100, 20000] };

/**
 * Twenty-four deterministic hours for a scenario spec {peakC, minC, dewpointC}.
 * @returns [{hour, t, tempC, rh, radiation, wind10, pressure}]
 */
export function scenarioHours(spec) {
  if (!spec || typeof spec !== "object") return [];
  const mid = (spec.peakC + spec.minC) / 2, amp = Math.max(0, (spec.peakC - spec.minC) / 2);
  const hours = [];
  for (let h = 0; h < 24; h++) {
    const tempC = mid + amp * Math.cos(((h - 15) / 24) * 2 * Math.PI);
    const t = LAB_DAY_UTC + (h + UTC_OFFSET_H) * 3600e3;
    const sun = solarPosition(t - 30 * 60e3, LAB_PLACE.lat, LAB_PLACE.lon);
    const radiation = sun.cza > 0.00873 ? Math.round(0.7 * 1367 * sun.cza * sun.distFactor) : 0;
    hours.push({
      hour: h, t,
      tempC: Math.round(tempC * 100) / 100,
      rh: Math.min(98, Math.max(3, rhFromDewPointC(tempC, spec.dewpointC))),
      radiation, wind10: 2.5, pressure: 1013,
    });
  }
  return hours;
}

/** Spec for a named scenario, or a custom slider set (peak/dew/nightDrop in °F). */
export function scenarioSpec(id, custom = {}) {
  if (Object.hasOwn(SCENARIOS, id)) return { ...SCENARIOS[id], id };
  const peakC = fToC(custom.peakF ?? 104), dewC = fToC(custom.dewF ?? 70);
  const nightDropC = (custom.nightDropF ?? 18) * (5 / 9);
  return { id: "custom", peakC, dewpointC: Math.min(dewC, peakC), minC: peakC - nightDropC };
}

/** One hour's heat metrics: air temp, NWS heat index, Stull wet bulb, and the planner's WBGT. */
export function hourMetrics(h) {
  const hi = heatIndexF(cToF(h.tempC), h.rh);
  const wbgt = estimateWbgt(h, LAB_PLACE).wbgt;
  return { hiF: hi, twC: wetBulbC(h.tempC, h.rh), wbgtC: wbgt, wbgtF: cToF(wbgt) };
}

/** Score a whole day of ambient hours into heat metrics. */
export function scoreDay(hours) {
  return hours.map((h) => ({ ...h, ...hourMetrics(h) }));
}

/* ------------------------------------------------------------------------------------------
 * 5. Cooling interventions (disclosed planning-model rates, not measured city telemetry)
 *    Each intervention returns per-hour deltas {dT, dRh, solarScale} that are attenuated
 *    automatically if a modeled hour would come out hotter than doing nothing: real systems
 *    are operated to cool, so an intervention that cannot help that hour is throttled, never
 *    allowed to warm the block. This makes the "never worse than baseline" invariant hold for
 *    every slider position, not just the tuned presets.
 * ---------------------------------------------------------------------------------------- */

/** Bell curve over the hot hours: 0 at night, 1 near early afternoon. */
const dayShape = (h) => (h > 7 && h < 19 ? Math.sin((Math.PI * (h - 7)) / 12) ** 2 : 0);
/** Misters run through the late morning and the hot commute window. */
const mistShape = (h) => (h >= 11 && h <= 19 ? Math.sin((Math.PI * (h - 11)) / 8) : 0);

export const INTERVENTIONS = {
  roof: {
    id: "roof", costUsd: 180000, accessLiftPct: 3,
    unitNote: "high-albedo cool roofs on the block; $180k per block; peak midday ambient relief about 1.4 °C, none at night",
    deltas(h) {
      return { dT: -1.4 * dayShape(h.hour), dRh: 0, solarScale: 1 };
    },
  },
  trees: {
    id: "trees", costUsd: 60000, accessLiftPct: 5,
    unitNote: "street-tree canopy +30%; $60k per block; midday shade and evapotranspiration up to about 2.1 °C plus a small humidity gain",
    deltas(h) {
      const s = dayShape(h.hour);
      return { dT: -(2.1 * s + 0.3), dRh: 2 * s, solarScale: 1 - 0.45 * s };
    },
  },
  mist: {
    id: "mist", costUsd: 90000, accessLiftPct: 12,
    unitNote: "misting and shade at transit shelters, 11:00-19:00; $90k per block; evaporative relief up to about 3 °C that weakens as humidity rises",
    deltas(h) {
      const s = mistShape(h.hour);
      if (s <= 0) return { dT: 0, dRh: 0, solarScale: 1 };
      const dryness = Math.min(1, Math.max(0.08, (95 - h.rh) / 55)); // evaporation stalls in wet air
      const dT = -3.0 * dryness * s;
      // Evaporative cooling conserves the wet bulb: the temperature drop converts to a
      // humidity rise along the same wet-bulb line, never above it and never past 95%.
      const dRh = Math.max(0, Math.min(95 - h.rh, rhForWetBulbC(h.tempC + dT, wetBulbC(h.tempC, h.rh)) - h.rh));
      return { dT, dRh, solarScale: 1 - 0.55 * s };
    },
  },
  centers: {
    id: "centers", costUsd: 40000, accessLiftPct: 25,
    unitNote: "extended cooling-center hours plus shuttle service; $40k per block per day; no change to the weather, a large change in who can reach cooling",
    deltas() {
      return { dT: 0, dRh: 0, solarScale: 1 };
    },
  },
  bundle: {
    id: "bundle", costUsd: 370000, accessLiftPct: 40,
    unitNote: "roofs, trees, misting shelters and cooling centers together; $370k per block (sum of the parts); temperature effects combined at 85% to discount overlap",
    deltas(h) {
      const s = dayShape(h.hour), m = mistShape(h.hour);
      const dryness = m > 0 ? Math.min(1, Math.max(0.08, (95 - h.rh) / 55)) : 0;
      const dTmist = -3.0 * dryness * m;
      const dTamb = 0.85 * (-1.4 * s - 2.1 * s - 0.3);
      const dRhMist = m > 0
        ? Math.max(0, rhForWetBulbC(h.tempC + dTmist, wetBulbC(h.tempC, h.rh)) - h.rh)
        : 0;
      const sScale = Math.min(1 - 0.45 * s, m > 0 ? 1 - 0.55 * m : 1);
      return {
        dT: dTamb + dTmist,
        dRh: Math.min(2 * s + dRhMist, Math.max(0, 95 - h.rh)),
        solarScale: sScale,
      };
    },
  },
};
export const INTERVENTION_IDS = Object.keys(INTERVENTIONS);

/**
 * Apply one intervention's deltas to one ambient hour, attenuated so the result is never
 * hotter than the baseline on any metric (see the section header). Returns the new ambient
 * hour plus the scale factor actually used (1 = full strength).
 */
export function applyDeltas(h, deltas) {
  const base = hourMetrics(h);
  for (let scale = 1; scale > 0.0005; scale *= 0.5) {
    const cand = {
      ...h,
      tempC: h.tempC + scale * deltas.dT,
      rh: Math.min(99, Math.max(1, h.rh + scale * deltas.dRh)),
      radiation: h.radiation * (1 + scale * (deltas.solarScale - 1)),
    };
    const m = hourMetrics(cand);
    if (m.hiF <= base.hiF + 1e-9 && m.twC <= base.twC + 1e-9 && m.wbgtC <= base.wbgtC + 1e-9) {
      return { hour: cand, scale };
    }
  }
  return { hour: { ...h }, scale: 0 }; // throttle to zero rather than warm the block
}

/** Apply an intervention to a whole day. */
export function applyIntervention(hours, id) {
  if (!Object.hasOwn(INTERVENTIONS, id)) throw new Error(`Unknown intervention: ${id}`);
  const iv = INTERVENTIONS[id];
  return hours.map((h) => ({ ...applyDeltas(h, iv.deltas(h)).hour }));
}

/* ------------------------------------------------------------------------------------------
 * 6. Comparator metrics
 * ---------------------------------------------------------------------------------------- */

function countWhere(day, pred) { let n = 0; for (const h of day) if (pred(h)) n++; return n; }

/**
 * Compare a baseline scored day with the same day after one intervention.
 * hoursCtx: { workload, acclimatized, clothing, residents, budgetUsd }.
 * "Heat-risk hours" = hours at or above NWS Extreme Caution (HI >= 90 °F);
 * "Danger hours" = hours at or above NWS Danger (HI >= 103 °F). The per-dollar
 * and per-resident payoff metrics count Danger hours, the band a cooling block
 * can plausibly push a hot hour below.
 */
export function compareIntervention(baseDay, ivHours, iv, ctx) {
  const after = scoreDay(ivHours);
  const peakBase = baseDay.reduce((a, h) => (h.hiF > a.hiF ? h : a));
  const peakAfter = after[peakBase.hour];
  const peakWbBase = baseDay.reduce((a, h) => (h.wbgtF > a.wbgtF ? h : a));
  const peakWbAfter = after[peakWbBase.hour];
  const riskBefore = countWhere(baseDay, (h) => h.hiF >= 90);
  const riskAfter = countWhere(after, (h) => h.hiF >= 90);
  const dangerBefore = countWhere(baseDay, (h) => h.hiF >= 103);
  const dangerAfter = countWhere(after, (h) => h.hiF >= 103);
  let workBefore = 0, workAfter = 0;
  for (let i = 0; i < 24; i++) {
    workBefore += workRestFor(effWbgtC(baseDay[i].wbgtC, ctx.clothing), ctx.workload, ctx.acclimatized).workPct * 0.6;
    workAfter += workRestFor(effWbgtC(after[i].wbgtC, ctx.clothing), ctx.workload, ctx.acclimatized).workPct * 0.6;
  }
  const dangerAvoided = dangerBefore - dangerAfter;
  const residents = Math.max(0, ctx.residents ?? 1500);
  return {
    id: iv.id, costUsd: iv.costUsd, accessLiftPct: iv.accessLiftPct,
    peakHiDropF: peakBase.hiF - peakAfter.hiF,
    peakHiDropC: peakBase.hiF / 1.8 - peakAfter.hiF / 1.8, // exact: a F drop is the same size in C degrees
    maxHiDropF: Math.max(...after.map((h, i) => baseDay[i].hiF - h.hiF)),
    peakWbgtDropF: peakWbBase.wbgtF - peakWbAfter.wbgtF,
    peakWbgtDropC: (peakWbBase.wbgtF - peakWbAfter.wbgtF) / 1.8,
    peakHiBeforeF: peakBase.hiF, peakHiAfterF: peakAfter.hiF, peakHour: peakBase.hour,
    peakWbgtBeforeF: peakWbBase.wbgtF, peakWbgtAfterF: peakWbAfter.wbgtF, peakWbgtHour: peakWbBase.hour,
    riskBefore, riskAfter, riskAvoided: riskBefore - riskAfter,
    dangerBefore, dangerAfter, dangerAvoided,
    workMinRestored: workAfter - workBefore,
    // Payoff metrics count Danger-band hours (NWS heat index >= 103 F), not the
    // >= 90 F risk count kept in riskAvoided - the names say so explicitly.
    residentDangerHoursAvoided: dangerAvoided * residents,
    dangerHoursAvoidedPer100k: iv.costUsd > 0 ? dangerAvoided / (iv.costUsd / 1e5) : dangerAvoided,
    affordable: ctx.budgetUsd == null || iv.costUsd <= ctx.budgetUsd,
    after,
  };
}

/**
 * The best-value affordable pick: most risk-hours avoided per $100k; ties (including the all-zero
 * case) go to the biggest temperature drop per $100k, then the cheaper option.
 */
export function recommendWithinBudget(rows) {
  const ok = rows.filter((r) => r.affordable);
  if (!ok.length) return null;
  const dropPer100k = (r) => ((r.peakHiDropF + r.peakWbgtDropF) / (r.costUsd / 1e5)) || 0;
  return ok.reduce((a, b) => {
    if (b.dangerHoursAvoidedPer100k > a.dangerHoursAvoidedPer100k + 1e-9) return b;
    if (b.dangerHoursAvoidedPer100k < a.dangerHoursAvoidedPer100k - 1e-9) return a;
    if (dropPer100k(b) > dropPer100k(a) + 1e-9) return b;
    if (dropPer100k(b) < dropPer100k(a) - 1e-9) return a;
    return b.costUsd < a.costUsd ? b : a;
  });
}

/** The single clothing-adjusted WBGT every consumer shares (comparator, windows, strip). */
export function effWbgtC(wbgtC, clothing) {
  return wbgtC + (Object.hasOwn(CLOTHING, clothing) ? CLOTHING[clothing] : 0);
}

/**
 * Safe outdoor-activity windows: the maximal runs of hours where the day stays below
 * NWS Extreme Caution (HI < 90) and below the workload's continuous-work screening WBGT.
 * @returns [{startHour, endHour}] endHour exclusive
 */
export function safeWindows(scoredDay, workload = "light", acclimatized = false, clothing = "work") {
  const ok = (h) => h.hiF < 90 && workRestFor(effWbgtC(h.wbgtC, clothing), workload, acclimatized).workPct === 100;
  const out = [];
  let start = null;
  for (const h of scoredDay) {
    if (ok(h) && start === null) start = h.hour;
    if (!ok(h) && start !== null) { out.push({ startHour: start, endHour: h.hour }); start = null; }
  }
  if (start !== null) out.push({ startHour: start, endHour: 24 });
  return out;
}

/* ------------------------------------------------------------------------------------------
 * 7. SHA-256 (FIPS 180-4) and canonical JSON, for the integrity-digest heat-action brief
 * ---------------------------------------------------------------------------------------- */

/** Deterministic JSON: object keys sorted recursively, arrays kept in order. */
export function canonicalJson(value) {
  const walk = (v, depth = 0) => {
    if (depth > 128) throw new TypeError("canonical JSON nesting too deep");
    if (v === null || typeof v !== "object") return v;
    if (Array.isArray(v)) return v.map((x) => walk(x, depth + 1));
    const out = Object.create(null); // a __proto__ key must not silently rewrite the prototype
    for (const k of Object.keys(v).sort()) out[k] = walk(v[k], depth + 1);
    return out;
  };
  return JSON.stringify(walk(value));
}

/** Small self-contained SHA-256 so exports keep their integrity digest with no dependency. */
export function sha256Hex(text) {
  const K = [
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
  ];
  const rr = (x, n) => (x >>> n) | (x << (32 - n));
  const bytes = [];
  if (typeof TextEncoder !== "undefined") {
    const u8 = new TextEncoder().encode(text);
    for (let i = 0; i < u8.length; i++) bytes.push(u8[i]);
  } else {
    const s = unescape(encodeURIComponent(text));
    for (let i = 0; i < s.length; i++) bytes.push(s.charCodeAt(i));
  }
  const bitLen = bytes.length * 8;
  bytes.push(0x80);
  while (bytes.length % 64 !== 56) bytes.push(0);
  const hi = Math.floor(bitLen / 4294967296);
  const lo = bitLen >>> 0;
  bytes.push((hi >>> 24) & 255, (hi >>> 16) & 255, (hi >>> 8) & 255, hi & 255);
  bytes.push((lo >>> 24) & 255, (lo >>> 16) & 255, (lo >>> 8) & 255, lo & 255);
  const H = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];
  const w = new Int32Array(64);
  for (let blk = 0; blk < bytes.length; blk += 64) {
    for (let i = 0; i < 16; i++) {
      w[i] = (bytes[blk + i * 4] << 24) | (bytes[blk + i * 4 + 1] << 16) | (bytes[blk + i * 4 + 2] << 8) | bytes[blk + i * 4 + 3];
    }
    for (let i = 16; i < 64; i++) {
      const s0 = rr(w[i - 15], 7) ^ rr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rr(w[i - 2], 17) ^ rr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) | 0;
    }
    let [a, b, c, d, e, f, g, h] = H;
    for (let i = 0; i < 64; i++) {
      const S1 = rr(e, 6) ^ rr(e, 11) ^ rr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const t1 = (h + S1 + ch + K[i] + w[i]) | 0;
      const S0 = rr(a, 2) ^ rr(a, 13) ^ rr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const t2 = (S0 + maj) | 0;
      h = g; g = f; f = e; e = (d + t1) | 0;
      d = c; c = b; b = a; a = (t1 + t2) | 0;
    }
    H[0] = (H[0] + a) | 0; H[1] = (H[1] + b) | 0; H[2] = (H[2] + c) | 0; H[3] = (H[3] + d) | 0;
    H[4] = (H[4] + e) | 0; H[5] = (H[5] + f) | 0; H[6] = (H[6] + g) | 0; H[7] = (H[7] + h) | 0;
  }
  return H.map((x) => (x >>> 0).toString(16).padStart(8, "0")).join("");
}

/* ------------------------------------------------------------------------------------------
 * 8. The integrity-digest heat-action brief (JSON + Markdown + CSV), and paste-back verification
 * ---------------------------------------------------------------------------------------- */

export const BRIEF_SCHEMA = "heatwise-brief/1";
export const BRIEF_DISCLAIMERS = [
  "Planning model with disclosed unit rates; no measured city telemetry.",
  "Screening estimates, not medical advice. In a heat emergency call 911.",
  "WBGT and heat-index values are estimates from standard formulas; OSHA recommends an on-site WBGT meter for the most accurate assessment.",
  "The SHA-256 integrity digest detects accidental edits or truncation; it is not a cryptographic signature and does not prove authorship.",
];

/** Assemble the report payload from a comparator run. Pure data, no DOM. */
export function buildBriefPayload({ scenarioId, spec, ctx, baseline, rows, recommendedId }) {
  const r = (v, d = 2) => (Number.isFinite(v) ? Math.round(v * 10 ** d) / 10 ** d : null);
  return {
    schema: BRIEF_SCHEMA,
    generatedUtc: new Date().toISOString(),
    planningModel: true,
    disclaimers: BRIEF_DISCLAIMERS,
    place: LAB_PLACE.name,
    scenario: { id: scenarioId, peakC: r(spec.peakC, 1), minC: r(spec.minC, 1), dewpointC: r(spec.dewpointC, 1) },
    context: {
      workload: ctx.workload, acclimatized: !!ctx.acclimatized, clothing: ctx.clothing || "work",
      vulnerableResidents: Math.round(ctx.residents ?? 1500),
      budgetUsd: ctx.budgetUsd ?? null,
    },
    baseline: {
      peakHeatIndexF: r(baseline.reduce((a, h) => (h.hiF > a.hiF ? h : a)).hiF, 1),
      peakWbgtF: r(baseline.reduce((a, h) => (h.wbgtF > a.wbgtF ? h : a)).wbgtF, 1),
      riskHoursGe90: baseline.filter((h) => h.hiF >= 90).length,
      dangerHoursGe103: baseline.filter((h) => h.hiF >= 103).length,
    },
    interventions: rows.map((m) => ({
      id: m.id, costUsd: m.costUsd,
      peakHeatIndexDropF: r(m.peakHiDropF, 1), peakWbgtDropF: r(m.peakWbgtDropF, 1),
      riskHoursAvoided: m.riskAvoided, dangerHoursAvoided: m.dangerAvoided,
      workMinutesRestored: r(m.workMinRestored, 0),
      accessLiftPct: m.accessLiftPct,
      dangerHoursAvoidedPer100k: r(m.dangerHoursAvoidedPer100k, 3),
      residentDangerHoursAvoided: Math.round(m.residentDangerHoursAvoided),
      affordableInBudget: m.affordable,
    })),
    recommendedId: recommendedId ?? null,
  };
}

/** Sign a brief payload: canonical bytes hashed, digest embedded beside the payload. */
export function signBrief(payload) {
  const body = { schema: BRIEF_SCHEMA, ...payload };
  const canonical = canonicalJson(body);
  body.integrity = { algorithm: "SHA-256", canonicalJsonSha256: sha256Hex(canonical) };
  return { json: JSON.stringify(body, null, 2), canonical, sha256: body.integrity.canonicalJsonSha256 };
}

/** Re-verify a digest-stamped brief from its object or JSON text; any payload change is caught. */
export function verifyBrief(reportOrJson) {
  let report = reportOrJson;
  if (typeof reportOrJson === "string") {
    try { report = JSON.parse(reportOrJson); }
    catch { return { valid: false, reason: "report is not valid JSON", expectedSha: null, actualSha: null }; }
  }
  if (!report || typeof report !== "object") {
    return { valid: false, reason: "report payload is missing", expectedSha: null, actualSha: null };
  }
  const integrity = report.integrity;
  if (!integrity || integrity.algorithm !== "SHA-256" || typeof integrity.canonicalJsonSha256 !== "string") {
    return { valid: false, reason: "report carries no SHA-256 integrity digest", expectedSha: null, actualSha: null };
  }
  const body = { ...report };
  delete body.integrity;
  let actual;
  try { actual = sha256Hex(canonicalJson(body)); }
  catch (e) { return { valid: false, reason: "payload cannot be canonicalized safely: " + e.message, expectedSha: integrity.canonicalJsonSha256, actualSha: null }; }
  const expected = integrity.canonicalJsonSha256;
  if (!/^[0-9a-f]{64}$/.test(expected)) {
    return { valid: false, reason: "embedded digest is malformed", expectedSha: expected, actualSha: actual };
  }
  return {
    valid: actual === expected,
    reason: actual === expected ? "integrity digest matches the canonical payload" : "payload does not match the embedded digest (tampering or truncation)",
    expectedSha: expected, actualSha: actual,
  };
}

/* ---- CSV: spreadsheet-formula-injection safe ---- */

/**
 * A text cell starting with =, +, - or @ is executed as a formula on spreadsheet import, and
 * leading whitespace or control characters can smuggle the same effect. Prefixing a single
 * quote marks the cell as text in every common spreadsheet reader.
 */
export function csvTextCell(value) {
  const s = String(value ?? "");
  if (s === "") return "";
  let out = s.replace(/"/g, '""');
  if (/^[\s\u0085\u180E\u200B\u200C\u200D\u2060\uFEFF]*[=+\-@\t\r\uFF1D\uFF0B\uFF0D\uFF20]/.test(out)) out = "'" + out;
  if (/[\r\n"]/.test(s) || s.includes(",") || out !== s) out = `"${out}"`;
  return out;
}

const fmtNum = (v, d = 1) => (Number.isFinite(v) ? v.toFixed(d) : "");

/** One CSV row per intervention, for the comparator table. */
export function comparatorCsv(rows, labelFor) {
  const header = "intervention,cost_usd,peak_hi_drop_f,peak_wbgt_drop_f,risk_hours_ge90_avoided,danger_hours_ge103_avoided,work_min_restored,access_lift_pct,danger_hours_ge103_avoided_per_100k,resident_danger_hours_avoided";
  const lines = [header];
  for (const m of rows) {
    lines.push([
      csvTextCell(labelFor(m.id)), String(m.costUsd), fmtNum(m.peakHiDropF), fmtNum(m.peakWbgtDropF),
      String(m.riskAvoided), String(m.dangerAvoided), fmtNum(m.workMinRestored, 0),
      String(m.accessLiftPct), fmtNum(m.dangerHoursAvoidedPer100k, 3), String(Math.round(m.residentDangerHoursAvoided)),
    ].join(","));
  }
  return lines.join("\n") + "\n";
}

const mdEsc = (v) => String(v ?? "").replace(/\|/g, "\\|").replace(/\r?\n/g, " ");

/** Markdown version of the brief, with the integrity digest in the footer. */
export function briefMarkdown(payload, labels) {
  const L = labels;
  const lines = [];
  lines.push(`# ${mdEsc(L.title)}`);
  lines.push("");
  for (const d of payload.disclaimers) lines.push(`> ${mdEsc(d)}`);
  lines.push("");
  lines.push(`## ${L.scenario}`);
  lines.push("");
  lines.push(`- ${L.place}: ${mdEsc(payload.place)} · ${L.generated}: ${mdEsc(payload.generatedUtc)}`);
  lines.push(`- ${L.dayShape}: ${mdEsc(L.dayNames[payload.scenario.id] || payload.scenario.id)}, peak ${payload.scenario.peakC} °C, overnight low ${payload.scenario.minC} °C, dew point ${payload.scenario.dewpointC} °C`);
  lines.push(`- ${L.ctx}: ${mdEsc(L.workloads[payload.context.workload] || payload.context.workload)}, ${payload.context.acclimatized ? mdEsc(L.accl) : mdEsc(L.notAccl)}, ${mdEsc(L.residents)} ${payload.context.vulnerableResidents}`);
  lines.push("");
  lines.push(`## ${L.comparison}`);
  lines.push("");
  lines.push(`| ${mdEsc(L.thName)} | ${mdEsc(L.thCost)} | ${mdEsc(L.thPeakHi)} | ${mdEsc(L.thPeakWbgt)} | ${mdEsc(L.thRisk)} | ${mdEsc(L.thDanger)} | ${mdEsc(L.thWork)} | ${mdEsc(L.thAccess)} | ${mdEsc(L.thPer)} |`);
  lines.push("| --- | --- | --- | --- | --- | --- | --- | --- | --- |");
  for (const m of payload.interventions) {
    lines.push(`| ${mdEsc(L.scenarioNames[m.id] || m.id)} | $${m.costUsd.toLocaleString("en-US")} | ${m.peakHeatIndexDropF} | ${m.peakWbgtDropF} | ${m.riskHoursAvoided} | ${m.dangerHoursAvoided} | ${m.workMinutesRestored} | ${m.accessLiftPct}% | ${m.dangerHoursAvoidedPer100k} |`);
  }
  lines.push("");
  if (payload.recommendedId) lines.push(`${L.recommended}: ${mdEsc(L.scenarioNames[payload.recommendedId] || payload.recommendedId)}`);
  lines.push("");
  lines.push("## Integrity");
  lines.push("");
  lines.push("- Algorithm: SHA-256 over canonical JSON (key-sorted, byte-deterministic)");
  lines.push(`- Digest: ${payload.integrity?.canonicalJsonSha256 || "none"}`);
  lines.push("- Scope: a checksum that detects accidental edits or truncation; not a signature, there is no secret key, and it does not prove authorship.");
  lines.push("- Replay: recompute canonical JSON of the payload without the integrity block and compare digests.");
  lines.push("");
  return lines.join("\n");
}

/* ------------------------------------------------------------------------------------------
 * 9. URL-hash scenario bookmarking (#heat=...)
 * ---------------------------------------------------------------------------------------- */

const HASH_PREFIX = "#heat=";
const b64urlEncode = (text) => {
  const b64 = typeof Buffer !== "undefined"
    ? Buffer.from(text, "utf8").toString("base64")
    : btoa(unescape(encodeURIComponent(text)));
  return b64.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};
const b64urlDecode = (text) => {
  const b64 = String(text).replace(/-/g, "+").replace(/_/g, "/");
  if (typeof Buffer !== "undefined") return Buffer.from(b64, "base64").toString("utf8");
  return decodeURIComponent(escape(atob(b64)));
};

/** Whitelisted bookmark fields with the same clamp ranges the UI enforces. */
const HASH_LIMITS = {
  scenario: { kind: "enum", values: [...Object.keys(SCENARIOS), "custom"] },
  peakF: { kind: "num", range: CUSTOM_RANGES.peakF },
  dewF: { kind: "num", range: CUSTOM_RANGES.dewF },
  nightDropF: { kind: "num", range: CUSTOM_RANGES.nightDropF },
  budgetK: { kind: "num", range: CUSTOM_RANGES.budgetK },
  residents: { kind: "num", range: CUSTOM_RANGES.residents },
  workload: { kind: "enum", values: Object.keys(WORKLOADS) },
  acclimatized: { kind: "bool" },
  sel: { kind: "enum", values: INTERVENTION_IDS },
};

/**
 * Encode the lab's shareable state as a #heat= fragment. Accepts both a flat state
 * and the live lab object, where the custom-day sliders sit under `custom` and the
 * intervention selection is a Set - either shape produces the same fragment.
 */
export function encodeHeatHash(state) {
  const raw = state || {};
  const s = (raw.custom && typeof raw.custom === "object") ? { ...raw, ...raw.custom } : raw;
  const compact = { v: 1 };
  for (const [k, lim] of Object.entries(HASH_LIMITS)) {
    if (lim.kind === "enum" && lim.values.includes(s[k])) compact[k] = s[k];
    if (lim.kind === "num" && typeof s[k] === "number" && Number.isFinite(s[k])) {
      compact[k] = Math.round(Math.min(lim.range[1], Math.max(lim.range[0], s[k])) * 100) / 100;
    }
    if (lim.kind === "bool") compact[k] = !!s[k];
  }
  const selList = Array.isArray(s.selected) ? s.selected
    : (s.selected && typeof s.selected[Symbol.iterator] === "function" ? [...s.selected] : null);
  if (selList) {
    const wanted = new Set(selList.filter((id) => INTERVENTION_IDS.includes(id)));
    const ids = INTERVENTION_IDS.filter((id) => wanted.has(id));
    if (ids.length) compact.on = ids;
  }
  return HASH_PREFIX + b64urlEncode(JSON.stringify(compact));
}

/** Decode a #heat= fragment. Null on any malformed input; values come out clamped. */
export function decodeHeatHash(hash) {
  if (typeof hash !== "string" || !hash.startsWith(HASH_PREFIX)) return null;
  const payload = hash.slice(HASH_PREFIX.length);
  if (!/^[A-Za-z0-9_-]{8,4000}$/.test(payload)) return null;
  let compact;
  try { compact = JSON.parse(b64urlDecode(payload)); } catch { return null; }
  if (!compact || compact.v !== 1 || Array.isArray(compact)) return null;
  const out = {};
  for (const [k, lim] of Object.entries(HASH_LIMITS)) {
    if (lim.kind === "enum" && lim.values.includes(compact[k])) out[k] = compact[k];
    if (lim.kind === "num" && typeof compact[k] === "number" && Number.isFinite(compact[k])) {
      out[k] = Math.min(lim.range[1], Math.max(lim.range[0], compact[k]));
    }
    if (lim.kind === "bool" && typeof compact[k] === "boolean") out[k] = compact[k];
  }
  if (Array.isArray(compact.on)) {
    const wanted = new Set(compact.on.filter((id) => INTERVENTION_IDS.includes(id)));
    const ids = INTERVENTION_IDS.filter((id) => wanted.has(id));
    if (ids.length) out.selected = ids;
  }
  return out;
}

/* ------------------------------------------------------------------------------------------
 * 10. In-page deterministic self-tests (the same engine the brief and chart use)
 * ---------------------------------------------------------------------------------------- */

export function runSelfTests() {
  const results = [];
  const check = (id, name, fn) => {
    try { results.push({ id, name, pass: true, detail: String(fn() ?? "ok").slice(0, 140) }); }
    catch (err) { results.push({ id, name, pass: false, detail: String((err && err.message) || err).slice(0, 140) }); }
  };
  const must = (cond, fail, ok = "ok") => { if (!cond) throw new Error(fail); return ok; };

  check("sha256-empty", "SHA-256 FIPS 180-4 vector: empty message", () =>
    must(sha256Hex("") === "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855", "digest mismatch", "digest matches"));
  check("sha256-abc", "SHA-256 FIPS 180-4 vector: 'abc'", () =>
    must(sha256Hex("abc") === "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad", "digest mismatch", "digest matches"));
  check("sha256-448", "SHA-256 FIPS 180-4 vector: 448-bit message", () =>
    must(sha256Hex("abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq") ===
      "248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1", "digest mismatch", "digest matches"));
  check("hi-anchors", "Rothfusz heat index hits NOAA chart anchors", () =>
    must(Math.round(heatIndexF(96, 65)) === 121 && Math.round(heatIndexF(90, 50)) === 95, "anchor mismatch", "121 F and 95 F exact"));
  check("tw-bound", "Wet bulb never exceeds the dry bulb (RH 5..99, T -20..50)", () => {
    for (let t = -20; t <= 50; t += 5) for (let rh = 5; rh <= 99; rh += 1) {
      if (wetBulbC(t, rh) > t + 1e-9) return must(false, `Tw ${wetBulbC(t, rh)} > T ${t} at RH ${rh}`);
    }
    return "grid clean";
  });
  check("tw-saturation", "Near saturation the wet bulb approaches the dry bulb", () =>
    must(Math.abs(wetBulbC(30, 98) - 30) < 0.3, "saturated Tw off dry bulb", `Tw(30,98)=${wetBulbC(30, 98).toFixed(2)}`));
  check("wbgt-sane", "Every scenario hour keeps WBGT finite and inside physical bounds", () => {
    for (const id of INTERVENTION_IDS) for (const sc of Object.keys(SCENARIOS)) {
      const day = applyIntervention(scenarioHours(scenarioSpec(sc)), id).map(hourMetrics);
      for (const m of day) if (!Number.isFinite(m.wbgtC) || m.wbgtC < 0 || m.wbgtC > 70) return must(false, `${sc}/${id}`);
    }
    return "15 runs finite";
  });
  check("non-worsening", "No intervention ever makes a modeled hour hotter (HI, Tw, WBGT)", () => {
    for (const sc of Object.keys(SCENARIOS)) {
      const base = scenarioHours(scenarioSpec(sc)).map(hourMetrics);
      for (const id of INTERVENTION_IDS) {
        const after = applyIntervention(scenarioHours(scenarioSpec(sc)), id).map(hourMetrics);
        for (let h = 0; h < 24; h++) {
          if (after[h].hiF > base[h].hiF + 1e-9 || after[h].twC > base[h].twC + 1e-9 || after[h].wbgtC > base[h].wbgtC + 1e-9) {
            return must(false, `${sc}/${id} hour ${h}`);
          }
        }
      }
    }
    return "360 hour checks";
  });
  check("csv-injection", "CSV cells escape formula injection and quoting", () =>
    must(csvTextCell("=SUM(1,2)") === '"\'=SUM(1,2)"' && csvTextCell("+cmd") === '"\'+cmd"' &&
      csvTextCell('say "hi"') === '"say ""hi"""' && csvTextCell("plain") === "plain" &&
      csvTextCell("\uFF1D1+1") === "\"'\uFF1D1+1\"" && csvTextCell("\uFF0B1") === "\"'\uFF0B1\"" &&
      csvTextCell("\uFF0D2") === "\"'\uFF0D2\"" && csvTextCell("\uFF20x") === "\"'\uFF20x\"",
      "escape failure", "formula cells prefixed"));
  check("tamper", "Integrity digest verifies a clean brief and fails after one field is edited", () => {
    const spec = scenarioSpec("monsoon");
    const base = scoreDay(scenarioHours(spec));
    const row = compareIntervention(base, applyIntervention(scenarioHours(spec), "trees"), INTERVENTIONS.trees, { workload: "moderate" });
    const signed = signBrief(buildBriefPayload({ scenarioId: "monsoon", spec, ctx: { workload: "moderate" }, baseline: base, rows: [row] }));
    if (!verifyBrief(signed.json).valid) return must(false, "intact brief failed verify");
    const tampered = JSON.parse(signed.json);
    tampered.interventions[0].riskHoursAvoided = 99;
    return must(!verifyBrief(tampered).valid, "tampered brief passed verify", "edit caught");
  });
  check("bookmark", "#heat= bookmark round-trips and rejects corruption", () => {
    const s = { scenario: "custom", custom: { peakF: 112, dewF: 78, nightDropF: 8 }, selected: new Set(["trees", "mist"]), sel: "trees", budgetK: 200, residents: 1800, workload: "heavy", acclimatized: true };
    const d = decodeHeatHash(encodeHeatHash(s));
    if (!d || d.scenario !== "custom" || d.peakF !== 112 || d.dewF !== 78 || d.nightDropF !== 8 || d.budgetK !== 200 || d.sel !== "trees" || !d.acclimatized || !Array.isArray(d.selected) || d.selected.length !== 2) return must(false, "round-trip drift");
    return must(decodeHeatHash("#heat=%%%notb64") === null && decodeHeatHash("#heat=" + b64urlEncode('{"v":9}')) === null, "corrupt hash accepted", "junk rejected");
  });
  check("nws-edges", "NWS band edges: 80/90/103/125 F land exactly", () =>
    must(nwsBand(79.9) === "below" && nwsBand(80) === "caution" && nwsBand(89.9) === "caution" &&
      nwsBand(90) === "extremeCaution" && nwsBand(102.9) === "extremeCaution" && nwsBand(103) === "danger" &&
      nwsBand(124.9) === "danger" && nwsBand(125) === "extremeDanger", "edge mismatch", "all 4 edges exact"));
  check("workrest-table", "ACGIH work/rest cells match the published screening values", () =>
    must(WORK_REST.tlv.light[100] === 31.0 && WORK_REST.tlv.moderate[75] === 29.0 &&
      WORK_REST.tlv.heavy[50] === 29.0 && WORK_REST.tlv.veryHeavy[25] === 30.0 &&
      WORK_REST.al.light[50] === 29.5 && WORK_REST.al.moderate[25] === 29.0 &&
      WORK_REST.al.heavy[75] === 24.0 && WORK_REST.al.veryHeavy[50] === 24.5, "table mismatch", "8 cells match"));
  check("workrest-caps", "Work/rest caps workloads with no screening value and floors at rest", () =>
    must(workRestFor(20, "veryHeavy", true).workPct === 50 && workRestFor(31, "heavy", true).workPct === 0 &&
      workRestFor(24, "light", false).workPct === 100, "cap logic wrong", "caps + floors correct"));
  check("hydration", "NIOSH cup rule: a full work hour is 3-4 cups, capped at 48 oz/h, rest floors at 1", () =>
    must(hourHydration(100).cupsLow === 3 && hourHydration(100).cupsHigh === 4 && hourHydration(50).cupsHigh === 2 && hourHydration(0).cupsLow === 1, "cup math wrong", "3-4 cups/h, 1 at rest"));
  check("scenario-day", "Each preset produces 24 finite hours in its stated envelope", () => {
    for (const sc of Object.keys(SCENARIOS)) {
      const hs = scenarioHours(scenarioSpec(sc));
      if (hs.length !== 24 || hs.some((h) => !Number.isFinite(h.tempC) || h.rh < 1 || h.rh > 100)) return must(false, sc);
    }
    return "3 x 24 hours";
  });
  check("budget", "Budget filter only recommends interventions the budget can pay for", () => {
    const spec = scenarioSpec("extreme");
    const base = scoreDay(scenarioHours(spec));
    const rows = INTERVENTION_IDS.map((id) => compareIntervention(base, applyIntervention(scenarioHours(spec), id), INTERVENTIONS[id], { workload: "moderate", budgetUsd: 100000 }));
    const rec = recommendWithinBudget(rows);
    return must(rec && rec.costUsd <= 100000 && rec.id === "trees", `picked ${rec && rec.id}`, "picked trees");
  });
  check("canonical", "Canonical JSON is key-sorted and byte-stable regardless of input order", () =>
    must(canonicalJson({ b: 1, a: { d: [3, 2], c: 0 } }) === '{"a":{"c":0,"d":[3,2]},"b":1}', "order drift", "byte-stable"));
  check("hi-vs-temp", "On the humid scenario the heat index outruns air temperature at the peak", () => {
    const base = scoreDay(scenarioHours(scenarioSpec("monsoon")));
    const peak = base.reduce((a, h) => (h.hiF > a.hiF ? h : a));
    return must(peak.hiF > cToF(peak.tempC) + 4, `HI ${peak.hiF.toFixed(0)} vs air ${cToF(peak.tempC).toFixed(0)}`,
      `HI ${peak.hiF.toFixed(0)} vs air ${cToF(peak.tempC).toFixed(0)}`);
  });
  check("access-cap", "Cooling-access lift stays inside 0-95% across every intervention", () =>
    must(INTERVENTION_IDS.every((id) => INTERVENTIONS[id].accessLiftPct >= 0 && INTERVENTIONS[id].accessLiftPct <= 95), "access out of range", "all lifts in range"));
  check("windows", "Safe-activity windows are ordered, inside the day, and never overlap", () => {
    const wins = safeWindows(scoreDay(scenarioHours(scenarioSpec("night"))), "light", false);
    for (let i = 0; i < wins.length; i++) {
      if (!(wins[i].startHour < wins[i].endHour && wins[i].endHour <= 24)) return must(false, "bad window");
      if (i && wins[i].startHour <= wins[i - 1].endHour) return must(false, "overlap");
    }
    return `${wins.length} windows`;
  });

  return results;
}
