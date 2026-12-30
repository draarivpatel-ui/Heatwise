// DOM/integration tests for the HeatWise planner changes (decision-first scheduling,
// trustworthy sharing, scientific credibility). Uses static source checks and the real
// pure functions, adapted from the dependency-free DOM shim pattern in
// tests/evaluation-dom.test.mjs. No browser required.
// Run with: node --test tests/planner-dom.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { STRINGS } from "../js/i18n.js";
import { assessWindow, planOrigin, coachPlan, replayHours, REPLAY } from "../js/plan.js";
import { scoreHours, bestWindow, hourAllowed, localHour, cToF } from "../js/heat.js";
import { zoneCoverage, replaySensitivity } from "../js/validation.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, "..");
const indexHtml = fs.readFileSync(path.join(root, "index.html"), "utf8");
const stylesCss = fs.readFileSync(path.join(root, "styles.css"), "utf8");
const appJs = fs.readFileSync(path.join(root, "js/app.js"), "utf8");
const planJs = fs.readFileSync(path.join(root, "js/plan.js"), "utf8");
const validationUiJs = fs.readFileSync(path.join(root, "js/validation-ui.js"), "utf8");
const swJs = fs.readFileSync(path.join(root, "sw.js"), "utf8");
const DAY = JSON.parse(fs.readFileSync(path.join(root, "data/validation/replay-phx-1990-06-26.json"), "utf8"));

const DASH = new RegExp("[\\u2013\\u2014]");

// ---------- index.html structure ----------

test("planner DOM 01: judgeProof lives inside #results after the replay banner, hidden by default", () => {
  const resultsIdx = indexHtml.indexOf('id="results"');
  const replayBannerIdx = indexHtml.indexOf('id="replayBanner"');
  const judgeProofIdx = indexHtml.indexOf('id="judgeProof"');
  const coachCardIdx = indexHtml.indexOf('id="coachCard"');
  assert.ok(resultsIdx > 0 && replayBannerIdx > resultsIdx, "replayBanner inside #results");
  assert.ok(judgeProofIdx > replayBannerIdx, "judgeProof after replayBanner");
  assert.ok(judgeProofIdx < coachCardIdx, "judgeProof before coachCard");
  const tag = indexHtml.match(/<aside id="judgeProof"[^>]*>/);
  assert.ok(tag && /\bhidden\b/.test(tag[0]), "judgeProof starts hidden");
  assert.ok(indexHtml.includes('id="judgeDemoCompare"'), "demo comparison container exists");
});

test("planner DOM 02: bestTitle and bestTime exist for decision-first display", () => {
  assert.ok(indexHtml.includes('id="bestTitle"'), "bestTitle exists");
  assert.ok(indexHtml.includes('id="bestTime"'), "bestTime exists");
  assert.ok(indexHtml.includes('id="bestStats"'), "bestStats exists");
  assert.ok(indexHtml.includes('id="bestAdvice"'), "bestAdvice exists");
});

test("planner DOM 03: wbgtHelp no longer promises sunny WBGT always exceeds air temperature", () => {
  const m = indexHtml.match(/id="wbgtHelp"[^>]*>([^<]+)</);
  assert.ok(m, "wbgtHelp text found");
  assert.ok(!/reads higher than the air temperature on a sunny day/i.test(m[1]), "old ordering promise removed from HTML");
  assert.ok(!/so it reads higher/i.test(m[1]), "no unconditional ordering claim");
  for (const L of ["en", "es"]) {
    assert.ok(!/reads higher than the air temperature on a sunny day/i.test(STRINGS[L].wbgtHelp), `${L} i18n updated`);
    assert.ok(!/so it reads higher|así que al sol da más alto/i.test(STRINGS[L].wbgtHelp), `${L} no unconditional ordering`);
  }
});

// ---------- i18n parity ----------

test("planner DOM 04: every new i18n key exists in both en and es", () => {
  const newKeys = [
    "decisionHalt", "decisionShorten", "decisionOverLimit", "decisionNoFit", "decisionUnavailable",
    "examplePractice", "exampleChange", "selectedWindow",
    "samplePlace", "forecastUnavailable", "savedAsOf", "savedAfterError", "expiredForecast", "pendingPlace",
  ];
  for (const k of newKeys) {
    assert.ok(k in STRINGS.en, `en.${k} exists`);
    assert.ok(k in STRINGS.es, `es.${k} exists`);
    assert.notEqual(STRINGS.en[k], STRINGS.es[k], `${k} differs between en and es`);
  }
  assert.equal(typeof STRINGS.en.decisionShorten, "function");
  assert.equal(typeof STRINGS.es.decisionShorten, "function");
  assert.equal(typeof STRINGS.en.savedAsOf, "function");
  assert.equal(typeof STRINGS.es.savedAsOf, "function");
  assert.ok(STRINGS.en.decisionShorten(2).includes("2"));
  assert.ok(STRINGS.es.decisionShorten(2).includes("2"));
});

test("planner DOM 05: updated keys keep EN/ES parity and preserve cap/monitoring numbers", () => {
  for (const L of ["en", "es"]) {
    assert.ok(STRINGS[L].legendBox && !/[Gg]reen box|Recuadro verde/.test(STRINGS[L].legendBox), `${L} legendBox neutral`);
    assert.ok(STRINGS[L].chartAria(70, 95, "6 AM - 8 AM").includes("6 AM - 8 AM"), `${L} chartAria takes best`);
    assert.ok(STRINGS[L].chartAriaReplay(70, 95, "6 AM - 8 AM").includes("6 AM - 8 AM"), `${L} chartAriaReplay takes best`);
    assert.ok(STRINGS[L].windowTooLong(0).length > 10, `${L} windowTooLong(0) preserved`);
    assert.ok(STRINGS[L].windowTooLong(2).includes("2"), `${L} windowTooLong(2) keeps the cap number`);
    assert.ok(STRINGS[L].allClearAia.length > 10 && STRINGS[L].allClearOsha.length > 10, `${L} allClear preserved`);
    assert.ok(STRINGS[L].replayHint.includes("122"), `${L} replayHint keeps 122 F`);
    assert.ok(STRINGS[L].judgeProofVerdictText.includes("{peakLevel}") && STRINGS[L].judgeProofVerdictText.includes("{windowLevel}"), `${L} judgeProofVerdictText placeholders`);
  }
  assert.equal(STRINGS.en.decisionHalt, "No outdoor practice");
  assert.equal(STRINGS.es.decisionHalt, "No entrenar al aire libre");
  assert.equal(STRINGS.en.decisionOverLimit, "Above your work limit");
  assert.equal(STRINGS.es.decisionOverLimit, "Supera el valor de referencia para tu trabajo");
});

test("planner DOM 06: AI disclosure footer key intact in both languages", () => {
  assert.ok(STRINGS.en.aiDisclosure.includes("AI coding tools wrote most of the code"));
  assert.ok(STRINGS.es.aiDisclosure.length > 10);
  assert.ok(indexHtml.includes('data-i18n="aiDisclosure"'), "footer uses the aiDisclosure key");
});

// ---------- app.js integration (source-level) ----------

test("planner DOM 07: app.js uses assessWindow for the render decision and stores lastDecision", () => {
  assert.ok(appJs.includes("assessWindow(scored, best,"), "render calls assessWindow");
  assert.ok(appJs.includes("lastDecision = decision"), "lastDecision stored");
  assert.ok(appJs.includes('decision.status === "fits"'), "fits branch present");
  assert.ok(appJs.includes("decisionHalt") && appJs.includes("decisionShorten") && appJs.includes("decisionOverLimit"), "blocked actions used");
});

test("planner DOM 08: app.js chart only outlines fits with a neutral color, never green", () => {
  assert.ok(appJs.includes('decision.status === "fits"'), "chart checks fits");
  assert.ok(appJs.includes('stroke="#475569"'), "neutral slate outline in chart");
});

test("planner DOM 09: app.js tracks unsubmitted place edits and guards concurrent searches", () => {
  assert.ok(appJs.includes("placeEdited"), "placeEdited state tracked");
  assert.ok(appJs.includes("searchSeq"), "search sequence guard present");
  assert.ok(appJs.includes('state.placeEdited = $("place").value.trim().length > 0'), "input listener sets the flag");
});

test("planner DOM 10: app.js uses planOrigin and a single shareUrl builder", () => {
  assert.ok(appJs.includes("planOrigin(state.data)"), "planOrigin used");
  assert.ok(appJs.includes("function shareUrl()"), "shareUrl builder exists");
  assert.ok(appJs.includes('q.set("replay", "phx1990")'), "replay links use replay=phx1990");
  assert.ok(appJs.includes('q.set("sample", "1")'), "sample links use sample=1");
});

test("planner DOM 11: app.js withholds expired forecasts from share, print and beforeprint", () => {
  assert.ok(appJs.includes("function isForecastExpired("), "isForecastExpired exists");
  assert.ok(appJs.includes("CACHE_STALE_MAX_MS"), "CACHE_STALE_MAX_MS imported and used");
  assert.ok(!appJs.includes("3 * 3600e3"), "no duplicated stale-max constant");
  assert.ok(appJs.includes("expiredForecast"), "expiredForecast status used");
});

test("planner DOM 12: app.js renderJudgeProof shows the demo comparison only for default football replay", () => {
  assert.ok(appJs.includes("function renderDemoComparison"), "renderDemoComparison exists");
  assert.ok(appJs.includes("examplePractice") && appJs.includes("exampleChange"), "demo strings used");
  assert.ok(appJs.includes("judgeDemoCompare"), "demo container referenced");
});

test("planner DOM 13: REWORD_KEYS includes the new one-line status keys", () => {
  const m = appJs.match(/const REWORD_KEYS = \[([\s\S]*?)\];/);
  assert.ok(m, "REWORD_KEYS found");
  for (const k of ["pendingPlace", "forecastUnavailable", "savedAfterError", "expiredForecast"]) {
    assert.ok(m[1].includes(`"${k}"`), `REWORD_KEYS includes ${k}`);
  }
});

// ---------- styles.css ----------

test("planner DOM 14: CSS uses neutral outline for the selected window, not green", () => {
  assert.ok(stylesCss.includes(".sw.boxk { border-color: #475569;"), "legend box swatch is neutral slate");
  assert.ok(stylesCss.includes(".sh-strip li.best { outline: 3px solid #475569;"), "strip best outline is neutral");
  assert.ok(stylesCss.includes(".sheet .sh-window.sh-window-fit"), "neutral fit window style exists");
  assert.ok(stylesCss.includes(".judge-demo-compare"), "demo compare style exists");
  assert.ok(stylesCss.includes(".vcoverage"), "coverage line style exists");
  assert.ok(stylesCss.includes(".vsensitivity"), "sensitivity disclosure style exists");
});

// ---------- sw.js ----------

test("planner DOM 15: service worker cache bumped to hw-25 and covers all runtime files", () => {
  assert.ok(swJs.includes("var VERSION = 'hw-25';"), "cache bumped to hw-25");
  assert.ok(!swJs.includes("hw-24"), "old version gone");
  for (const f of ["js/app.js", "js/plan.js", "js/validation.js", "js/validation-ui.js", "js/i18n.js", "js/heat.js", "js/forecast.js", "js/breaks.js"]) {
    assert.ok(swJs.includes(f), `SHELL includes ${f}`);
  }
  for (const f of ["replay-phx-1990-06-26.json", "nws-psr.json", "openmeteo.json", "phx-heat-2023-07.json"]) {
    assert.ok(swJs.includes(f), `SHELL includes ${f}`);
  }
});

// ---------- validation-ui.js ----------

test("planner DOM 16: validation-ui computes coverage and sensitivity, renders the disclosure", () => {
  assert.ok(validationUiJs.includes("zoneCoverage(app.pairs)"), "coverage computed for app");
  assert.ok(validationUiJs.includes("zoneCoverage(fallback.pairs)"), "coverage computed for fallback");
  assert.ok(validationUiJs.includes("replaySensitivity(day)"), "sensitivity computed");
  assert.ok(validationUiJs.includes("sensitivityTitle") && validationUiJs.includes("withSunData") && validationUiJs.includes("withoutSunData") && validationUiJs.includes("sensitivityLimit"), "sensitivity strings present");
  assert.ok(validationUiJs.includes("coverageLine") && validationUiJs.includes("coverageUntested") && validationUiJs.includes("coverageBaseline"), "coverage strings present");
  assert.ok(validationUiJs.includes("vsensitivity"), "sensitivity details element rendered");
});

// ---------- end-to-end pure-function checks through the real data ----------

test("planner DOM 17: replay football decision is fits at 6-8 AM green 77.3 F; 12-17 is halt", () => {
  const scored = scoreHours(replayHours(DAY), { guideline: "aia", workload: "veryHeavy", acclimatized: false, clothing: "work" }, REPLAY.place);
  const allowed = (h) => hourAllowed(localHour(h.t, DAY.tz), 6, 21);
  const best = bestWindow(scored, 2, allowed);
  const d = assessWindow(scored, best, { guideline: "aia", duration: 2 });
  assert.equal(d.status, "fits");
  assert.equal(localHour(d.recommended.startT, DAY.tz), 6);
  assert.equal(d.worst.level, "green");
  assert.ok(Math.abs(cToF(d.worst.wbgt) - 77.3) < 0.15);
  const allowedPm = (h) => hourAllowed(localHour(h.t, DAY.tz), 12, 17);
  const bestPm = bestWindow(scored, 2, allowedPm);
  const dPm = assessWindow(scored, bestPm, { guideline: "aia", duration: 2 });
  assert.equal(dPm.status, "halt");
  assert.equal(dPm.recommended, null, "blocked window gets no recommended interval");
});

test("planner DOM 18: demo comparison numbers - 3-5 PM example vs 6-8 AM choice, 16.6 F delta", () => {
  const scored = scoreHours(replayHours(DAY), { guideline: "aia", workload: "veryHeavy", acclimatized: false, clothing: "work" }, REPLAY.place);
  const tz = DAY.tz;
  const idx3pm = scored.findIndex((h) => localHour(h.t, tz) === 15);
  assert.ok(idx3pm >= 0, "3 PM hour exists");
  const example = { start: idx3pm, end: idx3pm + 1 };
  const exD = assessWindow(scored, example, { guideline: "aia", duration: 2 });
  const allowed = (h) => hourAllowed(localHour(h.t, tz), 6, 21);
  const best = bestWindow(scored, 2, allowed);
  const bestD = assessWindow(scored, best, { guideline: "aia", duration: 2 });
  assert.equal(exD.status, "halt", "3-5 PM example is black (halt)");
  assert.equal(bestD.status, "fits", "6-8 AM choice fits");
  const exBlack = scored.slice(example.start, example.end + 1).filter((h) => h.level === "black").length;
  const bestBlack = scored.slice(best.start, best.end + 1).filter((h) => h.level === "black").length;
  assert.equal(exBlack, 2, "two black hours in the 3-5 PM example");
  assert.equal(bestBlack, 0, "zero black hours in the 6-8 AM choice");
  const deltaF = cToF(exD.worst.wbgt) - cToF(bestD.worst.wbgt);
  assert.ok(Math.abs(deltaF - 16.6) < 0.15, `delta ${deltaF.toFixed(2)} ~ 16.6 F (93.9 to 77.3)`);
  assert.ok(Math.abs(cToF(exD.worst.wbgt) - 93.9) < 0.15, "example worst ~ 93.9 F");
  assert.ok(Math.abs(cToF(bestD.worst.wbgt) - 77.3) < 0.15, "choice worst ~ 77.3 F");
});

test("planner DOM 19: no em-dashes or en-dashes in any changed file", () => {
  for (const [name, src] of [
    ["index.html", indexHtml], ["styles.css", stylesCss], ["js/app.js", appJs],
    ["js/plan.js", planJs], ["js/validation-ui.js", validationUiJs], ["sw.js", swJs],
  ]) {
    assert.equal(DASH.test(src), false, `${name} contains an em/en dash`);
  }
});

test("planner DOM 20: no local absolute paths in changed files", () => {
  const badPaths = ["/" + "Users" + "/", "/" + "workspace" + "/"];
  for (const [name, src] of [
    ["index.html", indexHtml], ["styles.css", stylesCss], ["js/app.js", appJs],
    ["js/plan.js", planJs], ["js/validation-ui.js", validationUiJs], ["sw.js", swJs],
  ]) {
    for (const bp of badPaths) assert.ok(!src.includes(bp), `${name} has no local absolute path`);
  }
});

// ---------- P2 hardening regression tests (fresh independent review of 4a6495b) ----------

test("planner DOM 21: renderDemoComparison guards lastBest before accessing .start/.end", () => {
  const m = appJs.match(/function renderDemoComparison\([\s\S]*?\n}/);
  assert.ok(m, "renderDemoComparison found");
  const body = m[0];
  // The early-return guard must include !lastBest before lastBest.start/.end are read.
  assert.ok(body.includes("!lastBest"), "null guard on lastBest present");
  const guardIdx = body.indexOf("!lastBest");
  const accessIdx = body.indexOf("lastBest.start");
  assert.ok(guardIdx >= 0 && accessIdx > guardIdx, "guard appears before lastBest.start access");
});

test("planner DOM 22: pill() and sheetHtml escape level before class-attribute interpolation", () => {
  // pill(): level must be escaped inside the class attribute.
  assert.ok(appJs.includes('class="pill ${escapeHtml(level)}"'), "pill() escapes level in class attr");
  // sheetHtml pillL: lv must be escaped inside the class attribute.
  assert.ok(appJs.includes('class="pill ${e(lv)}"'), "sheetHtml pillL escapes lv in class attr");
  // sheetHtml strip: h.level must be escaped inside the class attribute.
  assert.ok(appJs.includes('class="${e(h.level)}'), "sheetHtml strip escapes h.level in class attr");
  // No raw unescaped level interpolation remains in a class attribute.
  assert.ok(!appJs.includes('class="pill ${level}"'), "no raw level in pill class");
  assert.ok(!appJs.includes('class="pill ${lv}"'), "no raw lv in pillL class");
  assert.ok(!appJs.includes('class="${h.level}'), "no raw h.level in strip class");
});

test("planner DOM 23: isForecastExpired imports CACHE_STALE_MAX_MS from forecast.js", () => {
  assert.ok(appJs.includes("CACHE_STALE_MAX_MS"), "CACHE_STALE_MAX_MS referenced in app.js");
  // The import statement must pull it from forecast.js.
  const importMatch = appJs.match(/import\s*\{[^}]*CACHE_STALE_MAX_MS[^}]*\}\s*from\s*"\.\/forecast\.js"/);
  assert.ok(importMatch, "CACHE_STALE_MAX_MS imported from ./forecast.js");
  // The function body must use the constant, not a duplicated literal.
  const fnMatch = appJs.match(/function isForecastExpired\([\s\S]*?\n}/);
  assert.ok(fnMatch, "isForecastExpired found");
  assert.ok(fnMatch[0].includes("CACHE_STALE_MAX_MS"), "function uses the imported constant");
  assert.ok(!fnMatch[0].includes("3 * 3600e3"), "no duplicated 3*3600e3 literal in function");
});

test("planner DOM 24: service worker VERSION is hw-25 and no stale hw-24 reference remains", () => {
  assert.ok(swJs.includes("var VERSION = 'hw-25';"), "VERSION is hw-25");
  assert.ok(!swJs.includes("hw-24"), "no hw-24 string remains in sw.js");
  assert.ok(/VERSION = 'hw-\d+'/.test(swJs), "VERSION matches the hw-N pattern");
});
