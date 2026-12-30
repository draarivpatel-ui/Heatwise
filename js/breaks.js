// HeatWise break-time and export helpers. Pure functions (no DOM), shared by the app and the tests.
//  - restBreakRule(): the AIA rest-break rule for one WBGT zone (minutes of rest per minutes of activity).
//  - hourBreaks(): per-hour water + rest guidance for the interactive break timeline.
//  - planCsv(): the 48-hour plan as a formula-injection-safe CSV string for spreadsheet export.
import { cToF, AIA_MAX_HOURS } from "./heat.js";

/**
 * AIA Article 43 rest-break minimums per WBGT zone.
 * Returns { restMin, activityMin } meaning "at least {restMin} min rest every {activityMin} min of activity",
 * or null when the zone states no fixed ratio (green: "at least 3 min every 20" is the floor).
 * Source: AIA Article 43 sports-medicine table as quoted in js/i18n.js aia_* strings.
 */
export function restBreakRule(level) {
  switch (level) {
    case "green":  return { restMin: 3, activityMin: 20 };
    case "yellow": return { restMin: 4, activityMin: 20 };
    case "orange": return { restMin: 4, activityMin: 15 };
    case "red":    return { restMin: 5, activityMin: 15 };
    case "black":  return null; // no outdoor workouts; no work/rest ratio applies
    default:       return null;
  }
}

/**
 * Per-hour break guidance for the interactive timeline.
 * @param scored  hours from scoreHours()
 * @param opts    { guideline: "aia"|"osha", duration }
 * @returns array of { t, level, water: boolean, rest: string|null, note: string|null }
 *   water  - true when NIOSH's 1-cup-per-15-20-min rule applies (always during activity)
 *   rest   - a machine key for the rest rule: "rest_3_20" | "rest_4_20" | "rest_4_15" | "rest_5_15" | null
 *   note   - a machine key for a special note: "noOutdoor" (black) | "overLimit" (OSHA over) | null
 */
export function hourBreaks(scored, { guideline = "aia", duration = 2 } = {}) {
  if (!Array.isArray(scored)) return [];
  return scored.map((h) => {
    if (!h || typeof h !== "object") return { t: 0, level: "green", water: false, rest: null, note: null };
    const level = h.level;
    if (guideline === "aia") {
      if (level === "black") return { t: h.t, level, water: false, rest: null, note: "noOutdoor" };
      const rule = restBreakRule(level);
      const rest = rule ? `rest_${rule.restMin}_${rule.activityMin}` : null;
      return { t: h.t, level, water: true, rest, note: null };
    }
    // OSHA/NIOSH work mode
    if (level === "extreme" || level === "high") {
      return { t: h.t, level, water: true, rest: "rest_shade", note: "overLimit" };
    }
    return { t: h.t, level, water: true, rest: "rest_shade", note: null };
  });
}

/** Escape one CSV cell: quote when it contains a comma, quote, or newline; double internal quotes. */
export function csvCell(value) {
  const s = String(value ?? "");
  if (/[",\n\r]/.test(s)) return '"' + s.replace(/"/g, '""') + '"';
  return s;
}

/**
 * Neutralize spreadsheet formula injection: a cell starting with = + - @ or a tab/CR gets a
 * leading single quote so Excel/Sheets treats it as text, never a formula. Also neutralizes
 * leading whitespace before a trigger and full-width trigger characters (U+FF1D U+FF0B U+FF0D
 * U+FF20). Valid negative finite numbers (e.g. -2.5, -10) are preserved uncorrupted.
 */
export function csvSafe(value) {
  const s = String(value ?? "");
  // Preserve valid negative finite numbers exactly (no leading whitespace, plain numeric format).
  if (/^-\d+(\.\d+)?$/.test(s)) return s;
  // Neutralize leading whitespace before ASCII formula triggers.
  if (/^\s*[=+\-@\t\r]/.test(s)) return "'" + s;
  // Neutralize full-width formula triggers (U+FF1D equals, U+FF0B plus, U+FF0D minus, U+FF20 at).
  if (/^\s*[\uFF1D\uFF0B\uFF0D\uFF20]/.test(s)) return "'" + s;
  return s;
}

/**
 * The plan's hourly rows as a CSV string (with trailing newline).
 * @param scored   hours from scoreHours()
 * @param opts     { tz, guideline, lang, timeLabel: (ms) => string, headers: string[] }
 *   headers = [time, airF, rhPct, hiF, wbgtF, level] localized column names
 * @returns CSV string safe for spreadsheet import
 */
export function planCsv(scored, { guideline = "aia", headers, timeLabel }) {
  const rows = [headers.map((h) => csvCell(csvSafe(h))).join(",")];
  for (const h of scored) {
    const wbgt = guideline === "aia" ? h.wbgt : h.effWbgt;
    rows.push([
      csvCell(csvSafe(timeLabel(h.t))),
      csvCell(Number.isFinite(h.tempC) ? cToF(h.tempC).toFixed(1) : ""),
      csvCell(Number.isFinite(h.rh) ? String(Math.round(h.rh)) : ""),
      csvCell(Number.isFinite(h.heatIndexF) ? String(Math.round(h.heatIndexF)) : ""),
      csvCell(Number.isFinite(wbgt) ? cToF(wbgt).toFixed(1) : ""),
      csvCell(csvSafe(h.level)),
    ].join(","));
  }
  return rows.join("\r\n") + "\r\n";
}

/**
 * The simplified parent/guardian verdict for the current plan.
 * @param decision  result of assessWindow()
 * @param scored    hours from scoreHours()
 * @param opts      { guideline }
 * @returns { status: "go"|"caution"|"nogo"|"unknown", level: string|null }
 *   go       - the window fits and the worst hour is green/low
 *   caution  - the window fits but the worst hour is yellow/caution, or a shorten is possible
 *   nogo     - halt (black) or overLimit
 *   unknown  - noFit or unavailable
 */
export function parentVerdict(decision, scored, { guideline = "aia" } = {}) {
  if (!decision) return { status: "unknown", level: null };
  switch (decision.status) {
    case "fits": {
      const worst = decision.worst;
      if (!worst) return { status: "unknown", level: null };
      const ok = guideline === "aia" ? worst.level === "green" : worst.level === "low";
      return { status: ok ? "go" : "caution", level: worst.level };
    }
    case "shorten":
      return { status: "caution", level: decision.worst ? decision.worst.level : null };
    case "halt":
    case "overLimit":
      return { status: "nogo", level: decision.worst ? decision.worst.level : null };
    default:
      return { status: "unknown", level: null };
  }
}
