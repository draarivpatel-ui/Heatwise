/**
 * HeatWise Cooling Lab. DOM wiring for the urban cooling-intervention comparator.
 * All visible copy comes from STRINGS; all dynamic geometry is SVG attributes (the CSP
 * style-src 'self' blocks runtime style attributes). Zero network access.
 */
import { STRINGS } from "./i18n.js";
import { cToF, WORKLOADS } from "./heat.js";
import {
  SCENARIOS, scenarioSpec, scenarioHours, scoreDay,
  INTERVENTIONS, INTERVENTION_IDS, applyIntervention, compareIntervention,
  recommendWithinBudget, safeWindows, workRestFor, hourHydration, effWbgtC,
  buildBriefPayload, signBrief, verifyBrief, comparatorCsv, briefMarkdown,
  encodeHeatHash, decodeHeatHash, runSelfTests, CUSTOM_RANGES,
} from "./cooling-lab.js";

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const byId = (id) => document.getElementById(id);
const SVGNS = "http://www.w3.org/2000/svg";
const money = (usd) => `$${usd.toLocaleString("en-US")}`;
const f1 = (v, d = 1) => Number.isFinite(v) ? v.toFixed(d) : "n/a";

let language = "en";
const S = () => STRINGS[language] || STRINGS.en;

const lab = {
  scenario: "monsoon",
  custom: { peakF: 104, dewF: 74, nightDropF: 18 },
  selected: new Set(INTERVENTION_IDS),
  sel: "bundle",
  budgetK: 300,
  residents: 1500,
  workload: "moderate",
  acclimatized: false,
  focusHour: 15,
  selfTests: null,
};

// The model output depends only on the shareable state, so one memoization key
// (the same #heat= encoding) makes a hover or a re-read free and keeps the page
// digest, the JSON download and the Markdown digest the same digest-stamped object.
let computeKey = null;
let computeVal = null;
function compute() {
  const key = encodeHeatHash(lab);
  if (computeVal && key === computeKey) return computeVal;
  computeVal = buildCompute();
  computeKey = key;
  return computeVal;
}

function buildCompute() {
  const spec = lab.scenario === "custom" ? scenarioSpec("custom", lab.custom) : scenarioSpec(lab.scenario);
  const baseHours = scenarioHours(spec);
  const base = scoreDay(baseHours);
  const ctx = {
    workload: lab.workload, acclimatized: lab.acclimatized, clothing: "work",
    residents: lab.residents, budgetUsd: lab.budgetK * 1000,
  };
  const rows = INTERVENTION_IDS.filter((id) => lab.selected.has(id))
    .map((id) => compareIntervention(base, applyIntervention(baseHours, id), INTERVENTIONS[id], ctx));
  const recommended = recommendWithinBudget(rows);
  const selRow = rows.find((r) => r.id === lab.sel) || rows[0] || null;
  const safe = safeWindows(selRow ? selRow.after : base, lab.workload, lab.acclimatized);
  return { spec, baseHours, base, ctx, rows, recommended, selRow, selDay: selRow ? selRow.after : base, safe };
}

/* --------------------------------- rendering --------------------------------- */

function scenarioNote() {
  const t = S();
  const sc = SCENARIOS[lab.scenario];
  const key = `clSc${lab.scenario[0].toUpperCase()}${lab.scenario.slice(1)}D`;
  const args = sc
    ? { peakF: Math.round(cToF(sc.peakC)), lowF: Math.round(cToF(sc.minC)), dewF: Math.round(cToF(sc.dewpointC)) }
    : { peakF: Math.round(lab.custom.peakF), dewF: Math.round(lab.custom.dewF), dropF: Math.round(lab.custom.nightDropF) };
  return t[key](args);
}

function renderControls() {
  const t = S();
  const chips = [
    ["extreme", "clScExtreme"], ["monsoon", "clScMonsoon"], ["night", "clScNight"], ["custom", "clScCustom"],
  ].map(([id, key]) =>
    `<button type="button" class="chip cl-chip" data-cl-scenario="${id}" aria-pressed="${lab.scenario === id}">${esc(t[key])}</button>`
  ).join("");

  const ivs = INTERVENTION_IDS.map((id) => {
    const iv = INTERVENTIONS[id];
    const checked = lab.selected.has(id);
    return `<label class="cl-iv${checked ? "" : " off"}">
      <input type="checkbox" data-cl-iv="${id}"${checked ? " checked" : ""} />
      <span><strong>${esc(t[`clIv_${id}`])}</strong> <span class="muted small">${esc(t[`clIv_${id}D`])}</span>
      <span class="small">${money(iv.costUsd)} · +${iv.accessLiftPct}% ${esc(t.clAccess)}</span></span>
    </label>`;
  }).join("");

  const wlOpts = Object.keys(WORKLOADS).map((w) =>
    `<option value="${w}"${lab.workload === w ? " selected" : ""}>${esc(t[`wl_${w}`] || w)}</option>`).join("");

  byId("clControls").innerHTML = `
    <h3 id="clDayH">${esc(t.clDayH)}</h3>
    <div class="cl-chips" role="group" aria-label="${esc(t.clDayH)}">${chips}</div>
    <p class="small muted" id="clScNote">${esc(scenarioNote())}</p>
    <div class="cl-sliders" id="clCustomRow"${lab.scenario === "custom" ? "" : " hidden"}>
      <div><label for="clPeakF">${esc(t.clPeakF)}</label><input id="clPeakF" type="range" min="${CUSTOM_RANGES.peakF[0]}" max="${CUSTOM_RANGES.peakF[1]}" step="1" value="${lab.custom.peakF}" data-cl-range="peakF" /><output>${lab.custom.peakF} °F</output></div>
      <div><label for="clDewF">${esc(t.clDewF)}</label><input id="clDewF" type="range" min="${CUSTOM_RANGES.dewF[0]}" max="${CUSTOM_RANGES.dewF[1]}" step="1" value="${lab.custom.dewF}" data-cl-range="dewF" /><output>${lab.custom.dewF} °F</output></div>
      <div><label for="clDropF">${esc(t.clNightDrop)}</label><input id="clDropF" type="range" min="${CUSTOM_RANGES.nightDropF[0]}" max="${CUSTOM_RANGES.nightDropF[1]}" step="1" value="${lab.custom.nightDropF}" data-cl-range="nightDropF" /><output>${lab.custom.nightDropF} °F</output></div>
    </div>
    <h3>${esc(t.clIvH)}</h3>
    <div class="cl-ivgrid">${ivs}</div>
    <div class="cl-sliders">
      <div><label for="clBudget">${esc(t.clBudget)}</label><input id="clBudget" type="range" min="${CUSTOM_RANGES.budgetK[0]}" max="${CUSTOM_RANGES.budgetK[1]}" step="10" value="${lab.budgetK}" data-cl-range="budgetK" /><output>$${lab.budgetK}k</output></div>
      <div><label for="clResidents">${esc(t.clResidents)}</label><input id="clResidents" type="number" inputmode="numeric" min="${CUSTOM_RANGES.residents[0]}" max="${CUSTOM_RANGES.residents[1]}" step="100" value="${lab.residents}" data-cl-num="residents" /></div>
      <div><label for="clWorkload">${esc(t.clWorkload)}</label><select id="clWorkload" data-cl-sel-workload>${wlOpts}</select></div>
      <div><label class="check"><input id="clAccl" type="checkbox"${lab.acclimatized ? " checked" : ""} data-cl-accl /> <span>${esc(t.clAccl)}</span></label></div>
    </div>`;
}

/* ---- results: table + KPI tiles ---- */

function renderResults() {
  const t = S();
  const { base, ctx, rows, recommended, selRow, selDay, safe, spec } = compute();
  if (selRow && selRow.id !== lab.sel) lab.sel = selRow.id;

  const selOpts = rows.map((r) =>
    `<option value="${r.id}"${r.id === lab.sel ? " selected" : ""}>${esc(t[`clIv_${r.id}`])}</option>`).join("");
  const recId = recommended ? recommended.id : null;

  const table = rows.length ? `
    <div class="table-wrap" tabindex="0" role="region" aria-label="${esc(t.clResultsH)}"><table class="cl-table">
      <thead><tr>
        <th scope="col">${esc(t.clThName)}</th><th scope="col">${esc(t.clThCost)}</th>
        <th scope="col">${esc(t.clThPeakHi)}</th><th scope="col">${esc(t.clThPeakWbgt)}</th>
        <th scope="col">${esc(t.clThDanger)}</th><th scope="col">${esc(t.clThWork)}</th>
        <th scope="col">${esc(t.clThAccess)}</th><th scope="col">${esc(t.clThPer)}</th>
      </tr></thead>
      <tbody>${rows.map((r) => `
        <tr${r.id === recId ? ' class="cl-best"' : r.affordable ? "" : ' class="cl-over"'}>
          <th scope="row">${esc(t[`clIv_${r.id}`])}${r.id === recId ? ` <span class="pill green">${esc(t.clBest)}</span>` : ""}${r.affordable ? "" : ` <span class="muted small">(${esc(t.clOver)})</span>`}</th>
          <td>${money(r.costUsd)}</td>
          <td>${f1(r.peakHiDropF)} °F <span class="muted small">(${f1(r.peakHiDropC)} °C)</span></td>
          <td>${f1(r.peakWbgtDropF)} °F</td>
          <td>${r.dangerBefore} → ${r.dangerAfter} <span class="muted small">(${r.dangerAvoided} ${esc(t.clAvoided)})</span></td>
          <td>${Math.round(r.workMinRestored)} ${esc(t.clMin)}</td>
          <td>+${r.accessLiftPct}%</td>
          <td class="mono">${f1(r.dangerHoursAvoidedPer100k, 2)}</td>
        </tr>`).join("")}</tbody></table></div>` : `<p class="muted">${esc(t.clNone)}</p>`;

  const kpis = selRow ? `
    <dl class="vfacts cl-kpis">
      <div><dt>${esc(t.clThPeakHi)}</dt><dd>${f1(selRow.peakHiDropF)} °F</dd><dd class="small">${f1(selRow.peakHiBeforeF)} → ${f1(selRow.peakHiAfterF)} °F ${esc(t.clAt)} ${String(selRow.peakHour).padStart(2, "0")}:00</dd></div>
      <div><dt>${esc(t.clThPeakWbgt)}</dt><dd>${f1(selRow.peakWbgtDropF)} °F</dd><dd class="small">${f1(selRow.peakWbgtBeforeF)} → ${f1(selRow.peakWbgtAfterF)} °F</dd></div>
      <div><dt>${esc(t.clThDanger)}</dt><dd>${selRow.dangerBefore} → ${selRow.dangerAfter} ${esc(t.clHours)}</dd><dd class="small">${selRow.riskAvoided} ${esc(t.clRiskNote)}</dd></div>
      <div><dt>${esc(t.clResidentsShort)}</dt><dd>${Math.round(selRow.residentDangerHoursAvoided).toLocaleString("en-US")}</dd><dd class="small">${esc(t.clResNote)}</dd></div>
    </dl>` : "";

  const safeText = safe.length
    ? safe.map((w) => `${String(w.startHour).padStart(2, "0")}:00-${String(w.endHour).padStart(2, "0")}:00`).join(", ")
    : t.clSafeNone;

  byId("clResults").innerHTML = `
    <h3>${esc(t.clResultsH)}</h3>
    ${table}
    ${kpis}
    <h3>${esc(t.clChartH)}</h3>
    <p class="small muted">${esc(t.clChartNote)}</p>
    ${rows.length ? `<div class="row"><div class="cl-selwrap"><label for="clSelInput">${esc(t.clSel)}</label><select id="clSelInput" data-cl-sel-chart>${selOpts}</select></div></div>` : ""}
    <div id="clTimeline" class="chart"></div>
    <ul class="legend small">
      <li><span class="sw line"></span> ${esc(t.clLegendHi)}</li>
      <li><span class="sw line sw-after"></span> ${esc(t.clLegendHiAfter)}</li>
      <li><span class="sw dash"></span> ${esc(t.clLegendWbgt)}</li>
      <li><span class="sw dash sw-after-dash"></span> ${esc(t.clLegendWbgtAfter)}</li>
      <li><span class="sw dot sw-hidot"></span> ${esc(t.clLegendAir)}</li>
      <li><span class="sw boxk"></span> ${esc(t.clLegendSafe)}</li>
    </ul>
    <p class="small" id="clHourRead"></p>
    <h3>${esc(t.clWorkRestH)}</h3>
    <p class="small muted">${esc(t.clWorkRestNote)}</p>
    <div id="clStrip" class="chart"></div>
    <p class="small muted" id="clStripCap"></p>
    <p class="small"><strong>${esc(t.clSafe)}</strong> ${esc(safeText)}</p>`;

  drawTimeline();
  drawStrip();
  updateHourRead();
}

/* ---- 24-hour diurnal SVG timeline ---- */

// Charts are drawn in CSS pixels: the viewBox is set to the width the chart really gets,
// so a 12 unit label renders at 12 px on a phone instead of shrinking with the card. The
// old fixed 760 unit viewBox turned the 8-10 px labels into ~4 px on a 390 px screen.
const CH_W_MAX = 760, CH_H = 280, ML = 46, MR = 8, MT = 10, MB = 34;
let CH_W = CH_W_MAX;
const chartW = (host) => Math.max(320, Math.min(CH_W_MAX, Math.round(host.clientWidth) || CH_W_MAX));
const px = (h) => ML + ((h + 0.5) / 24) * (CH_W - ML - MR);
let yScale = { lo: 60, hi: 130 };
const py = (f) => MT + (1 - (f - yScale.lo) / (yScale.hi - yScale.lo)) * (CH_H - MT - MB);
const NWS_FILL = { caution: "#fef9c3", extremeCaution: "#ffedd5", danger: "#fee2e2", extremeDanger: "#e5e7eb" };
const NWS_LINE = { caution: "#ca8a04", extremeCaution: "#ea580c", danger: "#dc2626", extremeDanger: "#111827" };

function svgEl(tag, attrs) {
  const el = document.createElementNS(SVGNS, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  return el;
}

function polyline(day, key, color, width, dash) {
  return svgEl("polyline", {
    points: day.map((h) => `${px(h.hour).toFixed(1)},${py(h[key]).toFixed(1)}`).join(" "),
    fill: "none", stroke: color, "stroke-width": width,
    ...(dash ? { "stroke-dasharray": dash } : {}), "stroke-linejoin": "round",
  });
}

function drawTimeline() {
  const t = S();
  const host = byId("clTimeline");
  if (!host) return;
  const { base, selDay, safe, selRow } = compute();
  host.replaceChildren();
  CH_W = chartW(host);
  const svg = svgEl("svg", { viewBox: `0 0 ${CH_W} ${CH_H}`, role: "img", "aria-label": t.clChartH });
  const allF = [...base, ...selDay].flatMap((h) => [h.hiF, h.wbgtF, cToF(h.tempC)]);
  yScale = { lo: Math.floor(Math.min(...allF) - 3), hi: Math.ceil(Math.max(...allF) + 4) };

  // NWS band shading (80/90/103/125 F edges)
  const bands = [
    ["caution", 80, 90], ["extremeCaution", 90, 103], ["danger", 103, 125], ["extremeDanger", 125, Infinity],
  ];
  for (const [id, lo, hi] of bands) {
    const yTop = Math.max(yScale.lo, Math.min(hi, yScale.hi));
    const yBot = Math.max(yScale.lo, Math.min(lo, yScale.hi));
    if (yTop <= yBot) continue;
    svg.appendChild(svgEl("rect", {
      x: ML, y: py(yTop), width: CH_W - ML - MR, height: py(yBot) - py(yTop),
      fill: NWS_FILL[id], "fill-opacity": 0.55,
    }));
    if (lo > yScale.lo && lo < yScale.hi) {
      svg.appendChild(svgEl("line", { x1: ML, y1: py(lo), x2: CH_W - MR, y2: py(lo), stroke: NWS_LINE[id], "stroke-width": 1, "stroke-dasharray": "4 3", "stroke-opacity": 0.5 }));
    }
    const lbl = svgEl("text", { x: CH_W - MR - 4, y: py(yTop) + 13, "text-anchor": "end", "font-size": 12, fill: NWS_LINE[id] });
    lbl.textContent = t[`clBand_${id}`];
    svg.appendChild(lbl);
  }
  // OSHA heat-tool edges: moderate 91, high 103, very high 115
  for (const edge of [91, 115]) {
    if (edge > yScale.lo && edge < yScale.hi) {
      svg.appendChild(svgEl("line", { x1: ML, y1: py(edge), x2: CH_W - MR, y2: py(edge), stroke: "#0f172a", "stroke-width": 1, "stroke-dasharray": "1.5 2.5", "stroke-opacity": 0.65 }));
      const lbl = svgEl("text", { x: ML + 2, y: py(edge) - 3, "font-size": 12, fill: "#0f172a" });
      lbl.textContent = `OSHA ${edge}`;
      svg.appendChild(lbl);
    }
  }
  // safe outdoor windows
  for (const w of safe) {
    svg.appendChild(svgEl("rect", {
      x: px(w.startHour - 0.5), y: MT, width: px(w.endHour - 0.5) - px(w.startHour - 0.5), height: CH_H - MT - MB,
      fill: "#15803d", "fill-opacity": 0.10,
    }));
  }
  // grid: hours
  const hStep = CH_W < 480 ? 6 : 3;
  for (let h = 0; h <= 24; h += 3) {
    const gx = ML + (h / 24) * (CH_W - ML - MR);
    svg.appendChild(svgEl("line", { x1: gx, y1: MT, x2: gx, y2: CH_H - MB, stroke: "#e7e5e4", "stroke-width": 1 }));
    if (h % hStep) continue;
    const lastTick = h === 24;
    const tickLabel = svgEl("text", { x: lastTick ? CH_W - 2 : gx, y: CH_H - MB + 14, "text-anchor": lastTick ? "end" : "middle", "font-size": 12, fill: "#57534e" });
    tickLabel.textContent = `${h}:00`;
    svg.appendChild(tickLabel);
  }
  for (let f = Math.ceil(yScale.lo / 10) * 10; f <= yScale.hi; f += 10) {
    const ty = svgEl("text", { x: ML - 5, y: py(f) + 4, "text-anchor": "end", "font-size": 12, fill: "#57534e" });
    ty.textContent = `${f}°`;
    svg.appendChild(ty);
    svg.appendChild(svgEl("line", { x1: ML - 3, y1: py(f), x2: ML, y2: py(f), stroke: "#a8a29e", "stroke-width": 1 }));
  }
  svg.appendChild(svgEl("line", { x1: ML, y1: CH_H - MB, x2: CH_W - MR, y2: CH_H - MB, stroke: "#a8a29e", "stroke-width": 1 }));

  // curves: baseline air (dotted gray), baseline WBGT (dashed), baseline HI (solid), then the
  // same three after the selected intervention in green
  svg.appendChild(polyline(base.map((h) => ({ ...h, v: cToF(h.tempC) })), "v", "#78716c", 1.2, "2 3"));
  svg.appendChild(polyline(selDay.map((h) => ({ ...h, v: cToF(h.tempC) })), "v", "#15803d", 1.2, "2 3"));
  svg.appendChild(polyline(base, "wbgtF", "#7c2d12", 1.6, "5 3"));
  svg.appendChild(polyline(selDay, "wbgtF", "#15803d", 1.6, "5 3"));
  svg.appendChild(polyline(base, "hiF", "#7c2d12", 2.6));
  svg.appendChild(polyline(selDay, "hiF", "#15803d", 2.6));

  // focus-hour marker + hit targets
  const fx = px(lab.focusHour);
  svg.appendChild(svgEl("line", { id: "clFocusLine", x1: fx, y1: MT, x2: fx, y2: CH_H - MB, stroke: "#1d4ed8", "stroke-width": 1.5, "stroke-dasharray": "3 2" }));
  for (const h of base) {
    const hit = svgEl("rect", {
      x: px(h.hour - 0.5), y: MT, width: (CH_W - ML - MR) / 24, height: CH_H - MT - MB,
      fill: "transparent", "data-cl-hour": h.hour, tabindex: -1,
    });
    const title = document.createElementNS(SVGNS, "title");
    const a = selDay[h.hour];
    title.textContent = `${String(h.hour).padStart(2, "0")}:00  HI ${h.hiF.toFixed(0)} → ${a.hiF.toFixed(0)} F  WBGT ${h.wbgtF.toFixed(0)} → ${a.wbgtF.toFixed(0)} F`;
    hit.appendChild(title);
    svg.appendChild(hit);
  }
  host.appendChild(svg);
  svg.addEventListener("pointerover", (e) => {
    const hr = e.target.getAttribute && e.target.getAttribute("data-cl-hour");
    if (hr !== null) { lab.focusHour = Number(hr); moveFocus(); }
  });
  svg.setAttribute("tabindex", "0");
  svg.addEventListener("keydown", (e) => {
    if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
      e.preventDefault();
      lab.focusHour = (lab.focusHour + (e.key === "ArrowRight" ? 1 : 23)) % 24;
      moveFocus();
    }
  });
  if (selRow) host.dataset.sel = selRow.id;
}

function moveFocus() {
  const line = byId("clFocusLine");
  if (line) { const x = px(lab.focusHour); line.setAttribute("x1", x); line.setAttribute("x2", x); }
  updateHourRead();
}

function updateHourRead() {
  const t = S();
  const el = byId("clHourRead");
  if (!el) return;
  const { base, selDay, ctx } = compute();
  const b = base[lab.focusHour], a = selDay[lab.focusHour];
  const wr = (h) => workRestFor(effWbgtC(h.wbgtC, ctx.clothing), ctx.workload, ctx.acclimatized);
  const wB = wr(b), wA = wr(a);
  const cups = hourHydration(wA.workPct);
  el.textContent = `${String(lab.focusHour).padStart(2, "0")}:00 - ${t.clHi} ${b.hiF.toFixed(0)} °F → ${a.hiF.toFixed(0)} °F · ${t.clWbgt} ${b.wbgtF.toFixed(0)} °F → ${a.wbgtF.toFixed(0)} °F · ${t.clWorkRestShort} ${wB.workPct}% → ${wA.workPct}% · ${t.clWaterShort} ${cups.cupsLow}-${cups.cupsHigh} ${t.clCups}${wA.workPct === 0 ? `, ${t.clRestDrink}` : ""}`;
}

/* ---- work/rest + hydration strip ---- */

function drawStrip() {
  const t = S();
  const host = byId("clStrip");
  if (!host) return;
  const { base, selDay, ctx } = compute();
  host.replaceChildren();
  const W = chartW(host), H = 100, lw = 74, cw = (W - lw - 8) / 24;
  const svg = svgEl("svg", { viewBox: `0 0 ${W} ${H}`, role: "img", "aria-label": t.clWorkRestH });
  const rows = [
    { day: base, label: t.clBase, color: "#7c2d12", y: 8 },
    { day: selDay, label: t.clAfter, color: "#15803d", y: 56 },
  ];
  // Below ~22 px per cell the work share cannot be set at 12 px: show the bars alone and
  // keep every number in the cell's tooltip and the hour readout above the chart. Water
  // cups stay in the tooltip and readout at every width: a cup label is wider than a cell.
  const showInCell = cw >= 22;
  for (const row of rows) {
    const lbl = svgEl("text", { x: 0, y: row.y + 22, "font-size": 12, fill: "#44403c", "font-weight": 600 });
    lbl.textContent = row.label;
    svg.appendChild(lbl);
    for (const h of row.day) {
      const wr = workRestFor(effWbgtC(h.wbgtC, ctx.clothing), ctx.workload, ctx.acclimatized);
      const cups = hourHydration(wr.workPct);
      const cx = lw + h.hour * cw;
      svg.appendChild(svgEl("rect", { x: cx + 1, y: row.y, width: cw - 2, height: 36, fill: "#e7e5e4", stroke: "#d6d3d1", "stroke-width": 0.5, rx: 2 }));
      if (wr.workPct > 0) {
        svg.appendChild(svgEl("rect", { x: cx + 1, y: row.y, width: (cw - 2) * wr.workPct / 100, height: 36, fill: row.color, rx: 2 }));
      }
      if (showInCell) {
        const pct = svgEl("text", { x: cx + cw / 2, y: row.y + 23, "text-anchor": "middle", "font-size": 12, fill: wr.workPct >= 50 ? "#fff" : "#44403c" });
        pct.textContent = wr.workPct >= 100 ? "100" : wr.workPct >= 50 ? String(wr.workPct) : wr.workPct >= 25 ? "25" : "0";
        svg.appendChild(pct);
      }
      const cell = svgEl("rect", { x: cx + 1, y: row.y, width: cw - 2, height: 36, fill: "transparent" });
      const title = document.createElementNS(SVGNS, "title");
      title.textContent = `${String(h.hour).padStart(2, "0")}:00 ${row.label}: WBGT ${h.wbgtF.toFixed(0)} F, ${t.clWorkRestShort} ${wr.workPct}%, ${t.clWaterShort} ${cups.cupsLow}-${cups.cupsHigh} ${t.clCups}${wr.workPct === 0 ? `, ${t.clRestDrink}` : ""}`;
      cell.appendChild(title);
      svg.appendChild(cell);
    }
  }
  host.appendChild(svg);
  const cap = byId("clStripCap");
  if (cap) cap.textContent = t[showInCell ? "clStripCap" : "clStripCapNarrow"];
}

/* ----------------------------------- share ----------------------------------- */

// One digest-stamped object per state change: the on-page digest, the JSON download and
// the Markdown footer all show the same SHA-256 instead of three divergent ones.
let briefKey = null;
let briefVal = null;
function currentBrief() {
  const key = encodeHeatHash(lab);
  if (briefVal && key === briefKey) return briefVal;
  const { spec, base, ctx, rows, recommended } = compute();
  const payload = buildBriefPayload({
    scenarioId: lab.scenario, spec, ctx: { ...ctx, residents: lab.residents },
    baseline: base, rows, recommendedId: recommended ? recommended.id : null,
  });
  briefVal = { payload, signed: signBrief(payload) };
  briefKey = key;
  return briefVal;
}

function renderShare() {
  const t = S();
  byId("clShare").innerHTML = `
    <h3>${esc(t.clBriefH)}</h3>
    <p class="small muted">${esc(t.clBriefNote)}</p>
    <div class="row">
      <button type="button" class="ghost" data-cl-export="json">${esc(t.clBtnJson)}</button>
      <button type="button" class="ghost" data-cl-export="md">${esc(t.clBtnMd)}</button>
      <button type="button" class="ghost" data-cl-export="csv">${esc(t.clBtnCsv)}</button>
      <button type="button" class="ghost" id="clCopyBtn" data-cl-act="copy">${esc(t.clBtnCopy)}</button>
    </div>
    <p class="small mono" id="clDigest" aria-live="polite"></p>
    <p class="small"><label for="clLinkOut">${esc(t.clLinkLbl)}</label> <input type="text" id="clLinkOut" class="mono" readonly /></p>
    <div class="cl-verify">
      <label for="clVerifyIn">${esc(t.clVerifyPh)}</label>
      <textarea id="clVerifyIn" rows="3" spellcheck="false"></textarea>
      <div class="row">
        <button type="button" class="ghost" data-cl-act="verify">${esc(t.clBtnVerify)}</button>
        <button type="button" class="ghost" data-cl-act="tamper">${esc(t.clTamper)}</button>
        <span id="clVerifyOut" class="small" role="status"></span>
      </div>
    </div>
    <h3>${esc(t.clSelfTestH)}</h3>
    <p class="small muted">${esc(t.clSelfTestNote)}</p>
    <div class="row">
      <button type="button" class="ghost" data-cl-act="selftest">${esc(t.clBtnSelfTest)}</button>
      <span id="clSelfTestOut" class="small" role="status"></span>
    </div>
    <ul id="clSelfTestList" class="cl-checks"></ul>`;
  runSelfTestPanel();
  updateDigest();
}

function shareUrl() {
  // Works under file:// too: href minus the fragment already carries origin+path+query.
  return `${location.href.split("#")[0]}${encodeHeatHash(lab)}`;
}

function updateDigest() {
  const el = byId("clDigest");
  if (el) el.textContent = `SHA-256: ${currentBrief().signed.sha256}`;
  const link = byId("clLinkOut");
  if (link) link.value = shareUrl();
}

function download(name, text, mime) {
  const url = URL.createObjectURL(new Blob([text], { type: mime }));
  const a = document.createElement("a");
  a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

function doExport(kind) {
  const { payload, signed } = currentBrief();
  const t = S();
  const day = "2026-07-15";
  const stem = `heat-action-brief-${lab.scenario}-${day}`;
  if (kind === "json") download(`${stem}.json`, signed.json, "application/json");
  else if (kind === "csv") {
    download(`${stem}.csv`, comparatorCsv(compute().rows, (id) => t[`clIv_${id}`]), "text/csv");
  } else if (kind === "md") {
    const labels = {
      title: t.clBriefH, scenario: t.clMdScenario, place: t.clMdPlace, generated: t.clMdGenerated,
      dayShape: t.clMdDay, ctx: t.clMdCtx, workloads: { light: t.wl_light, moderate: t.wl_moderate, heavy: t.wl_heavy, veryHeavy: t.wl_veryHeavy },
      accl: t.acclimatized, notAccl: t.clNotAccl, residents: t.clResidentsShort,
      comparison: t.clResultsH, thName: t.clThName, thCost: t.clThCost, thPeakHi: t.clThPeakHi,
      thPeakWbgt: t.clThPeakWbgt, thRisk: t.clMdRisk, thDanger: t.clThDanger, thWork: t.clThWork,
      thAccess: t.clThAccess, thPer: t.clThPer, recommended: t.clRecommended,
      scenarioNames: Object.fromEntries(INTERVENTION_IDS.map((id) => [id, t[`clIv_${id}`]])),
      dayNames: { extreme: t.clScExtreme, monsoon: t.clScMonsoon, night: t.clScNight, custom: t.clScCustom },
    };
    const signedMd = { ...payload, integrity: { algorithm: "SHA-256", canonicalJsonSha256: signed.sha256 } };
    download(`${stem}.md`, briefMarkdown(signedMd, labels), "text/markdown");
  }
}

function runSelfTestPanel() {
  const t = S();
  lab.selfTests = runSelfTests();
  const list = byId("clSelfTestList"), out = byId("clSelfTestOut");
  if (!list) return;
  const passed = lab.selfTests.filter((r) => r.pass).length;
  out.textContent = t.clSelfTestCount({ pass: passed, total: lab.selfTests.length });
  out.className = `small ${passed === lab.selfTests.length ? "ok" : "status error"}`;
  list.innerHTML = lab.selfTests.map((r) =>
    `<li><span class="pill ${r.pass ? "green" : "red"}">${r.pass ? esc(t.clPass) : esc(t.clFail)}</span> ${esc(r.name)} <span class="muted small">${esc(r.detail)}</span></li>`
  ).join("");
}

function doVerify() {
  const t = S();
  const input = byId("clVerifyIn"), out = byId("clVerifyOut");
  const text = input.value.trim();
  if (!text) { out.textContent = t.clVerifyEmpty; out.className = "small"; return; }
  const res = verifyBrief(text);
  out.textContent = `${res.valid ? t.clVerifyOk : t.clVerifyBad} ${res.reason}`;
  out.className = `small ${res.valid ? "ok" : "status error"}`;
}

function doTamperDemo() {
  const t = S();
  const input = byId("clVerifyIn"), out = byId("clVerifyOut");
  const tampered = JSON.parse(currentBrief().signed.json);
  tampered.interventions[0] = { ...tampered.interventions[0], riskHoursAvoided: (tampered.interventions[0].riskHoursAvoided || 0) + 9 };
  input.value = JSON.stringify(tampered, null, 2);
  const res = verifyBrief(input.value);
  out.textContent = `${t.clTamperResult} ${res.valid ? t.clVerifyOk : t.clVerifyBad}`;
  out.className = `small ${res.valid ? "" : "status error"}`;
}

/* --------------------------------- events ----------------------------------- */

function syncHash() {
  try {
    history.replaceState(null, "", `${location.pathname}${location.search}${encodeHeatHash(lab)}`);
  } catch { /* file:// or unusual contexts: the readonly link input still shows the full link */ }
}

function bind() {
  const body = byId("clBody");
  body.addEventListener("click", (e) => {
    const chip = e.target.closest("[data-cl-scenario]");
    if (chip) {
      lab.scenario = chip.getAttribute("data-cl-scenario");
      body.querySelectorAll("[data-cl-scenario]").forEach((b) => b.setAttribute("aria-pressed", String(b === chip)));
      byId("clCustomRow").hidden = lab.scenario !== "custom";
      byId("clScNote").textContent = scenarioNote();
      renderResults(); updateDigest(); syncHash();
      return;
    }
    const exp = e.target.closest("[data-cl-export]");
    if (exp) { doExport(exp.getAttribute("data-cl-export")); return; }
    const act = e.target.closest("[data-cl-act]");
    if (act) {
      const a = act.getAttribute("data-cl-act");
      if (a === "copy") {
        const link = shareUrl();
        (navigator.clipboard ? navigator.clipboard.writeText(link) : Promise.reject())
          .then(() => { act.textContent = S().clCopied; setTimeout(() => { act.textContent = S().clBtnCopy; }, 1600); })
          .catch(() => {
            const out = byId("clLinkOut");
            if (out) { out.focus(); out.select(); }
            act.textContent = S().clCopyFail;
            setTimeout(() => { act.textContent = S().clBtnCopy; }, 2200);
          });
      }
      if (a === "verify") doVerify();
      if (a === "tamper") doTamperDemo();
      if (a === "selftest") runSelfTestPanel();
    }
  });
  body.addEventListener("change", (e) => {
    const el = e.target;
    if (el.matches("[data-cl-iv]")) {
      const id = el.getAttribute("data-cl-iv");
      if (el.checked) lab.selected.add(id); else lab.selected.delete(id);
      el.closest(".cl-iv").classList.toggle("off", !el.checked);
      if (!lab.selected.size) { lab.selected.add(id); el.checked = true; el.closest(".cl-iv").classList.remove("off"); }
      renderResults(); updateDigest(); syncHash();
    }
    if (el.matches("[data-cl-accl]")) { lab.acclimatized = el.checked; renderResults(); updateDigest(); syncHash(); }
    if (el.matches("[data-cl-sel-workload]")) { lab.workload = el.value; renderResults(); updateDigest(); syncHash(); }
    if (el.matches("[data-cl-sel-chart]")) { lab.sel = el.value; renderResults(); updateDigest(); syncHash(); }
    if (el.matches("[data-cl-num]")) {
      const k = el.getAttribute("data-cl-num");
      lab[k] = Math.min(CUSTOM_RANGES.residents[1], Math.max(CUSTOM_RANGES.residents[0], Number(el.value) || CUSTOM_RANGES.residents[0]));
      renderResults(); updateDigest(); syncHash();
    }
    if (el.matches("[data-cl-range]")) {
      const k = el.getAttribute("data-cl-range");
      const v = Number(el.value);
      if (k === "budgetK") { lab.budgetK = v; el.nextElementSibling.textContent = `$${v}k`; }
      else { lab.custom[k] = v; el.nextElementSibling.textContent = `${v} °F`; }
      renderResults(); updateDigest(); syncHash();
    }
  });
  body.addEventListener("input", (e) => {
    const el = e.target;
    if (el.matches("[data-cl-range]")) {
      const k = el.getAttribute("data-cl-range");
      const v = Number(el.value);
      if (k === "budgetK") { lab.budgetK = v; el.nextElementSibling.textContent = `$${v}k`; }
      else { lab.custom[k] = v; el.nextElementSibling.textContent = `${v} °F`; }
      renderResults(); updateDigest(); syncHash();
    }
    if (el.matches("#clVerifyIn") && byId("clVerifyOut")) byId("clVerifyOut").textContent = "";
  });
  window.addEventListener("hashchange", () => {
    const restored = decodeHeatHash(location.hash);
    if (restored) { applyHash(restored); renderAll(); }
  });
}

function applyHash(s) {
  if (s.scenario) lab.scenario = s.scenario;
  for (const k of ["peakF", "dewF", "nightDropF"]) if (s[k] != null) lab.custom[k] = s[k];
  if (s.budgetK != null) lab.budgetK = s.budgetK;
  if (s.residents != null) lab.residents = s.residents;
  if (s.workload) lab.workload = s.workload;
  if (s.acclimatized !== undefined) lab.acclimatized = s.acclimatized;
  if (s.sel) lab.sel = s.sel;
  if (s.selected) lab.selected = new Set(s.selected);
}

function renderAll() {
  renderControls(); renderResults(); renderShare();
}

/** Render (or re-render) the whole lab for a language switch. */
export function renderCoolingLab(lang, { recompute = true } = {}) {
  language = lang === "es" ? "es" : "en";
  if (!byId("clBody")) return;
  renderAll();
}

/* ---------------------------- bootstrap ---------------------------- */

(function init() {
  const mount = byId("clBody");
  if (!mount) return;
  const restored = decodeHeatHash(location.hash);
  if (restored) applyHash(restored);
  bind();
  renderAll();
  window.__heatlab = {
    state: lab, compute, renderAll,
    encodeHash: () => encodeHeatHash(lab),
    runSelfTests,
  };
  // The charts are drawn in CSS pixels, so a width change (rotation, resizing the window)
  // needs a redraw to keep labels at 12 px and the plot area honest.
  let lastWidth = Math.round(byId("clTimeline").clientWidth);
  let timer = 0;
  window.addEventListener("resize", () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      const w = Math.round(byId("clTimeline").clientWidth);
      if (!w || Math.abs(w - lastWidth) < 8) return;
      lastWidth = w;
      drawTimeline();
      drawStrip();
    }, 150);
  }, { passive: true });
})();
