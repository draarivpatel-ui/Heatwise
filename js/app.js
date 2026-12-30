// HeatWise UI: fetches a free forecast (NWS grid + Open-Meteo for U.S. places, Open-Meteo elsewhere;
// see forecast.js; no API keys), scores each hour with heat.js,
// and renders the plan. No build step, no tracking; nothing leaves the browser except the
// forecast and place-search requests.
import {
  scoreHours, bestWindow, hourAllowed, hydrationPlan, acclimatizationSchedule, sampleHours,
  cToF, localHour, SEVERITY, AIA_EDGES, fToC, SAMPLE_PLACE, WORKLOADS, CLOTHING, allClear
} from "./heat.js";
import { STRINGS, PRESETS } from "./i18n.js";
import { renderValidation } from "./validation-ui.js";
import { getForecastCached, zoneLabel, CACHE_STALE_MAX_MS } from "./forecast.js";
import { searchPlaces } from "./places.js";
import { REPLAY, replayHours, planDays, coachPlan, coachPlanText, dayKey, assessWindow, planOrigin } from "./plan.js";
import { hourBreaks, planCsv, parentVerdict, restBreakRule } from "./breaks.js";
import { codePointSlice } from "./text-utils.js";

const $ = (id) => document.getElementById(id);
const state = {
  lang: "en",
  place: null,  // { name, lat, lon }
  data: null,   // { hours, isSample, tz, tzAbbr, place }
  busy: false,
  urlDay: null,          // plan day from a shared link (?pd=YYYY-MM-DD)
  sheetLangTouched: false,
  judgeDemo: false,
  parentQuickView: false,
  placeEdited: false,    // the #place box has an unsubmitted query that takes precedence on Build
  searchSeq: 0,          // monotonic id; superseded search responses are ignored
};

let renderEvaluationDrawer = null;
let renderCoolingLabDrawer = null;

const t = (key) => STRINGS[state.lang][key] ?? STRINGS.en[key] ?? key;
const escapeHtml = (s) => String(s).replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch]));
const fillText = (key, values) => Object.entries(values || {}).reduce((out, [k, v]) => out.replaceAll("{" + k + "}", v), t(key));
function setProofRows(rows) {
  const dl = $("judgeProofStats");
  dl.textContent = "";
  for (const [label, value] of rows) {
    const dt = document.createElement("dt");
    const dd = document.createElement("dd");
    dt.textContent = label;
    dd.textContent = value;
    dl.append(dt, dd);
  }
  dl.hidden = false;
}
const LOCALE = () => (state.lang === "es" ? "es-US" : "en-US");

// ---------- i18n ----------
function applyLang() {
  document.documentElement.lang = state.lang;
  document.documentElement.classList.remove("i18n-wait"); // set by the inline script in index.html for Spanish visitors
  document.querySelectorAll("[data-i18n]").forEach((el) => { el.textContent = t(el.dataset.i18n); });
  document.querySelectorAll("[data-i18n-placeholder]").forEach((el) => { el.placeholder = t(el.dataset.i18nPlaceholder); });
  document.querySelectorAll("[data-lang]").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.lang === state.lang)));
  document.querySelectorAll("[data-show-lang]").forEach((el) => { el.hidden = el.dataset.showLang !== state.lang; });
  const sel = $("preset"), cur = sel.value || "football";
  sel.innerHTML = Object.keys(PRESETS).map((k) => `<option value="${k}">${escapeHtml(t("presets")[k])}</option>`).join("");
  sel.value = cur;
  const e = $("earliest").value, l = $("latest").value;
  fillHourSelect($("earliest"), e === "" ? 6 : Number(e), false);
  fillHourSelect($("latest"), l === "" ? 21 : Number(l), true);
  if (!state.sheetLangTouched) $("sheetLang").value = state.lang;
  renderPlaceLabel();
  if (state.data) render();
  renderValidation(state.lang);
  if (renderEvaluationDrawer) renderEvaluationDrawer(state.lang, { recompute: false });
  if (renderCoolingLabDrawer) renderCoolingLabDrawer(state.lang);
}

function fillHourSelect(sel, value, allowMidnight) {
  const opts = [];
  for (let h = allowMidnight ? 1 : 0; h <= (allowMidnight ? 24 : 23); h++) opts.push(`<option value="${h}">${hourLabel(h)}</option>`);
  sel.innerHTML = opts.join("");
  sel.value = String(value);
  if (sel.value === "") sel.selectedIndex = 0;
}

function hourLabel(h, lang = state.lang) {
  if (h === 24 || h === 0) return lang === "es" ? "medianoche" : "midnight";
  if (h === 12) return lang === "es" ? "mediodía" : "noon";
  return new Intl.DateTimeFormat(lang === "es" ? "es-US" : "en-US", { hour: "numeric", timeZone: "UTC" }).format(new Date(Date.UTC(2026, 0, 1, h)));
}

function renderPlaceLabel() {
  const p = state.data?.isSample && !state.data?.fallbackFor ? null : state.place;
  $("placeLabel").textContent = p ? `${p.label === "myLocation" ? t("myLocation") + " (" + p.name + ")" : p.name}` : "";
}

// ---------- time formatting (in the forecast place's own time zone, DST-aware) ----------
const fmtCache = new Map();
function fmt(opts) {
  const key = LOCALE() + JSON.stringify(opts) + (state.data?.tz || "");
  if (!fmtCache.has(key)) fmtCache.set(key, new Intl.DateTimeFormat(LOCALE(), { ...opts, ...(state.data?.tz ? { timeZone: state.data.tz } : {}) }));
  return fmtCache.get(key);
}
const fmtTime = (ms, withDay = true) => fmt(withDay ? { weekday: "short", hour: "numeric" } : { hour: "numeric" }).format(new Date(ms));
const fmtF = (c) => `${Math.round(cToF(c))}°F`;
const fmtFC = (c) => `${cToF(c).toFixed(1)}°F (${c.toFixed(1)}°C)`;

function setStatus(msg, isError = false) {
  const el = $("status");
  el.textContent = msg || "";
  el.classList.toggle("error", !!isError);
}

// ---------- data ----------
/** Index of the hour containing "now" (or the first future hour). */
function currentIndex(hours, now = Date.now()) {
  const i = hours.findIndex((h) => now < h.t + 3600e3);
  return i >= 0 ? i : 0;
}

/** EN/ES label for a plan built from the saved forecast; "" for a fresh one. Re-rendered on language switch. */
function cacheStatusText(d = state.data, now = Date.now()) {
  if (!d || !d.cachedAt || d.isSample || d.isReplay) return "";
  const n = Math.max(1, Math.round((now - d.cachedAt) / 60000));
  return t(d.cacheFallback ? "cachedFallback" : "cachedAgo").replace("{n}", n);
}

/**
 * True when the rendered forecast is a saved copy older than CACHE_STALE_MAX_MS (3 h).
 * Expired output is withheld from sharing and printing until Refresh. Replay and sample are exempt.
 */
function isForecastExpired(d = state.data, now = Date.now()) {
  if (!d || d.isSample || d.isReplay || !d.cachedAt) return false;
  return now - d.cachedAt > CACHE_STALE_MAX_MS;
}
function showCacheStatus() {
  const msg = cacheStatusText();
  setStatus(msg);
  $("refreshBtn").hidden = !msg;
}

async function loadPlace(place, { force = false } = {}) {
  state.place = place;
  state.placeEdited = false; // a selection clears the edit flag
  // Leaving a replay: reset the proof rows, note, demo flag and old day selection.
  if (state.data?.isReplay) { state.judgeDemo = false; state.urlDay = null; }
  // Pressing Refresh disables it while loading, which drops keyboard focus to <body>; remember where to put it back.
  const returnTo = document.activeElement;
  renderPlaceLabel();
  setStatus(t(force ? "refreshing" : "loading"));
  setBusy(true);
  try {
    const { hours, tz, tzAbbr, source, cachedAt, cacheFallback } = await getForecastCached(place.lat, place.lon, { force, storage: (() => { try { return window.localStorage; } catch { return null; } })() });
    const future = hours.slice(currentIndex(hours));
    if (future.length < 6) throw new Error("too few hours");
    state.data = { hours: future, isSample: false, tz, tzAbbr, place, source, fetchedAt: Date.now(), cachedAt, cacheFallback: !!cacheFallback };
    $("retryBtn").hidden = true;
    showCacheStatus();
    // A successful refresh leaves no cache label; say so, so screen readers hear the result (aria-live) too.
    if (force && !cacheStatusText()) setStatus(t("refreshed"));
  } catch (e) {
    console.warn(e);
    // Keep the place so "Try again" and the share link still point at it, but show the labelled sample day.
    loadSample(false, place);
    // No connection at all (the browser says so) gets its own message, not "try again in a minute".
    setStatus(t(navigator.onLine === false ? "errOffline" : "errApi"), true);
    $("retryBtn").hidden = false;
    $("refreshBtn").hidden = true;
    if (force) restoreFocus(returnTo, $("retryBtn"));
    return;
  } finally {
    setBusy(false);
  }
  render(!force);
  // "Refresh now" keeps the user where they are: back on the button if it's still there (refresh failed, saved
  // forecast kept), otherwise on the status line that now says "Forecast updated".
  if (force) restoreFocus(returnTo, $("status"));
}

/** Put keyboard focus back after a busy spell, only if it was dropped to <body>. */
function restoreFocus(prev, fallback) {
  const a = document.activeElement;
  if (a && a !== document.body) return;
  const ok = (el) => el && el !== document.body && el.isConnected && !el.disabled && !el.hidden && el.getClientRects().length > 0;
  (ok(prev) ? prev : fallback)?.focus({ preventScroll: true });
}

function loadSample(clearStatus = true, fallbackFor = null) {
  if (state.data?.isReplay) { state.judgeDemo = false; state.urlDay = null; }
  state.data = { hours: sampleHours(Date.now()), isSample: true, tz: SAMPLE_PLACE.tz, tzAbbr: "", place: SAMPLE_PLACE, fallbackFor, fetchedAt: Date.now() };
  $("refreshBtn").hidden = true;
  if (clearStatus) { setStatus(""); $("retryBtn").hidden = true; }
  renderPlaceLabel();
  render(true);
}

// Historical replay: Phoenix Sky Harbor (KPHX), June 26, 1990 (archived observations; see validation.js / plan.js).
let replayCache = null;
async function loadReplay() {
  setStatus(t("replayLoading"));
  setBusy(true);
  try {
    if (!replayCache) {
      const res = await fetch(new URL(`../data/validation/${REPLAY.file}`, import.meta.url));
      if (!res.ok) throw new Error("replay " + res.status);
      replayCache = await res.json();
    }
  } catch (e) {
    console.warn(e);
    setStatus(t("errReplay"), true);
    return;
  } finally {
    setBusy(false);
  }
  const day = replayCache;
  state.place = null;
  state.data = {
    hours: replayHours(day), isSample: false, isReplay: true, tz: day.tz, tzAbbr: "MST",
    place: { ...REPLAY.place, name: day.name }, source: { inputs: "replay" }, fetchedAt: Date.now(),
  };
  state.urlDay = state.urlDay || REPLAY.day;
  $("retryBtn").hidden = true;
  $("refreshBtn").hidden = true;
  setStatus("");
  renderPlaceLabel();
  render(true);
}

function setBusy(b) {
  state.busy = b;
  ["searchBtn", "geoBtn", "sampleBtn", "judgeDemoBtn", "retryBtn", "replayBtn", "refreshBtn"].forEach((id) => { $(id).disabled = b; });
  document.querySelector("button.primary").disabled = b;
}

// ---------- profile ----------
function profile() {
  const dur = Math.round(Number($("duration").value));
  return {
    guideline: $("guideline").value === "osha" ? "osha" : "aia",
    workload: own(WORKLOADS, $("workload").value) ? $("workload").value : "moderate",
    acclimatized: $("acclimatized").checked,
    clothing: own(CLOTHING, $("clothing").value) ? $("clothing").value : "work",
    duration: Math.min(12, Math.max(1, Number.isFinite(dur) && dur > 0 ? dur : 1)),
    earliest: Number($("earliest").value),
    latest: Number($("latest").value),
  };
}

function syncGuidelineFields() {
  const aia = $("guideline").value !== "osha";
  $("aiaFields").hidden = !aia;
  $("oshaFields").hidden = aia;
}

// ---------- render ----------
let lastScored = null, lastBest = null, lastAllowed = null, lastDecision = null;

function render(scrollTo = false) {
  if (!state.data) return;
  const p = profile();
  const aia = p.guideline === "aia";
  const tz = state.data.tz;
  const replay = !!state.data.isReplay;
  if (state.data.isSample && Date.now() - state.data.fetchedAt > 3600e3) state.data.hours = sampleHours(Date.now());
  // A replay shows its whole archived day; a forecast shows the next 48 hours from now.
  const visible = replay ? state.data.hours : state.data.hours.slice(currentIndex(state.data.hours)).slice(0, 48);
  if (!replay && (!visible.length || visible[0].t + 3600e3 <= Date.now() || (visible.length < 6 && !state.data.isSample))) {
    // Every forecast hour has passed (tab left open for days): get a fresh one instead of showing old hours.
    if (state.place && !state.busy) loadPlace(state.place); else loadSample();
    return;
  }
  const scored = scoreHours(visible, p, state.data.place);
  const sameHours = p.earliest === p.latest;
  const allowed = (h) => hourAllowed(localHour(h.t, tz), p.earliest, p.latest);
  const best = bestWindow(scored, p.duration, allowed);
  const decision = assessWindow(scored, best, { guideline: p.guideline, duration: p.duration });
  lastScored = scored; lastBest = best; lastAllowed = allowed; lastDecision = decision;

  $("results").hidden = false;
  $("sampleBanner").hidden = !state.data.isSample;
  $("replayBanner").hidden = !replay;
  $("nowTitle").textContent = replay ? t("peakTitle") : t("nowTitle");
  $("chartTitle").textContent = replay ? t("chartTitleReplay") : t("chartTitle");
  const model = scored.some((h) => h.model === "liljegren") ? t("modelLiljegren") : t("modelBom");
  const origin = planOrigin(state.data);
  const where = state.data.isSample ? "" : replay ? `${state.data.place.name} · ` : `${t("forecastFor")} ${state.data.place.label === "myLocation" ? t("myLocation") : state.data.place.name} · `;
  const zone = visible.length ? zoneLabel(state.data.tz, visible[0].t, visible[visible.length - 1].t, state.data.tzAbbr) : state.data.tzAbbr;
  const cacheNote = cacheStatusText();
  $("forecastMeta").textContent = `${where}${t("timesIn")}${zone ? " (" + zone + ")" : ""} · ${model}${cacheNote ? " · " + cacheNote : ""}`;
  renderSource(visible);
  $("aiaNote").hidden = !aia;
  $("acclAthlete").hidden = !aia;
  $("printSummary").textContent = printSummaryText(p);

  // This hour (in a replay: the hottest hour of the day)
  const now = replay ? scored.reduce((a, h) => (h.margin > a.margin ? h : a)) : scored[0];
  setRiskCard("nowCard", now.level);
  $("nowRisk").innerHTML = `${pill(now.level)} <span class="when">${escapeHtml(fmtTime(now.t))}</span>`;
  $("nowStats").innerHTML = statsHtml(now, aia);
  $("nowAdvice").textContent = advice(now.level, aia);

  // Safest window: decision first. A blocked window leads with the action, not the time.
  $("bestWarn").hidden = true;
  if (decision.status === "fits" && decision.recommended) {
    const worst = decision.worst;
    setRiskCard("bestCard", worst.level);
    $("bestTitle").textContent = t("bestTitle");
    $("bestTime").innerHTML = `${escapeHtml(fmtTime(decision.recommended.startT))} - ${escapeHtml(fmtTime(decision.recommended.endT, false))}`;
    $("bestStats").innerHTML = `<dt>${t("worstHour")}</dt><dd>${pill(worst.level)} ${escapeHtml(fmtTime(worst.t, false))}</dd>` + statsHtml(worst, aia);
    const clear = allClear(scored, allowed);
    $("bestAdvice").textContent = (clear ? t(aia ? "allClearAia" : "allClearOsha") + " " : "") + advice(worst.level, aia) + (sameHours ? " " + t("hoursInvalid") : "");
  } else if (decision.status === "halt" || decision.status === "shorten" || decision.status === "overLimit") {
    // Blocked: lead with the action. Show the limiting hour, value, rule and cap below.
    const worst = decision.worst;
    setRiskCard("bestCard", worst ? worst.level : "");
    $("bestTitle").textContent = decision.status === "halt" ? t("decisionHalt")
      : decision.status === "shorten" ? t("decisionShorten")(decision.cap)
      : t("decisionOverLimit");
    $("bestTime").textContent = "";
    if (worst) {
      $("bestStats").innerHTML = `<dt>${t("worstHour")}</dt><dd>${pill(worst.level)} ${escapeHtml(fmtTime(worst.t, false))}</dd>` + statsHtml(worst, aia);
      $("bestAdvice").textContent = advice(worst.level, aia);
    } else {
      $("bestStats").innerHTML = "";
      $("bestAdvice").textContent = "";
    }
  } else {
    // noFit or unavailable
    setRiskCard("bestCard", "");
    $("bestTitle").textContent = t("bestTitle");
    $("bestTime").textContent = "-";
    $("bestStats").innerHTML = "";
    $("bestAdvice").textContent = decision.status === "noFit" ? t("decisionNoFit") : t("decisionUnavailable");
  }

  renderChart();
  $("hourTable").innerHTML = tableHtml(scored, aia);
  $("nightNote").hidden = !scored.some((h) => h.likelyOverestimate);

  // Water plan
  const w = hydrationPlan(p.duration);
  const items = [STRINGS[state.lang].waterLine(w), t("waterThirst"), t("waterMax"), t("waterCool"), t("waterAvoid")];
  if (w.electrolytes) items.push(t("waterElectro"));
  if (aia) items.push(t("waterAia"));
  $("waterList").innerHTML = items.map((s) => `<li>${escapeHtml(s)}</li>`).join("");

  renderAccl();
  renderCoach();
  renderJudgeProof();
  renderBreaks();
  renderParentQuickView();
  syncUrl();
  if (scrollTo) {
    $("results").scrollIntoView({ behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth", block: "start" });
    $("results").focus({ preventScroll: true });
  }
}

const pill = (level) => `<span class="pill ${escapeHtml(level)}">${escapeHtml(t("level_" + level))}</span>`;
const advice = (level, aia) => (aia ? t("aia_" + level) : t("adv_" + level));

/** Which weather source fed this plan (shown under the plan; see forecast.js). */
function sourceText(data, visible) {
  if (data.isSample) return t("sourceSample");
  if (data.isReplay) return t("sourceReplay");
  const src = data.source || { inputs: "open-meteo" };
  if (src.inputs === "nws") {
    const n = visible.filter((h) => h.src === "nws").length;
    return n < visible.length ? `${t("sourceNws")}. ${t("sourceNwsPartial")(n, visible.length)}` : t("sourceNws");
  }
  if (src.inputs === "nws-only") return t("sourceNwsOnly");
  if (src.reason === "outside") return t("sourceOmOutside");
  if (src.reason === "error" || src.reason === "stale") return t("sourceOmError");
  return t("sourceOm");
}

function renderSource(visible) {
  const d = state.data, el = $("forecastSource");
  const nws = !d.isSample && (d.source?.inputs === "nws" || d.source?.inputs === "nws-only");
  el.className = "small source-line" + (d.source?.reason === "error" || d.source?.reason === "stale" ? " warn" : "");
  el.dataset.source = d.isSample ? "sample" : d.isReplay ? "replay" : d.source?.inputs || "open-meteo";
  const link = nws
    ? ` · <a href="https://forecast.weather.gov/MapClick.php?lat=${d.place.lat.toFixed(4)}&amp;lon=${d.place.lon.toFixed(4)}" target="_blank" rel="noopener">${escapeHtml(t("nwsLink"))}</a>`
    : "";
  el.innerHTML = escapeHtml(sourceText(d, visible)) + link;
}

function printSummaryText(p) {
  const pr = $("preset");
  const parts = [`${t("printSummary")}: ${pr.options[pr.selectedIndex]?.text || ""}`,
    p.guideline === "aia" ? `${t("gl_aia")}` : `${t("gl_osha")} - ${$("workload").selectedOptions[0]?.text}, ${p.acclimatized ? t("acclimatized") : t("notAcclimatized")}, ${$("clothing").selectedOptions[0]?.text}`,
    `${t("duration")}: ${p.duration}`, `${t("earliest")}: ${hourLabel(p.earliest)}`, `${t("latest")}: ${hourLabel(p.latest)}`];
  return parts.join(" · ");
}

// Usual session length the schedule uses: kept inside 10-720 min; a blank or unreadable box means the 120-min default.
function acclMinutes() {
  const raw = $("acclUsual").value.trim(), n = Math.round(Number(raw));
  return raw === "" || !Number.isFinite(n) ? 120 : Math.min(720, Math.max(10, n));
}
function renderAccl() {
  const usual = acclMinutes();
  const sched = acclimatizationSchedule(usual, $("acclNew").checked);
  $("acclList").innerHTML = sched.map((d) => `<li>${t("acclDay")} ${d.day}: ${d.pct}% → ${d.minutes} ${t("acclMax")}</li>`).join("");
}

function renderJudgeProof() {
  const proofEl = $("judgeProof");
  if (!proofEl) return;
  // The proof card lives inside #results and is only shown for a replay.
  const show = state.judgeDemo && state.data?.isReplay && lastScored;
  proofEl.hidden = !show;
  if (!show) return;
  const scored = lastScored, best = lastBest, decision = lastDecision, p = profile();
  const peak = scored.reduce((a, h) => (cToF(h.wbgt) > cToF(a.wbgt) ? h : a), scored[0]);
  let windowText = t("noWindow"), windowLevel = t("noWindow");
  if (decision && decision.status === "fits" && decision.recommended) {
    const worst = decision.worst;
    windowLevel = t("level_" + worst.level);
    windowText = fillText("judgeProofWindowText", {
      start: fmtTime(decision.recommended.startT), end: fmtTime(decision.recommended.endT, false),
      level: windowLevel, wbgt: cToF(worst.wbgt).toFixed(1) + "°F",
    });
  } else if (decision && (decision.status === "halt" || decision.status === "shorten" || decision.status === "overLimit")) {
    windowLevel = decision.worst ? t("level_" + decision.worst.level) : t("noWindow");
    windowText = decision.status === "halt" ? t("decisionHalt")
      : decision.status === "shorten" ? t("decisionShorten")(decision.cap)
      : t("decisionOverLimit");
  }
  const order = p.guideline === "aia" ? ["black", "red", "orange", "yellow", "green"] : ["extreme", "high", "caution", "low"];
  const flags = order.map((lv) => `${scored.filter((h) => h.level === lv).length} ${t("level_" + lv)}`).join(", ");
  setProofRows([
    [t("judgeProofPeakLabel"), fillText("judgeProofPeakText", { wbgt: cToF(peak.wbgt).toFixed(1) + "°F", time: fmtTime(peak.t), hi: Math.round(peak.heatIndexF) + "°F" })],
    [t("judgeProofWindowLabel"), windowText],
    [t("judgeProofFlagsLabel"), flags],
    [t("judgeProofVerdictLabel"), fillText("judgeProofVerdictText", { peakLevel: t("level_" + peak.level), windowLevel })],
  ]);
  $("judgeProofStatus").textContent = t("judgeProofReady");
  const note = $("judgeProofNote");
  note.textContent = fillText("judgeProofEngine", { hours: scored.length });
  note.hidden = false;
  renderDemoComparison(scored, p);
}

// ---------- interactive water/rest break timeline ----------
function renderBreaks() {
  const strip = $("breaksStrip");
  const detail = $("breaksDetail");
  if (!strip || !lastScored) return;
  const p = profile();
  const breaks = hourBreaks(lastScored, { guideline: p.guideline, duration: p.duration });
  const tz = state.data?.tz;
  strip.innerHTML = breaks.map((b, i) => {
    const h = lastScored[i];
    const classes = ["breaks-cell"];
    if (b.note === "noOutdoor") classes.push("is-none");
    else if (b.water && b.rest) classes.push("has-both");
    else if (b.water) classes.push("has-water");
    else if (b.rest) classes.push("has-rest");
    const icons = [];
    if (b.water) icons.push("&#128167;"); // water drop
    if (b.rest && b.note !== "noOutdoor") icons.push("&#9208;"); // pause
    if (b.note === "noOutdoor") icons.push("&#9940;"); // no-entry
    const hour = fmtTime(h.t, false);
    return `<div role="listitem"><button type="button" class="${classes.join(" ")}" data-break-i="${i}"`
      + ` aria-label="${escapeHtml(hour + ": " + t("level_" + b.level))}">`
      + `<span class="bk-hour">${escapeHtml(hour)}</span>`
      + `<span class="bk-icon" aria-hidden="true">${icons.join(" ")}</span>`
      + `</button></div>`;
  }).join("");
  detail.hidden = true;
  detail.textContent = "";
  strip.querySelectorAll("[data-break-i]").forEach((btn) => {
    const show = () => {
      const i = Number(btn.dataset.breakI);
      const b = breaks[i];
      const h = lastScored[i];
      const parts = [`<strong>${escapeHtml(fmtTime(h.t))}</strong> - ${escapeHtml(t("level_" + b.level))}`];
      if (b.note === "noOutdoor") parts.push(escapeHtml(t("breaksNoOutdoor")));
      else {
        if (b.water) parts.push(escapeHtml(t("breaksWater")));
        if (b.rest) {
          const restKey = "breaksR" + b.rest.slice(1); // "rest_3_20" -> "breaksRest_3_20"
          parts.push(escapeHtml(t(restKey)));
        }
        if (b.note === "overLimit") parts.push(escapeHtml(t("breaksOverLimit")));
      }
      detail.innerHTML = parts.join(" · ");
      detail.hidden = false;
    };
    btn.addEventListener("click", show);
    btn.addEventListener("focus", show);
  });
}

// ---------- parent/guardian quick view ----------
function renderParentQuickView() {
  const box = $("parentQuickView");
  const btn = $("parentViewBtn");
  if (!box || !btn) return;
  box.hidden = !state.parentQuickView;
  btn.setAttribute("aria-pressed", String(state.parentQuickView));
  btn.textContent = state.parentQuickView ? t("parentViewExit") : t("parentViewBtn");
  if (!state.parentQuickView || !lastScored || !lastDecision) return;
  const p = profile();
  const verdict = parentVerdict(lastDecision, lastScored, { guideline: p.guideline });
  const banner = $("parentBanner");
  banner.className = "parent-banner " + verdict.status;
  banner.textContent = t("parent" + verdict.status.charAt(0).toUpperCase() + verdict.status.slice(1));
  const win = $("parentWindow");
  if (lastDecision.status === "fits" && lastDecision.recommended) {
    win.textContent = `${t("parentWindowLabel")}: ${fmtTime(lastDecision.recommended.startT)} - ${fmtTime(lastDecision.recommended.endT, false)}`;
    win.hidden = false;
  } else {
    win.hidden = true;
  }
  const actions = $("parentActions");
  const key = verdict.status.charAt(0).toUpperCase() + verdict.status.slice(1);
  actions.innerHTML = [1, 2, 3].map((n) => `<li>${escapeHtml(t(`parentAction${n}${key}`))}</li>`).join("");
}

/**
 * The demo comparison: a labeled example 3-5 PM practice vs the computed morning choice,
 * both scored from lastScored with assessWindow(). Only shown for the default football
 * replay settings; hidden when the settings change. The delta is computed before rounding.
 */
function renderDemoComparison(scored, p) {
  const el = $("judgeDemoCompare");
  if (!el) return;
  const isDefaultFootball = state.data?.isReplay && p.guideline === "aia" && p.duration === 2 && p.earliest === 6 && p.latest === 21;
  if (!isDefaultFootball || !lastDecision) { el.hidden = true; el.innerHTML = ""; return; }
  const tz = state.data.tz;
  // Find the 3-5 PM slice (15:00 and 16:00 local) and the computed best slice.
  const idx3pm = scored.findIndex((h) => localHour(h.t, tz) === 15);
  const example = idx3pm >= 0 && idx3pm + 1 < scored.length ? { start: idx3pm, end: idx3pm + 1 } : null;
  const exDecision = assessWindow(scored, example, { guideline: "aia", duration: 2 });
  const bestDecision = lastDecision;
  if (!example || !lastBest || exDecision.status === "unavailable" || exDecision.status === "noFit" || bestDecision.status !== "fits" || !bestDecision.recommended) {
    el.hidden = true; el.innerHTML = "";
    return;
  }
  const exWorst = exDecision.worst, bestWorst = bestDecision.worst;
  const exBlack = scored.slice(example.start, example.end + 1).filter((h) => h.level === "black").length;
  const bestBlack = scored.slice(lastBest.start, lastBest.end + 1).filter((h) => h.level === "black").length;
  const deltaF = cToF(exWorst.wbgt) - cToF(bestWorst.wbgt); // computed before rounding
  el.innerHTML = `<p><strong>${escapeHtml(t("examplePractice"))}</strong>: ${escapeHtml(fmtTime(scored[example.start].t))} - ${escapeHtml(fmtTime(scored[example.end].t + 3600e3, false))}, `
    + `${escapeHtml(t("level_" + exWorst.level))} ${cToF(exWorst.wbgt).toFixed(1)}°F WBGT (${exBlack} ${escapeHtml(t("level_black"))})</p>`
    + `<p>${escapeHtml(fillText("exampleChange", { delta: deltaF.toFixed(1), from: cToF(exWorst.wbgt).toFixed(1), to: cToF(bestWorst.wbgt).toFixed(1), black: exBlack - bestBlack }))}</p>`;
  el.hidden = false;
}

function setRiskCard(id, level) {
  const el = $(id);
  el.className = "card risk-card" + (level ? " sev" + SEVERITY[level] : "");
}

function statsHtml(h, aia) {
  const main = aia
    ? `<dt>${t("wbgtLabel")}</dt><dd>${fmtFC(h.wbgt)}${h.likelyOverestimate ? " *" : ""}</dd>
       <dt>${t("greenLimitLabel")}</dt><dd>${AIA_EDGES[0].toFixed(1)}°F</dd>`
    : `<dt>${t("effLabel")}</dt><dd>${fmtFC(h.effWbgt)}${h.likelyOverestimate ? " *" : ""}</dd>
       <dt>${t("limitLabel")}</dt><dd>${fmtFC(h.limit)}</dd>`;
  return `${main}
    <dt>${t("hiLabel")}</dt><dd>${Math.round(h.heatIndexF)}°F</dd>
    <dt>${t("airLabel")}</dt><dd>${fmtF(h.tempC)} · ${Math.round(h.rh)}% ${t("rhAbbr")}</dd>`;
}

function tableHtml(scored, aia) {
  const head = `<tr><th scope="col">${t("thTime")}</th><th scope="col">${t("thTemp")}</th><th scope="col">${t("thRh")}</th><th scope="col">${t("thHi")}</th><th scope="col">${t("thWbgt")}</th><th scope="col">${t("thRisk")}</th></tr>`;
  const rows = scored.map((h) => `<tr${lastAllowed && !lastAllowed(h) ? ' class="off"' : ""}>
    <th scope="row">${escapeHtml(fmtTime(h.t))}</th>
    <td>${fmtF(h.tempC)}</td>
    <td>${Math.round(h.rh)}%</td>
    <td>${Math.round(h.heatIndexF)}°F</td>
    <td>${cToF(aia ? h.wbgt : h.effWbgt).toFixed(1)}°F${h.likelyOverestimate ? " *" : ""}</td>
    <td>${pill(h.level)}</td></tr>`).join("");
  return `<thead>${head}</thead><tbody>${rows}</tbody>`;
}

// ---------- chart (hand-drawn SVG, sized to its container so text stays readable on phones) ----------
const SEV_FILL = ["#dcfce7", "#fef9c3", "#ffedd5", "#fee2e2", "#e5e7eb"];
const SEV_STROKE = ["#15803d", "#a16207", "#c2410c", "#b91c1c", "#111827"];

function renderChart() {
  const scored = lastScored, best = lastBest, allowed = lastAllowed, decision = lastDecision;
  if (!scored) return;
  const p = profile();
  const aia = p.guideline === "aia";
  const box = $("chart");
  const W = Math.max(300, Math.min(1000, Math.round(box.clientWidth || 960)));
  const H = W < 520 ? 240 : 300;
  const L = 44, R = 10, T = 12, B = 46;
  const n = scored.length;
  const valF = scored.map((h) => cToF(aia ? h.wbgt : h.effWbgt));
  const lines = aia
    ? AIA_EDGES.map((f, i) => ({ f, sev: i + 1 }))
    : [{ f: cToF(scored[0].limit), sev: 3 }];
  const all = valF.concat(lines.map((l) => l.f));
  let lo = Math.floor(Math.min(...valF) - 3), hi = Math.ceil(Math.max(...valF) + 3);
  // keep the lowest threshold in view so the chart always shows "how far from the line"
  lo = Math.min(lo, Math.floor(Math.min(...lines.map((l) => l.f)) - 2));
  hi = Math.max(hi, Math.ceil(Math.min(Math.max(...all), hi + 6)));
  const span = Math.max(4, hi - lo);
  const x = (i) => L + (i * (W - L - R)) / n;
  const y = (v) => T + ((hi - v) * (H - T - B)) / span;
  const bw = (W - L - R) / n;
  let s = `<svg viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" xmlns="http://www.w3.org/2000/svg" font-size="12" font-family="system-ui, sans-serif" aria-hidden="true" focusable="false">`;
  scored.forEach((h, i) => {
    const on = allowed(h);
    s += `<rect x="${x(i).toFixed(1)}" y="${T}" width="${(bw + 0.6).toFixed(1)}" height="${H - T - B}" fill="${SEV_FILL[SEVERITY[h.level]]}" opacity="${on ? 1 : 0.35}"/>`;
  });
  const step = span > 24 ? 6 : span > 12 ? 4 : 2;
  for (let v = Math.ceil(lo / step) * step; v <= hi; v += step) {
    s += `<line x1="${L}" x2="${W - R}" y1="${y(v).toFixed(1)}" y2="${y(v).toFixed(1)}" stroke="#000" stroke-opacity="0.07"/>`;
    s += `<text x="${L - 6}" y="${(y(v) + 4).toFixed(1)}" text-anchor="end" fill="#57534e">${v}°</text>`;
  }
  lines.forEach((l) => {
    if (l.f < lo || l.f > hi) return;
    s += `<line x1="${L}" x2="${W - R}" y1="${y(l.f).toFixed(1)}" y2="${y(l.f).toFixed(1)}" stroke="${SEV_STROKE[l.sev]}" stroke-width="1.6" stroke-dasharray="6 4"/>`;
    s += `<text x="${W - R - 4}" y="${(y(l.f) - 4).toFixed(1)}" text-anchor="end" fill="${SEV_STROKE[l.sev]}" font-weight="700" stroke="#fff" stroke-width="3" stroke-linejoin="round" paint-order="stroke">${l.f.toFixed(l.f % 1 ? 1 : 0)}°F</text>`;
  });
  // Only a "fits" decision gets an outline; a blocked window is never highlighted.
  // The outline is neutral (dark slate), not green, so it does not imply every selected zone is green.
  if (best && decision && decision.status === "fits") {
    s += `<rect x="${x(best.start).toFixed(1)}" y="${T + 1}" width="${(bw * (best.end - best.start + 1)).toFixed(1)}" height="${H - T - B - 2}" fill="none" stroke="#475569" stroke-width="3" rx="4"/>`;
  }
  const pts = valF.map((v, i) => `${(x(i) + bw / 2).toFixed(1)},${y(v).toFixed(1)}`).join(" ");
  s += `<polyline points="${pts}" fill="none" stroke="#431407" stroke-width="2.5" stroke-linejoin="round"/>`;
  // Two-line tick labels (hour, then weekday) so they never collide on a 390 px phone, in either language.
  const every = W < 520 ? 12 : 6;
  const dayFmt = fmt({ weekday: "short" });
  scored.forEach((h, i) => {
    if (i % every === 0) {
      const cx = x(i) + bw / 2;
      const anchor = i === 0 ? "start" : cx > W - R - 30 ? "end" : "middle";
      const labelX = (i === 0 ? x(i) : cx).toFixed(1);
      s += `<line x1="${cx.toFixed(1)}" x2="${cx.toFixed(1)}" y1="${H - B}" y2="${H - B + 4}" stroke="#78716c"/>`;
      s += `<text x="${labelX}" y="${H - B + 17}" text-anchor="${anchor}" fill="#57534e">${escapeHtml(fmtTime(h.t, false))}`
        + `<tspan x="${labelX}" dy="14">${escapeHtml(dayFmt.format(new Date(h.t)))}</tspan></text>`;
    }
  });
  box.innerHTML = s + "</svg>";
  const showBest = best && decision && decision.status === "fits";
  const bestText = showBest ? `${fmtTime(scored[best.start].t)} - ${fmtTime(scored[best.end].t + 3600e3, false)}` : "";
  box.setAttribute("aria-label", STRINGS[state.lang][state.data.isReplay ? "chartAriaReplay" : "chartAria"](`${Math.round(Math.min(...valF))}°F`, `${Math.round(Math.max(...valF))}°F`, bestText));

  const levels = aia ? ["green", "yellow", "orange", "red", "black"] : ["low", "caution", "high", "extreme"];
  $("legend").innerHTML = levels.map((lv) => `<li><span class="sw sw-sev${SEVERITY[lv]}"></span>${escapeHtml(t("level_" + lv))}</li>`).join("")
    + `<li><span class="sw line"></span>${t("legendLine")}</li><li><span class="sw dash"></span>${aia ? t("legendFlags") : t("legendLimit")}</li><li><span class="sw boxk"></span>${t("legendBox")}</li><li><span class="sw faded"></span>${t("legendFaded")}</li>`;
}

let resizeTimer = 0;
window.addEventListener("resize", () => { clearTimeout(resizeTimer); resizeTimer = setTimeout(() => { if (lastScored) renderChart(); }, 150); });

// ---------- one-page coach plan (printable / shareable, English and Spanish) ----------
let lastCoach = null;
const sheetLangs = () => ($("sheetLang").value === "both" ? ["en", "es"] : [$("sheetLang").value === "es" ? "es" : "en"]);
const dfmt = (L, opts) => new Intl.DateTimeFormat(L === "es" ? "es-US" : "en-US", { ...opts, timeZone: state.data.tz || undefined });

/** Formatting + labels for one sheet language (also used for the plain-text share). */
function sheetCtx(L, forText = false) {
  const S = STRINGS[L], p = profile();
  const preset = $("preset").value in S.presets ? $("preset").value : "custom";
  const origin = planOrigin(state.data);
  const replay = origin === "replay";
  const guideline = p.guideline === "aia"
    ? `${S.gl_aia}`
    : `${S.gl_osha} - ${S["wl_" + p.workload]}; ${p.acclimatized ? S.acclimatized : S.notAcclimatized}; ${S["cl_" + p.clothing]}`;
  const d = state.data;
  // Localize the sample place name instead of passing the English SAMPLE_PLACE.name through.
  const placeName = d.isSample ? S.samplePlace : d.place.label === "myLocation" ? `${S.myLocation} (${d.place.name})` : d.place.name;
  // Origin note shown immediately after the title in each sheet and text language.
  let originNote = null;
  if (replay) originNote = S.sheetReplayNote;
  else if (origin === "sample") originNote = S.sampleBanner;
  else if (origin === "sampleFallback") originNote = S.forecastUnavailable;
  else if (origin === "savedAfterError") originNote = S.savedAfterError;
  return {
    S, L, aia: p.guideline === "aia", replay, origin, originNote, duration: p.duration, water: hydrationPlan(p.duration),
    date: (ms) => dfmt(L, { weekday: "long", year: "numeric", month: "long", day: "numeric" }).format(new Date(ms)),
    time: (ms) => dfmt(L, { hour: "numeric", minute: "2-digit" }).format(new Date(ms)),
    hour: (ms) => dfmt(L, { hour: "numeric" }).format(new Date(ms)),
    place: placeName,
    activity: S.presets[preset], guideline,
    hours: `${hourLabel(p.earliest, L)} - ${hourLabel(p.latest, L)}`,
    url: forText ? shareUrl() : "",
  };
}

function renderCoach() {
  if (!lastScored || !state.data) return;
  const p = profile(), tz = state.data.tz;
  const days = planDays(lastScored, tz).filter((d) => d.n >= 3 || lastScored.length < 6);
  const sel = $("planDay");
  const want = [state.urlDay, sel.value, lastBest ? dayKey(lastScored[lastBest.start].t, tz) : null].find((k) => k && days.some((d) => d.key === k)) || days[0]?.key;
  const lab = (d) => dfmt(state.lang, { weekday: "short", month: "short", day: "numeric", ...(state.data.isReplay ? { year: "numeric" } : {}) }).format(new Date(d.first));
  sel.innerHTML = days.map((d) => `<option value="${d.key}">${escapeHtml(lab(d))}</option>`).join("");
  if (want) sel.value = want;
  lastCoach = coachPlan(lastScored, { tz, day: sel.value, duration: p.duration, earliest: p.earliest, latest: p.latest, guideline: p.guideline });
  $("coachSheet").innerHTML = sheetLangs().map((L) => sheetHtml(lastCoach, sheetCtx(L))).join("");
}

function sheetHtml(plan, f) {
  const S = f.S, e = escapeHtml, wb = (h) => cToF(f.aia ? h.wbgt : h.effWbgt).toFixed(1);
  const pillL = (lv) => `<span class="pill ${e(lv)}">${e(S["level_" + lv])}</span>`;
  const rule = (lv) => (f.aia ? S["aia_" + lv] : S["adv_" + lv]);
  const dec = plan.decision;
  const fits = dec && dec.status === "fits" && dec.recommended;
  const inWin = (h) => fits && h.t >= dec.recommended.startT && h.t < dec.recommended.endT;
  const d = state.data;
  let win;
  if (fits) {
    const w = dec.worst;
    win = `<div class="sh-window sh-window-fit"><div>${e(S.sheetWindow)}</div>
      <div class="sh-big">${e(f.time(dec.recommended.startT))} - ${e(f.time(dec.recommended.endT))}</div>
      <p>${e(S.worstHour)}: ${pillL(w.level)} ${e(f.hour(w.t))} · WBGT ${wb(w)}°F</p>
      <p>${e(rule(w.level))}</p></div>`;
  } else if (dec && (dec.status === "halt" || dec.status === "shorten" || dec.status === "overLimit")) {
    const action = dec.status === "halt" ? S.decisionHalt : dec.status === "shorten" ? S.decisionShorten(dec.cap) : S.decisionOverLimit;
    const w = dec.worst;
    win = `<div class="sh-window sev${w ? SEVERITY[w.level] : 3}"><div>${e(S.sheetWindow)}</div>
      <p><strong>${e(action)}</strong></p>
      ${w ? `<p>${e(S.worstHour)}: ${pillL(w.level)} ${e(f.hour(w.t))} · WBGT ${wb(w)}°F</p><p>${e(rule(w.level))}</p>` : ""}</div>`;
  } else {
    const msg = dec && dec.status === "noFit" ? S.decisionNoFit : dec && dec.status === "unavailable" ? S.decisionUnavailable : S.sheetNoWindow;
    win = `<div class="sh-window sev3"><div>${e(S.sheetWindow)}</div><p><strong>${e(msg)}</strong></p></div>`;
  }
  const strip = plan.rows.map((h) => `<li class="${e(h.level)}${inWin(h) ? " best" : ""}"><b>${e(f.hour(h.t))}</b>${e(S["level_" + h.level])}<br>${wb(h)}°F</li>`).join("");
  const water = [S.waterLine(f.water), S.waterMax, f.aia ? S.waterAia : S.waterThirst];
  const src = d.isSample ? S.sourceSample : d.isReplay ? S.sourceReplay : sourceTextFor(S, d);
  return `<section class="sheet" lang="${f.L}" aria-label="${e(S.sheetTitle)} (${e(S["lang_" + f.L])})">
    <h4>${e(S.sheetTitle)}: ${e(f.date(plan.rows[0]?.t ?? Date.now()))}</h4>
    ${f.originNote ? `<p class="sh-replay">${e(f.originNote)}</p>` : ""}
    <dl><dt>${e(S.sheetPlace)}</dt><dd>${e(f.place)}</dd>
      <dt>${e(S.sheetActivity)}</dt><dd>${e(f.activity)} · ${f.duration} h</dd>
      <dt>${e(S.guideline)}</dt><dd>${e(f.guideline)}</dd>
      <dt>${e(S.sheetHours)}</dt><dd>${e(f.hours)}</dd></dl>
    ${win}
    <h5>${e(S.sheetTimeline)}</h5>
    <ul class="sh-strip">${strip}</ul>
    ${plan.partial && !f.replay ? `<p class="sh-foot">${e(S.sheetPartial)}</p>` : ""}
    ${plan.peak ? `<p class="sh-foot">${e(S.sheetPeak)}: ${e(f.hour(plan.peak.t))} · ${e(S["level_" + plan.peak.level])} · WBGT ${wb(plan.peak)}°F · ${e(S.hiLabel)} ${Math.round(plan.peak.heatIndexF)}°F</p>` : ""}
    <h5>${e(S.sheetRules)}</h5>
    <ul class="sh-rules">${plan.levels.map((lv) => `<li>${pillL(lv)} ${e(rule(lv))}</li>`).join("")}</ul>
    <div class="sh-cols"><div>
      <h5>${e(S.sheetWater)}</h5><ul>${water.map((x) => `<li>${e(x)}</li>`).join("")}</ul>
      <h5>${e(S.sheetChecklist)}</h5><ul><li>${e(S.sheetCheck1)}</li><li>${e(S.sheetCheck2)}</li><li>${e(S.sheetCheck3)}</li></ul>
    </div><div>
      <h5>${e(S.signsTitle)}</h5><ul><li>${e(S.signsStroke)}</li><li>${e(S.signsCool)}</li><li><strong>${e(S.signsRule)}</strong></li></ul>
    </div></div>
    <p class="sh-foot">${e(S.sheetMeasure)}<br>${e(src)} · ${e(S.sheetMadeWith)} · aariv.xyz/Heatwise</p>
  </section>`;
}

/** sourceText() for a given language (the sheet may differ from the screen language). */
function sourceTextFor(S, data) {
  const src = data.source || { inputs: "open-meteo" };
  if (src.inputs === "nws") return S.sourceNws;
  if (src.inputs === "nws-only") return S.sourceNwsOnly;
  if (src.reason === "outside") return S.sourceOmOutside;
  if (src.reason === "error" || src.reason === "stale") return S.sourceOmError;
  return S.sourceOm;
}

// ---------- URL sharing ----------
/**
 * Build the share URL for the current plan. One builder used by syncUrl, copy, prompt and Web Share.
 * Sample modes serialize only sample=1 plus validated settings (never lat, lon, name or replay).
 * Replay links always use replay=phx1990. Real forecast links stay tied to the rendered data.place.
 */
function shareUrl() {
  const p = profile();
  const q = new URLSearchParams({
    lang: state.lang, preset: $("preset").value, g: p.guideline, wl: p.workload,
    acc: p.acclimatized ? 1 : 0, cl: p.clothing, dur: p.duration, e: p.earliest, l: p.latest,
  });
  const origin = planOrigin(state.data);
  if (origin === "replay") q.set("replay", "phx1990");
  else if (origin === "sample" || origin === "sampleFallback") q.set("sample", "1");
  else if (state.data?.place && Number.isFinite(state.data.place.lat) && Number.isFinite(state.data.place.lon)) {
    q.set("lat", state.data.place.lat); q.set("lon", state.data.place.lon); q.set("name", state.data.place.name);
  }
  if ($("planDay").value) q.set("pd", $("planDay").value);
  if (state.sheetLangTouched) q.set("sl", $("sheetLang").value);
  if (state.parentQuickView) q.set("pv", "1");
  return `${location.pathname}?${q}${location.hash}`;
}

function syncUrl() {
  history.replaceState(null, "", shareUrl());
}

// Own keys only: a shared link like ?lang=constructor or ?wl=toString must not match Object.prototype names.
function own(obj, k) { return k != null && Object.prototype.hasOwnProperty.call(obj, k); }
function setIfValid(id, value, valid) { if (value != null && valid(value)) $(id).value = value; }

function readUrl() {
  const q = new URLSearchParams(location.search);
  if (/^\d{4}-\d{2}-\d{2}$/.test(q.get("pd") || "")) state.urlDay = q.get("pd");
  if (["en", "es", "both"].includes(q.get("sl"))) { $("sheetLang").value = q.get("sl"); state.sheetLangTouched = true; }
  if (q.get("pv") === "1") state.parentQuickView = true;
  if (own(STRINGS, q.get("lang"))) state.lang = q.get("lang");
  else if (!q.has("lang") && (navigator.language || "").toLowerCase().startsWith("es")) state.lang = "es";
  applyLang();
  setIfValid("preset", q.get("preset"), (v) => own(PRESETS, v));
  applyPreset(false); // also on a plain visit, so the default preset's workload matches what the menu shows
  setIfValid("guideline", q.get("g"), (v) => v === "aia" || v === "osha");
  setIfValid("workload", q.get("wl"), (v) => own(WORKLOADS, v));
  if (q.has("acc")) $("acclimatized").checked = q.get("acc") === "1";
  setIfValid("clothing", q.get("cl"), (v) => own(CLOTHING, v));
  setIfValid("duration", q.get("dur"), (v) => /^\d{1,2}$/.test(v) && +v >= 1 && +v <= 12);
  setIfValid("earliest", q.get("e") && String(+q.get("e")), (v) => /^\d{1,2}$/.test(v) && +v >= 0 && +v <= 23);
  setIfValid("latest", q.get("l") && String(+q.get("l")), (v) => /^\d{1,2}$/.test(v) && +v >= 1 && +v <= 24);
  // A link whose settings don't match its preset (or that has no preset) is a custom plan: say so in the menu.
  const pr = PRESETS[$("preset").value];
  if (pr && ($("guideline").value !== pr.guideline || Number($("duration").value) !== pr.duration
    || (pr.guideline === "osha" && $("workload").value !== pr.workload))) $("preset").value = "custom";
  syncGuidelineFields();
  const lat = Number(q.get("lat")), lon = Number(q.get("lon"));
  if (q.get("replay")) loadReplay();
  else if (q.get("sample") === "1") loadSample();
  else if (q.has("lat") && Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180) {
    const rawName = q.get("name") || `${lat.toFixed(2)}, ${lon.toFixed(2)}`;
    loadPlace({ lat, lon, name: codePointSlice(rawName, 80) });
  }
}

// ---------- events ----------
async function doSearch() {
  const query = $("place").value.trim();
  const list = $("placeResults");
  list.hidden = true;
  if (query.length < 2) { setStatus(t("errGeo"), true); $("place").focus(); return; }
  const seq = ++state.searchSeq; // supersede any in-flight search
  setStatus(t("searching"));
  setBusy(true);
  let results, pick;
  try {
    ({ ranked: results, pick } = await searchPlaces(query, state.lang));
  } catch (e) {
    console.warn(e);
    if (seq !== state.searchSeq) return; // a newer search superseded this one
    setBusy(false);
    setStatus(t("errNet"), true);
    return;
  }
  if (seq !== state.searchSeq) return; // ignore superseded responses
  setBusy(false);
  if (!results.length) { list.hidden = true; setStatus(t("errGeo"), true); return; }
  setStatus("");
  if (pick) {
    list.hidden = true;
    state.placeEdited = false;
    loadPlace(pick);
    return;
  }
  list.innerHTML = results.map((r, i) => `<li><button type="button" data-i="${i}">${escapeHtml(r.name)}</button></li>`).join("");
  list.hidden = false;
  setStatus(t("pickPlace").replace("{n}", results.length));
  list.querySelectorAll("button").forEach((b) => b.addEventListener("click", () => {
    list.hidden = true;
    state.placeEdited = false;
    loadPlace(results[Number(b.dataset.i)]);
  }));
  list.querySelector("button")?.focus();
}

function applyPreset(rerender = true) {
  const pr = PRESETS[$("preset").value];
  if (pr) {
    $("guideline").value = pr.guideline;
    $("workload").value = pr.workload;
    $("duration").value = pr.duration;
    syncGuidelineFields();
  }
  if (rerender) render();
}

$("searchBtn").addEventListener("click", doSearch);
$("place").addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); doSearch(); } });
$("placeResults").addEventListener("keydown", (e) => {
  if (e.key === "Escape") { $("placeResults").hidden = true; setStatus(""); $("place").focus(); }
  if (e.key === "ArrowDown" || e.key === "ArrowUp") {
    const btns = [...$("placeResults").querySelectorAll("button")];
    const i = btns.indexOf(document.activeElement);
    btns[(i + (e.key === "ArrowDown" ? 1 : -1) + btns.length) % btns.length]?.focus();
    e.preventDefault();
  }
});
$("geoBtn").addEventListener("click", () => {
  if (!navigator.geolocation) return setStatus(t("errLocationOff"), true);
  setStatus(t("locating"));
  setBusy(true);
  navigator.geolocation.getCurrentPosition(
    (pos) => {
      setBusy(false);
      const lat = +pos.coords.latitude.toFixed(3), lon = +pos.coords.longitude.toFixed(3);
      loadPlace({ lat, lon, name: `${lat.toFixed(2)}, ${lon.toFixed(2)}`, label: "myLocation" });
    },
    (err) => { setBusy(false); setStatus(t(err && err.code === 1 ? "errLocation" : "errLocationOff"), true); },
    { timeout: 10000, maximumAge: 600000 },
  );
});
$("sampleBtn").addEventListener("click", () => { state.place = null; state.urlDay = null; state.placeEdited = false; $("place").value = ""; loadSample(); });
$("judgeDemoBtn").addEventListener("click", async () => {
  state.judgeDemo = true;
  state.urlDay = REPLAY.day;
  $("preset").value = "football";
  applyPreset(false);
  $("duration").value = "2";
  $("earliest").value = "6";
  $("latest").value = "21";
  syncGuidelineFields();
  $("judgeProofStatus").textContent = t("judgeProofLoading");
  $("judgeProofStats").hidden = true;
  $("judgeProofNote").hidden = true;
  await loadReplay();
  if (!state.data?.isReplay) $("judgeProofStatus").textContent = t("judgeProofUnavailable");
});
$("replayBtn").addEventListener("click", () => { state.urlDay = REPLAY.day; loadReplay(); });
$("planDay").addEventListener("change", () => { state.urlDay = $("planDay").value; renderCoach(); syncUrl(); });
$("sheetLang").addEventListener("change", () => { state.sheetLangTouched = true; renderCoach(); syncUrl(); });
$("coachPrintBtn").addEventListener("click", () => {
  document.body.classList.add("print-coach");
  window.print();
  setTimeout(() => document.body.classList.remove("print-coach"), 0);
});
window.addEventListener("afterprint", () => document.body.classList.remove("print-coach"));
$("coachShareBtn").addEventListener("click", async () => {
  if (!lastCoach) return;
  // Withhold expired output: after CACHE_STALE_MAX_MS the saved forecast is too old to share.
  if (isForecastExpired()) { setStatus(t("expiredForecast"), true); $("refreshBtn").hidden = false; return; }
  const text = sheetLangs().map((L) => coachPlanText(lastCoach, STRINGS[L], sheetCtx(L, true))).join("\n\n- - -\n\n");
  const title = sheetLangs().map((L) => STRINGS[L].sheetTitle).join(" / ");
  const url = shareUrl();
  try {
    if (navigator.share && matchMedia("(pointer: coarse)").matches) { await navigator.share({ title, text, url }); return; }
    await navigator.clipboard.writeText(text);
    setStatus(t("coachCopied"));
  } catch (e) {
    if (e && e.name === "AbortError") return;
    window.prompt(t("copyPrompt"), text);
  }
});
$("retryBtn").addEventListener("click", () => { if (state.place) loadPlace(state.place); });
$("refreshBtn").addEventListener("click", () => { if (state.place && !state.busy) loadPlace(state.place, { force: true }); });
// A plan left open in a tab goes stale: refetch when the user comes back after an hour or more.
// Recheck the saved-forecast age on resume; an expired copy is flagged for Refresh.
document.addEventListener("visibilitychange", () => {
  const d = state.data;
  if (document.visibilityState !== "visible" || !d || state.busy || d.isReplay) return;
  if (isForecastExpired(d)) { setStatus(t("expiredForecast"), true); $("refreshBtn").hidden = false; return; }
  if (Date.now() - d.fetchedAt < 3600e3) return;
  if (!d.isSample && state.place) loadPlace(state.place);
  else render();
});
$("preset").addEventListener("change", () => applyPreset(true));
$("guideline").addEventListener("change", () => { syncGuidelineFields(); $("preset").value = "custom"; render(); });
["workload", "acclimatized", "clothing", "duration", "earliest", "latest"].forEach((id) => $(id).addEventListener("change", () => {
  if (["workload", "duration"].includes(id)) $("preset").value = "custom";
  if (id === "duration") $("duration").value = profile().duration;
  render();
}));
["acclUsual", "acclNew"].forEach((id) => $(id).addEventListener("input", renderAccl));
// When the field is left, show the number the schedule actually used (5000 -> 720, 5 -> 10, blank -> 120), like the session-length box.
$("acclUsual").addEventListener("change", () => { $("acclUsual").value = String(acclMinutes()); renderAccl(); });
$("planForm").addEventListener("submit", (e) => {
  e.preventDefault();
  if (state.busy) return;
  // An unsubmitted nonempty query in #place takes precedence over the current data on Build.
  if (state.placeEdited && $("place").value.trim()) { doSearch(); return; }
  if (state.data) { render(true); return; }
  if ($("place").value.trim()) doSearch();
  else { setStatus(t("needPlace"), true); $("place").focus(); }
});
// Track unsubmitted edits on #place: typing a new query flags it until selection or mode change.
$("place").addEventListener("input", () => {
  state.placeEdited = $("place").value.trim().length > 0;
  if (state.placeEdited && state.data) setStatus(t("pendingPlace"));
});
const REWORD_KEYS = ["refreshed", "errApi", "errOffline", "errNet", "needPlace", "errGeo", "errLocation", "errLocationOff", "errReplay",
  "copied", "coachCopied", "csvCopied", "searching", "locating", "loading", "refreshing", "replayLoading",
  "pendingPlace", "forecastUnavailable", "savedAfterError", "expiredForecast"];
document.querySelectorAll("[data-lang]").forEach((b) => b.addEventListener("click", () => {
  state.lang = b.dataset.lang; fmtCache.clear(); applyLang(); if (state.data) syncUrl();
  if (state.data?.cachedAt && !$("refreshBtn").hidden) showCacheStatus();
  // Re-word one-line notes that are already showing ("Forecast updated", the error lines, "N places match").
  const st = $("status").textContent;
  const err = $("status").classList.contains("error");
  const k = REWORD_KEYS.find((key) => Object.values(STRINGS).some((S) => S[key] === st));
  if (k) setStatus(t(k), err);
  const n = $("placeResults").hidden ? 0 : $("placeResults").querySelectorAll("button").length;
  if (n && Object.values(STRINGS).some((S) => S.pickPlace.replace("{n}", n) === st)) setStatus(t("pickPlace").replace("{n}", n));
}));
$("shareBtn").addEventListener("click", async () => {
  if (isForecastExpired()) { setStatus(t("expiredForecast"), true); $("refreshBtn").hidden = false; return; }
  const url = shareUrl();
  try { await navigator.clipboard.writeText(url); setStatus(t("copied")); }
  catch { window.prompt(t("copyPrompt"), url); }
});
$("printBtn").addEventListener("click", () => {
  if (isForecastExpired()) { setStatus(t("expiredForecast"), true); $("refreshBtn").hidden = false; return; }
  document.body.classList.remove("print-coach"); window.print();
});
$("parentViewBtn").addEventListener("click", () => {
  state.parentQuickView = !state.parentQuickView;
  renderParentQuickView();
  syncUrl();
});
$("csvBtn").addEventListener("click", () => {
  if (isForecastExpired()) { setStatus(t("expiredForecast"), true); $("refreshBtn").hidden = false; return; }
  if (!lastScored) return;
  const p = profile();
  const S = STRINGS[state.lang];
  const csv = planCsv(lastScored, {
    guideline: p.guideline,
    headers: [S.csvColTime, S.csvColAirF, S.csvColRhPct, S.csvColHiF, S.csvColWbgtF, S.csvColLevel],
    timeLabel: (ms) => fmtTime(ms),
  });
  const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `heatwise-plan-${dayKey(lastScored[0].t, state.data?.tz)}.csv`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
  setStatus(t("csvCopied"));
});
// Print the hour-by-hour table too: open closed <details> for printing, then restore.
// Synchronous guard: an expired saved forecast is withheld from system print (Ctrl+P) too.
let reopened = [];
window.addEventListener("beforeprint", () => {
  if (isForecastExpired()) { setStatus(t("expiredForecast"), true); $("refreshBtn").hidden = false; }
  reopened = [...document.querySelectorAll("details:not([open])")]; reopened.forEach((d) => { d.open = true; });
});
window.addEventListener("afterprint", () => { reopened.forEach((d) => { d.open = false; }); reopened = []; });

// boot
readUrl();
syncGuidelineFields();

// Offline: after one online visit the page opens with no signal (sw.js: network first, cache fallback).
// The forecast itself still comes from the saved copy in localStorage, labelled with its age. Only over http(s).
if ("serviceWorker" in navigator && /^https?:$/.test(location.protocol)) {
  window.addEventListener("load", () => { navigator.serviceWorker.register("sw.js").catch(() => {}); });
}

// Exposed for the headless test harness only.
window.__heatwise = { state, render, profile, loadReplay, coach: () => lastCoach, cacheStatusText, shareUrl, isForecastExpired, decision: () => lastDecision, parentVerdict: () => lastDecision ? parentVerdict(lastDecision, lastScored, { guideline: profile().guideline }) : null };

// Evaluation & Failure-Mode Benchmark drawer. Loaded after the planner so the
// first paint is not blocked; the module self-binds its controls on import.
import("./evaluation-ui.js").then(({ renderEvaluation }) => {
  renderEvaluationDrawer = renderEvaluation;
  renderEvaluationDrawer(state.lang, { recompute: false });
}).catch(() => {});

// Urban cooling lab. Loaded after the planner; the module self-binds its controls on import
// and restores any #heat=... bookmark in the address bar.
import("./cooling-lab-ui.js").then(({ renderCoolingLab }) => {
  renderCoolingLabDrawer = renderCoolingLab;
  renderCoolingLabDrawer(state.lang);
}).catch(() => {});
