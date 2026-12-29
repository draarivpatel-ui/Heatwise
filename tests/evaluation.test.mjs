import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {
  EVAL_VERSION,
  GROUND_TRUTH_AIA,
  GROUND_TRUTH_LIMITS,
  GROUND_TRUTH_HI,
  GROUND_TRUTH_WINDOWS,
  GROUND_TRUTH_ALLCLEAR,
  FAILURE_CONDITIONS,
  DISCLAIMERS,
  BASELINE,
  brierScore,
  scoreLabels,
  evaluateAiaFlags,
  evaluateLimits,
  evaluateHeatIndex,
  evaluateWindows,
  windowInputs,
  firstAvailableWindow,
  evaluateAllClear,
  measureLatency,
  evaluateFailureModes,
  runEvaluation,
  formatCliReport
} from "../js/evaluation.js";
import { STRINGS } from "../js/i18n.js";
import { AIA_EDGES, AIA_FLAGS, WORKLOADS, aiaFlag, fToC, heatIndexF, bestWindow } from "../js/heat.js";

test("Eval 01: corpus is frozen and hand-labeled with no dash characters", () => {
  assert.equal(GROUND_TRUTH_AIA.length, 9);
  assert.equal(GROUND_TRUTH_LIMITS.length, 8);
  assert.equal(GROUND_TRUTH_HI.length, 7);
  assert.equal(GROUND_TRUTH_WINDOWS.length, 5);
  assert.equal(GROUND_TRUTH_ALLCLEAR.length, 3);
  assert.equal(FAILURE_CONDITIONS.length, 8);
  assert.ok(DISCLAIMERS.length >= 4);
  const corpus = JSON.stringify([GROUND_TRUTH_AIA, GROUND_TRUTH_LIMITS, GROUND_TRUTH_HI, GROUND_TRUTH_WINDOWS, GROUND_TRUTH_ALLCLEAR, FAILURE_CONDITIONS, DISCLAIMERS]);
  assert.equal(/[\u2013\u2014]/.test(corpus), false);
});

test("Eval 02: AIA zone labels are transcribed independently and cover all five zones", () => {
  const expected = GROUND_TRUTH_AIA.map((c) => c.expected);
  assert.deepEqual(expected, ["green", "yellow", "yellow", "orange", "orange", "red", "red", "black", "black"]);
  assert.deepEqual(AIA_EDGES, [82.0, 87.0, 90.1, 92.0]);
  assert.deepEqual(AIA_FLAGS, ["green", "yellow", "orange", "red", "black"]);
});

test("Eval 03: brierScore and scoreLabels are exact", () => {
  assert.equal(brierScore([]), 0);
  assert.equal(brierScore([{ confidence: 1, outcome: 1 }]), 0);
  assert.equal(brierScore([{ confidence: 0, outcome: 1 }]), 1);
  const s = scoreLabels([
    { id: "a", label: "a", expected: "x", predicted: "x" },
    { id: "b", label: "b", expected: "x", predicted: "y" },
    { id: "c", label: "c", expected: null, predicted: null }
  ]);
  assert.equal(s.tp, 1); assert.equal(s.fn, 1); assert.equal(s.tn, 1); assert.equal(s.fp, 1);
  assert.equal(s.accuracy, 0.6667);
});

test("Eval 04: AIA zone classification matches every published boundary", () => {
  const r = evaluateAiaFlags();
  assert.equal(r.n, 9);
  assert.equal(r.accuracy, 1);
  assert.equal(r.f1, 1);
  assert.equal(r.brier, 0);
  assert.equal(r.perCase.filter((c) => c.correct).length, 9);
  assert.equal(aiaFlag(fToC(81.9)), "green");
  assert.equal(aiaFlag(fToC(82.0)), "yellow");
  assert.equal(aiaFlag(fToC(92.0)), "black");
});

test("Eval 05: workload limits match every OSHA/NIOSH labeled value", () => {
  const r = evaluateLimits();
  assert.equal(r.n, 8);
  assert.equal(r.accuracy, 1);
  assert.equal(r.f1, 1);
  assert.equal(Object.keys(WORKLOADS).length, 4);
  for (const c of r.perCase) assert.equal(c.correct, true);
});

test("Eval 06: heat index agrees with published NWS chart cells within 1 F", () => {
  const r = evaluateHeatIndex();
  assert.equal(r.n, 7);
  assert.equal(r.within1F, 1);
  assert.ok(r.maeF < 0.5, `MAE ${r.maeF} should be below 0.5 F`);
  assert.ok(r.maxAbsF <= 1);
  const differences = GROUND_TRUTH_HI.map((c) => heatIndexF(c.t, c.rh) - c.expectedF);
  const expectedMae = differences.reduce((sum, diff) => sum + Math.abs(diff), 0) / differences.length;
  const expectedRmse = Math.sqrt(differences.reduce((sum, diff) => sum + diff ** 2, 0) / differences.length);
  assert.equal(r.maeF, expectedMae);
  assert.equal(r.rmseF, expectedRmse);
  assert.equal(r.maeF.toFixed(3), '0.266');
  assert.equal(r.rmseF.toFixed(3), '0.295');
  assert.equal(r.rows[0].diff, differences[0]);
  for (const row of r.rows) assert.ok(Math.abs(row.diff) <= 1);
  assert.equal(heatIndexF(96, 65) > heatIndexF(96, 50), true);
});

test("Eval 07: safest-window minimax selection matches every labeled case", () => {
  const r = evaluateWindows();
  assert.equal(r.n, 5);
  assert.equal(r.accuracy, 1);
  assert.equal(r.f1, 1);
  const overnight = r.perCase.find((c) => c.id === "win-overnight");
  assert.equal(overnight.predicted, "2-3");
  assert.equal(overnight.worstMargin, 1);
});

test("Eval 08: all-clear decision respects disallowed hours", () => {
  const r = evaluateAllClear();
  assert.equal(r.n, 3);
  assert.equal(r.accuracy, 1);
  assert.equal(r.perCase.find((c) => c.id === "clear-with-disallowed").predicted, true);
  assert.equal(r.perCase.find((c) => c.id === "clear-one-yellow").predicted, false);
});

test("Eval 09: latency is deterministic under a caller-supplied clock", () => {
  let t = 0;
  const clock = () => { t += 2; return t; };
  const a = measureLatency(clock, 10);
  t = 0;
  const b = measureLatency(clock, 10);
  assert.deepEqual(a, b);
  assert.equal(a.operationsPerRepeat, 9 + 8 + 7 + 5 + 3);
  assert.equal(a.totalOps, a.repeats * a.operationsPerRepeat);
  assert.ok(a.meanMsPerOperation > 0);
});

test("Eval 10: five live probes and three documented study limits have explicit mitigations", () => {
  const modes = evaluateFailureModes();
  assert.equal(modes.length, 8);
  for (const m of modes) {
    assert.equal(m.status, m.verification === "static" ? "documented" : "confirmed", `${m.id} reported ${m.status}`);
    assert.equal(m.triggered, m.expectedTriggered);
    assert.ok(m.title.length > 8);
    assert.ok(m.detail.length > 20);
    assert.ok(m.mitigation.length > 20);
    assert.ok(Array.isArray(m.observed));
  }
});

test("Eval 11: full report is pure and carries verified headline metrics", () => {
  const clock = (() => { let t = 0; return () => { t += 0.01; return t; }; })();
  const a = runEvaluation({ nowFn: clock, repeats: 5 });
  const b = runEvaluation({ nowFn: clock, repeats: 5 });
  assert.deepEqual(a.metrics, b.metrics);
  assert.deepEqual(a.baseline, b.baseline);
  assert.equal(a.version, EVAL_VERSION);
  const m = a.metrics;
  assert.equal(m.aiaAccuracy, 1);
  assert.equal(m.aiaF1, 1);
  assert.equal(m.aiaBrier, 0);
  assert.equal(m.limitAccuracy, 1);
  assert.equal(m.hiMaeF.toFixed(3), "0.266");
  assert.equal(m.hiRmseF.toFixed(3), "0.295");
  assert.equal(m.hiMaxAbsF.toFixed(2), "0.40");
  assert.equal(m.hiWithin1F, 1);
  assert.equal(m.windowAccuracy, 1);
  assert.equal(m.allClearAccuracy, 1);
  assert.equal(m.combinedBrier, 0);
  assert.equal(a.corpus.aiaCases, 9);
  assert.equal(a.corpus.failureProbes, 5);
  assert.equal(a.corpus.staticLimitations, 3);
  assert.equal(a.corpus.failureConditions, 8);
});

test("Eval 12: the naive baseline is computed against the same corpus, not asserted", () => {
  const r = runEvaluation({ nowFn: () => 0, repeats: 3 });
  assert.equal(r.baseline.latencyMs, null);
  assert.equal(BASELINE.id, "naive-constant-green");
  assert.equal(r.baseline.aiaAccuracy, 0.1111);
  assert.equal(r.baseline.limitAccuracy, 0.25);
  assert.equal(r.baseline.hiMaeF.toFixed(3), "13.714");
  assert.equal(r.baseline.windowAccuracy, 0.8);
  assert.equal(r.baseline.allClearAccuracy, 0.6667);
  assert.equal(r.comparison.aiaAccuracyGain, 0.8889);
  assert.equal(r.comparison.limitAccuracyGain, 0.75);
  assert.equal(r.comparison.hiMaeReductionF.toFixed(3), "13.448");
  assert.equal(r.comparison.windowAccuracyGain, 0.2);
  assert.equal(r.comparison.windowMeanWorstMarginReductionC, 0.8);
  assert.equal(r.comparison.allClearAccuracyGain, 0.3333);
  assert.match(r.comparison.cost, /network requests/);
});

test("Eval 13: CLI report contains exact metrics, baseline, failures and guardrails", () => {
  const out = formatCliReport(runEvaluation({ nowFn: () => 0, repeats: 3 }));
  assert.match(out, /AIA zone classification: accuracy 1 F1 1 Brier 0/);
  assert.match(out, /Heat index vs NWS chart: MAE 0.266 F RMSE 0.295 F/);
  assert.match(out, /Safest window: accuracy 1 F1 1/);
  assert.match(out, /Baseline \(naive-constant-green\)/);
  assert.match(out, /Gains: AIA accuracy \+0.8889/);
  assert.match(out, /\[confirmed\] A forecast is not an on-site WBGT reading/);
  assert.match(out, /Guardrails:/);
  assert.match(out, /not accuracy against an on-site WBGT meter/);
  assert.equal(/[\u2013\u2014]/.test(out), false);
});

test("Eval 14: no em-dash or en-dash anywhere in the serialized report", () => {
  const r = runEvaluation({ nowFn: () => 0, repeats: 2 });
  assert.equal(/[\u2013\u2014]/.test(JSON.stringify(r)), false);
});


test("Eval 15: first available means a full allowed consecutive run of the requested duration", () => {
  const c = { margins: [9, 9, 8, 7, 6, 1], hours: [4, 5, 6, 7, 8, 9], earliest: 6, latest: 21 };
  const { scored, allowed } = windowInputs(c);
  assert.deepEqual(firstAvailableWindow(scored, 3, allowed), { start: 2, end: 4, worstMargin: 8 });
  assert.deepEqual(firstAvailableWindow(scored, 1, allowed), { start: 2, end: 2, worstMargin: 8 });
  assert.equal(firstAvailableWindow(scored, 5, allowed), null);
});

test("Eval 16: the first-window comparator also rejects gaps and respects midnight", () => {
  const c = { margins: [1, 2, 3], hours: [8, 10, 11], earliest: 6, latest: 21 };
  const { scored, allowed } = windowInputs(c);
  assert.deepEqual(firstAvailableWindow(scored, 2, allowed), { start: 1, end: 2, worstMargin: 3 });
  assert.equal(firstAvailableWindow(scored, 3, allowed), null);
  const overnight = windowInputs({ margins: [4, 3, 2, 1], hours: [21, 22, 23, 0], earliest: 22, latest: 6 });
  assert.deepEqual(firstAvailableWindow(overnight.scored, 3, overnight.allowed), { start: 1, end: 3, worstMargin: 3 });
});

test("Eval 17: a later allowed cooler window produces a real optimization gain", () => {
  const r = runEvaluation({ nowFn: () => 0, repeats: 1 });
  assert.deepEqual(r.baseline.windowCases.map((c) => c.predicted), ['0-1', '0-1', '2-3', '2-3', '0-1']);
  assert.equal(r.baseline.windowCases.filter((c) => c.correct).length, 4);
  const later = r.tasks.windows.perCase.find((c) => c.id === 'win-later-cooler');
  assert.equal(later.baselineWindow, '0-1');
  assert.equal(later.predicted, '4-5');
  assert.equal(later.baselineWorstMargin, -1);
  assert.equal(later.worstMargin, -5);
  assert.equal(later.worstMarginReductionC, 4);
  assert.equal(r.comparison.windowAccuracyGain, 0.2);
});

test("Eval 18: study and provider limitations are static evidence, with the actual rendered source warnings", () => {
  const conditions = evaluateFailureModes();
  const staticConditions = conditions.filter((f) => f.verification === 'static');
  assert.equal(staticConditions.length, 3);
  for (const f of staticConditions) {
    assert.equal(f.status, 'documented');
    assert.equal(f.triggered, null);
    assert.equal(FAILURE_CONDITIONS.find((c) => c.id === f.id).probe, undefined);
  }
  const source = staticConditions.find((f) => f.id === 'fail-openmeteo-outside-us');
  assert.deepEqual(source.observed, [STRINGS.en.sourceOmOutside, STRINGS.en.sourceOmError]);
  assert.match(source.mitigation, /Outside-U.S.*coverage label.*failed or stale U.S./);
  assert.equal(conditions.filter((f) => f.verification === 'probe' && f.status === 'confirmed').length, 5);
});


test("Eval 19: both published tables use the actual full-precision error and window results", () => {
  const r = runEvaluation({ nowFn: () => 0, repeats: 1 });
  const m = r.metrics;
  const chart = [m.hiMaeF.toFixed(3) + ' °F', m.hiRmseF.toFixed(3) + ' °F', m.hiMaxAbsF.toFixed(2) + ' °F'].join(' / ');
  for (const name of ['README.md', 'DEVPOST_UPGRADE.md']) {
    const text = fs.readFileSync(new URL('../' + name, import.meta.url), 'utf8');
    assert.ok(text.includes('| Heat index vs 7 published NWS chart cells | MAE / RMSE / max diff | ' + chart + ' |'));
    assert.ok(text.includes('Safest-window minimax selection (' + r.corpus.windowCases + ' cases)'));
    assert.ok(text.includes('window accuracy ' + r.baseline.windowAccuracy.toFixed(4)));
    assert.ok(text.includes('window accuracy +' + r.comparison.windowAccuracyGain.toFixed(4)));
    assert.ok(text.includes('Five production-path probes'));
  }
});
