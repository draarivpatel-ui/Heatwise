/**
 * HeatWise Evaluation drawer. All visible copy comes from STRINGS.
 * Recomputing runs the production benchmark; switching language keeps its report,
 * the open state, the selected tab and keyboard focus.
 */
import { runEvaluation } from "./evaluation.js";
import { STRINGS } from "./i18n.js";

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const byId = (id) => document.getElementById(id);
let report = null;
let activeTab = "metrics";
let language = "en";
const strings = () => STRINGS[language];
const copy = (key, values = {}) => String(strings().evaluation[key]).replace(/\{(\w+)\}/g, (_, name) => String(values[name] ?? ""));
const number = (value, digits = 4) => Number(value).toFixed(digits);
const signed = (value, digits = 4) => `${value > 0 ? "+" : ""}${number(value, digits)}`;
const PANELS = {
  metrics: "evalPanelMetrics", baseline: "evalPanelBaseline", failures: "evalPanelFailures",
  cases: "evalPanelCases", guardrails: "evalPanelGuardrails"
};

function compute() {
  const clock = typeof performance !== "undefined" && performance.now ? () => performance.now() : () => Date.now();
  report = runEvaluation({ nowFn: clock, repeats: 60 });
}

function renderStatic() {
  const S = strings();
  const ids = {
    evaluationTitle: "evaluationTitle", evaluationIntro: "evaluationIntro", evalRunBtn: "evalRun",
    evalTabMetrics: "evalTabMetrics", evalTabBaseline: "evalTabBaseline", evalTabFailures: "evalTabFailures",
    evalTabCases: "evalTabCases", evalTabGuardrails: "evalTabGuardrails", evalHiTitle: "evalHiTitle"
  };
  for (const [id, key] of Object.entries(ids)) if (byId(id)) byId(id).textContent = S[key];
  for (const [id, key] of Object.entries({ evalViews: "evalViews", evalHiRegion: "evalHiAria", evalCaseRegion: "evalCasesAria" })) {
    if (byId(id)) byId(id).setAttribute("aria-label", S[key]);
  }
  const body = byId("evaluationBody"), toggle = byId("evalToggleBtn");
  toggle.textContent = S[body.hidden ? "evalShow" : "evalHide"];
  toggle.setAttribute("aria-expanded", String(!body.hidden));
}

function metricCards() {
  const m = report.metrics;
  return [
    { label: copy("metricAia"), value: number(m.aiaAccuracy), note: copy("noteAia", { f1: number(m.aiaF1), brier: number(m.aiaBrier) }) },
    { label: copy("metricLimits"), value: number(m.limitAccuracy), note: copy("noteCases", { f1: number(m.limitF1), n: report.corpus.limitCases }) },
    { label: copy("metricHi"), value: `${number(m.hiMaeF, 3)} °F`, note: copy("noteHi", { rmse: number(m.hiRmseF, 3), max: number(m.hiMaxAbsF, 2) }) },
    { label: copy("metricWithin"), value: `${number(m.hiWithin1F * 100, 0)}%`, note: copy("noteChart", { n: report.corpus.hiCells }) },
    { label: copy("metricWindow"), value: number(m.windowAccuracy), note: copy("noteCases", { f1: number(m.windowF1), n: report.corpus.windowCases }) },
    { label: copy("metricClear"), value: number(m.allClearAccuracy), note: copy("noteClear", { n: report.corpus.allClearCases }) },
    { label: copy("metricBrier"), value: number(m.combinedBrier), note: copy("noteBrier") },
    { label: copy("metricLatency"), value: `${m.meanMsPerOperation} ms`, note: copy("noteLatency", { ms: m.meanMsPerFullSuite }) },
    { label: copy("metricProbes"), value: `${report.failureModes.filter((f) => f.verification === "probe" && f.status === "confirmed").length}/${report.corpus.failureProbes}`, note: copy("noteProbes", { n: report.corpus.staticLimitations }) }
  ];
}

function render() {
  const m = report.metrics, E = strings().evaluation;
  const caseLabel = (c) => E.caseLabels[c.id];
  const resultText = (correct) => copy(correct ? "match" : "miss");
  const yesNo = (value) => copy(value ? "yes" : "no");
  const label = (value) => strings()[`level_${value}`] || value;

  byId("evalMetricsGrid").innerHTML = metricCards().map((c) =>
    `<div class="eval-metric"><strong class="eval-big">${esc(c.value)}</strong><span class="eval-label">${esc(c.label)}</span><span class="small muted">${esc(c.note)}</span></div>`
  ).join("");
  byId("evalHiTable").innerHTML = `
    <thead><tr>${["chartCell", "expectedF", "predictionF", "differenceF", "withinF"].map((key) => `<th scope="col">${esc(copy(key))}</th>`).join("")}</tr></thead>
    <tbody>${report.tasks.hi.rows.map((r) => `<tr><th scope="row">${esc(copy("chartLabel", { temp: r.t, rh: r.rh }))}</th><td>${r.expected}</td><td>${number(r.predicted, 2)}</td><td>${signed(r.diff, 2)}</td><td>${esc(yesNo(r.within1))}</td></tr>`).join("")}</tbody>`;

  const b = report.baseline, cmp = report.comparison;
  byId("evalBaselineBody").innerHTML = `
    <div class="eval-two-col">
      <div class="eval-box"><h3>${esc(copy("baselineTitle"))}</h3><p>${esc(copy("baselineNote"))}</p>
        <ul class="small">
          <li>${esc(copy("aiaAccuracy"))}: <strong>${number(b.aiaAccuracy)}</strong></li>
          <li>${esc(copy("limitAccuracy"))}: <strong>${number(b.limitAccuracy)}</strong></li>
          <li>${esc(copy("hiMae"))}: <strong>${number(b.hiMaeF, 3)} °F</strong></li>
          <li>${esc(copy("windowAccuracy"))}: <strong>${number(b.windowAccuracy)}</strong></li>
          <li>${esc(copy("clearAccuracy"))}: <strong>${number(b.allClearAccuracy)}</strong></li>
          <li>${esc(copy("latency"))}: <strong>${esc(copy("latencyUnmeasured"))}</strong></li>
        </ul>
      </div>
      <div class="eval-box eval-gain"><h3>${esc(copy("gainTitle"))}</h3>
        <ul class="small">
          <li>${esc(copy("aiaAccuracy"))}: <strong>${signed(cmp.aiaAccuracyGain)}</strong></li>
          <li>${esc(copy("limitAccuracy"))}: <strong>${signed(cmp.limitAccuracyGain)}</strong></li>
          <li>${esc(copy("hiMae"))}: <strong>${signed(-cmp.hiMaeReductionF, 3)} °F</strong></li>
          <li>${esc(copy("windowAccuracy"))}: <strong>${signed(cmp.windowAccuracyGain)}</strong></li>
          <li>${esc(copy("meanWindowReduction"))}: <strong>${number(cmp.windowMeanWorstMarginReductionC, 2)} °C</strong></li>
          <li>${esc(copy("clearAccuracy"))}: <strong>${signed(cmp.allClearAccuracyGain)}</strong></li>
        </ul>
        <p class="small"><strong>${esc(copy("cost"))}:</strong> ${esc(copy("costText"))}</p>
        <p class="small"><strong>${esc(copy("tradeoff"))}:</strong> ${esc(copy("latencyText"))}</p>
      </div>
    </div>
    <h3>${esc(copy("windowComparison"))}</h3>
    <div class="table-wrap" role="region" tabindex="0" aria-label="${esc(copy("windowComparisonAria"))}"><table>
      <thead><tr>${["case", "firstWindow", "firstMargin", "chosenWindow", "chosenMargin", "reductionC"].map((key) => `<th scope="col">${esc(copy(key))}</th>`).join("")}</tr></thead>
      <tbody>${report.tasks.windows.perCase.map((c) => `<tr><th scope="row">${esc(caseLabel(c))}</th><td>${esc(c.baselineWindow || copy("none"))}</td><td>${number(c.baselineWorstMargin, 2)}</td><td>${esc(c.predicted || copy("none"))}</td><td>${number(c.worstMargin, 2)}</td><td>${number(c.worstMarginReductionC, 2)}</td></tr>`).join("")}</tbody>
    </table></div>
    <p class="small">${esc(copy("corpus", { aia: report.corpus.aiaCases, limits: report.corpus.limitCases, hi: report.corpus.hiCells, windows: report.corpus.windowCases, clear: report.corpus.allClearCases, probes: report.corpus.failureProbes, static: report.corpus.staticLimitations, version: report.version, date: report.date }))}</p>`;

  byId("evalFailuresBody").innerHTML = `
    <p class="small">${esc(copy("failureIntro"))}</p>
    <div class="eval-failures">${report.failureModes.map((f) => {
      const text = E.failures[f.id];
      let observed = f.observed;
      if (f.verification === "static") observed = f.id === "fail-openmeteo-outside-us"
        ? [strings().sourceOmOutside, strings().sourceOmError]
        : E.staticEvidence[f.id];
      else observed = observed.map((value) => typeof value === "string" ? label(value) : value);
      return `<article class="eval-failure" data-status="${esc(f.status)}">
        <div class="eval-failure-head"><h3>${esc(text.title)}</h3><span class="eval-pill">${esc(E.statuses[f.status])}</span></div>
        <p class="small"><strong>${esc(copy("condition"))}:</strong> ${esc(text.detail)}</p>
        <p class="small"><strong>${esc(copy("guardrail"))}:</strong> ${esc(text.mitigation)}</p>
        <p class="small"><strong>${esc(copy(f.verification === "static" ? "studyEvidence" : "probeOutput"))}:</strong> <code>${esc(JSON.stringify(observed))}</code></p>
      </article>`;
    }).join("")}</div>`;

  const rows = [
    ...report.tasks.aia.perCase.map((c) => ({ task: copy("taskAia"), label: caseLabel(c), expected: label(c.expected), predicted: label(c.predicted), correct: c.correct })),
    ...report.tasks.limits.perCase.map((c) => ({ task: copy("taskLimits"), label: copy("workloadCase", { workload: E.workloadNames[c.workload], acclimatization: copy(c.acclimatized ? "acclimatized" : "unacclimatized") }), expected: `${c.expected} °C`, predicted: `${c.predicted} °C`, correct: c.correct })),
    ...report.tasks.windows.perCase.map((c) => ({ task: copy("taskWindow"), label: caseLabel(c), expected: c.expected, predicted: c.predicted || copy("none"), correct: c.correct })),
    ...report.tasks.allClear.perCase.map((c) => ({ task: copy("taskClear"), label: caseLabel(c), expected: yesNo(c.expected), predicted: yesNo(c.predicted), correct: c.correct }))
  ];
  byId("evalCaseTable").innerHTML = `
    <thead><tr>${["task", "case", "expected", "predicted", "result"].map((key) => `<th scope="col">${esc(copy(key))}</th>`).join("")}</tr></thead>
    <tbody>${rows.map((r) => `<tr><td>${esc(r.task)}</td><th scope="row">${esc(r.label)}</th><td>${esc(r.expected)}</td><td>${esc(r.predicted)}</td><td><span class="eval-pill" data-correct="${r.correct}">${esc(resultText(r.correct))}</span></td></tr>`).join("")}</tbody>`;
  byId("evalGuardrailsBody").innerHTML = `
    <ul class="small eval-guardrails">${E.disclaimers.map((d) => `<li>${esc(d)}</li>`).join("")}</ul>
    <p class="small">${esc(copy("reproduce"))}</p>`;
}

export function setActiveTab(name, focus = false) {
  if (!Object.hasOwn(PANELS, name)) return;
  const tabs = [...document.querySelectorAll("[data-eval-tab]")];
  tabs.forEach((tab) => {
    const on = tab.getAttribute("data-eval-tab") === name;
    tab.classList.toggle("is-active", on);
    tab.setAttribute("aria-selected", String(on));
    tab.setAttribute("tabindex", on ? "0" : "-1");
    if (on && focus) tab.focus();
  });
  for (const [key, id] of Object.entries(PANELS)) if (byId(id)) byId(id).hidden = key !== name;
  activeTab = name;
}

export function renderEvaluation(lang = document.documentElement?.lang, { recompute = true } = {}) {
  if (!byId("evaluationBody")) return;
  language = lang === "es" ? "es" : "en";
  renderStatic();
  if (!byId("evaluationBody").hidden || report) {
    if (recompute || !report) compute();
    render();
  }
  setActiveTab(activeTab, false);
}

function bind() {
  const toggle = byId("evalToggleBtn"), body = byId("evaluationBody");
  if (!toggle || !body) return;
  renderEvaluation(document.documentElement?.lang, { recompute: false });
  toggle.addEventListener("click", () => {
    body.hidden = !body.hidden;
    renderEvaluation(language, { recompute: !body.hidden });
  });
  const run = byId("evalRunBtn");
  if (run) run.addEventListener("click", () => { body.hidden = false; renderEvaluation(language); });
  document.addEventListener("click", (e) => {
    const tab = e.target.closest && e.target.closest("[data-eval-tab]");
    if (tab) setActiveTab(tab.getAttribute("data-eval-tab"), false);
  });
  document.addEventListener("keydown", (e) => {
    const tab = e.target.closest && e.target.closest("[data-eval-tab]");
    if (!tab) return;
    const tabs = [...document.querySelectorAll("[data-eval-tab]")];
    const i = tabs.indexOf(tab);
    let next = -1;
    if (e.key === "ArrowRight") next = (i + 1) % tabs.length;
    else if (e.key === "ArrowLeft") next = (i - 1 + tabs.length) % tabs.length;
    else if (e.key === "Home") next = 0;
    else if (e.key === "End") next = tabs.length - 1;
    else return;
    e.preventDefault();
    setActiveTab(tabs[next].getAttribute("data-eval-tab"), true);
  });
}

if (typeof document !== "undefined") {
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", bind);
  else bind();
}
