// Tests for the integrity-digest heat-action brief: pure-JS SHA-256 (checked against Node's own
// crypto as an oracle), canonical JSON, CSV injection escaping, sign/verify/tamper, and
// the #heat= bookmark codec.
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  sha256Hex, canonicalJson, BRIEF_SCHEMA, BRIEF_DISCLAIMERS,
  buildBriefPayload, signBrief, verifyBrief, csvTextCell, comparatorCsv, briefMarkdown,
  encodeHeatHash, decodeHeatHash,
  SCENARIOS, scenarioSpec, scenarioHours, scoreDay, applyIntervention,
  compareIntervention, INTERVENTIONS, INTERVENTION_IDS, CUSTOM_RANGES,
} from "../js/cooling-lab.js";

const oracle = (s) => createHash("sha256").update(s, "utf8").digest("hex");

function sampleRows(sc = "monsoon") {
  const spec = scenarioSpec(sc);
  const base = scoreDay(scenarioHours(spec));
  const ctx = { workload: "moderate", acclimatized: false, residents: 1500, budgetUsd: 300000 };
  const rows = INTERVENTION_IDS.map((id) => compareIntervention(base, applyIntervention(scenarioHours(spec), id), INTERVENTIONS[id], ctx));
  return { spec, base, ctx, rows };
}
function samplePayload() {
  const { spec, base, ctx, rows } = sampleRows();
  return buildBriefPayload({ scenarioId: "monsoon", spec, ctx, baseline: base, rows, recommendedId: "trees" });
}

/* ------------------------------ SHA-256 ------------------------------ */

test("SHA-256 FIPS 180-4: empty message", () => {
  assert.equal(sha256Hex(""), "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
});
test("SHA-256 FIPS 180-4: 'abc'", () => {
  assert.equal(sha256Hex("abc"), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
});
test("SHA-256 FIPS 180-4: 448-bit message (56 bytes)", () => {
  assert.equal(
    sha256Hex("abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq"),
    "248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1");
});
test("SHA-256 FIPS 180-4: 896-bit message (112 bytes)", () => {
  const msg = "abcdefghbcdefghicdefghijdefghijkefghijklfghijklmghijklmnhijklmnoijklmnopjklmnopqklmnopqrlmnopqrsmnopqrstnopqrstu";
  assert.equal(sha256Hex(msg), "cf5b16a778af8380036ce59e7b0492370b249b11e8f07a51afac45037afee9d1");
});
test("SHA-256 FIPS 180-4: one million 'a' characters", () => {
  assert.equal(sha256Hex("a".repeat(1000000)), "cdc76e5c9914fb9281a1c7e284d73e67f1809a48a497200e046d39ccc7112cd0");
});
test("SHA-256: quick-brown-fox with trailing period", () => {
  assert.equal(sha256Hex("The quick brown fox jumps over the lazy dog."), "ef537f25c895bfa782526529a9b63d97aa631564d5d789c2b765448c8635fb6c");
});

test("SHA-256 matches Node crypto across lengths around block boundaries", () => {
  for (const n of [0, 1, 2, 54, 55, 56, 57, 63, 64, 65, 118, 119, 120, 127, 128, 129, 255, 512]) {
    const s = "x".repeat(n);
    assert.equal(sha256Hex(s), oracle(s), `length ${n}`);
  }
});
test("SHA-256 matches Node crypto on multibyte and astral input", () => {
  for (const s of ["café", "°F and °C", "日本語のテキスト", "😀😃😄", "a\u{1f525}b", "×ðüþ"]) {
    assert.equal(sha256Hex(s), oracle(s), JSON.stringify(s));
  }
});
test("SHA-256 output is 64 lowercase hex chars for arbitrary input", () => {
  for (const s of ["y", "0", "HeatWise", " ".repeat(100)]) {
    assert.match(sha256Hex(s), /^[0-9a-f]{64}$/);
  }
});

/* ------------------------------ canonical JSON ------------------------------ */

test("canonicalJson sorts object keys recursively and keeps array order", () => {
  assert.equal(
    canonicalJson({ b: 1, a: { d: [3, 1, 2], c: 0 } }),
    '{"a":{"c":0,"d":[3,1,2]},"b":1}');
});
test("canonicalJson fails closed on deep nesting instead of overflowing the call stack", () => {
  let deep = 0;
  for (let i = 0; i < 5000; i++) deep = { a: deep };
  assert.throws(() => canonicalJson(deep), /nesting too deep/);
  // verifyBrief must also fail closed on deep nesting. JSON.stringify itself overflows
  // the call stack on ~5000-deep objects on Node 20, so use a depth that exceeds
  // canonicalJson's 128 cap while staying inside JSON.stringify's own stack limit.
  let moderate = 0;
  for (let i = 0; i < 200; i++) moderate = { a: moderate };
  const signed = signBrief(samplePayload());
  const doc = JSON.parse(signed.json);
  doc.deep = moderate;
  assert.equal(verifyBrief(JSON.stringify(doc)).valid, false);
});

test("canonicalJson is byte-stable regardless of input key order", () => {
  const a = canonicalJson({ z: { y: 1, x: 2 }, a: [1, { b: true, a: null }] });
  const b = canonicalJson({ a: [1, { a: null, b: true }], z: { x: 2, y: 1 } });
  assert.equal(a, b);
});
test("canonicalJson does not mutate its input", () => {
  const src = { b: 1, a: 2 };
  canonicalJson(src);
  assert.deepEqual(Object.keys(src), ["b", "a"]);
});
test("canonicalJson keeps a __proto__ key as data, not as a prototype write", () => {
  const obj = JSON.parse('{"__proto__":{"polluted":true},"z":1}');
  assert.equal(canonicalJson(obj), '{"__proto__":{"polluted":true},"z":1}');
  assert.equal({}.polluted, undefined);
});
test("canonicalJson handles nulls, numbers, booleans and non-ASCII", () => {
  assert.equal(canonicalJson({ u: "°F", n: null, f: 1.5, b: false }), '{"b":false,"f":1.5,"n":null,"u":"°F"}');
});
test("canonicalJson: undefined object values are dropped like JSON.stringify", () => {
  assert.equal(canonicalJson({ a: undefined, b: 1 }), '{"b":1}');
});

/* ------------------------------ CSV escaping ------------------------------ */

test("csvTextCell prefixes spreadsheet-formula lead characters", () => {
  for (const lead of ["=", "+", "-", "@"]) {
    const out = csvTextCell(`${lead}SUM(A1:A2)`);
    assert.ok(out.startsWith('"\'') || out.startsWith("'"), `${lead}: ${out}`);
  }
});
test("csvTextCell guards whitespace and control-character smuggling", () => {
  for (const lead of ["\t", " ", "\r", "\n"]) {
    const out = csvTextCell(`${lead}=x`);
    assert.ok(out.startsWith('"\'') || out.startsWith("'"), JSON.stringify(lead));
  }
});
test("csvTextCell doubles embedded quotes", () => {
  assert.equal(csvTextCell('say "hi"'), '"say ""hi"""');
});
test("csvTextCell quotes commas, newlines and CRLF", () => {
  assert.equal(csvTextCell("a,b"), '"a,b"');
  assert.equal(csvTextCell("a\nb"), '"a\nb"');
  assert.equal(csvTextCell("a\r\nb"), '"a\r\nb"');
});
test("csvTextCell leaves plain values alone", () => {
  assert.equal(csvTextCell("plain"), "plain");
  assert.equal(csvTextCell("High-albedo cool roofs"), "High-albedo cool roofs");
  assert.equal(csvTextCell(123), "123");
  assert.equal(csvTextCell(""), "");
  assert.equal(csvTextCell(null), "");
  assert.equal(csvTextCell(undefined), "");
});
test("csvTextCell keeps unicode text intact", () => {
  assert.equal(csvTextCell("Techo frío 30 °C"), "Techo frío 30 °C");
});
test("csvTextCell: an injected label cannot open a formula when parsed back", () => {
  for (const payload of ['=cmd|"calc"', "+1+1", "@HYPERLINK", " -2", "\t=D2"]) {
    const cell = csvTextCell(payload);
    const inner = cell.startsWith('"') ? cell.slice(1, -1) : cell;
    assert.ok(inner.startsWith("'"), `${JSON.stringify(payload)} -> ${cell}`);
  }
});
test("comparatorCsv emits a header plus one row per intervention and ends with a newline", () => {
  const { rows } = sampleRows();
  const csv = comparatorCsv(rows, (id) => `name:${id}`);
  const lines = csv.trimEnd().split("\n");
  assert.equal(lines.length, rows.length + 1);
  assert.equal(lines[0].split(",").length, 10);
  assert.ok(csv.endsWith("\n"));
});
test("comparatorCsv sanitizes a hostile label before writing the row", () => {
  const { rows } = sampleRows();
  const csv = comparatorCsv(rows, () => '=1+1 "x"');
  assert.ok(!csv.split("\n")[1].startsWith("="));
  assert.ok(csv.includes('"\'=1+1 ""x"""'));
});
test("comparatorCsv numbers are formatted consistently", () => {
  const { rows } = sampleRows();
  const csv = comparatorCsv(rows, (id) => id);
  const cells = csv.split("\n")[1].split(",");
  assert.match(cells[1], /^\d+$/);           // cost_usd
  assert.match(cells[8], /^\d+(\.\d{1,3})?$/); // danger_hours_ge103_avoided_per_100k
});

/* ------------------------------ sign / verify / tamper ------------------------------ */

test("signBrief embeds a SHA-256 integrity block that verifies", () => {
  const { json, sha256 } = signBrief(samplePayload());
  const parsed = JSON.parse(json);
  assert.equal(parsed.integrity.algorithm, "SHA-256");
  assert.equal(parsed.integrity.canonicalJsonSha256, sha256);
  assert.equal(verifyBrief(json).valid, true);
});
test("verifyBrief accepts the parsed object as well as the JSON text", () => {
  const signed = signBrief(samplePayload());
  assert.equal(verifyBrief(JSON.parse(signed.json)).valid, true);
});
test("verifyBrief catches an edited number", () => {
  const doc = JSON.parse(signBrief(samplePayload()).json);
  doc.interventions[0].peakHeatIndexDropF = 99.9;
  const res = verifyBrief(doc);
  assert.equal(res.valid, false);
  assert.match(res.reason, /does not match/);
});
test("verifyBrief catches a deleted field", () => {
  const doc = JSON.parse(signBrief(samplePayload()).json);
  delete doc.baseline.peakHeatIndexF;
  assert.equal(verifyBrief(doc).valid, false);
});
test("verifyBrief catches an added field", () => {
  const doc = JSON.parse(signBrief(samplePayload()).json);
  doc.extraField = "injected";
  assert.equal(verifyBrief(doc).valid, false);
});
test("verifyBrief catches a swapped digest", () => {
  const doc = JSON.parse(signBrief(samplePayload()).json);
  doc.integrity.canonicalJsonSha256 = "0".repeat(64);
  assert.equal(verifyBrief(doc).valid, false);
});
test("verifyBrief rejects a malformed embedded digest", () => {
  const doc = JSON.parse(signBrief(samplePayload()).json);
  doc.integrity.canonicalJsonSha256 = "nothex!!";
  const res = verifyBrief(doc);
  assert.equal(res.valid, false);
  assert.match(res.reason, /malformed/);
});
test("verifyBrief rejects reports with no integrity block", () => {
  assert.equal(verifyBrief({ a: 1 }).valid, false);
  assert.equal(verifyBrief({ integrity: { algorithm: "MD5", canonicalJsonSha256: "x".repeat(64) } }).valid, false);
});
test("verifyBrief rejects non-JSON text and non-object payloads", () => {
  assert.equal(verifyBrief("not json {").valid, false);
  assert.equal(verifyBrief("").valid, false);
  assert.equal(verifyBrief("[1,2,3]").valid, false);
  assert.equal(verifyBrief("42").valid, false);
  assert.equal(verifyBrief(null).valid, false);
});
test("signBrief is deterministic: same payload, same digest", () => {
  const p = samplePayload();
  const a = signBrief(p), b = signBrief(JSON.parse(JSON.stringify({ ...p, generatedUtc: p.generatedUtc })));
  assert.equal(a.sha256, b.sha256);
});
test("the digest is over canonical JSON, so key order does not matter", () => {
  const one = sha256Hex(canonicalJson({ b: 2, a: 1 }));
  const two = sha256Hex(canonicalJson({ a: 1, b: 2 }));
  assert.equal(one, two);
});

/* ------------------------------ brief payload content ------------------------------ */

test("the brief declares its schema, planning-model flag and safety disclaimers", () => {
  const p = samplePayload();
  assert.equal(p.schema, BRIEF_SCHEMA);
  assert.equal(p.planningModel, true);
  assert.ok(p.disclaimers.some((d) => /911/.test(d)));
  assert.ok(p.disclaimers.some((d) => /planning model/i.test(d)));
  assert.ok(p.disclaimers.some((d) => /not medical advice/i.test(d) || /meter/i.test(d)));
});
test("the brief maps every intervention row with all metric fields", () => {
  const p = samplePayload();
  assert.equal(p.interventions.length, INTERVENTION_IDS.length);
  for (const m of p.interventions) {
    for (const k of ["id", "costUsd", "peakHeatIndexDropF", "peakWbgtDropF", "riskHoursAvoided", "dangerHoursAvoided", "workMinutesRestored", "accessLiftPct", "dangerHoursAvoidedPer100k", "residentDangerHoursAvoided", "affordableInBudget"]) {
      assert.ok(k in m, `${m.id} missing ${k}`);
    }
  }
});
test("the brief baseline carries the day's own peaks and hour counts", () => {
  const p = samplePayload();
  assert.ok(p.baseline.peakHeatIndexF > 100);
  assert.equal(p.baseline.riskHoursGe90, 24);
  assert.ok(p.baseline.dangerHoursGe103 >= 0);
});
test("BRIEF_DISCLAIMERS never claim measured telemetry or medical advice", () => {
  const joined = BRIEF_DISCLAIMERS.join(" ");
  assert.match(joined, /911/);
  assert.match(joined, /no measured city telemetry/i);
  assert.match(joined, /not medical advice/i);
});
test("briefMarkdown carries the digest, the table and the disclaimers", () => {
  const payload = { ...samplePayload(), integrity: { algorithm: "SHA-256", canonicalJsonSha256: "a".repeat(64) } };
  const labels = {
    title: "Brief", scenario: "Scenario", place: "Place", generated: "Generated", dayShape: "Day", ctx: "Context",
    workloads: { moderate: "moderate" }, accl: "accl", notAccl: "not", residents: "residents",
    comparison: "Comparison", thName: "Name", thCost: "Cost", thPeakHi: "HI drop", thPeakWbgt: "WBGT drop",
    thRisk: "Risk", thDanger: "Danger", thWork: "Work", thAccess: "Access", thPer: "per 100k",
    recommended: "Recommended", scenarioNames: {}, dayNames: {},
  };
  const md = briefMarkdown(payload, labels);
  assert.match(md, /^# Brief/);
  assert.match(md, /a{64}/);
  assert.match(md, /\| Name \| Cost \|/);
  assert.match(md, /911/);
  assert.equal(md.split("\n").filter((l) => l.startsWith("|")).length, INTERVENTION_IDS.length + 2);
});
test("briefMarkdown escapes pipes and newlines in labels", () => {
  const payload = { ...samplePayload(), integrity: { canonicalJsonSha256: "b".repeat(64) } };
  const labels = {
    title: "a|b", scenario: "S", place: "P", generated: "G", dayShape: "D", ctx: "C",
    workloads: {}, accl: "a", notAccl: "n", residents: "r", comparison: "C",
    thName: "N", thCost: "C", thPeakHi: "H", thPeakWbgt: "W", thRisk: "R", thDanger: "D",
    thWork: "W", thAccess: "A", thPer: "P", recommended: "R", scenarioNames: {}, dayNames: {},
  };
  const md = briefMarkdown(payload, labels);
  assert.match(md, /^# a\\\|b/m);
});

/* ------------------------------ #heat= bookmark codec ------------------------------ */

test("the bookmark round-trips every shareable field", () => {
  const s = {
    scenario: "night", peakF: 112, dewF: 78, nightDropF: 8, budgetK: 150,
    residents: 2500, workload: "heavy", acclimatized: true, sel: "mist",
    selected: ["trees", "mist"],
  };
  const d = decodeHeatHash(encodeHeatHash(s));
  assert.deepEqual(d, s);
});
test("the bookmark survives the live lab-object shape (nested custom, Set selection)", () => {
  // regression: encodeHeatHash used to drop lab.custom.* and a Set-selected list,
  // so a shared custom-day link silently restored default sliders + all five picks
  const labShaped = {
    scenario: "custom",
    custom: { peakF: 120, dewF: 80, nightDropF: 30 },
    selected: new Set(["roof", "trees"]),
    sel: "roof", budgetK: 250, residents: 3200, workload: "veryHeavy", acclimatized: true,
  };
  const d = decodeHeatHash(encodeHeatHash(labShaped));
  assert.equal(d.scenario, "custom");
  assert.equal(d.peakF, 120);
  assert.equal(d.dewF, 80);
  assert.equal(d.nightDropF, 30);
  assert.deepEqual(d.selected, ["roof", "trees"]);
  assert.equal(d.sel, "roof");
  assert.equal(d.budgetK, 250);
  assert.equal(d.residents, 3200);
  assert.equal(d.workload, "veryHeavy");
  assert.equal(d.acclimatized, true);
});
test("the bookmark is URL-safe base64url inside #heat=", () => {
  const h = encodeHeatHash({ scenario: "monsoon" });
  assert.match(h, /^#heat=[A-Za-z0-9_-]+$/);
});
test("the bookmark clamps hostile numbers into the slider ranges", () => {
  const d = decodeHeatHash(encodeHeatHash({ budgetK: 99999, residents: -50, peakF: 500, dewF: -20, nightDropF: 999 }));
  assert.equal(d.budgetK, CUSTOM_RANGES.budgetK[1]);
  assert.equal(d.residents, CUSTOM_RANGES.residents[0]);
  assert.equal(d.peakF, CUSTOM_RANGES.peakF[1]);
  assert.equal(d.dewF, CUSTOM_RANGES.dewF[0]);
  assert.equal(d.nightDropF, CUSTOM_RANGES.nightDropF[1]);
});
test("the bookmark whitelists enum fields", () => {
  const d = decodeHeatHash(encodeHeatHash({ scenario: "__proto__", workload: "constructor", sel: "toString" }));
  assert.ok(!("scenario" in d) && !("workload" in d) && !("sel" in d));
});
test("the bookmark drops unknown intervention ids from the selection", () => {
  const d = decodeHeatHash(encodeHeatHash({ selected: ["trees", "prototype", "hasOwnProperty", "mist"] }));
  assert.deepEqual(d.selected, ["trees", "mist"]);
});
test("decodeHeatHash rejects every malformed shape", () => {
  for (const h of [
    null, undefined, "", "#heat=", "#other=abc", "#heat=%%%", "#heat=a+b/c=", "#heat=" + "a".repeat(5000),
    "heat=abc", "#heat=!!!", "#heat=e30", "#heat=" + Buffer.from('{"v":2}').toString("base64url"),
    "#heat=" + Buffer.from('[1,2]').toString("base64url"), "#heat=" + Buffer.from('"string"').toString("base64url"),
  ]) {
    assert.equal(decodeHeatHash(h), null, String(h).slice(0, 60));
  }
});
test("a bookmark with a valid envelope but no usable fields decodes to an empty state", () => {
  const payload = Buffer.from(JSON.stringify({ v: 1, scenario: "nope" })).toString("base64url");
  const d = decodeHeatHash("#heat=" + payload);
  assert.ok(d && typeof d === "object");
  assert.deepEqual(d, {});
});
test("a bookmark encoded with a foreign base64 variant decodes identically", () => {
  const compact = JSON.stringify({ v: 1, scenario: "monsoon", budgetK: 100 });
  const h = "#heat=" + Buffer.from(compact).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  const d = decodeHeatHash(h);
  assert.equal(d.scenario, "monsoon");
  assert.equal(d.budgetK, 100);
});
test("decodeHeatHash ignores unknown fields silently", () => {
  const payload = Buffer.from(JSON.stringify({ v: 1, scenario: "night", mystery: [1, 2] })).toString("base64url");
  const d = decodeHeatHash("#heat=" + payload);
  assert.equal(d.scenario, "night");
  assert.ok(!("mystery" in d));
});
test("encodeHeatHash handles an empty or partial state", () => {
  const d = decodeHeatHash(encodeHeatHash({}));
  assert.ok(d === null || typeof d === "object");
  const d2 = decodeHeatHash(encodeHeatHash({ acclimatized: true }));
  assert.equal(d2.acclimatized, true);
});
test("the encoded payload stays compact for real links", () => {
  const h = encodeHeatHash({ scenario: "monsoon", selected: INTERVENTION_IDS, sel: "bundle", budgetK: 300, residents: 1500, workload: "moderate" });
  assert.ok(h.length < 300, `${h.length} chars`);
});
test("decodeHeatHash returns only whitelisted own keys", () => {
  const d = decodeHeatHash(encodeHeatHash({ scenario: "extreme", acclimatized: false }));
  for (const k of Object.keys(d)) {
    assert.ok(["scenario", "peakF", "dewF", "nightDropF", "budgetK", "residents", "workload", "acclimatized", "sel", "selected"].includes(k), k);
  }
});

test("bookmarks canonicalize selection order and duplicates", () => {
  const a = encodeHeatHash({ scenario: "monsoon", selected: ["mist", "roof", "trees", "roof"] });
  const b = encodeHeatHash({ scenario: "monsoon", selected: ["trees", "roof", "mist"] });
  assert.equal(a, b);
  assert.deepEqual(decodeHeatHash(a).selected, ["roof", "trees", "mist"]);
});

test("malformed numeric bookmark fields are omitted, never coerced through zero", () => {
  for (const value of [null, "", "abc", NaN, Infinity]) {
    const payload = Buffer.from(JSON.stringify({ v: 1, budgetK: value, residents: value })).toString("base64url");
    const d = decodeHeatHash("#heat=" + payload);
    assert.ok(d && !("budgetK" in d) && !("residents" in d), `${String(value)} decoded`);
  }
});

test("csvTextCell neutralizes formula triggers behind whitespace and invisible Unicode", () => {
  for (const lead of [" ", "\t", "\u00A0", "\u200B", "\uFEFF"]) {
    const out = csvTextCell(`${lead}=cmd`);
    assert.ok(out.startsWith("'") || out.startsWith("\"'"), JSON.stringify(lead));
  }
});
