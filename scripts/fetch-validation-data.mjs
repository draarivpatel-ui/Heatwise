// Rebuilds the snapshot files the Validation section reads. Run from the repo root:
//   node scripts/fetch-validation-data.mjs             (all four files)
//   node scripts/fetch-validation-data.mjs forecast   (only the live forecast snapshot)
//   node scripts/fetch-validation-data.mjs archive     (only the July 2023 Sky Harbor archive)
//   node scripts/fetch-validation-data.mjs replay      (only the 1990 record-day replay)
// Node 18+ (global fetch). Sources:
//   - NWS forecast grids: https://api.weather.gov/points/{lat},{lon} -> forecastGridData (NDFD, Phoenix PSR office)
//   - Open-Meteo forecast: https://api.open-meteo.com/v1/forecast (what the app itself uses)
//   - Archived ASOS observations, Phoenix Sky Harbor (KPHX): Iowa Environmental Mesonet
//     https://mesonet.agron.iastate.edu/request/download.phtml
//   - Archived sunshine and pressure: Open-Meteo historical weather API (ERA5 reanalysis)
//     https://archive-api.open-meteo.com/v1/archive
import fs from "node:fs";
import { expandSeries, isValidC } from "../js/validation.js";

const UA = { "User-Agent": "HeatWise validation study (github.com/draarivpatel-ui/Heatwise)", Accept: "application/geo+json" };
const OUT = new URL("../data/validation/", import.meta.url);
fs.mkdirSync(OUT, { recursive: true });

// Eight Phoenix-area points spread across the NWS Phoenix (PSR) forecast area.
export const POINTS = [
  { id: "downtown", name: "Downtown Phoenix", lat: 33.4484, lon: -112.0740 },
  { id: "encanto", name: "Encanto Park", lat: 33.4786, lon: -112.1089 },
  { id: "papago", name: "Papago Park", lat: 33.4516, lon: -111.9470 },
  { id: "southmountain", name: "South Mountain Park", lat: 33.3653, lon: -112.0839 },
  { id: "skyharbor", name: "Phoenix Sky Harbor (KPHX)", lat: 33.4343, lon: -112.0116 },
  { id: "mesa", name: "Mesa", lat: 33.4152, lon: -111.8315 },
  { id: "scottsdale", name: "Scottsdale", lat: 33.4942, lon: -111.9026 },
  { id: "tempe", name: "Tempe", lat: 33.4255, lon: -111.9400 },
];

// Phoenix Sky Harbor International Airport (KPHX), per the IEM AZ_ASOS station metadata.
export const KPHX = { station: "PHX", name: "Phoenix Sky Harbor International Airport (KPHX)", lat: 33.4343, lon: -112.0116, tz: "America/Phoenix" };

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Both api.weather.gov and the IEM archive answer 429 under load and drop connections
// now and then; back off patiently instead of failing.
async function getJson(url, headers = {}, attempts = 6) {
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      const res = await fetch(url, { headers });
      if (res.ok) return res.json();
      if (attempt === attempts) throw new Error(`${res.status} ${url}`);
    } catch (e) {
      if (attempt === attempts) throw e;
    }
    await sleep(Math.min(60000, 4000 * attempt * attempt));
  }
}
async function getText(url, attempts = 6) {
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      const res = await fetch(url, { headers: UA });
      if (res.ok) return res.text();
      if (attempt === attempts) throw new Error(`${res.status} ${url}`);
    } catch (e) {
      if (attempt === attempts) throw e;
    }
    await sleep(Math.min(60000, 5000 * attempt * attempt));
  }
}

const r2 = (v) => (typeof v === "number" ? Math.round(v * 100) / 100 : v);
const fToC = (f) => ((f - 32) * 5) / 9;
const hourIso = (ms) => new Date(ms).toISOString().slice(0, 13) + ":00Z";
/** Round a report timestamp to the top of the hour it stands for (:00 keeps its hour, :51/:53 move to the next). */
const roundHour = (ms) => {
  const d = new Date(ms);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), d.getUTCHours() + (d.getUTCMinutes() >= 30 ? 1 : 0));
};

async function forecastSnapshot() {
  const nws = { source: "National Weather Service, api.weather.gov gridpoints (NDFD), Phoenix (PSR) office", fetchedAt: new Date().toISOString(), cols: ["t", "tC", "tdC", "rh", "hiC", "wbgtC", "windKmh"], points: [] };
  const om = { source: "Open-Meteo forecast API (same request as the app, plus past_days=1)", fetchedAt: nws.fetchedAt, cols: ["t", "tC", "rh", "radiation", "wind10", "pressure"], points: [] };
  for (const p of POINTS) {
    const meta = await getJson(`https://api.weather.gov/points/${p.lat},${p.lon}`, UA);
    const gridUrl = meta.properties.forecastGridData;
    const g = (await getJson(gridUrl, UA)).properties;
    const S = Object.fromEntries(["temperature", "dewpoint", "relativeHumidity", "heatIndex", "wetBulbGlobeTemperature", "windSpeed"].map((k) => [k, expandSeries(g[k]?.values)]));
    for (const k of ["temperature", "dewpoint", "heatIndex", "wetBulbGlobeTemperature"]) if (g[k] && g[k].uom !== "wmoUnit:degC") throw new Error(`${k} unit ${g[k].uom}`);
    if (g.windSpeed.uom !== "wmoUnit:km_h-1") throw new Error(`wind unit ${g.windSpeed.uom}`);
    // Keep hours with a valid temperature, humidity and wind (every comparison mode needs all three);
    // heat index and WBGT may be missing in a cool-season grid and stay null in the row.
    const times = [...S.temperature.keys()].filter((t) => {
      const tC = S.temperature.get(t);
      const rh = S.relativeHumidity.get(t);
      const w = S.windSpeed.get(t);
      return isValidC(tC) && typeof rh === "number" && rh >= 0 && rh <= 100 && typeof w === "number" && w >= 0;
    }).sort((a, b) => a - b);
    const rows = times.map((t) => [hourIso(t), r2(S.temperature.get(t)), r2(S.dewpoint.get(t) ?? null), S.relativeHumidity.get(t), r2(S.heatIndex.get(t) ?? null), r2(S.wetBulbGlobeTemperature.get(t) ?? null), r2(S.windSpeed.get(t))]);
    nws.points.push({ ...p, grid: `${g.gridId}/${g.gridX},${g.gridY}`, url: gridUrl, updateTime: g.updateTime, rows });

    const q = new URLSearchParams({ latitude: p.lat, longitude: p.lon, hourly: "temperature_2m,relative_humidity_2m,shortwave_radiation,wind_speed_10m,surface_pressure", wind_speed_unit: "ms", past_days: "1", forecast_days: "9", timezone: "GMT", timeformat: "unixtime" });
    const H = (await getJson(`https://api.open-meteo.com/v1/forecast?${q}`)).hourly;
    const want = new Set(rows.map((r) => r[0]));
    const orows = H.time.map((s, i) => [hourIso(s * 1000), H.temperature_2m[i], H.relative_humidity_2m[i], H.shortwave_radiation[i], H.wind_speed_10m[i], H.surface_pressure[i]]).filter((r) => want.has(r[0]) && r.every((v) => v !== null));
    om.points.push({ id: p.id, rows: orows });
    console.log(`${p.id}: ${rows.length} NWS hours (${rows[0][0]} .. ${rows.at(-1)[0]}), ${orows.length} Open-Meteo hours`);
    await sleep(1200); // be polite to api.weather.gov between points
  }
  fs.writeFileSync(new URL("nws-psr.json", OUT), JSON.stringify(nws));
  fs.writeFileSync(new URL("openmeteo.json", OUT), JSON.stringify(om));
}

// July 2023: Phoenix's hottest month on record, with a 31-day streak of 110 °F+ highs at Sky Harbor.
// Every routine hourly report of the month, with IEM's own heat index ("feel") as the reference column.
async function heatArchive() {
  const iem = `https://mesonet.agron.iastate.edu/cgi-bin/request/asos.py?station=${KPHX.station}&data=tmpf&data=dwpf&data=relh&data=sknt&data=feel&tz=Etc%2FUTC&format=onlycomma&latlon=no&elev=no&missing=M&trace=T&direct=no&report_type=3&year1=2023&month1=7&day1=1&hour1=0&minute1=0&year2=2023&month2=8&day2=1&hour2=0&minute2=0`;
  const csv = await getText(iem);
  const seen = new Set();
  const rows = [];
  for (const line of csv.trim().split("\n").slice(1)) {
    const c = line.split(",");
    if (c.length < 7 || c.slice(2, 7).includes("M")) continue;
    const t = roundHour(Date.parse(c[1].replace(" ", "T") + ":00Z"));
    if (seen.has(t)) continue;
    seen.add(t);
    rows.push([hourIso(t), r2(fToC(Number(c[2]))), r2(fToC(Number(c[3]))), Number(c[4]), r2(fToC(Number(c[6]))), null, r2(Number(c[5]) * 1.852)]);
  }
  rows.sort((a, b) => Date.parse(a[0]) - Date.parse(b[0]));
  if (rows.length < 600) throw new Error(`expected ~744 July hours, got ${rows.length}`);
  const day = {
    source: "Iowa Environmental Mesonet ASOS archive, Phoenix Sky Harbor (KPHX) routine hourly reports, July 2023; the hiC column is IEM's own heat index for the same report",
    fetchedAt: new Date().toISOString(),
    station: KPHX.station, name: KPHX.name, lat: KPHX.lat, lon: KPHX.lon, tz: KPHX.tz,
    cols: ["t", "tC", "tdC", "rh", "hiC", "wbgtC", "windKmh"],
    points: [{ id: "phx", name: KPHX.name, lat: KPHX.lat, lon: KPHX.lon, updateTime: null, rows }],
    sources: { observations: iem },
  };
  fs.writeFileSync(new URL("phx-heat-2023-07.json", OUT), JSON.stringify(day));
  const temps = rows.map((r) => r[1]);
  console.log(`archive: ${rows.length} hours, ${rows[0][0]} .. ${rows.at(-1)[0]}, max ${(Math.max(...temps) * 9) / 5 + 32} °F`);
}

// June 26, 1990: Phoenix Sky Harbor reached 122 °F, the all-time record high for Phoenix
// (NWS Phoenix record data; flights at Sky Harbor were grounded in the heat).
async function replay1990() {
  const day = { date: "1990-06-26", station: KPHX.station, name: KPHX.name, lat: KPHX.lat, lon: KPHX.lon, tz: KPHX.tz };
  // The local calendar day 1990-06-26 in America/Phoenix (UTC-7, no DST) is 07:00Z Jun 26 to 07:00Z Jun 27.
  // Fetch a buffer around it; 1990 routine reports sit at :00 and stand for their own hour.
  const iem = `https://mesonet.agron.iastate.edu/cgi-bin/request/asos.py?station=${KPHX.station}&data=tmpf&data=dwpf&data=relh&data=sknt&data=feel&tz=Etc%2FUTC&format=onlycomma&latlon=no&elev=no&missing=M&trace=T&direct=no&report_type=3&year1=1990&month1=6&day1=26&hour1=5&minute1=0&year2=1990&month2=6&day2=27&hour2=8&minute2=0`;
  const csv = await getText(iem);
  const from = Date.UTC(1990, 5, 26, 7), to = Date.UTC(1990, 5, 27, 7);
  const obs = csv.trim().split("\n").slice(1).map((l) => l.split(",")).filter((c) => c.length >= 7 && !c.slice(2, 7).includes("M"));
  const q = new URLSearchParams({ latitude: day.lat, longitude: day.lon, start_date: "1990-06-26", end_date: "1990-06-27", hourly: "shortwave_radiation,surface_pressure", timezone: "GMT", timeformat: "unixtime" });
  const archUrl = `https://archive-api.open-meteo.com/v1/archive?${q}`;
  const A = (await getJson(archUrl)).hourly;
  const arch = new Map(A.time.map((s, i) => [s * 1000, [A.shortwave_radiation[i], A.surface_pressure[i]]]));
  const rows = [], iemFeel = [];
  for (const c of obs) {
    const t = roundHour(Date.parse(c[1].replace(" ", "T") + ":00Z"));
    if (t < from || t >= to) continue;
    const a = arch.get(t);
    if (!a) continue;
    rows.push([t, Number(c[2]), Number(c[3]), Number(c[4]), Number(c[5]), a[0], a[1]]);
    iemFeel.push(Number(c[6]));
  }
  if (rows.length !== 24) throw new Error(`expected 24 hours, got ${rows.length}`);
  day.cols = ["t", "tempF", "dewF", "rh", "windKt", "radiation", "pressure"];
  day.rows = rows;
  day.iemHeatIndexF = iemFeel; // IEM's own heat index ("feel") for the same reports, an independent cross-check
  day.obsOffsetMin = 0; // 1990 reports sit at :00 and stand for their own hour
  day.sources = { observations: iem, sunshine: archUrl };
  fs.writeFileSync(new URL("replay-phx-1990-06-26.json", OUT), JSON.stringify(day));
  console.log(`replay: ${rows.length} hours, max ${Math.max(...rows.map((r) => r[1]))} °F`);
}

const what = process.argv[2];
if (!what || what === "forecast") await forecastSnapshot();
if (!what || what === "archive") { await sleep(3000); await heatArchive(); }
if (!what || what === "replay") { await sleep(3000); await replay1990(); }
