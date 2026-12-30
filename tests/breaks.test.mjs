// Tests for js/breaks.js: interactive water/rest-break timeline, parent quick-view verdict,
// and CSV export. Pure-function tests plus static DOM/i18n wiring checks.
// Run with: node --test tests/breaks.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { restBreakRule, hourBreaks, csvCell, csvSafe, planCsv, parentVerdict } from "../js/breaks.js";
import { scoreHours, cToF, fToC, AIA_EDGES, bestWindow, hourAllowed, localHour } from "../js/heat.js";
import { assessWindow, replayHours, REPLAY } from "../js/plan.js";
import { STRINGS } from "../js/i18n.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, "..");
const indexHtml = fs.readFileSync(path.join(root, "index.html"), "utf8");
const appJs = fs.readFileSync(path.join(root, "js/app.js"), "utf8");
const swJs = fs.readFileSync(path.join(root, "sw.js"), "utf8");
const DAY = JSON.parse(fs.readFileSync(path.join(root, "data/validation/replay-phx-1990-06-26.json"), "utf8"));

const AIA_FOOTBALL = { guideline: "aia", workload: "veryHeavy", acclimatized: false, clothing: "work" };

function replayScored(profile = AIA_FOOTBALL) {
  return scoreHours(replayHours(DAY), profile, REPLAY.place);
}

function syntheticScored(levels, { guideline = "aia" } = {}) {
  const base = Date.UTC(2026, 6, 1, 12);
  return levels.map((lv, i) => {
    const t = base + i * 3600e3;
    if (guideline === "aia") {
      const wbgtF = { green: 80, yellow: 84, orange: 88, red: 91, black: 95 }[lv];
      const wbgtC = fToC(wbgtF);
      const maxHours = { green: Infinity, yellow: Infinity, orange: 2, red: 1, black: 0 }[lv];
      return { t, tempC: 30, rh: 40, heatIndexF: 95, wbgt: wbgtC, effWbgt: wbgtC, margin: wbgtC - fToC(AIA_EDGES[0]), level: lv, maxHours, limit: fToC(AIA_EDGES[0]) };
    }
    const margin = { low: -3, caution: 0, high: 1, extreme: 3 }[lv];
    return { t, tempC: 30, rh: 40, heatIndexF: 95, wbgt: 30, effWbgt: 30 + margin, margin, level: lv, maxHours: Infinity, limit: 30 };
  });
}

// ---------- restBreakRule ----------

test("restBreakRule: AIA zones map to published rest minimums", () => {
  assert.deepEqual(restBreakRule("green"), { restMin: 3, activityMin: 20 });
  assert.deepEqual(restBreakRule("yellow"), { restMin: 4, activityMin: 20 });
  assert.deepEqual(restBreakRule("orange"), { restMin: 4, activityMin: 15 });
  assert.deepEqual(restBreakRule("red"), { restMin: 5, activityMin: 15 });
  assert.equal(restBreakRule("black"), null);
  assert.equal(restBreakRule("unknown"), null);
  assert.equal(restBreakRule(null), null);
  assert.equal(restBreakRule(undefined), null);
});

// ---------- hourBreaks ----------

test("hourBreaks: AIA green hour gets water + rest_3_20", () => {
  const scored = syntheticScored(["green"]);
  const breaks = hourBreaks(scored, { guideline: "aia" });
  assert.equal(breaks.length, 1);
  assert.equal(breaks[0].water, true);
  assert.equal(breaks[0].rest, "rest_3_20");
  assert.equal(breaks[0].note, null);
  assert.equal(breaks[0].level, "green");
});

test("hourBreaks: AIA yellow/orange/red get progressively stricter rest", () => {
  const scored = syntheticScored(["yellow", "orange", "red"]);
  const breaks = hourBreaks(scored, { guideline: "aia" });
  assert.equal(breaks[0].rest, "rest_4_20");
  assert.equal(breaks[1].rest, "rest_4_15");
  assert.equal(breaks[2].rest, "rest_5_15");
  assert.ok(breaks.every((b) => b.water === true));
  assert.ok(breaks.every((b) => b.note === null));
});

test("hourBreaks: AIA black zone means no outdoor activity, no water/rest", () => {
  const scored = syntheticScored(["black"]);
  const breaks = hourBreaks(scored, { guideline: "aia" });
  assert.equal(breaks[0].water, false);
  assert.equal(breaks[0].rest, null);
  assert.equal(breaks[0].note, "noOutdoor");
});

test("hourBreaks: OSHA low/caution get water + shade rest, no overLimit note", () => {
  const scored = syntheticScored(["low", "caution"], { guideline: "osha" });
  const breaks = hourBreaks(scored, { guideline: "osha" });
  assert.equal(breaks[0].water, true);
  assert.equal(breaks[0].rest, "rest_shade");
  assert.equal(breaks[0].note, null);
  assert.equal(breaks[1].water, true);
  assert.equal(breaks[1].rest, "rest_shade");
  assert.equal(breaks[1].note, null);
});

test("hourBreaks: OSHA high/extreme flag overLimit", () => {
  const scored = syntheticScored(["high", "extreme"], { guideline: "osha" });
  const breaks = hourBreaks(scored, { guideline: "osha" });
  assert.equal(breaks[0].note, "overLimit");
  assert.equal(breaks[1].note, "overLimit");
  assert.ok(breaks.every((b) => b.water === true));
  assert.ok(breaks.every((b) => b.rest === "rest_shade"));
});

test("hourBreaks: replay football produces 24 entries with correct black-zone flags", () => {
  const scored = replayScored();
  const breaks = hourBreaks(scored, { guideline: "aia" });
  assert.equal(breaks.length, 24);
  const blackCount = breaks.filter((b) => b.note === "noOutdoor").length;
  assert.equal(blackCount, 5, "5 black-zone hours on the 1990 record day");
  const greenCount = breaks.filter((b) => b.level === "green").length;
  assert.ok(greenCount > 0, "some green hours exist");
});

test("hourBreaks: empty input gives empty output", () => {
  assert.deepEqual(hourBreaks([], { guideline: "aia" }), []);
});

// ---------- csvCell / csvSafe ----------

test("csvCell: quotes cells containing commas, quotes, or newlines", () => {
  assert.equal(csvCell("plain"), "plain");
  assert.equal(csvCell("a,b"), '"a,b"');
  assert.equal(csvCell('say "hi"'), '"say ""hi"""');
  assert.equal(csvCell("line1\nline2"), '"line1\nline2"');
  assert.equal(csvCell(""), "");
  assert.equal(csvCell(null), "");
  assert.equal(csvCell(undefined), "");
  assert.equal(csvCell(42), "42");
});

test("csvSafe: neutralizes formula injection prefixes", () => {
  assert.equal(csvSafe("=cmd"), "'=cmd");
  assert.equal(csvSafe("+cmd"), "'+cmd");
  assert.equal(csvSafe("-cmd"), "'-cmd");
  assert.equal(csvSafe("@cmd"), "'@cmd");
  assert.equal(csvSafe("\tcmd"), "'\tcmd");
  assert.equal(csvSafe("\rcmd"), "'\rcmd");
  assert.equal(csvSafe("safe"), "safe");
  assert.equal(csvSafe(""), "");
  assert.equal(csvSafe(123), "123");
});

// ---------- planCsv ----------

test("planCsv: produces header + one row per hour with CRLF line endings", () => {
  const scored = syntheticScored(["green", "yellow"]);
  const csv = planCsv(scored, {
    guideline: "aia",
    headers: ["Time", "Air", "RH", "HI", "WBGT", "Level"],
    timeLabel: (ms) => `T${ms}`,
  });
  const lines = csv.split("\r\n");
  assert.equal(lines[0], "Time,Air,RH,HI,WBGT,Level");
  assert.equal(lines.length, 4); // header + 2 rows + trailing empty from final CRLF
  assert.ok(lines[1].startsWith("T"));
  assert.ok(lines[1].includes("green"));
  assert.ok(lines[2].includes("yellow"));
  assert.ok(csv.endsWith("\r\n"));
});

test("planCsv: uses effWbgt for OSHA mode, raw wbgt for AIA", () => {
  const scored = syntheticScored(["low"], { guideline: "osha" });
  scored[0].wbgt = 25;
  scored[0].effWbgt = 28;
  const csvAia = planCsv(scored, { guideline: "aia", headers: ["T", "A", "R", "H", "W", "L"], timeLabel: () => "x" });
  const csvOsha = planCsv(scored, { guideline: "osha", headers: ["T", "A", "R", "H", "W", "L"], timeLabel: () => "x" });
  // AIA uses raw wbgt (25C = 77F), OSHA uses effWbgt (28C = 82.4F)
  assert.ok(csvAia.includes("77.0"), "AIA row has raw WBGT in F");
  assert.ok(csvOsha.includes("82.4"), "OSHA row has effective WBGT in F");
});

test("planCsv: formula-injection safety on level and time values", () => {
  const scored = syntheticScored(["green"]);
  scored[0].level = "=cmd";
  const csv = planCsv(scored, {
    guideline: "aia",
    headers: ["Time", "Air", "RH", "HI", "WBGT", "Level"],
    timeLabel: () => "@evil",
  });
  assert.ok(csv.includes("'@evil"), "time label is neutralized");
  assert.ok(csv.includes("'=cmd"), "level is neutralized");
  assert.ok(!csv.includes(",=cmd,"), "raw formula prefix not present as a cell value");
});

test("planCsv: non-finite values become empty cells", () => {
  const scored = syntheticScored(["green"]);
  scored[0].tempC = NaN;
  scored[0].rh = NaN;
  scored[0].heatIndexF = NaN;
  scored[0].wbgt = NaN;
  const csv = planCsv(scored, {
    guideline: "aia",
    headers: ["Time", "Air", "RH", "HI", "WBGT", "Level"],
    timeLabel: () => "12:00",
  });
  const row = csv.split("\r\n")[1];
  const cells = row.split(",");
  assert.equal(cells[1], "", "NaN tempC -> empty");
  assert.equal(cells[2], "", "NaN rh -> empty");
  assert.equal(cells[3], "", "NaN heatIndexF -> empty");
  assert.equal(cells[4], "", "NaN wbgt -> empty");
});

test("planCsv: replay produces 24 data rows plus header", () => {
  const scored = replayScored();
  const csv = planCsv(scored, {
    guideline: "aia",
    headers: ["Time", "Air", "RH", "HI", "WBGT", "Level"],
    timeLabel: (ms) => new Date(ms).toISOString(),
  });
  const lines = csv.trim().split("\r\n");
  assert.equal(lines.length, 25, "header + 24 hours");
});

// ---------- parentVerdict ----------

test("parentVerdict: fits + green worst hour = go", () => {
  const scored = syntheticScored(["green", "green"]);
  const decision = assessWindow(scored, { start: 0, end: 1 }, { guideline: "aia", duration: 2 });
  const v = parentVerdict(decision, scored, { guideline: "aia" });
  assert.equal(v.status, "go");
  assert.equal(v.level, "green");
});

test("parentVerdict: fits + yellow worst hour = caution", () => {
  const scored = syntheticScored(["green", "yellow"]);
  const decision = assessWindow(scored, { start: 0, end: 1 }, { guideline: "aia", duration: 2 });
  const v = parentVerdict(decision, scored, { guideline: "aia" });
  assert.equal(v.status, "caution");
  assert.equal(v.level, "yellow");
});

test("parentVerdict: fits + low worst hour (OSHA) = go", () => {
  const scored = syntheticScored(["low", "low"], { guideline: "osha" });
  const decision = assessWindow(scored, { start: 0, end: 1 }, { guideline: "osha", duration: 2 });
  const v = parentVerdict(decision, scored, { guideline: "osha" });
  assert.equal(v.status, "go");
});

test("parentVerdict: fits + caution worst hour (OSHA) = caution", () => {
  const scored = syntheticScored(["low", "caution"], { guideline: "osha" });
  const decision = assessWindow(scored, { start: 0, end: 1 }, { guideline: "osha", duration: 2 });
  const v = parentVerdict(decision, scored, { guideline: "osha" });
  assert.equal(v.status, "caution");
});

test("parentVerdict: halt = nogo", () => {
  const scored = syntheticScored(["black"]);
  const decision = assessWindow(scored, { start: 0, end: 0 }, { guideline: "aia", duration: 1 });
  const v = parentVerdict(decision, scored, { guideline: "aia" });
  assert.equal(v.status, "nogo");
  assert.equal(v.level, "black");
});

test("parentVerdict: shorten = caution", () => {
  const scored = syntheticScored(["orange", "orange", "orange"]);
  const decision = assessWindow(scored, { start: 0, end: 2 }, { guideline: "aia", duration: 3 });
  assert.equal(decision.status, "shorten");
  const v = parentVerdict(decision, scored, { guideline: "aia" });
  assert.equal(v.status, "caution");
});

test("parentVerdict: overLimit = nogo", () => {
  const scored = syntheticScored(["high"], { guideline: "osha" });
  const decision = assessWindow(scored, { start: 0, end: 0 }, { guideline: "osha", duration: 1 });
  const v = parentVerdict(decision, scored, { guideline: "osha" });
  assert.equal(v.status, "nogo");
});

test("parentVerdict: noFit and unavailable = unknown", () => {
  const scored = syntheticScored(["green"]);
  const noFit = assessWindow(scored, null, { guideline: "aia", duration: 2 });
  assert.equal(parentVerdict(noFit, scored, { guideline: "aia" }).status, "unknown");
  const unavail = assessWindow(scored, { start: 0, end: 5 }, { guideline: "aia", duration: 2 });
  assert.equal(parentVerdict(unavail, scored, { guideline: "aia" }).status, "unknown");
});

test("parentVerdict: null decision = unknown", () => {
  const v = parentVerdict(null, [], { guideline: "aia" });
  assert.equal(v.status, "unknown");
  assert.equal(v.level, null);
});

test("parentVerdict: replay football 6-21 gives go (6-8 AM green)", () => {
  const scored = replayScored();
  const allowedFn = (h) => hourAllowed(localHour(h.t, DAY.tz), 6, 21);
  const best = bestWindow(scored, 2, allowedFn);
  const decision = assessWindow(scored, best, { guideline: "aia", duration: 2 });
  const v = parentVerdict(decision, scored, { guideline: "aia" });
  assert.equal(v.status, "go");
  assert.equal(v.level, "green");
});

test("parentVerdict: replay 12-17 gives nogo (black zone)", () => {
  const scored = replayScored();
  const allowedFn = (h) => hourAllowed(localHour(h.t, DAY.tz), 12, 17);
  const best = bestWindow(scored, 2, allowedFn);
  const decision = assessWindow(scored, best, { guideline: "aia", duration: 2 });
  const v = parentVerdict(decision, scored, { guideline: "aia" });
  assert.equal(v.status, "nogo");
});

// ---------- i18n parity ----------

test("i18n: every new breaks/parent/csv key exists in both en and es and differs", () => {
  const keys = [
    "breaksTitle", "breaksIntro", "breaksWater", "breaksRest", "breaksNoOutdoor", "breaksOverLimit",
    "breaksRest_3_20", "breaksRest_4_20", "breaksRest_4_15", "breaksRest_5_15", "breaksRest_shade",
    "breaksLegendWater", "breaksLegendRest", "breaksLegendNone",
    "parentViewBtn", "parentViewExit", "parentGo", "parentCaution", "parentNoGo", "parentUnknown",
    "parentWindowLabel",
    "parentAction1Go", "parentAction2Go", "parentAction3Go",
    "parentAction1Caution", "parentAction2Caution", "parentAction3Caution",
    "parentAction1NoGo", "parentAction2NoGo", "parentAction3NoGo",
    "parentAction1Unknown", "parentAction2Unknown", "parentAction3Unknown",
    "csvBtn", "csvCopied", "csvColTime", "csvColAirF", "csvColRhPct", "csvColHiF", "csvColWbgtF", "csvColLevel",
  ];
  for (const k of keys) {
    assert.ok(k in STRINGS.en, `en.${k} exists`);
    assert.ok(k in STRINGS.es, `es.${k} exists`);
    assert.notEqual(STRINGS.en[k], STRINGS.es[k], `${k} differs between en and es`);
    assert.equal(typeof STRINGS.en[k], "string", `en.${k} is a string`);
    assert.equal(typeof STRINGS.es[k], "string", `es.${k} is a string`);
  }
});

// ---------- DOM wiring ----------

test("DOM: index.html has parentViewBtn, parentQuickView, breaksStrip, breaksDetail, csvBtn", () => {
  assert.ok(indexHtml.includes('id="parentViewBtn"'), "parentViewBtn exists");
  assert.ok(indexHtml.includes('id="parentQuickView"'), "parentQuickView exists");
  assert.ok(indexHtml.includes('id="parentBanner"'), "parentBanner exists");
  assert.ok(indexHtml.includes('id="parentWindow"'), "parentWindow exists");
  assert.ok(indexHtml.includes('id="parentActions"'), "parentActions exists");
  assert.ok(indexHtml.includes('id="breaksStrip"'), "breaksStrip exists");
  assert.ok(indexHtml.includes('id="breaksDetail"'), "breaksDetail exists");
  assert.ok(indexHtml.includes('id="csvBtn"'), "csvBtn exists");
  assert.ok(indexHtml.includes('data-i18n="breaksTitle"'), "breaksTitle i18n hook");
  assert.ok(indexHtml.includes('data-i18n="csvBtn"'), "csvBtn i18n hook");
  assert.ok(indexHtml.includes('data-i18n="parentViewBtn"'), "parentViewBtn i18n hook");
});

test("DOM: parentQuickView starts hidden and has aria-live", () => {
  const tag = indexHtml.match(/<aside id="parentQuickView"[^>]*>/);
  assert.ok(tag, "parentQuickView tag found");
  assert.ok(/\bhidden\b/.test(tag[0]), "starts hidden");
  assert.ok(/aria-live/.test(tag[0]), "has aria-live");
});

test("DOM: breaks.js is modulepreloaded and in the service worker SHELL", () => {
  assert.ok(indexHtml.includes('rel="modulepreload" href="js/breaks.js"'), "modulepreload");
  assert.ok(swJs.includes("js/breaks.js"), "SW SHELL includes breaks.js");
  assert.ok(swJs.includes("var VERSION = 'hw-27';"), "SW version is hw-27");
});

test("DOM: app.js imports from breaks.js and wires the new buttons", () => {
  assert.ok(appJs.includes('from "./breaks.js"'), "imports breaks.js");
  assert.ok(appJs.includes("hourBreaks"), "uses hourBreaks");
  assert.ok(appJs.includes("planCsv"), "uses planCsv");
  assert.ok(appJs.includes("parentVerdict"), "uses parentVerdict");
  assert.ok(appJs.includes('$("parentViewBtn").addEventListener'), "parentViewBtn listener");
  assert.ok(appJs.includes('$("csvBtn").addEventListener'), "csvBtn listener");
  assert.ok(appJs.includes("renderBreaks"), "renderBreaks defined and called");
  assert.ok(appJs.includes("renderParentQuickView"), "renderParentQuickView defined and called");
});

test("DOM: csvCopied is in REWORD_KEYS for language-switch re-wording", () => {
  assert.ok(appJs.includes('"csvCopied"'), "csvCopied in REWORD_KEYS");
});

test("DOM: shareUrl includes pv=1 when parent quick view is active", () => {
  assert.ok(appJs.includes('q.set("pv", "1")'), "pv param set");
  assert.ok(appJs.includes('q.get("pv") === "1"'), "pv param read");
});

test("DOM: no inline style attributes in index.html", () => {
  const matches = indexHtml.match(/\sstyle="[^"]*"/g);
  assert.equal(matches, null, "no inline style attributes found");
});

test("DOM: no em-dashes or en-dashes in breaks.js", () => {
  const src = fs.readFileSync(path.join(root, "js/breaks.js"), "utf8");
  assert.ok(!/[\u2013\u2014]/.test(src), "no em/en dashes in breaks.js");
});

// ---------- P1/P3 regression tests (fresh review of afd3db6) ----------

test("regression P1: renderBreaks wraps buttons in div[role=listitem], zero button[role=listitem]", () => {
  // app.js source must not contain a <button> with role="listitem" anywhere.
  assert.ok(!/<button[^>]*role="listitem"/.test(appJs), "no <button role=listitem> in app.js source");
  // The rendered template must wrap each button inside a <div role="listitem">.
  assert.ok(appJs.includes('<div role="listitem"><button type="button"'), "buttons wrapped in div[role=listitem]");
  // The breaks strip CSS must keep the wrapper div as a flex item so layout is unchanged.
  const stylesCss = fs.readFileSync(path.join(root, "styles.css"), "utf8");
  assert.ok(stylesCss.includes('.breaks-strip > [role="listitem"]'), "CSS keeps wrapper div as flex item");
});

test("regression P3: hourBreaks(null) and hourBreaks([null]) do not throw", () => {
  assert.doesNotThrow(() => hourBreaks(null), "hourBreaks(null) does not throw");
  assert.deepEqual(hourBreaks(null), [], "hourBreaks(null) returns []");
  assert.doesNotThrow(() => hourBreaks([null]), "hourBreaks([null]) does not throw");
  const result = hourBreaks([null]);
  assert.equal(result.length, 1, "hourBreaks([null]) returns one safe entry");
  assert.equal(result[0].water, false, "null item gets water=false");
  assert.equal(result[0].rest, null, "null item gets rest=null");
  assert.doesNotThrow(() => hourBreaks(undefined), "hourBreaks(undefined) does not throw");
  assert.deepEqual(hourBreaks(undefined), [], "hourBreaks(undefined) returns []");
  assert.doesNotThrow(() => hourBreaks("not-an-array"), "hourBreaks(string) does not throw");
  assert.deepEqual(hourBreaks("not-an-array"), [], "hourBreaks(string) returns []");
});

test("regression P3: csvSafe neutralizes whitespace-padded and full-width triggers, preserves negative numbers", () => {
  // Leading whitespace before a formula trigger is neutralized.
  assert.equal(csvSafe("   =1"), "'   =1", "whitespace + = neutralized");
  assert.equal(csvSafe("  +1"), "'  +1", "whitespace + + neutralized");
  assert.equal(csvSafe("\t@cmd"), "'\t@cmd", "tab + @ neutralized");
  // Full-width formula triggers are neutralized (U+FF1D, U+FF0B, U+FF0D, U+FF20).
  assert.equal(csvSafe("\uFF1D1"), "'\uFF1D1", "full-width equals (U+FF1D) neutralized");
  assert.equal(csvSafe("\uFF0B1"), "'\uFF0B1", "full-width plus (U+FF0B) neutralized");
  assert.equal(csvSafe("\uFF0D1"), "'\uFF0D1", "full-width minus (U+FF0D) neutralized");
  assert.equal(csvSafe("\uFF201"), "'\uFF201", "full-width at (U+FF20) neutralized");
  assert.equal(csvSafe("  \uFF1D1"), "'  \uFF1D1", "whitespace + full-width equals neutralized");
  // Valid negative finite numbers are preserved uncorrupted.
  assert.equal(csvSafe(-2.5), "-2.5", "negative float preserved");
  assert.equal(csvSafe(-10), "-10", "negative integer preserved");
  assert.equal(csvSafe("-2.5"), "-2.5", "negative float string preserved");
  assert.equal(csvSafe("-10"), "-10", "negative integer string preserved");
  assert.equal(csvSafe(0), "0", "zero preserved");
  assert.equal(csvSafe(42), "42", "positive number preserved");
  // Existing ASCII trigger behavior is unchanged.
  assert.equal(csvSafe("=cmd"), "'=cmd", "= still neutralized");
  assert.equal(csvSafe("-cmd"), "'-cmd", "- prefix on non-numeric still neutralized");
  assert.equal(csvSafe("@cmd"), "'@cmd", "@ still neutralized");
});

test("regression: no .bk-*/.breaks-*/.parent-* font-size below 12px (0.75rem) in styles.css", () => {
  // place_picker_qa.py fails any visible plan-page text under 12 px; keep every break-timeline
  // and parent-view selector at or above 0.75rem (12 px at the 16 px root) so subpixel
  // rounding can never dip under the threshold.
  const css = fs.readFileSync(path.join(root, "styles.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
  const toPx = (raw) => {
    const v = raw.trim().toLowerCase();
    let m = v.match(/^([\d.]+)rem$/);
    if (m) return parseFloat(m[1]) * 16;
    m = v.match(/^([\d.]+)px$/);
    if (m) return parseFloat(m[1]);
    m = v.match(/^([\d.]+)pt$/);
    if (m) return (parseFloat(m[1]) * 16) / 12;
    return null;
  };
  const bad = [];
  for (const rule of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const selector = rule[1].trim();
    if (!/\.(bk-|breaks-|parent-)/.test(selector)) continue;
    for (const decl of rule[2].matchAll(/font-size:\s*([^;]+)/g)) {
      const px = toPx(decl[1]);
      if (px === null) bad.push(`${selector} { font-size: ${decl[1].trim()} } (unparsed; use rem, px or pt)`);
      else if (px < 12) bad.push(`${selector} { font-size: ${decl[1].trim()} } = ${px}px`);
    }
  }
  assert.deepEqual(bad, [], "every .bk-*/.breaks-*/.parent-* font-size is at least 12px (0.75rem)");
});
