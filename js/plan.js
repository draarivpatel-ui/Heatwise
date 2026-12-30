// HeatWise coach plan + historical replay helpers. Pure functions (no DOM), shared by the app and the tests.
//  - replayHours(): turns the archived Phoenix Sky Harbor record day (June 26, 1990) into the same hourly
//    weather objects the forecast path produces, so the normal plan view can show it.
//  - assessWindow(): the decision for one candidate window (fits, shorten, halt, overLimit, noFit, unavailable).
//  - planOrigin(): where the rendered plan's data came from (replay, sample, fresh, saved, ...).
//  - coachPlan(): the one-page practice plan for one local calendar day (flag timeline, safest window).
//  - coachPlanText(): the same plan as plain text for sharing (text message, email, team chat).
import { bestWindow, hourAllowed, localHour, cToF, SEVERITY } from "./heat.js";

/** Where and what the replay is (data: data/validation/replay-phx-1990-06-26.json). */
export const REPLAY = {
  id: "phx-1990-06-26",
  file: "replay-phx-1990-06-26.json",
  place: { name: "Phoenix Sky Harbor International Airport (KPHX)", lat: 33.4343, lon: -112.0116, tz: "America/Phoenix" },
  day: "1990-06-26",
};

/**
 * Archived rows [epochMs, tempF, dewF, rh, windKt, radiation W/m², pressure hPa] -> hourly weather
 * in the app's format. Same conversion as validation.js replayDay(), so both give identical WBGT.
 */
export function replayHours(day) {
  return day.rows.map(([t, tF, , rh, kt, rad, p]) => ({
    t, tempC: ((tF - 32) * 5) / 9, rh, radiation: rad, wind10: kt * 0.514444, pressure: p, src: "replay",
  }));
}

/**
 * The decision for one candidate window, before any time is shown.
 * `scored` = hours from scoreHours(); `candidate` = {start, end} inclusive indices into `scored`
 * (the shape bestWindow() returns), or null when no complete run exists.
 * Returns {status, worst, cap, recommended} where status is one of:
 *   "fits"        the window works as-is; `recommended` = {startT, endT} and `worst` = the worst hour
 *   "shorten"     AIA cap above zero but below the requested duration; `cap` = maxHours
 *   "halt"        AIA black zone (cap 0): no outdoor workouts
 *   "overLimit"   OSHA/NIOSH: the worst hour's margin is positive (over the limit)
 *   "noFit"       no candidate window exists (missing candidate)
 *   "unavailable" the slice is incomplete, nonfinite or nonconsecutive
 * These are app screening results, never clearance or new medical rules.
 */
export function assessWindow(scored, candidate, { guideline = "aia", duration = 2 } = {}) {
  if (!candidate) return { status: "noFit", worst: null, cap: null, recommended: null };
  const { start, end } = candidate;
  if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end >= scored.length || end < start) {
    return { status: "unavailable", worst: null, cap: null, recommended: null };
  }
  const slice = scored.slice(start, end + 1);
  // Every hour must be finite and consecutive; a gap breaks the run.
  for (let i = 0; i < slice.length; i++) {
    const h = slice[i];
    if (!Number.isFinite(h.t) || !Number.isFinite(h.margin) || !Number.isFinite(h.wbgt)) {
      return { status: "unavailable", worst: null, cap: null, recommended: null };
    }
    if (i > 0 && h.t - slice[i - 1].t !== 3600e3) {
      return { status: "unavailable", worst: null, cap: null, recommended: null };
    }
  }
  const worst = slice.reduce((a, b) => (b.margin > a.margin ? b : a));
  if (guideline === "aia") {
    // The cap is the smallest maxHours across the slice (the strictest hour governs).
    const cap = slice.reduce((a, h) => Math.min(a, h.maxHours ?? Infinity), Infinity);
    if (cap === 0) return { status: "halt", worst, cap: 0, recommended: null };
    if (duration > cap) return { status: "shorten", worst, cap, recommended: null };
    return {
      status: "fits", worst, cap,
      recommended: { startT: slice[0].t, endT: slice[slice.length - 1].t + 3600e3 },
    };
  }
  // OSHA/NIOSH work mode: a positive worst margin means over the limit.
  if (worst.margin > 0) return { status: "overLimit", worst, cap: null, recommended: null };
  return {
    status: "fits", worst, cap: null,
    recommended: { startT: slice[0].t, endT: slice[slice.length - 1].t + 3600e3 },
  };
}

/**
 * Where the rendered plan's data came from. Pure: reads only the data object and the clock.
 * Returns one of: "replay", "sample", "sampleFallback" (sample shown because a lookup failed),
 * "fresh" (just fetched), "saved" (served from the cache within the reuse window),
 * "savedAfterError" (saved copy standing in because the live request failed).
 */
export function planOrigin(data, now = Date.now()) {
  if (!data) return "sample";
  if (data.isReplay) return "replay";
  if (data.isSample) return data.fallbackFor ? "sampleFallback" : "sample";
  if (data.cacheFallback) return "savedAfterError";
  if (data.cachedAt && now - data.cachedAt <= 30 * 60e3) return "saved";
  return "fresh";
}

const keyFmt = new Map();
/** Local calendar day ("YYYY-MM-DD") of an instant in a time zone. */
export function dayKey(t, tz) {
  const k = tz || "UTC";
  if (!keyFmt.has(k)) {
    try { keyFmt.set(k, new Intl.DateTimeFormat("en-CA", { timeZone: k, year: "numeric", month: "2-digit", day: "2-digit" })); }
    catch { keyFmt.set(k, new Intl.DateTimeFormat("en-CA", { timeZone: "UTC", year: "numeric", month: "2-digit", day: "2-digit" })); }
  }
  return keyFmt.get(k).format(new Date(t));
}

/** The local days covered by a list of hours, in order, with how many hours each has. */
export function planDays(hours, tz) {
  const out = [];
  for (const h of hours) {
    const k = dayKey(h.t, tz);
    if (!out.length || out[out.length - 1].key !== k) out.push({ key: k, first: h.t, n: 0 });
    out[out.length - 1].n++;
  }
  return out;
}

/**
 * One-page plan for one local day.
 * @param scored  hours from scoreHours()
 * @param opts    { tz, day: "YYYY-MM-DD", duration, earliest, latest, guideline }
 * @returns { day, rows, dayRows, best:{startT,endT}|null, window:[], worst, peak, levels, flagHours,
 *   decision:{status,worst,cap,recommended}, partial }
 *   rows = the day's hours inside the practice hours (all of the day's hours if none are);
 *   levels = the levels that occur in rows, least to most severe.
 *   best = the raw minimax winner (kept for diagnostics); decision = the app screening result
 *   for that winner (only decision.status === "fits" carries a recommended interval).
 */
export function coachPlan(scored, { tz, day, duration = 2, earliest = 6, latest = 21, guideline = "aia" }) {
  const dayRows = scored.filter((h) => dayKey(h.t, tz) === day);
  const allowed = (h) => hourAllowed(localHour(h.t, tz), earliest, latest);
  const inHours = dayRows.filter(allowed);
  const rows = inHours.length ? inHours : dayRows;
  const b = bestWindow(dayRows, duration, allowed);
  const window = b ? dayRows.slice(b.start, b.end + 1) : [];
  const maxBy = (arr) => arr.reduce((a, h) => (h.margin > a.margin ? h : a));
  const worst = window.length ? maxBy(window) : null;
  const peak = rows.length ? maxBy(rows) : null;
  const levels = [...new Set(rows.map((h) => h.level))].sort((a, c) => SEVERITY[a] - SEVERITY[c]);
  const flagHours = {};
  for (const h of rows) flagHours[h.level] = (flagHours[h.level] || 0) + 1;
  const decision = assessWindow(dayRows, b, { guideline, duration });
  return {
    day, rows, dayRows, window, worst, peak, levels, flagHours, decision,
    best: b ? { startT: dayRows[b.start].t, endT: dayRows[b.end].t + 3600e3 } : null,
    partial: dayRows.length < 24,
  };
}

/**
 * Plain-text version of the plan (for the Share button). `S` = STRINGS[lang]; `f` supplies
 * locale-specific formatting: { date(ms), time(ms), place, activity, guideline, aia:boolean, url, replay:boolean,
 *   duration, origin:string, originNote:string|null }.
 * Leads with the decision (plan.decision) before any time; only a "fits" decision shows a recommended interval.
 */
export function coachPlanText(plan, S, f) {
  const L = [];
  L.push(`${S.sheetTitle} - ${f.date(plan.rows[0]?.t ?? Date.now())}`);
  if (f.originNote) L.push(f.originNote);
  L.push(`${S.sheetPlace}: ${f.place}`);
  L.push(`${S.sheetActivity}: ${f.activity} · ${f.guideline} · ${f.duration} h`);
  const dec = plan.decision;
  if (dec && dec.status === "fits" && dec.recommended) {
    const w = dec.worst;
    L.push(`${S.sheetWindow}: ${f.time(dec.recommended.startT)} - ${f.time(dec.recommended.endT)} (${S.worstHour}: ${S["level_" + w.level]}, WBGT ${cToF(f.aia ? w.wbgt : w.effWbgt).toFixed(1)}°F)`);
    const rule = f.aia ? S["aia_" + w.level] : S["adv_" + w.level];
    L.push(`→ ${rule}`);
  } else if (dec && dec.status === "halt") {
    L.push(`${S.sheetWindow}: ${S.decisionHalt}`);
    if (dec.worst) L.push(`→ ${f.aia ? S["aia_" + dec.worst.level] : S["adv_" + dec.worst.level]}`);
  } else if (dec && dec.status === "shorten") {
    L.push(`${S.sheetWindow}: ${S.decisionShorten(dec.cap)}`);
  } else if (dec && dec.status === "overLimit") {
    L.push(`${S.sheetWindow}: ${S.decisionOverLimit}`);
    if (dec.worst) L.push(`→ ${f.aia ? S["aia_" + dec.worst.level] : S["adv_" + dec.worst.level]}`);
  } else if (dec && dec.status === "noFit") {
    L.push(`${S.sheetWindow}: ${S.decisionNoFit}`);
  } else if (dec && dec.status === "unavailable") {
    L.push(`${S.sheetWindow}: ${S.decisionUnavailable}`);
  } else {
    L.push(`${S.sheetWindow}: ${S.sheetNoWindow}`);
  }
  L.push(`${S.sheetTimeline}:`);
  for (const h of plan.rows) L.push(`  ${f.time(h.t)}  ${S["level_" + h.level]}  ${cToF(f.aia ? h.wbgt : h.effWbgt).toFixed(1)}°F`);
  L.push(`${S.sheetWater}: ${S.waterLine(f.water)}`);
  L.push(`${S.sheetChecklist}: ${S.sheetCheck1} ${S.sheetCheck2} ${S.sheetCheck3}`);
  L.push(S.signsRule);
  L.push(S.sheetMeasure);
  if (f.url) L.push(f.url);
  return L.join("\n");
}
