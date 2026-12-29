// Static wiring checks for the cooling lab: the section is in index.html, every i18n key
// the UI uses exists in both languages, the service worker precaches the new modules, and
// the lab's CSS hooks exist in styles.css. These mirror the evaluation-dom checks.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { STRINGS } from "../js/i18n.js";

const root = path.dirname(fileURLToPath(import.meta.url)) + "/..";
const read = (f) => fs.readFileSync(path.join(root, f), "utf8");
const html = read("index.html");
const css = read("styles.css");
const sw = read("sw.js");
const ui = read("js/cooling-lab-ui.js");
const app = read("js/app.js");

test("cooling lab section exists, is a card, and sits between results and the math explainer", () => {
  const lab = html.indexOf('id="coolingLab"');
  assert.ok(lab > -1);
  assert.ok(html.indexOf('id="results"') < lab);
  assert.ok(html.indexOf('class="card math"') > lab);
  assert.match(html.slice(lab - 80, lab + 40), /section class="card lab"/);
});

test("cooling lab skeleton has heading, disclosure note and the three mount points", () => {
  for (const id of ["clTitle", "clIntro", "clModelNote", "clBody", "clControls", "clResults", "clShare"]) {
    assert.ok(html.includes(`id="${id}"`), id);
  }
  assert.match(html, /id="clTitle" data-i18n="clTitle"/);
  assert.match(html, /aria-labelledby="clTitle"/);
  assert.match(html, /<p class="note small" id="clModelNote" data-i18n="clModelNote">/);
});

test("both new modules are modulepreloaded and imported after the planner", () => {
  assert.ok(html.includes('rel="modulepreload" href="js/cooling-lab.js"'));
  assert.ok(html.includes('rel="modulepreload" href="js/cooling-lab-ui.js"'));
  assert.match(app, /import\("\.\/cooling-lab-ui\.js"\)/);
  assert.match(app, /renderCoolingLabDrawer = renderCoolingLab/);
  assert.match(app, /renderCoolingLabDrawer\(state\.lang\)/);
});

test("app syncUrl preserves the lab bookmark fragment", () => {
  assert.match(app, /location\.pathname\}\?\$\{q\}\$\{location\.hash\}/);
});

test("cooling lab KPI tiles live in a real dl (axe dlitem: dt/dd need a dl ancestor)", () => {
  const kpis = ui.slice(ui.indexOf("const kpis ="), ui.indexOf("const safeText"));
  assert.match(kpis, /<dl class="vfacts cl-kpis">/);
  assert.doesNotMatch(kpis, /<div class="vfacts cl-kpis">/);
  assert.match(kpis, /<\/dl>` : "";/);
});

test("every cl* i18n key the UI uses exists in English and Spanish with matching types", () => {
  const keys = new Set([...ui.matchAll(/\bt\.(cl[A-Za-z_0-9]+)/g)].map((m) => m[1]));
  for (const id of ["roof", "trees", "mist", "centers", "bundle"]) { keys.add(`clIv_${id}`); keys.add(`clIv_${id}D`); }
  for (const s of ["Extreme", "Monsoon", "Night", "Custom"]) { keys.add(`clSc${s}`); keys.add(`clSc${s}D`); }
  for (const b of ["caution", "extremeCaution", "danger", "extremeDanger"]) keys.add(`clBand_${b}`);
  for (const k of [...html.matchAll(/data-i18n="(cl[A-Za-z_0-9]+)"/g)].map((m) => m[1])) keys.add(k);
  assert.ok(keys.size > 60, `expected many keys, found ${keys.size}`);
  for (const k of keys) {
    assert.ok(k in STRINGS.en, `en missing ${k}`);
    assert.ok(k in STRINGS.es, `es missing ${k}`);
    assert.equal(typeof STRINGS.en[k], typeof STRINGS.es[k], `type drift on ${k}`);
    if (typeof STRINGS.en[k] === "string") {
      assert.ok(STRINGS.en[k].trim().length > 0 && STRINGS.es[k].trim().length > 0, k);
    }
  }
});

test("cl i18n keys keep placeholder signatures identical across languages", () => {
  for (const k of Object.keys(STRINGS.en).filter((k) => k.startsWith("cl"))) {
    const en = typeof STRINGS.en[k] === "function" ? String(STRINGS.en[k]) : STRINGS.en[k];
    const es = typeof STRINGS.es[k] === "function" ? String(STRINGS.es[k]) : STRINGS.es[k];
    const ph = (s) => [...String(s).matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();
    assert.deepEqual(ph(en), ph(es), k);
  }
});

test("service worker precaches the new modules and keeps the version pattern", () => {
  assert.match(sw, /'js\/cooling-lab\.js'/);
  assert.match(sw, /'js\/cooling-lab-ui\.js'/);
  assert.match(sw, /var VERSION = 'hw-\d+'/);
  for (const f of ["js/cooling-lab.js", "js/cooling-lab-ui.js"]) {
    assert.ok(fs.existsSync(path.join(root, f)), f);
  }
});

test("every cl-* class and lab hook the markup uses exists in styles.css", () => {
  const cls = ["cl-chip", "cl-chips", "cl-sliders", "cl-iv", "cl-ivgrid", "cl-table",
    "cl-best", "cl-over", "cl-kpis", "cl-selwrap", "cl-verify", "cl-checks",
    "sw-after", "sw-after-dash", "mono", "ok", "lab", "vfacts", "chart", "legend"];
  for (const c of cls) {
    assert.ok(new RegExp(`\\.${c.replace(/-/g, "\\-")}[^a-zA-Z0-9_-]`).test(css), `missing .${c}`);
    assert.ok(ui.includes(c) || html.includes(c), `${c} unused`);
  }
});

test("the lab is hidden from print like the other tool sections", () => {
  assert.ok(css.includes("@media print { .lab { display: none !important; } }"));
});

test("the lab has a mobile collapse for its control grid", () => {
  assert.match(css, /@media \(max-width: 760px\)\s*\{\s*\.cl-sliders/);
  assert.match(css, /@media \(max-width: 480px\)\s*\{\s*\.cl-sliders/);
});

test("the lab keeps the page's safety disclosures visible", () => {
  assert.match(STRINGS.en.clModelNote, /911/);
  assert.match(STRINGS.en.clModelNote, /not medical advice/i);
  assert.match(STRINGS.en.clModelNote, /planning model/i);
  assert.match(STRINGS.en.clIntro, /planning model/i);
  assert.match(STRINGS.es.clModelNote, /911/);
  assert.match(STRINGS.es.clModelNote, /consejo médico/i);
});

test("cooling lab modules make no network requests", () => {
  for (const f of ["js/cooling-lab.js", "js/cooling-lab-ui.js"]) {
    // The SVG namespace URI is an identifier string, not a fetched resource.
    const src = read(f).replaceAll("http://www.w3.org/2000/svg", "svg-namespace");
    assert.ok(!/fetch\s*\(|XMLHttpRequest|WebSocket|EventSource|new Image|navigator\.sendBeacon|https?:\/\//.test(src), f);
  }
});

test("cooling lab modules add no inline style attributes (CSP style-src 'self')", () => {
  for (const f of ["js/cooling-lab.js", "js/cooling-lab-ui.js"]) {
    const src = read(f);
    assert.ok(!/\.style\.|setAttribute\("style"|style\s*=/.test(src), f);
  }
});

test("cooling lab modules use no em/en dashes or emoji", () => {
  for (const f of ["js/cooling-lab.js", "js/cooling-lab-ui.js"]) {
    const src = read(f);
    assert.ok(!/[\u2013\u2014]/.test(src), `${f} has a dash`);
    assert.ok(!/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u.test(src), `${f} has emoji`);
  }
});

test("cooling lab i18n additions use no em/en dashes", () => {
  for (const k of Object.keys(STRINGS.en).filter((k) => k.startsWith("cl"))) {
    for (const lang of ["en", "es"]) {
      const s = String(STRINGS[lang][k]);
      assert.ok(!/[\u2013\u2014]/.test(s), `${lang}.${k}`);
    }
  }
});

test("index.html still has exactly one inline script (the CSP-pinned lang flash guard)", () => {
  const scripts = [...html.matchAll(/<script(?![^>]*src=)[^>]*>/g)];
  assert.equal(scripts.length, 1);
});

test("the lab section contains no inline styles", () => {
  const labHtml = html.slice(html.indexOf('id="coolingLab"'), html.indexOf('class="card math"'));
  assert.ok(!/style=/.test(labHtml));
});

test("the lab mounts inside main (not in the header or footer)", () => {
  const labIdx = html.indexOf('id="coolingLab"');
  const mainOpen = html.indexOf("<main");
  const mainClose = html.indexOf("</main>");
  assert.ok(mainOpen > -1 && mainOpen < labIdx && labIdx < mainClose);
});
