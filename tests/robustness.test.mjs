// Run with: node --test tests/robustness.test.mjs  (hardening edges: parser, wind floor, CSP, JSON integrity)
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { durationHours, expandSeries, isValidC, nwsHourly, getForecastCached, fetchOpenMeteo } from "../js/forecast.js";
import { windAt2m, wbgtLiljegren, heatIndexF, aiaFlag, scoreHours, bestWindow, hydrationPlan, acclimatizationSchedule, localHour, limitFor, fToC } from "../js/heat.js";
import { dayKey } from "../js/plan.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

/* ---------- NWS duration / series parsing ---------- */
test("durationHours counts minutes, so a sub-hour validity is not dropped", () => {
  assert.strictEqual(durationHours("PT30M"), 0.5);
  assert.strictEqual(durationHours("PT6H30M"), 6.5);
  assert.strictEqual(durationHours("P1D"), 24);
  assert.strictEqual(durationHours("P1DT12H30M"), 36.5);
  assert.strictEqual(durationHours("PT1H"), 1);
});
test("durationHours rejects non-ISO durations", () => {
  for (const bad of ["", "3 hours", "P-1D", "PT1H30X", "1H", null, undefined]) {
    assert.throws(() => durationHours(bad), /Bad ISO duration/);
  }
  assert.strictEqual(durationHours("PT"), 0); // degenerate zero: expands to nothing
});
test("expandSeries: a malformed validTime cell is skipped, never poisons the series", () => {
  const good = { validTime: "2026-10-10T15:00:00+00:00/PT2H", value: 30 };
  const out = expandSeries([good, { validTime: "not-a-date/PT1H", value: 99 },
    { validTime: "2026-10-10T18:00:00+00:00/garbage", value: 98 }, { value: 97 }, null]);
  assert.strictEqual(out.size, 2, "only the well-formed value lands");
  assert.strictEqual(out.get(Date.parse("2026-10-10T15:00:00+00:00")), 30);
  assert.strictEqual(out.get(Date.parse("2026-10-10T16:00:00+00:00")), 30);
});
test("expandSeries: a sub-hour validity still covers its start hour", () => {
  const out = expandSeries([{ validTime: "2026-10-10T15:00:00+00:00/PT30M", value: 7 }]);
  assert.strictEqual(out.size, 1);
});
test("expandSeries: a fractional duration covers the full window, not one hour short", () => {
  const out = expandSeries([{ validTime: "2026-10-10T15:00:00+00:00/PT2H30M", value: 7 }]);
  assert.strictEqual(out.size, 3, "2.5 h touches the 15, 16 and 17 o'clock slots");
});
test("expandSeries: empty and missing input yields an empty map", () => {
  assert.strictEqual(expandSeries([]).size, 0);
  assert.strictEqual(expandSeries(null).size, 0);
  assert.strictEqual(expandSeries(undefined).size, 0);
});

/* ---------- physics guards ---------- */
test("isValidC: NWS sentinel -120 F (-84.4 C) and wild outliers are missing data", () => {
  assert.strictEqual(isValidC(-84.4), false);
  assert.strictEqual(isValidC(-50), false);
  assert.strictEqual(isValidC(-49.9), true);
  assert.strictEqual(isValidC(null), false);
  assert.strictEqual(isValidC(NaN), false);
  assert.strictEqual(isValidC(Infinity), false);
});
test("windAt2m: never returns NaN or sub-minimum wind, at every input edge", () => {
  for (const s of [0, 0.01, 1, 2.49, 2.5, 6, 30]) {
    for (const day of [true, false]) {
      const v = windAt2m(s, day, 900);
      assert.ok(Number.isFinite(v) && v >= 0, `speed10=${s} day=${day} -> ${v}`);
    }
  }
});
test("wbgtLiljegren: extreme-but-real inputs stay finite", () => {
  const w = { tempC: 45, rh: 12, wind10: 0.2, solar: 1050, cza: 0.9, pressure: 1002 };
  const r = wbgtLiljegren(w);
  assert.ok(Number.isFinite(r.wbgt) && r.wbgt > 30 && r.wbgt < 60, JSON.stringify(r));
});
test("wbgtLiljegren: midnight inputs (cza <= 0) still produce a finite shaded estimate", () => {
  const r = wbgtLiljegren({ tempC: 30, rh: 80, wind10: 2, solar: 0, cza: -0.2 });
  assert.ok(Number.isFinite(r.wbgt), JSON.stringify(r));
});
test("heatIndexF: NWS published cell 96F/65% = 121F exactly", () => {
  assert.strictEqual(Math.round(heatIndexF(96, 65)), 121);
});

/* ---------- CSP / index.html ---------- */
test("index.html CSP: no unsafe-inline anywhere; the one inline script is hash-pinned", () => {
  const html = fs.readFileSync(path.join(root, "index.html"), "utf8");
  const csp = html.match(/Content-Security-Policy" content="([^"]+)"/)[1];
  assert.ok(!csp.includes("unsafe-inline"), csp);
  assert.ok(csp.includes("script-src 'self' 'sha256-"), csp);
  assert.ok(csp.includes("object-src 'none'"), csp);
  // the hash must match the actual inline script body, byte for byte
  const body = html.match(/<script>([\s\S]*?)<\/script>/)[1];
  const want = "sha256-" + crypto.createHash("sha256").update(body).digest("base64");
  assert.ok(csp.includes(want), `hash drifted: CSP has stale hash, script wants ${want}`);
});
test("index.html CSP: the hash count matches the inline script count exactly", () => {
  const html = fs.readFileSync(path.join(root, "index.html"), "utf8");
  const inline = (html.match(/<script>/g) || []).length;
  const hashes = (html.match(/'sha256-[A-Za-z0-9+/=]+'/g) || []).length;
  assert.strictEqual(hashes, inline, "every inline script needs its own hash");
});
test("no inline style attributes remain anywhere (style-src is now 'self' only)", () => {
  const html = fs.readFileSync(path.join(root, "index.html"), "utf8");
  assert.ok(!/style=/.test(html), "index.html");
  for (const f of fs.readdirSync(path.join(root, "js")).filter((x) => x.endsWith(".js"))) {
    const src = fs.readFileSync(path.join(root, "js", f), "utf8");
    const hits = src.split("\n").filter((l) => /style="/.test(l));
    assert.deepStrictEqual(hits, [], `${f}: ${hits[0] || ""}`);
  }
});
test("every sw-* swatch class used in JS exists in styles.css", () => {
  const css = fs.readFileSync(path.join(root, "styles.css"), "utf8");
  const jsAll = fs.readdirSync(path.join(root, "js")).filter((x) => x.endsWith(".js"))
    .map((f) => fs.readFileSync(path.join(root, "js", f), "utf8")).join("\n");
  // literal class usages
  for (const m of jsAll.matchAll(/sw-(hidot|daydot|nightdot)/g)) assert.ok(css.includes(".sw-" + m[1]), m[1]);
  // templated usages: sw-sev${SEVERITY[lv]} needs all five severity classes,
  // sw-flag-${f} needs one per AIA zone (green yellow orange red black)
  assert.ok(jsAll.includes("sw-sev${"), "legend still uses the sw-sev classes");
  for (let i = 0; i <= 4; i++) assert.ok(css.includes(`.sw-sev${i}`), `.sw-sev${i}`);
  assert.ok(jsAll.includes("sw-flag-${"), "replay legend still uses the sw-flag classes");
  for (const f of ["green", "yellow", "orange", "red", "black"]) assert.ok(css.includes(`.sw-flag-${f}`), `.sw-flag-${f}`);
});
test("service worker caches every file the shell needs, at the current version", () => {
  const sw = fs.readFileSync(path.join(root, "sw.js"), "utf8");
  for (const f of ["index.html", "styles.css", "js/app.js", "js/heat.js", "js/forecast.js", "js/evaluation.js", "js/evaluation-ui.js"]) {
    assert.ok(sw.includes(`'${f}'`), f);
  }
  assert.ok(/VERSION = 'hw-\d+'/.test(sw));
});

/* ---------- JSON export integrity ---------- */
test("eval --json ships a SHA-256 digest that recomputes over the report", () => {
  const out = JSON.parse(execFileSync(process.execPath, [path.join(root, "scripts/run-evaluation.mjs"), "--json"], { encoding: "utf8" }));
  assert.ok(out.integrity && out.integrity.algorithm === "SHA-256" && /^[0-9a-f]{64}$/.test(out.integrity.sha256));
  const { integrity, ...report } = out;
  const stable = (v) => v && typeof v === "object" && !Array.isArray(v)
    ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, stable(v[k])]))
    : Array.isArray(v) ? v.map(stable) : v;
  const re = crypto.createHash("sha256").update(JSON.stringify(stable(report))).digest("hex");
  assert.strictEqual(re, integrity.sha256, "the exported digest must verify the exact report shipped");
});
test("eval --json digest changes if the report body is tampered", () => {
  const out = JSON.parse(execFileSync(process.execPath, [path.join(root, "scripts/run-evaluation.mjs"), "--json"], { encoding: "utf8" }));
  const { integrity, ...report } = out;
  report.metrics.aiaAccuracy = 0.5;
  const stable = (v) => v && typeof v === "object" && !Array.isArray(v)
    ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, stable(v[k])]))
    : Array.isArray(v) ? v.map(stable) : v;
  const re = crypto.createHash("sha256").update(JSON.stringify(stable(report))).digest("hex");
  assert.notStrictEqual(re, integrity.sha256);
});

/* ---------- adversarial regression tests (Pass 2, delegate findings D1-D10) ---------- */

test("D1: AIA zone matches the displayed 0.1 F value at half-boundaries", () => {
  // cToF(32.25)=90.05 prints "90.0" -> orange (edge 90.1), never "red" next to a "90.0" label.
  assert.strictEqual(aiaFlag(32.25), "orange");
  assert.strictEqual(aiaFlag(fToC(90.1)), "red");
  assert.strictEqual(aiaFlag(fToC(92.0)), "black");   // the AIA black edge is 92.0, not 92.1
  assert.strictEqual(aiaFlag(fToC(91.9)), "red");
});

test("D2: non-finite WBGT fails closed, not green", () => {
  assert.strictEqual(aiaFlag(NaN), "black");
  assert.strictEqual(aiaFlag(null), "black");
  assert.strictEqual(aiaFlag(undefined), "black");
  const bad = scoreHours([{ t: 0, tempC: null, rh: null }], { guideline: "aia" }, null)[0];
  assert.strictEqual(bad.level, "black");
  const badOsha = scoreHours([{ t: 0, tempC: NaN, rh: NaN }], { guideline: "osha", workload: "moderate" }, null)[0];
  assert.strictEqual(badOsha.level, "extreme");
});

test("D3: a malformed cached forecast is not served", async () => {
  const store = new Map([["heatwise:fc:33.45,-112.07", JSON.stringify({
    savedAt: 1000,
    data: { tz: "America/Phoenix", hours: [{ t: "bad", tempC: null }] },
  })]]);
  const storage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) };
  const fetchImpl = () => Promise.reject(new Error("offline"));
  await assert.rejects(getForecastCached(33.45, -112.07, { storage, now: 1500, fetchImpl }), /offline|outside/i);
});

test("D3: a well-formed cached forecast is still served within the TTL", async () => {
  const good = { tz: "America/Phoenix", hours: [{ t: 1, tempC: 30, rh: 40 }], source: "nws" };
  const store = new Map([["heatwise:fc:33.45,-112.07", JSON.stringify({ savedAt: 1000, data: good })]]);
  const storage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) };
  const out = await getForecastCached(33.45, -112.07, { storage, now: 1500, fetchImpl: () => Promise.reject(new Error("nope")) });
  assert.strictEqual(out.cachedAt, 1000);
});

test("D4: Open-Meteo hours with non-finite timestamps are dropped", async () => {
  const body = {
    timezone: "UTC", timezone_abbreviation: "UTC",
    hourly: {
      time: [1700000000, null, "abc"],
      temperature_2m: [30, 30, 30],
      relative_humidity_2m: [40, 40, 40],
    },
  };
  const fetchImpl = () => Promise.resolve({ ok: true, json: () => Promise.resolve(body), headers: new Map() });
  const { hours } = await fetchOpenMeteo(33.44, -112.07, { fetchImpl });
  assert.strictEqual(hours.length, 1);
  assert.strictEqual(hours[0].t, 1700000000 * 1000);
});

test("D5: bestWindow returns null for a non-finite duration", () => {
  assert.strictEqual(bestWindow([{ t: 0, margin: 1 }], NaN), null);
  assert.strictEqual(bestWindow([{ t: 0, margin: 1 }], Infinity), null);
});

test("D6: prototype-chain keys cannot reach the workload/clothing tables", () => {
  assert.throws(() => limitFor("toString", false), /unknown workload/i);
  assert.throws(() => scoreHours([{ t: 0, tempC: 30, rh: 50 }], { guideline: "osha", workload: "toString" }, null), /unknown workload/i);
  const c = scoreHours([{ t: 0, tempC: 30, rh: 50 }], { guideline: "aia", clothing: "__proto__" }, null);
  assert.strictEqual(typeof c[0].effWbgt, "number");
});

test("D7: zero-padded URL hour params are normalized before assignment", () => {
  const src = fs.readFileSync(path.join(root, "js/app.js"), "utf8");
  assert.ok(/String\(\+q\.get\("e"\)\)/.test(src));
  assert.ok(/String\(\+q\.get\("l"\)\)/.test(src));
});

test("D8: hydration/acclimatization clamp non-finite and absurd inputs", () => {
  assert.deepStrictEqual(hydrationPlan(NaN).cupsLow, 0);
  assert.ok(Number.isFinite(hydrationPlan(1e9).cupsHigh));
  assert.ok(acclimatizationSchedule(NaN, true).every((d) => d.minutes === 0));
  assert.ok(acclimatizationSchedule(-50, false).every((d) => d.minutes === 0));
  assert.ok(acclimatizationSchedule(1e9, false).every((d) => d.minutes <= 720));
});

test("D9: localHour/dayKey survive an invalid time zone", () => {
  assert.ok(Number.isFinite(localHour(1767268800000, "Not/AZone")));
  assert.match(dayKey(1767268800000, "Not/AZone"), /^\d{4}-\d{2}-\d{2}$/);
});

test("D10: grid parsing bounds durations, temperatures and unknown units", () => {
  const big = expandSeries([{ validTime: "2026-01-01T00:00:00Z/PT999999H", value: 1 }]);
  assert.ok(big.size <= 240);
  assert.strictEqual(isValidC(500), false);
  assert.strictEqual(isValidC(59.9), true);
  const noTz = expandSeries([{ validTime: "2026-01-01T00:00:00/PT1H", value: 1 }]);
  assert.deepStrictEqual([...noTz.keys()], [Date.parse("2026-01-01T00:00:00Z")]);
  const hours = nwsHourly({ updateTime: new Date(0).toISOString(), temperature: { uom: "wmoUnit:banana", values: [{ validTime: "2026-01-01T00:00:00Z/PT1H", value: 30 }] }, relativeHumidity: { uom: "wmoUnit:percent", values: [{ validTime: "2026-01-01T00:00:00Z/PT1H", value: 50 }] }, dewpoint: { values: [] }, windSpeed: { values: [] } });
  assert.strictEqual(hours.size, 0); // unknown temp unit is dropped, not treated as °C
});
