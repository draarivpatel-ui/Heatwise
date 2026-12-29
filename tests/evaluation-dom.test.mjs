/**
 * DOM/UI tests for the HeatWise Evaluation drawer.
 * A dependency-free DOM shim runs the real js/evaluation-ui.js controller, so
 * these tests exercise the actual wiring, ARIA state, tab keyboard navigation,
 * and live metric rendering rather than a copy of the markup.
 */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";
import { STRINGS } from "../js/i18n.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, "..");
const indexHtml = fs.readFileSync(path.join(root, "index.html"), "utf8");
const stylesCss = fs.readFileSync(path.join(root, "styles.css"), "utf8");
const evalJs = fs.readFileSync(path.join(root, "js/evaluation.js"), "utf8");
const evalUiJs = fs.readFileSync(path.join(root, "js/evaluation-ui.js"), "utf8");
const i18nJs = fs.readFileSync(path.join(root, "js/i18n.js"), "utf8");
const appJs = fs.readFileSync(path.join(root, "js/app.js"), "utf8");
const heatJs = fs.readFileSync(path.join(root, "js/heat.js"), "utf8");

const DASH = new RegExp("[\\u2013\\u2014]");

function parseTags(html) {
  const map = new Map();
  for (const m of html.matchAll(/<([a-zA-Z][\w-]*)([^>]*\bid="([^"]+)"[^>]*)>/gs)) {
    const attrs = {};
    for (const a of m[2].matchAll(/([:\w-]+)(?:="([^"]*)")?/g)) attrs[a[1]] = a[2] === undefined ? "" : a[2];
    if (/\bhidden\b/.test(m[2])) attrs.hidden = "";
    map.set(m[3], attrs);
  }
  return map;
}

class FakeElement {
  constructor(id, attrs = {}) {
    this.id = id;
    this._attrs = { ...attrs };
    this.hidden = "hidden" in attrs;
    this._text = "";
    this._html = "";
    this.listeners = {};
    this.parent = null;
    this.classList = {
      _s: new Set(),
      add: (c) => this.classList._s.add(c),
      remove: (c) => this.classList._s.delete(c),
      contains: (c) => this.classList._s.has(c),
      toggle: (c, force) => {
        if (force === true) this.classList._s.add(c);
        else if (force === false) this.classList._s.delete(c);
        else if (this.classList._s.has(c)) this.classList._s.delete(c);
        else this.classList._s.add(c);
      }
    };
  }
  get textContent() { return this._text; }
  set textContent(v) { this._text = String(v); }
  get innerHTML() { return this._html; }
  set innerHTML(v) { this._html = String(v); }
  getAttribute(k) { return this._attrs[k] === undefined ? null : String(this._attrs[k]); }
  setAttribute(k, v) { this._attrs[k] = String(v); }
  addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); }
  focus() { doc.activeElement = this; }
  closest(sel) {
    let n = this;
    while (n) {
      if (sel.startsWith("#") && n.id === sel.slice(1)) return n;
      const clauses = [...sel.matchAll(/\[([^\]=]+)(?:="([^"]+)")?\]/g)];
      if (clauses.length && clauses.every((c) => {
        const v = n.getAttribute(c[1]);
        return v !== null && (!c[2] || v === c[2]);
      })) return n;
      n = n.parent;
    }
    return null;
  }
}

let doc;

function buildDoc(lang = "en") {
  const tags = parseTags(indexHtml);
  const elements = new Map();
  for (const [id, attrs] of tags) elements.set(id, new FakeElement(id, attrs));
  doc = {
    activeElement: null,
    documentElement: { lang },
    readyState: "complete",
    getElementById: (id) => elements.get(id) || null,
    querySelectorAll(sel) {
      const clauses = [...sel.matchAll(/\[([^\]=]+)(?:="([^"]+)")?\]/g)];
      if (!clauses.length) return [];
      return [...elements.values()].filter((el) => clauses.every((c) => {
        const v = el.getAttribute(c[1]);
        return v !== null && (!c[2] || v === c[2]);
      }));
    },
    addEventListener(type, fn) { (this._listeners[type] ||= []).push(fn); },
    _listeners: {},
    fire(type, target, extra = {}) {
      const ev = { type, target, preventDefault() { this.defaultPrevented = true; }, ...extra };
      for (const fn of this._listeners[type] || []) fn(ev);
      return ev;
    }
  };
  return doc;
}

function boot(lang = "en") {
  const d = buildDoc(lang);
  const sandbox = {
    document: d, console, Date, JSON, Math, Set, Map, Object, Array, String, Number, Boolean, RegExp, Error,
    performance: { now: () => 0 }, parseInt, parseFloat, isNaN,
    window: {}, setTimeout, clearTimeout
  };
  sandbox.globalThis = sandbox;
  const ctx = vm.createContext(sandbox);
  const strip = (src) => src.replace(/^import[\s\S]*?from\s+['"][^'"]+['"];?\s*$/gm, "").replace(/^export\s+/gm, "");
  // evaluation-ui.js uses a static import of evaluation.js; strip it and compose.
  const ui = strip(evalUiJs).replace(/import\("\.\/evaluation-ui\.js"\)[\s\S]*?;/, "");
  const composed = `${strip(heatJs)}\n${strip(i18nJs)}\n${strip(evalJs)}\n${ui}`;
  vm.runInContext(composed, ctx, { filename: "heatwise-eval-composed.js" });
  return { d, ctx };
}

test("Eval DOM 01: evaluation section, toggle, run button, tabs and panels exist", () => {
  const tags = parseTags(indexHtml);
  for (const id of [
    "evaluation", "evaluationTitle", "evaluationIntro", "evalToggleBtn", "evalRunBtn", "evaluationBody",
    "evalTabMetrics", "evalTabBaseline", "evalTabFailures", "evalTabCases", "evalTabGuardrails",
    "evalPanelMetrics", "evalPanelBaseline", "evalPanelFailures", "evalPanelCases", "evalPanelGuardrails",
    "evalMetricsGrid", "evalHiTable", "evalBaselineBody", "evalFailuresBody", "evalCaseTable", "evalGuardrailsBody"
  ]) assert.ok(tags.has(id), `missing #${id}`);
  assert.equal((indexHtml.match(/data-eval-tab=/g) || []).length, 5);
  assert.equal((indexHtml.match(/role="tabpanel"/g) || []).length, 5);
  assert.match(indexHtml, /aria-controls="evaluationBody"/);
  assert.match(indexHtml, /aria-expanded="false"/);
});

test("Eval DOM 02: every tab declares its panel and every panel is labelled", () => {
  for (const n of ["Metrics", "Baseline", "Failures", "Cases", "Guardrails"]) {
    const tab = indexHtml.match(new RegExp(`<button[^>]*id="evalTab${n}"[^>]*>`, "s"));
    const panel = indexHtml.match(new RegExp(`<div[^>]*id="evalPanel${n}"[^>]*>`, "s"));
    assert.ok(tab && panel, n);
    assert.match(tab[0], new RegExp(`aria-controls="evalPanel${n}"`));
    assert.match(panel[0], new RegExp(`aria-labelledby="evalTab${n}"`));
    assert.match(panel[0], /role="tabpanel"/);
  }
  assert.match(indexHtml, /role="tablist" aria-label="Evaluation report views"/);
});

test("Eval DOM 03: drawer starts hidden and opens with live metrics", () => {
  const { d } = boot();
  const body = d.getElementById("evaluationBody");
  const toggle = d.getElementById("evalToggleBtn");
  assert.equal(body.hidden, true);
  assert.equal(toggle.getAttribute("aria-expanded"), "false");
  toggle.listeners.click[0]({ target: toggle });
  assert.equal(body.hidden, false);
  assert.equal(toggle.getAttribute("aria-expanded"), "true");
  assert.equal(toggle.textContent, "Hide evaluation report");
  const grid = d.getElementById("evalMetricsGrid").innerHTML;
  assert.match(grid, /AIA zone accuracy/);
  assert.match(grid, /0\.266/);
  assert.match(grid, /Failure probes confirmed/);
});

test("Eval DOM 04: all nine metric cards render real computed values", () => {
  const { d } = boot();
  d.getElementById("evalToggleBtn").listeners.click[0]({ target: d.getElementById("evalToggleBtn") });
  const html = d.getElementById("evalMetricsGrid").innerHTML;
  assert.equal((html.match(/class="eval-metric"/g) || []).length, 9);
  assert.match(html, /Combined Brier/);
  assert.match(html, /Latency per operation/);
  assert.equal(/TODO|lorem|placeholder|Coming soon/i.test(html), false);
});

test("Eval DOM 05: run-again recomputes metrics and preserves the selected tab", () => {
  const { d } = boot();
  d.getElementById("evalToggleBtn").listeners.click[0]({ target: d.getElementById("evalToggleBtn") });
  const casesTab = d.getElementById("evalTabCases");
  d.fire("click", casesTab);
  assert.equal(d.getElementById("evalPanelCases").hidden, false);
  d.getElementById("evalRunBtn").listeners.click[0]({ target: d.getElementById("evalRunBtn") });
  assert.match(d.getElementById("evalMetricsGrid").innerHTML, /AIA zone accuracy/);
  assert.equal(d.getElementById("evalPanelCases").hidden, false);
  assert.equal(d.getElementById("evalPanelMetrics").hidden, true);
});

test("Eval DOM 06: clicking a tab switches panels and ARIA selected state", () => {
  const { d } = boot();
  d.getElementById("evalToggleBtn").listeners.click[0]({ target: d.getElementById("evalToggleBtn") });
  const tab = d.getElementById("evalTabFailures");
  d.fire("click", tab);
  assert.equal(tab.getAttribute("aria-selected"), "true");
  assert.equal(tab.getAttribute("tabindex"), "0");
  assert.equal(d.getElementById("evalTabMetrics").getAttribute("aria-selected"), "false");
  assert.equal(d.getElementById("evalTabMetrics").getAttribute("tabindex"), "-1");
  assert.equal(d.getElementById("evalPanelFailures").hidden, false);
  assert.equal(d.getElementById("evalPanelMetrics").hidden, true);
});

test("Eval DOM 07: arrow, Home and End keys move tab focus with roving tabindex", () => {
  const { d } = boot();
  d.getElementById("evalToggleBtn").listeners.click[0]({ target: d.getElementById("evalToggleBtn") });
  const metrics = d.getElementById("evalTabMetrics");
  const ev = d.fire("keydown", metrics, { key: "ArrowRight" });
  assert.equal(ev.defaultPrevented, true);
  assert.equal(d.activeElement, d.getElementById("evalTabBaseline"));
  d.fire("keydown", d.getElementById("evalTabBaseline"), { key: "End" });
  assert.equal(d.activeElement, d.getElementById("evalTabGuardrails"));
  d.fire("keydown", d.getElementById("evalTabGuardrails"), { key: "Home" });
  assert.equal(d.activeElement, d.getElementById("evalTabMetrics"));
  d.fire("keydown", d.getElementById("evalTabMetrics"), { key: "ArrowLeft" });
  assert.equal(d.activeElement, d.getElementById("evalTabGuardrails"));
});

test("Eval DOM 08: failure tab separates five live probes from three documented study limits", () => {
  const { d } = boot();
  d.getElementById("evalToggleBtn").listeners.click[0]({ target: d.getElementById("evalToggleBtn") });
  const html = d.getElementById("evalFailuresBody").innerHTML;
  assert.equal((html.match(/class="eval-failure"/g) || []).length, 8);
  assert.equal((html.match(/class="eval-pill"/g) || []).length, 8);
  assert.match(html, /A forecast is not an on-site WBGT reading/);
  assert.match(html, /Guardrail:/);
  assert.match(html, /Probe output:/);
  assert.equal(/data-status="unexpected"/.test(html), false);
});

test("Eval DOM 09: baseline tab renders exact baseline numbers and measured gains", () => {
  const { d } = boot();
  d.getElementById("evalToggleBtn").listeners.click[0]({ target: d.getElementById("evalToggleBtn") });
  const html = d.getElementById("evalBaselineBody").innerHTML;
  assert.match(html, /Naive baseline/);
  assert.match(html, /0\.1111/);
  assert.match(html, /13\.714/);
  assert.match(html, /\+0\.8889/);
  assert.match(html, /Cost:/);
  assert.match(html, /Corpus: 9 AIA zone cases/);
});

test("Eval DOM 10: case detail tab shows AIA zone, limit, window and all-clear cases", () => {
  const { d } = boot();
  d.getElementById("evalToggleBtn").listeners.click[0]({ target: d.getElementById("evalToggleBtn") });
  const html = d.getElementById("evalCaseTable").innerHTML;
  assert.match(html, /AIA zone/);
  assert.match(html, /Workload limit/);
  assert.match(html, /Safest window/);
  assert.match(html, /All-clear/);
  assert.equal((html.match(/data-correct="true"/g) || []).length, 25);
  assert.equal(/data-correct="false"/.test(html), false);
});

test("Eval DOM 11: guardrails tab lists all disclaimers and names the CLI command", () => {
  const { d } = boot();
  d.getElementById("evalToggleBtn").listeners.click[0]({ target: d.getElementById("evalToggleBtn") });
  const html = d.getElementById("evalGuardrailsBody").innerHTML;
  assert.match(html, /not accuracy against an on-site WBGT meter/);
  assert.match(html, /not medical advice/);
  assert.match(html, /node scripts\/run-evaluation\.mjs/);
  assert.equal((html.match(/<li>/g) || []).length >= 4, true);
});

test("Eval DOM 12: heat index table lists all seven chart cells", () => {
  const { d } = boot();
  d.getElementById("evalToggleBtn").listeners.click[0]({ target: d.getElementById("evalToggleBtn") });
  const html = d.getElementById("evalHiTable").innerHTML;
  assert.match(html, /96 °F \/ 65% RH/);
  assert.match(html, /100 °F \/ 55% RH/);
  assert.equal((html.match(/<tr>/g) || []).length, 8);
});

test("Eval DOM 13: CSS provides responsive eval grids, overflow guard and focus rings", () => {
  assert.match(stylesCss, /html,\s*body\s*\{\s*overflow-x:\s*clip;/);
  assert.match(stylesCss, /@media \(max-width: 480px\)[\s\S]*?\.eval-metrics-grid,\s*\.eval-two-col\s*\{\s*grid-template-columns: 1fr;/);
  assert.match(stylesCss, /\.eval-tab:focus-visible/);
  assert.match(stylesCss, /#evaluationBody\[hidden\],\s*\.eval-panel\[hidden\]\s*\{\s*display: none;/);
  assert.match(stylesCss, /@media print \{ \.evaluation \{ display: none !important; \} \}/);
  assert.match(stylesCss, /font-variant-numeric:\s*tabular-nums/);
});

test("Eval DOM 14: no em-dashes, en-dashes or emoji in new UI files", () => {
  for (const [name, src] of [["index.html", indexHtml], ["styles.css", stylesCss], ["js/evaluation.js", evalJs], ["js/evaluation-ui.js", evalUiJs]]) {
    assert.equal(DASH.test(src), false, `${name} contains a dash`);
    assert.equal(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u.test(src), false, `${name} has an emoji`);
  }
});

test("Eval DOM 15: the service worker precaches both evaluation modules", () => {
  const sw = fs.readFileSync(path.join(root, "sw.js"), "utf8");
  assert.match(sw, /js\/evaluation\.js/);
  assert.match(sw, /js\/evaluation-ui\.js/);
  assert.match(sw, /var VERSION = 'hw-\d+'/, "a versioned cache, whatever the current number");
});


test("Eval DOM 17: Spanish initialization localizes headings, controls and accessible names", () => {
  const { d } = boot('es');
  assert.equal(d.getElementById('evaluationTitle').textContent, STRINGS.es.evaluationTitle);
  assert.equal(d.getElementById('evalToggleBtn').textContent, STRINGS.es.evalShow);
  assert.equal(d.getElementById('evalRunBtn').textContent, STRINGS.es.evalRun);
  assert.equal(d.getElementById('evalViews').getAttribute('aria-label'), STRINGS.es.evalViews);
  assert.equal(d.getElementById('evalHiRegion').getAttribute('aria-label'), STRINGS.es.evalHiAria);
  assert.equal(d.getElementById('evaluationBody').hidden, true);
});

test("Eval DOM 18: switching language re-renders every panel and preserves metrics, open state and focus", () => {
  const { d, ctx } = boot();
  d.getElementById('evalToggleBtn').listeners.click[0]({});
  const tab = d.getElementById('evalTabFailures');
  d.fire('click', tab); tab.focus();
  const metrics = vm.runInContext('JSON.stringify(report.metrics)', ctx);
  vm.runInContext('renderEvaluation("es", { recompute: false })', ctx);
  assert.equal(d.getElementById('evaluationBody').hidden, false);
  assert.equal(d.getElementById('evalPanelFailures').hidden, false);
  assert.equal(d.getElementById('evalPanelMetrics').hidden, true);
  assert.equal(d.activeElement, tab);
  assert.equal(d.getElementById('evalToggleBtn').textContent, STRINGS.es.evalHide);
  assert.equal(d.getElementById('evalTabFailures').textContent, STRINGS.es.evalTabFailures);
  assert.equal(vm.runInContext('JSON.stringify(report.metrics)', ctx), metrics);
  assert.match(d.getElementById('evalMetricsGrid').innerHTML, /Exactitud de las zonas AIA/);
  assert.match(d.getElementById('evalBaselineBody').innerHTML, /Mejora medida frente a la referencia/);
  assert.match(d.getElementById('evalFailuresBody').innerHTML, /Alcance documentado/);
  assert.match(d.getElementById('evalCaseTable').innerHTML, /Referencia.*Predicción.*Resultado/);
  assert.match(d.getElementById('evalGuardrailsBody').innerHTML, /no exactitud frente a un medidor local/);
});

test("Eval DOM 19: source warnings, statuses, case labels and outcomes are localized in Spanish", () => {
  const { d } = boot('es');
  d.getElementById('evalToggleBtn').listeners.click[0]({});
  const failures = d.getElementById('evalFailuresBody').innerHTML;
  assert.ok(failures.includes(STRINGS.es.sourceOmOutside));
  assert.ok(failures.includes(STRINGS.es.sourceOmError));
  assert.match(failures, />confirmada<|>documentado</);
  assert.doesNotMatch(failures, /Condition:|Guardrail:|Probe output:/);
  const cases = d.getElementById('evalCaseTable').innerHTML;
  assert.match(cases, /81.9 °F sigue en verde/);
  assert.match(cases, />Verde<|>verde</);
  assert.match(cases, />sí</);
  assert.match(cases, />coincide</);
  assert.doesNotMatch(cases, />match<|>true<|>false<|>green<|>Workload limit</);
});

test("Eval DOM 20: a rerun and English/Spanish round trip retain the active tab", () => {
  const { d, ctx } = boot('es');
  d.getElementById('evalToggleBtn').listeners.click[0]({});
  d.fire('click', d.getElementById('evalTabCases'));
  d.getElementById('evalRunBtn').listeners.click[0]({});
  assert.match(d.getElementById('evalMetricsGrid').innerHTML, /0\.266/);
  assert.equal(d.getElementById('evalPanelCases').hidden, false);
  vm.runInContext('renderEvaluation("en", { recompute: false })', ctx);
  assert.equal(d.getElementById('evalToggleBtn').textContent, STRINGS.en.evalHide);
  assert.equal(d.getElementById('evalPanelCases').hidden, false);
  vm.runInContext('renderEvaluation("es", { recompute: false })', ctx);
  assert.equal(d.getElementById('evalToggleBtn').textContent, STRINGS.es.evalHide);
  assert.equal(d.getElementById('evalPanelCases').hidden, false);
});

test("Eval DOM 21: evaluation dictionaries have complete matching structures and the app calls the language renderer", () => {
  const keys = (value) => Array.isArray(value) ? value.map(keys) : value && typeof value === 'object' ? Object.fromEntries(Object.keys(value).sort().map((key) => [key, keys(value[key])])) : typeof value;
  assert.deepEqual(keys(STRINGS.en.evaluation), keys(STRINGS.es.evaluation));
  assert.match(appJs, /renderEvaluationDrawer\(state.lang, \{ recompute: false \}\)/);
  assert.match(appJs, /import\("\.\/evaluation-ui\.js"\)\.then/);
  for (const id of ['evaluationTitle', 'evaluationIntro', 'evalRunBtn', 'evalTabMetrics', 'evalTabBaseline', 'evalTabFailures', 'evalTabCases', 'evalTabGuardrails', 'evalHiTitle']) {
    assert.ok(parseTags(indexHtml).get(id)['data-i18n']);
  }
});
