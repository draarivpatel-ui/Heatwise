/**
 * HeatWise Deterministic Evaluation & Failure-Mode Benchmark Suite.
 *
 * Pure ES module. Runs in Node (tests/CLI) and in the browser (Evaluation drawer).
 * No network calls, no randomness, no wall-clock dependency in the scored results.
 *
 * This suite is complementary to the existing NWS agreement study in js/validation.js.
 * That study measures agreement with an external forecast. This suite measures
 * agreement with a frozen, hand-labeled reference corpus of deterministic edge
 * cases: AIA zone thresholds, OSHA/NIOSH workload limits, heat index chart cells,
 * safest-window selection, and input validation. Those labels are authored data,
 * not outputs of the engine, so agreement is a real test rather than a tautology.
 *
 * IMPORTANT: these scores measure agreement with a fixed synthetic reference
 * corpus, NOT accuracy against an on-site WBGT meter or a clinical outcome.
 * See FAILURE_CONDITIONS and DISCLAIMERS.
 */
import {
  AIA_EDGES,
  AIA_MAX_HOURS,
  WORKLOADS,
  fToC,
  heatIndexF,
  limitFor,
  riskLevel,
  aiaFlag,
  estimateWbgt,
  bestWindow,
  allClear,
  hourAllowed
} from "./heat.js";
import { STRINGS } from "./i18n.js";

export const EVAL_VERSION = "1.2.0";
export const EVAL_DATE = "2026-12-29";

/**
 * Hand-labeled AIA zone boundary cases. Expected labels come from the published AIA
 * Article 43 table (green < 82.0 F, yellow 82.0 to 86.9, orange 87.0 to 90.0, red 90.1
 * to 91.9, black >= 92.0 with the fail-closed reading of the unassigned 92.0 boundary),
 * transcribed independently as data.
 */
export const GROUND_TRUTH_AIA = [
  { id: "aia-81-9", label: "81.9 F stays green", f: 81.9, expected: "green" },
  { id: "aia-82-0", label: "82.0 F enters yellow", f: 82.0, expected: "yellow" },
  { id: "aia-86-9", label: "86.9 F stays yellow", f: 86.9, expected: "yellow" },
  { id: "aia-87-0", label: "87.0 F enters orange", f: 87.0, expected: "orange" },
  { id: "aia-90-0", label: "90.0 F stays orange", f: 90.0, expected: "orange" },
  { id: "aia-90-1", label: "90.1 F enters red", f: 90.1, expected: "red" },
  { id: "aia-91-9", label: "91.9 F stays red", f: 91.9, expected: "red" },
  { id: "aia-92-0", label: "92.0 F enters black", f: 92.0, expected: "black" },
  { id: "aia-100-0", label: "100.0 F is black", f: 100.0, expected: "black" }
];

/** Labeled OSHA/NIOSH workload limit cases (degrees C effective WBGT). */
export const GROUND_TRUTH_LIMITS = [
  { id: "lim-light-u", workload: "light", acclimatized: false, expectedC: 28 },
  { id: "lim-light-a", workload: "light", acclimatized: true, expectedC: 30 },
  { id: "lim-mod-u", workload: "moderate", acclimatized: false, expectedC: 25 },
  { id: "lim-mod-a", workload: "moderate", acclimatized: true, expectedC: 28 },
  { id: "lim-heavy-u", workload: "heavy", acclimatized: false, expectedC: 23 },
  { id: "lim-heavy-a", workload: "heavy", acclimatized: true, expectedC: 26 },
  { id: "lim-vheavy-u", workload: "veryHeavy", acclimatized: false, expectedC: 21 },
  { id: "lim-vheavy-a", workload: "veryHeavy", acclimatized: true, expectedC: 25 }
];

/**
 * Labeled heat index cells from the NWS published chart (whole degrees F).
 * Expected values are transcribed from the chart, not read back from heatIndexF.
 */
export const GROUND_TRUTH_HI = [
  { id: "hi-80-40", t: 80, rh: 40, expectedF: 80 },
  { id: "hi-90-50", t: 90, rh: 50, expectedF: 95 },
  { id: "hi-96-50", t: 96, rh: 50, expectedF: 108 },
  { id: "hi-96-65", t: 96, rh: 65, expectedF: 121 },
  { id: "hi-100-15", t: 100, rh: 15, expectedF: 96 },
  { id: "hi-100-55", t: 100, rh: 55, expectedF: 124 },
  { id: "hi-110-40", t: 110, rh: 40, expectedF: 136 }
];

/** Labeled safest-window cases built from small synthetic margin series. */
export const GROUND_TRUTH_WINDOWS = [
  {
    id: "win-coolest-pair", label: "Pick the coolest 2-hour run (ties go earliest)",
    margins: [1, 1, 5, 5, 2, 2, 9], duration: 2, earliest: 0, latest: 24,
    expectedStart: 0, expectedEnd: 1
  },
  {
    id: "win-avoid-peak", label: "Avoid the afternoon peak",
    margins: [2, 3, 6, 9, 8, 4, 3], duration: 2, earliest: 0, latest: 24,
    expectedStart: 0, expectedEnd: 1
  },
  {
    id: "win-allowed-window", label: "Respect the allowed 6 AM to 9 PM practice hours",
    margins: [9, 8, 1, 2, 3, 4, 5], duration: 2, earliest: 6, latest: 21,
    hours: [4, 5, 6, 7, 8, 9, 10], expectedStart: 2, expectedEnd: 3
  },
  {
    id: "win-overnight", label: "Overnight allowed window wraps midnight",
    margins: [5, 5, 1, 1, 5, 5], duration: 2, earliest: 22, latest: 6,
    hours: [20, 21, 22, 23, 0, 1], expectedStart: 2, expectedEnd: 3
  },
  {
    id: "win-later-cooler", label: "Clouds and wind make a later legal window cooler",
    margins: [-1, -1, -2, -3, -5, -5], duration: 2, earliest: 6, latest: 21,
    hours: [6, 7, 8, 9, 10, 11], expectedStart: 4, expectedEnd: 5
  }
];

/** Labeled all-clear cases. */
export const GROUND_TRUTH_ALLCLEAR = [
  { id: "clear-all-green", label: "All green hours", levels: ["green", "green", "green"], expected: true },
  { id: "clear-one-yellow", label: "One yellow hour", levels: ["green", "yellow", "green"], expected: false },
  { id: "clear-with-disallowed", label: "Ignored hours outside the window", levels: ["green", "black", "green"], allowed: [true, false, true], expected: true }
];

/** Baseline definition. Its scores are computed against the corpus; latency is unmeasured. */
export const BASELINE = {
  id: "naive-constant-green",
  label: STRINGS.en.evaluation.baselineTitle,
  note: STRINGS.en.evaluation.baselineNote,
  latencyMs: null
};

export const FAILURE_CONDITIONS = [
  {
    id: "fail-forecast-not-meter",
    ...STRINGS.en.evaluation.failures["fail-forecast-not-meter"],
    probe: () => {
      const h = { t: Date.UTC(2023, 7, 24, 18), tempC: 38, rh: 45, radiation: 800, wind10: 3, pressure: 1010 };
      const r = estimateWbgt(h, { lat: 33.43, lon: -112.01 });
      return { triggered: Number.isFinite(r.wbgt) && r.model === "liljegren", observed: [r.model, Number(r.wbgt.toFixed(2))] };
    },
    expectedTriggered: true
  },
  {
    id: "fail-bom-fallback",
    ...STRINGS.en.evaluation.failures["fail-bom-fallback"],
    probe: () => {
      const r = estimateWbgt({ t: 0, tempC: 30, rh: 60 }, null);
      return { triggered: r.model === "bom", observed: [r.model] };
    },
    expectedTriggered: true
  },
  {
    id: "fail-fixed-bands",
    ...STRINGS.en.evaluation.failures["fail-fixed-bands"],
    probe: () => ({ triggered: riskLevel(0) === "caution" && riskLevel(2.1) === "extreme", observed: [riskLevel(0), riskLevel(2.1)] }),
    expectedTriggered: true
  },
  {
    id: "fail-forecast-region",
    ...STRINGS.en.evaluation.failures["fail-forecast-region"],
    verification: "static",
    evidence: ["Documented scope of data/validation/nws-psr.json, data/validation/openmeteo.json and data/validation/phx-heat-2023-07.json. This suite does not test additional regions or seasons."]
  },
  {
    id: "fail-openmeteo-outside-us",
    ...STRINGS.en.evaluation.failures["fail-openmeteo-outside-us"],
    verification: "static",
    evidence: [STRINGS.en.sourceOmOutside, STRINGS.en.sourceOmError]
  },
  {
    id: "fail-window-minimax",
    ...STRINGS.en.evaluation.failures["fail-window-minimax"],
    probe: () => {
      const scored = [3, 1, 2].map((m, i) => ({ margin: m, level: "green", t: i * 3600e3 }));
      const w = bestWindow(scored, 2);
      return { triggered: w !== null && w.start === 1, observed: [w && w.start, w && w.end] };
    },
    expectedTriggered: true
  },
  {
    id: "fail-input-clamping",
    ...STRINGS.en.evaluation.failures["fail-input-clamping"],
    probe: () => ({ triggered: Number.isFinite(heatIndexF(200, 110)), observed: [Number(heatIndexF(200, 110).toFixed(1))] }),
    expectedTriggered: true
  },
  {
    id: "fail-no-outcome-study",
    ...STRINGS.en.evaluation.failures["fail-no-outcome-study"],
    verification: "static",
    evidence: ["No heat-illness outcome dataset or on-site WBGT meter readings are part of this benchmark."]
  }
];

export const DISCLAIMERS = STRINGS.en.evaluation.disclaimers;

const round = (v, d = 4) => Number(v.toFixed(d));
const safeDivide = (a, b) => (b === 0 ? 0 : a / b);

/** Brier score for binary decisions. */
export function brierScore(entries) {
  if (!entries.length) return 0;
  return round(entries.reduce((s, x) => s + (x.confidence - x.outcome) ** 2, 0) / entries.length);
}

/** Micro accuracy / F1 over single-label cases. */
export function scoreLabels(cases) {
  let tp = 0, fp = 0, fn = 0, tn = 0;
  const perCase = cases.map((c) => {
    const correct = c.predicted === c.expected;
    if (c.expected === null) { if (correct) tn++; else fp++; }
    else if (correct) tp++;
    else { fn++; if (c.predicted !== null) fp++; }
    return { ...c, correct };
  });
  const precision = safeDivide(tp, tp + fp);
  const recall = safeDivide(tp, tp + fn);
  const f1 = safeDivide(2 * precision * recall, precision + recall);
  return { tp, fp, fn, tn, n: cases.length, precision: round(precision), recall: round(recall), f1: round(f1), accuracy: round(safeDivide(tp + tn, cases.length)), perCase };
}

/** AIA zone classification at published boundaries. */
export function evaluateAiaFlags() {
  const cases = GROUND_TRUTH_AIA.map((c) => ({
    id: c.id, label: c.label, expected: c.expected,
    predicted: aiaFlag(fToC(c.f)), inputF: c.f
  }));
  const scored = scoreLabels(cases);
  return {
    task: "AIA zone classification", ...scored,
    brier: brierScore(scored.perCase.map((c) => ({ confidence: 1, outcome: c.correct ? 1 : 0 })))
  };
}

/** Brier for the binary event "the selected window matches the labeled window". */
function windowBrier(perCase) {
  return brierScore(perCase.map((c) => ({ confidence: 1, outcome: c.correct ? 1 : 0 })));
}

/** OSHA/NIOSH workload limit lookup. */
export function evaluateLimits() {
  const cases = GROUND_TRUTH_LIMITS.map((c) => ({
    id: c.id, label: `${c.workload}, ${c.acclimatized ? "acclimatized" : "unacclimatized"}`,
    expected: c.expectedC, predicted: limitFor(c.workload, c.acclimatized),
    workload: c.workload, acclimatized: c.acclimatized
  }));
  return { task: "OSHA/NIOSH workload limit lookup", ...scoreLabels(cases) };
}

/** Heat index agreement with the published NWS chart cells. */
export function evaluateHeatIndex() {
  const rows = GROUND_TRUTH_HI.map((c) => {
    const predicted = heatIndexF(c.t, c.rh);
    const diff = predicted - c.expectedF;
    return { id: c.id, label: `${c.t} F / ${c.rh}% RH`, t: c.t, rh: c.rh, expected: c.expectedF, predicted, diff, within1: Math.abs(diff) <= 1 };
  });
  const mae = rows.reduce((s, r) => s + Math.abs(r.diff), 0) / rows.length;
  const rmse = Math.sqrt(rows.reduce((s, r) => s + r.diff ** 2, 0) / rows.length);
  const maxAbs = Math.max(...rows.map((r) => Math.abs(r.diff)));
  return {
    task: "Heat index vs published NWS chart cells", n: rows.length,
    maeF: mae, rmseF: rmse, maxAbsF: maxAbs,
    within1F: round(rows.filter((r) => r.within1).length / rows.length), rows
  };
}

/** Use actual one-hour timestamps, including the day rollover in overnight cases. */
export function windowInputs(c) {
  const hours = c.hours || c.margins.map((_, i) => i + 6);
  let day = 0;
  const scored = c.margins.map((margin, i) => {
    if (i > 0 && hours[i] < hours[i - 1]) day++;
    return { margin, level: "green", t: Date.UTC(2026, 6, 1) + (day * 24 + hours[i]) * 3600e3, hr: hours[i] };
  });
  return { scored, allowed: (h) => hourAllowed(h.hr, c.earliest, c.latest) };
}

/** Comparator: stop at the first full consecutive allowed run, regardless of heat. */
export function firstAvailableWindow(scored, duration, allowed = () => true) {
  const d = Math.max(1, Math.round(duration));
  let start = 0, length = 0, worstMargin = -Infinity;
  for (let i = 0; i < scored.length; i++) {
    const hour = scored[i];
    if (!Number.isFinite(hour.t) || !Number.isFinite(hour.margin) || !allowed(hour, i)) {
      length = 0; worstMargin = -Infinity; continue;
    }
    if (length && hour.t - scored[i - 1].t !== 3600e3) { length = 0; worstMargin = -Infinity; }
    if (!length) start = i;
    length++;
    worstMargin = Math.max(worstMargin, hour.margin);
    if (length === d) return { start, end: i, worstMargin };
  }
  return null;
}

/** Compare the optimizer and first legal run using exactly the same candidate hours. */
export function evaluateWindows() {
  const cases = GROUND_TRUTH_WINDOWS.map((c) => {
    const { scored, allowed } = windowInputs(c);
    const w = bestWindow(scored, c.duration, allowed);
    const first = firstAvailableWindow(scored, c.duration, allowed);
    return {
      id: c.id, label: c.label, expected: `${c.expectedStart}-${c.expectedEnd}`,
      predicted: w ? `${w.start}-${w.end}` : null,
      worstMargin: w ? w.worstMargin : null,
      baselineWindow: first ? `${first.start}-${first.end}` : null,
      baselineWorstMargin: first ? first.worstMargin : null,
      worstMarginReductionC: w && first ? first.worstMargin - w.worstMargin : null,
      start: w ? w.start : null, end: w ? w.end : null
    };
  });
  return { task: "Safest-window minimax selection", ...scoreLabels(cases) };
}

/** All-clear decision, including disallowed hours. */
export function evaluateAllClear() {
  const cases = GROUND_TRUTH_ALLCLEAR.map((c) => {
    const scored = c.levels.map((level, i) => ({ level, margin: 0, t: i }));
    const allowed = c.allowed || c.levels.map(() => true);
    return { id: c.id, label: c.label, expected: c.expected, predicted: allClear(scored, (_, i) => allowed[i]) };
  });
  return { task: "All-clear decision", ...scoreLabels(cases) };
}

/** Deterministic latency probe using a caller-supplied clock. */
export function measureLatency(nowFn, repeats = 40) {
  const clock = typeof nowFn === "function" ? nowFn : () => 0;
  const workload = () => {
    for (const c of GROUND_TRUTH_AIA) aiaFlag(fToC(c.f));
    for (const c of GROUND_TRUTH_LIMITS) limitFor(c.workload, c.acclimatized);
    for (const c of GROUND_TRUTH_HI) heatIndexF(c.t, c.rh);
    for (const c of GROUND_TRUTH_WINDOWS) {
      const { scored, allowed } = windowInputs(c);
      bestWindow(scored, c.duration, allowed);
    }
    for (const c of GROUND_TRUTH_ALLCLEAR) allClear(c.levels.map((level, i) => ({ level, margin: 0, t: i })));
  };
  workload();
  const t0 = clock();
  for (let i = 0; i < repeats; i++) workload();
  const totalMs = clock() - t0;
  const opsPerRepeat = GROUND_TRUTH_AIA.length + GROUND_TRUTH_LIMITS.length + GROUND_TRUTH_HI.length + GROUND_TRUTH_WINDOWS.length + GROUND_TRUTH_ALLCLEAR.length;
  const totalOps = opsPerRepeat * repeats;
  return {
    repeats, operationsPerRepeat: opsPerRepeat, totalOps,
    totalMs: round(totalMs, 3),
    meanMsPerOperation: round(totalMs / totalOps, 4),
    meanMsPerFullSuite: round(totalMs / repeats, 4)
  };
}

export function evaluateFailureModes() {
  return FAILURE_CONDITIONS.map((f) => {
    if (f.verification === "static") return {
      id: f.id, title: f.title, detail: f.detail, mitigation: f.mitigation,
      verification: "static", expectedTriggered: null, triggered: null,
      observed: f.evidence, status: "documented"
    };
    const result = f.probe();
    return {
      id: f.id, title: f.title, detail: f.detail, mitigation: f.mitigation,
      verification: "probe",
      expectedTriggered: f.expectedTriggered, triggered: Boolean(result.triggered),
      observed: result.observed,
      status: Boolean(result.triggered) === f.expectedTriggered ? "confirmed" : "unexpected"
    };
  });
}

/** Full deterministic benchmark report. */
export function runEvaluation({ nowFn, repeats = 40 } = {}) {
  const aia = evaluateAiaFlags();
  const limits = evaluateLimits();
  const hi = evaluateHeatIndex();
  const windows = evaluateWindows();
  const allClearTask = evaluateAllClear();
  const latency = measureLatency(nowFn, repeats);
  const failureModes = evaluateFailureModes();
  const windowsBrier = windowBrier(windows.perCase);
  const combinedBrier = round((aia.brier + windowsBrier) / 2);
  const metrics = {
    aiaAccuracy: aia.accuracy,
    aiaF1: aia.f1,
    aiaBrier: aia.brier,
    limitAccuracy: limits.accuracy,
    limitF1: limits.f1,
    hiMaeF: hi.maeF,
    hiRmseF: hi.rmseF,
    hiMaxAbsF: hi.maxAbsF,
    hiWithin1F: hi.within1F,
    windowAccuracy: windows.accuracy,
    windowF1: windows.f1,
    allClearAccuracy: allClearTask.accuracy,
    combinedBrier,
    meanMsPerOperation: latency.meanMsPerOperation,
    meanMsPerFullSuite: latency.meanMsPerFullSuite
  };
  // Naive baseline accuracy computed against the same labeled corpus, not asserted.
  const naiveAia = scoreLabels(GROUND_TRUTH_AIA.map((c) => ({ id: c.id, label: c.label, expected: c.expected, predicted: "green" })));
  const naiveLimits = scoreLabels(GROUND_TRUTH_LIMITS.map((c) => ({ id: c.id, label: c.label, expected: c.expectedC, predicted: 28 })));
  const naiveHiMae = GROUND_TRUTH_HI.reduce((s, c) => s + Math.abs(c.t - c.expectedF), 0) / GROUND_TRUTH_HI.length;
  const naiveWindow = scoreLabels(windows.perCase.map((c) => ({ id: c.id, label: c.label, expected: c.expected, predicted: c.baselineWindow })));
  const naiveClear = scoreLabels(GROUND_TRUTH_ALLCLEAR.map((c) => ({ id: c.id, label: c.label, expected: c.expected, predicted: true })));
  const baseline = {
    ...BASELINE,
    aiaAccuracy: naiveAia.accuracy,
    limitAccuracy: naiveLimits.accuracy,
    hiMaeF: naiveHiMae,
    windowAccuracy: naiveWindow.accuracy,
    windowCases: naiveWindow.perCase,
    allClearAccuracy: naiveClear.accuracy
  };
  return {
    version: EVAL_VERSION, date: EVAL_DATE,
    corpus: {
      aiaCases: GROUND_TRUTH_AIA.length,
      limitCases: GROUND_TRUTH_LIMITS.length,
      hiCells: GROUND_TRUTH_HI.length,
      windowCases: GROUND_TRUTH_WINDOWS.length,
      allClearCases: GROUND_TRUTH_ALLCLEAR.length,
      failureConditions: failureModes.length,
      failureProbes: failureModes.filter((f) => f.verification === "probe").length,
      staticLimitations: failureModes.filter((f) => f.verification === "static").length,
      aiaEdges: AIA_EDGES.length,
      workloads: Object.keys(WORKLOADS).length
    },
    metrics,
    baseline,
    comparison: {
      aiaAccuracyGain: round(metrics.aiaAccuracy - baseline.aiaAccuracy),
      limitAccuracyGain: round(metrics.limitAccuracy - baseline.limitAccuracy),
      hiMaeReductionF: baseline.hiMaeF - metrics.hiMaeF,
      windowAccuracyGain: round(metrics.windowAccuracy - baseline.windowAccuracy),
      windowMeanWorstMarginReductionC: windows.perCase.reduce((sum, c) => sum + c.worstMarginReductionC, 0) / windows.n,
      allClearAccuracyGain: round(metrics.allClearAccuracy - baseline.allClearAccuracy),
      latencyVsBaseline: STRINGS.en.evaluation.latencyText,
      cost: STRINGS.en.evaluation.costText
    },
    tasks: { aia, limits, hi, windows: { ...windows, brier: windowsBrier }, allClear: allClearTask, latency },
    failureModes,
    disclaimers: DISCLAIMERS
  };
}

/** Human-readable CLI report. */
export function formatCliReport(report) {
  const m = report.metrics;
  const lines = [
    `HeatWise Evaluation & Failure-Mode Benchmark v${report.version} (${report.date})`,
    `Corpus: ${report.corpus.aiaCases} AIA zone cases, ${report.corpus.limitCases} workload limits, ${report.corpus.hiCells} heat index cells, ${report.corpus.windowCases} window cases, ${report.corpus.allClearCases} all-clear cases, ${report.corpus.failureConditions} failure conditions (${report.corpus.failureProbes} live probes, ${report.corpus.staticLimitations} documented study limits)`,
    "",
    `AIA zone classification: accuracy ${m.aiaAccuracy} F1 ${m.aiaF1} Brier ${m.aiaBrier}`,
    `Workload limits: accuracy ${m.limitAccuracy} F1 ${m.limitF1}`,
    `Heat index vs NWS chart: MAE ${m.hiMaeF.toFixed(3)} F RMSE ${m.hiRmseF.toFixed(3)} F max |diff| ${m.hiMaxAbsF.toFixed(2)} F within 1 F ${m.hiWithin1F}`,
    `Safest window: accuracy ${m.windowAccuracy} F1 ${m.windowF1}`,
    `All-clear decision: accuracy ${m.allClearAccuracy}`,
    `Latency: ${m.meanMsPerOperation} ms/operation, ${m.meanMsPerFullSuite} ms/full suite`,
    "",
    `Baseline (${report.baseline.id}): AIA accuracy ${report.baseline.aiaAccuracy}, limit accuracy ${report.baseline.limitAccuracy}, heat index MAE ${report.baseline.hiMaeF.toFixed(3)} F, window accuracy ${report.baseline.windowAccuracy}, all-clear accuracy ${report.baseline.allClearAccuracy}`,
    `Gains: AIA accuracy +${report.comparison.aiaAccuracyGain}, limit accuracy +${report.comparison.limitAccuracyGain}, heat index MAE -${report.comparison.hiMaeReductionF.toFixed(3)} F, window accuracy +${report.comparison.windowAccuracyGain}, mean worst-margin reduction ${report.comparison.windowMeanWorstMarginReductionC.toFixed(2)} C, all-clear accuracy +${report.comparison.allClearAccuracyGain}`,
    "",
    "Failure conditions:"
  ];
  for (const f of report.failureModes) lines.push(`  [${f.status}] ${f.title}`);
  lines.push("", "Guardrails:");
  for (const d of report.disclaimers) lines.push(`  - ${d}`);
  return lines.join("\n");
}
