// Renders the "Validation" section: loads the archived snapshots in data/validation/, recomputes every
// number in the browser with the same code the planner uses (heat.js + validation.js), and draws the
// charts. Nothing here is hard-coded: if the data are refreshed, the text and charts follow.
import { compareHeatIndex, compareWbgt, byPoint, replayDay, forecastRows, errorStats, zoneCoverage, replaySensitivity } from "./validation.js";
import { cToF, AIA_EDGES, AIA_FLAGS } from "./heat.js";

const V = {
  en: {
    title: "Validation: does HeatWise agree with the reference sources?",
    intro: (w, h) => `HeatWise's numbers come from code, so we checked them against independent public sources for Phoenix, Arizona: (1) the National Weather Service (NWS) gridded forecast for ${w.points} Phoenix-area points, every forecast hour we could get, ${w.totalHours.toLocaleString("en-US")} point-hours (${w.fromLabel} to ${w.toLabel}, from the issue of ${w.issuedLabel}); (2) all ${h.hours.toLocaleString("en-US")} archived hourly reports of Phoenix Sky Harbor (KPHX) for July 2023, Phoenix's hottest month on record, with the heat index the Iowa Environmental Mesonet computes for the same reports; and (3) the archived reports of June 26, 1990, Phoenix's all-time record day. We call this <b>agreement</b>, not accuracy: the reference numbers are forecasts and archive calculations too, made with their own methods.`,
    tileHi: "Heat index vs archived Sky Harbor reports (July 2023)",
    tileHiSub: (s) => `Mean difference (bias) ${sg(s.bias)}°F · ${pc(s.within1)} of ${s.n} hours within 1°F · max difference ${s.maxAbs.toFixed(2)}°F · r = ${s.r.toFixed(3)}. The reference is the heat index the Iowa Environmental Mesonet computes independently for each archived report.`,
    tileWs: "WBGT vs NWS forecast, end to end (the app in the U.S.)",
    tileWsSub: (s, c, cov) => `Bias ${sg(s.bias)}°F (day ${sg(s.dayBias)}°F, night ${sg(s.nightBias)}°F), run through the app's real U.S. input path (NWS temperature, humidity and wind + Open-Meteo sunshine) · AIA zone matched in ${pc(s.flagAgree)} of ${s.n} hours. ${cov && cov.nonGreen === 0 ? `All ${cov.n.toLocaleString("en-US")} reference hours were green on both sides (max NWS ${cov.maxNws.toFixed(1)}°F, max HeatWise ${cov.maxHw.toFixed(1)}°F, both below the 82.0°F green edge), so hot-zone agreement is untested by this snapshot; an always-green rule would also match 100%.` : c.total === 0 ? "This cool-season issue stays below the green edge on both sides, so no zone disagreements occurred." : `When the zones differed, HeatWise showed the more cautious zone ${c.higher} of ${c.total} times.`}`,
    coverageLine: (cov) => `${cov.nonGreen} of ${cov.n.toLocaleString("en-US")} NWS hours above green`,
    coverageUntested: "Hot-zone agreement untested.",
    coverageBaseline: (cov) => `An always-green rule would match ${(cov.alwaysGreenAgree * 100).toFixed(1)}% here; the actual agreement is ${(cov.actualAgree * 100).toFixed(1)}%. Zero disagreements alone cannot establish hot-zone behavior.`,
    tileWa: "WBGT vs NWS, backup path (Open-Meteo only)",
    tileWaSub: (s, a, cov) => `Bias ${sg(s.bias)}°F · AIA zone matched in ${pc(s.flagAgree)} of hours. This is the app outside the U.S. or when the NWS does not answer (and the app's only path before the NWS input was added). The gap is the weather input: over these hours Open-Meteo's forecast was ${Math.abs(a.dT).toFixed(1)}°F ${a.dT < 0 ? "cooler" : "warmer"} and ${Math.abs(a.dRH).toFixed(1)} points ${a.dRH < 0 ? "drier" : "more humid"} than the NWS forecast on average.${cov && cov.nonGreen === 0 ? " All reference hours were green here too, so hot-zone agreement is untested on this path as well." : ""}`,
    sensitivityTitle: (n, total) => `Sensitivity check: missing sunshine data changes ${n} of ${total} replay flags`,
    withSunData: "With sunshine data (Liljegren)",
    withoutSunData: "Without sunshine data (BoM approximation)",
    sensitivityLimit: "Hypothetical sensitivity check: removing only the sunshine input isolates what that data source contributes. It does not simulate the Open-Meteo-only forecast or establish which estimate is correct. The primary replay statistics above are unchanged.",
    mae: "mean absolute difference",
    chartHi: "Heat index: HeatWise vs archived report (IEM), July 2023 (°F), one dot per hour",
    chartHiAria: (s) => `Scatter plot of ${s.n} hours. Dots sit on the diagonal line of perfect agreement; mean absolute difference ${s.mae.toFixed(2)}°F.`,
    chartWb: "WBGT: HeatWise (app, U.S. inputs) vs NWS WBGT (°F)",
    chartWbAria: (s) => `Scatter plot of ${s.n} hours. Daytime hours sit above the diagonal (HeatWise warmer in the sun, the cautious direction). Mean absolute difference ${s.mae.toFixed(2)}°F.`,
    xNws: "NWS forecast", xIem: "Archived report (IEM)", yHw: "HeatWise", hiDot: "Heat index hour", day: "WBGT, daytime (sun up)", night: "WBGT, night", oneToOne: "Perfect agreement", band: "±2°F",
    tablePts: "WBGT agreement at each Phoenix-area point",
    thPoint: "Point", thN: "Hours", thWbMae: "WBGT MAE (app, U.S. path)", thWbBias: "WBGT bias",
    replayTitle: "Replay: Phoenix's record heat, June 26, 1990",
    replayIntro: () => `On Tuesday, June 26, 1990, Phoenix Sky Harbor International Airport (KPHX) reached 122°F, the all-time record high for Phoenix, and flights at the airport were grounded in the heat. We fed the airport's archived hourly weather reports (with archived sunshine) through HeatWise to see what a coach would have seen that day.`,
    rPeakHi: "Peak heat index", rPeakW: "Peak WBGT in the sun", rBlack: "Hours at AIA black zone", rBest: "Safest 2-hour practice window (6 AM to 9 PM)",
    rBlackSub: (b, r) => `plus ${r} at red. Black = no outdoor workouts.`,
    rBestSub: (w, f) => `${f} zone, WBGT up to ${w}°F`,
    rAt: (t) => `at the ${t} report`,
    replayChart: "Jun 26, 1990 at KPHX: WBGT in the sun by AIA zone (bars) and heat index (line), °F",
    replayAria: (b, best) => `Bar chart of 24 hours. The AIA zone reaches black for ${b} hours in the afternoon; the safest window is ${best}.`,
    legWbgt: "WBGT bar, coloured by AIA zone", legHi: "Heat index", legBest: "Safest 2-hour window",
    replayCheck: (n, d) => `Cross-check: for all ${n} reports, HeatWise's heat index matched the heat index the Iowa Environmental Mesonet computes independently for the same reports to within ${d}°F.`,
    replayNote: "The temperature fell from 122°F at 4 PM to 101°F by midnight as the desert air cooled after sunset.",
    methodsTitle: "Methods and limits",
    methods: (m) => `<ol>
<li><b>Forecast snapshot.</b> For each of the ${m.points} Phoenix-area points we requested the NWS gridded forecast (api.weather.gov <code>/points</code> → <code>forecastGridData</code>, Phoenix (PSR) office, issued ${m.issued}) and expanded every value to hourly steps. We kept hours with a valid temperature, humidity and wind at or after the issue time and dropped missing values (the grid uses −120°F for “missing”).</li>
<li><b>Heat index, archived hours.</b> HeatWise's <code>heatIndexF()</code> (NWS Rothfusz regression with its adjustments) was run on the archived Sky Harbor temperature and relative humidity of every routine July 2023 report and compared with the heat index the Iowa Environmental Mesonet computes for the same report, for hours at or above 80°F, where the heat index is defined.</li>
<li><b>WBGT, end to end (U.S. path).</b> The archived NWS grid was rebuilt in the API's own format and fed through the same code the app runs for a U.S. place (<code>forecast.js</code>: <code>nwsHourly()</code> then <code>mergeInputs()</code>): NWS temperature, humidity and wind, with solar radiation and pressure from Open-Meteo for the same hour, because the NWS grid has no sunshine value. HeatWise's Liljegren WBGT on those inputs was compared with the NWS WBGT forecast (operational since 2022). It gives exactly the same numbers as running the NWS weather straight from the snapshot, so the app adds no error of its own.</li>
<li><b>WBGT, backup path.</b> Every input from Open-Meteo, as the app runs outside the U.S. or when the NWS request fails, compared with the same NWS WBGT.</li>
<li><b>Statistics.</b> Difference = HeatWise − reference. Bias = mean difference; MAE = mean absolute difference; r = Pearson correlation. Zones use the AIA Article 43 WBGT table (Arizona Region 3).</li>
<li><b>Replay.</b> Hourly routine reports (METARs, at :00 in 1990) from KPHX for June 26, 1990, from the Iowa Environmental Mesonet ASOS archive; each report stands for its own hour. Sunshine and pressure come from the Open-Meteo historical (ERA5) archive, because airports do not measure sunshine.</li>
</ol>
<p><b>Limits.</b> The forecast snapshot is one cool-season issue (late December), so it contains few hot hours and no zone disagreements; the July 2023 archive covers one station and one month; agreement with a forecast or an archive calculation is not the same as matching a WBGT meter on a field. The NWS WBGT uses its own method and inputs (such as sky cover instead of measured sunshine), so some daytime difference is expected. The backup path's gap shows that the weather forecast feeding HeatWise matters more than the formula, which is why U.S. plans now use the NWS grid. Places outside the U.S. still depend on Open-Meteo, and this study cannot say how far off it is there. Daytime WBGT on the U.S. path runs warmer than the NWS (the cautious direction).</p>`,
    sources: "Data and sources: ",
    loadErr: "Could not load the validation data.",
  },
  es: {
    title: "Validación: ¿coincide HeatWise con las fuentes de referencia?",
    intro: (w, h) => `Los números de HeatWise salen de código, así que los comparamos con fuentes públicas independientes para Phoenix, Arizona: (1) el pronóstico en cuadrícula del Servicio Meteorológico Nacional (NWS) para ${w.points} puntos del área de Phoenix, cada hora de pronóstico que pudimos obtener, ${w.totalHours.toLocaleString("es-US")} horas-punto (del ${w.fromLabel} al ${w.toLabel}, de la emisión del ${w.issuedLabel}); (2) los ${h.hours.toLocaleString("es-US")} reportes horarios archivados del aeropuerto Sky Harbor de Phoenix (KPHX) de julio de 2023, el mes más caluroso registrado en Phoenix, con el índice de calor que el Iowa Environmental Mesonet calcula para los mismos reportes; y (3) los reportes archivados del 26 de junio de 1990, el día récord histórico de Phoenix. Lo llamamos <b>coincidencia</b>, no exactitud: los números de referencia también son pronósticos y cálculos de archivo, hechos con sus propios métodos.`,
    tileHi: "Índice de calor vs reportes archivados de Sky Harbor (julio 2023)",
    tileHiSub: (s) => `Diferencia media (sesgo) ${sg(s.bias)}°F · ${pc(s.within1)} de ${s.n} horas a 1°F o menos · diferencia máxima ${s.maxAbs.toFixed(2)}°F · r = ${s.r.toFixed(3)}. La referencia es el índice de calor que el Iowa Environmental Mesonet calcula de forma independiente para cada reporte archivado.`,
    tileWs: "WBGT vs pronóstico del NWS, de principio a fin (la app en EE. UU.)",
    tileWsSub: (s, c, cov) => `Sesgo ${sg(s.bias)}°F (día ${sg(s.dayBias)}°F, noche ${sg(s.nightBias)}°F), calculado con el proceso real de la app en EE. UU. (temperatura, humedad y viento del NWS + sol de Open-Meteo) · la zona AIA coincidió en ${pc(s.flagAgree)} de ${s.n} horas. ${cov && cov.nonGreen === 0 ? `Las ${cov.n.toLocaleString("es-US")} horas de referencia fueron verdes en ambos lados (máx. NWS ${cov.maxNws.toFixed(1)}°F, máx. HeatWise ${cov.maxHw.toFixed(1)}°F, ambas bajo el límite verde de 82.0°F), así que la coincidencia en zonas calurosas no está probada por esta instantánea; una regla siempre-verde también coincidiría en 100%.` : c.total === 0 ? "Esta emisión de temporada fresca se mantiene por debajo del límite verde en ambos lados, así que no hubo desacuerdos de zona." : `Cuando las zonas no coincidieron, HeatWise mostró la zona más prudente ${c.higher} de ${c.total} veces.`}`,
    coverageLine: (cov) => `${cov.nonGreen} de ${cov.n.toLocaleString("es-US")} horas del NWS sobre verde`,
    coverageUntested: "Coincidencia en zonas calurosas sin probar.",
    coverageBaseline: (cov) => `Una regla siempre-verde coincidiría en ${(cov.alwaysGreenAgree * 100).toFixed(1)}% aquí; la coincidencia real es ${(cov.actualAgree * 100).toFixed(1)}%. Cero desacuerdos por sí solos no establecen el comportamiento en zonas calurosas.`,
    tileWa: "WBGT vs NWS, respaldo (solo Open-Meteo)",
    tileWaSub: (s, a, cov) => `Sesgo ${sg(s.bias)}°F · la zona AIA coincidió en ${pc(s.flagAgree)} de las horas. Así funciona la app fuera de EE. UU. o cuando el NWS no responde (y era su único proceso antes de usar el NWS). La diferencia viene del pronóstico de entrada: en estas horas el pronóstico de Open-Meteo fue en promedio ${Math.abs(a.dT).toFixed(1)}°F ${a.dT < 0 ? "más fresco" : "más cálido"} y ${Math.abs(a.dRH).toFixed(1)} puntos ${a.dRH < 0 ? "más seco" : "más húmedo"} que el del NWS.${cov && cov.nonGreen === 0 ? " Todas las horas de referencia fueron verdes aquí también, así que la coincidencia en zonas calurosas tampoco está probada en esta ruta." : ""}`,
    sensitivityTitle: (n, total) => `Verificación de sensibilidad: la falta de datos de sol cambia ${n} de ${total} banderas de la repetición`,
    withSunData: "Con datos de sol (Liljegren)",
    withoutSunData: "Sin datos de sol (aproximación BoM)",
    sensitivityLimit: "Verificación de sensibilidad hipotética: quitar solo la entrada de sol aísla lo que aporta esa fuente de datos. No simula el pronóstico solo de Open-Meteo ni establece qué estimación es correcta. Las estadísticas principales de la repetición de arriba no cambian.",
    mae: "diferencia absoluta media",
    chartHi: "Índice de calor: HeatWise vs reporte archivado (IEM), julio 2023 (°F), un punto por hora",
    chartHiAria: (s) => `Gráfica de dispersión de ${s.n} horas. Los puntos quedan sobre la diagonal de coincidencia perfecta; diferencia absoluta media ${s.mae.toFixed(2)}°F.`,
    chartWb: "WBGT: HeatWise (app, datos de EE. UU.) vs WBGT del NWS (°F)",
    chartWbAria: (s) => `Gráfica de dispersión de ${s.n} horas. Las horas de día quedan sobre la diagonal (HeatWise más cálido al sol, la dirección prudente). Diferencia absoluta media ${s.mae.toFixed(2)}°F.`,
    xNws: "Pronóstico NWS", xIem: "Reporte archivado (IEM)", yHw: "HeatWise", hiDot: "Hora de índice de calor", day: "WBGT, de día (con sol)", night: "WBGT, de noche", oneToOne: "Coincidencia perfecta", band: "±2°F",
    tablePts: "Coincidencia de WBGT en cada punto del área de Phoenix",
    thPoint: "Punto", thN: "Horas", thWbMae: "MAE WBGT (app, EE. UU.)", thWbBias: "Sesgo WBGT",
    replayTitle: "Repetición: el calor récord de Phoenix, 26 de junio de 1990",
    replayIntro: () => `El martes 26 de junio de 1990, el aeropuerto Internacional Sky Harbor de Phoenix (KPHX) llegó a 122°F, el récord histórico de Phoenix, y los vuelos en el aeropuerto quedaron en tierra por el calor. Pasamos los reportes horarios archivados del aeropuerto (con la radiación solar archivada) por HeatWise para ver lo que un entrenador habría visto ese día.`,
    rPeakHi: "Índice de calor máximo", rPeakW: "WBGT máximo al sol", rBlack: "Horas con zona negra AIA", rBest: "Horario más seguro de 2 horas (6 a. m. a 9 p. m.)",
    rBlackSub: (b, r) => `más ${r} con roja. Negra = no entrenar al aire libre.`,
    rBestSub: (w, f) => `zona ${f}, WBGT de hasta ${w}°F`,
    rAt: (t) => `en el reporte de las ${t}`,
    replayChart: "26 jun 1990 en KPHX: WBGT al sol por zona AIA (barras) e índice de calor (línea), °F",
    replayAria: (b, best) => `Gráfica de barras de 24 horas. La zona AIA llega a negra durante ${b} horas en la tarde; el horario más seguro es ${best}.`,
    legWbgt: "Barra de WBGT, con el color de la zona AIA", legHi: "Índice de calor", legBest: "Horario más seguro de 2 horas",
    replayCheck: (n, d) => `Verificación: en los ${n} reportes, el índice de calor de HeatWise coincidió con el que calcula de forma independiente el Iowa Environmental Mesonet para los mismos reportes, con una diferencia de ${d}°F o menos.`,
    replayNote: "La temperatura bajó de 122°F a las 4 p. m. a 101°F a la medianoche cuando el aire del desierto se enfrió después del atardecer.",
    methodsTitle: "Métodos y límites",
    methods: (m) => `<ol>
<li><b>Instantánea del pronóstico.</b> Para cada uno de los ${m.points} puntos del área de Phoenix pedimos el pronóstico en cuadrícula del NWS (api.weather.gov <code>/points</code> → <code>forecastGridData</code>, oficina de Phoenix (PSR), emitido el ${m.issued}) y pasamos cada valor a pasos de una hora. Solo usamos horas con temperatura, humedad y viento válidos desde la hora de emisión y quitamos valores faltantes (la cuadrícula usa −120°F para “faltante”).</li>
<li><b>Índice de calor, horas archivadas.</b> La función <code>heatIndexF()</code> de HeatWise (regresión de Rothfusz del NWS con sus ajustes) se aplicó a la temperatura y humedad relativa archivadas de Sky Harbor de cada reporte rutinario de julio de 2023 y se comparó con el índice de calor que el Iowa Environmental Mesonet calcula para el mismo reporte, en horas de 80°F o más, donde el índice está definido.</li>
<li><b>WBGT, de principio a fin (EE. UU.).</b> La cuadrícula archivada del NWS se reconstruyó en el formato de la propia API y pasó por el mismo código que usa la app para un lugar de EE. UU. (<code>forecast.js</code>: <code>nwsHourly()</code> y luego <code>mergeInputs()</code>): temperatura, humedad y viento del NWS, con radiación solar y presión de Open-Meteo para la misma hora, porque la cuadrícula del NWS no trae radiación. El WBGT de Liljegren de HeatWise con esos datos se comparó con el pronóstico de WBGT del NWS (operativo desde 2022). Da exactamente los mismos números que usar el clima del NWS directo del archivo, así que la app no agrega error propio.</li>
<li><b>WBGT, respaldo.</b> Todos los datos de Open-Meteo, como funciona la app fuera de EE. UU. o cuando falla el NWS, comparado con el mismo WBGT del NWS.</li>
<li><b>Estadística.</b> Diferencia = HeatWise − referencia. Sesgo = diferencia media; MAE = diferencia absoluta media; r = correlación de Pearson. Las zonas usan la tabla WBGT del Artículo 43 de la AIA (Región 3 de Arizona).</li>
<li><b>Repetición.</b> Reportes horarios de rutina (METAR, a las :00 en 1990) de KPHX del 26 de junio de 1990, del archivo ASOS del Iowa Environmental Mesonet; cada reporte representa su propia hora. La radiación solar y la presión vienen del archivo histórico de Open-Meteo (ERA5), porque los aeropuertos no miden la radiación.</li>
</ol>
<p><b>Límites.</b> La instantánea del pronóstico es una sola emisión de temporada fresca (fines de diciembre), así que contiene pocas horas calurosas y ningún desacuerdo de zona; el archivo de julio de 2023 cubre una estación y un mes; coincidir con un pronóstico o un cálculo de archivo no es lo mismo que coincidir con un medidor de WBGT en la cancha. El WBGT del NWS usa su propio método y datos (por ejemplo, nubosidad en vez de radiación medida), así que se espera algo de diferencia de día. La diferencia del respaldo muestra que el pronóstico que alimenta a HeatWise importa más que la fórmula; por eso los planes en EE. UU. ahora usan la cuadrícula del NWS. Fuera de EE. UU. la app sigue dependiendo de Open-Meteo, y este estudio no puede decir cuánto se desvía allí. De día, el WBGT del proceso de EE. UU. sale más alto que el del NWS (la dirección prudente).</p>`,
    sources: "Datos y fuentes: ",
    loadErr: "No se pudieron cargar los datos de validación.",
  },
};

const sg = (v) => (v >= 0 ? "+" : "−") + Math.abs(v).toFixed(2);
const pc = (v) => `${(v * 100).toFixed(1)}%`;
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const FLAG_FILL = { green: "#dcfce7", yellow: "#fef9c3", orange: "#ffedd5", red: "#fee2e2", black: "#374151" };
const FLAG_STROKE = { green: "#15803d", yellow: "#a16207", orange: "#c2410c", red: "#b91c1c", black: "#111827" };
const FLAG_NAME = { en: { green: "Green", yellow: "Yellow", orange: "Orange", red: "Red", black: "Black" }, es: { green: "verde", yellow: "amarilla", orange: "naranja", red: "roja", black: "negra" } };

let cache = null;   // { nws, om, heat, day, results }
let lang = "en";

async function load() {
  if (cache) return cache;
  const get = (f) => fetch(new URL(`../data/validation/${f}`, import.meta.url)).then((r) => { if (!r.ok) throw new Error(f + " " + r.status); return r.json(); });
  const [nws, om, heat, day] = await Promise.all([get("nws-psr.json"), get("openmeteo.json"), get("phx-heat-2023-07.json"), get("replay-phx-1990-06-26.json")]);
  cache = { nws, om, heat, day, results: computeAll(nws, om, heat, day) };
  return cache;
}

/** Every number shown in the section (exported for the tests). */
export function computeAll(nws, om, heat, day) {
  const hi = compareHeatIndex(heat);                                     // archived July 2023 Sky Harbor hours vs IEM's heat index
  const same = compareWbgt(nws, om, { mode: "same" });       // NWS weather straight from the snapshot
  const app = compareWbgt(nws, om, { mode: "app" });         // the app's U.S. path (forecast.js)
  const fallback = compareWbgt(nws, om, { mode: "fallback" }); // Open-Meteo only
  const rank = (f) => AIA_FLAGS.indexOf(f);
  const dis = app.pairs.filter((p) => p.fHw !== p.fNws);
  const cautious = { higher: dis.filter((p) => rank(p.fHw) > rank(p.fNws)).length, total: dis.length };
  const coverageApp = zoneCoverage(app.pairs);
  const coverageFallback = zoneCoverage(fallback.pairs);
  const sensitivity = replaySensitivity(day);
  // Average input difference (Open-Meteo minus NWS) over the compared hours.
  let dT = 0, dRH = 0, n = 0;
  for (const p of nws.points) {
    const o = new Map((om.points.find((q) => q.id === p.id)?.rows || []).map((r) => [r[0], r]));
    for (const r of forecastRows(p)) { const q = o.get(r[0]); if (!q) continue; dT += cToF(q[1]) - cToF(r[1]); dRH += q[2] - r[3]; n++; }
  }
  const replay = replayDay(day);
  const iemDiff = day.iemHeatIndexF ? Math.max(...replay.rows.map((r, i) => Math.abs(r.hiF - day.iemHeatIndexF[i]))) : NaN;
  const rows = forecastRows(nws.points[0]);
  const totalHours = nws.points.reduce((a, p) => a + forecastRows(p).length, 0);
  const heatRows = heat.points[0].rows;
  return {
    hi, same, app, fallback, cautious, coverageApp, coverageFallback, sensitivity, inputs: { dT: dT / n, dRH: dRH / n, n }, replay, iemDiff,
    obsOffsetMin: typeof day.obsOffsetMin === "number" ? day.obsOffsetMin : -7,
    window: { from: Date.parse(rows[0][0]), to: Date.parse(rows.at(-1)[0]), issued: Date.parse(nws.points[0].updateTime), totalHours, points: nws.points.length },
    heatWindow: { from: Date.parse(heatRows[0][0]), to: Date.parse(heatRows.at(-1)[0]), hours: heat.points.reduce((a, p) => a + p.rows.length, 0) },
    perPoint: byPoint(app.pairs).map((h) => ({ ...h, name: nws.points.find((p) => p.id === h.point).name })),
  };
}

const dtf = (opts) => new Intl.DateTimeFormat(lang === "es" ? "es-US" : "en-US", { timeZone: "America/Phoenix", ...opts });
const fmtDay = (ms) => dtf({ month: "short", day: "numeric", hour: "numeric" }).format(new Date(ms));
const fmtHour = (ms) => dtf({ hour: "numeric" }).format(new Date(ms));
const fmtHM = (ms) => dtf({ hour: "numeric", minute: "2-digit" }).format(new Date(ms));

// The study recomputes ~1,400 hours of WBGT (well under a second of main-thread work on a
// throttled phone), so it waits until the section is near the screen (or the page
// is printed) instead of blocking first load. Language switches still update it.
let visible = typeof IntersectionObserver === "undefined";
let watching = false;
function whenVisible(root) {
  if (visible || watching) return visible;
  watching = true;
  const go = () => { if (visible) return; visible = true; io.disconnect(); renderValidation(lang); };
  const io = new IntersectionObserver((es) => { if (es.some((e) => e.isIntersecting)) go(); }, { rootMargin: "800px 0px" });
  io.observe(root.closest("section") || root);
  addEventListener("beforeprint", go, { once: true });
  return false;
}

export async function renderValidation(newLang = lang) {
  lang = newLang;
  const root = document.getElementById("validationBody");
  if (!root) return;
  const S = V[lang] || V.en;
  document.getElementById("validationTitle").textContent = S.title;
  if (!whenVisible(root)) return;
  let c;
  try { c = await load(); }
  catch (e) { console.warn(e); root.innerHTML = `<p class="status error">${esc(S.loadErr)}</p>`; return; }
  const R = c.results, w = R.window, hw = R.heatWindow, rp = R.replay;
  const bestTxt = rp.best ? `${fmtHour(rp.rows[rp.best.start].t)}-${fmtHour(rp.rows[rp.best.end].t + 3600e3)}` : "-";
  const bestMax = rp.bestRows.length ? Math.max(...rp.bestRows.map((r) => r.wbgtF)) : NaN;
  const obsT = (t) => fmtHM(t + R.obsOffsetMin * 60e3); // each row stands for the report at this offset
  const fnwsLink = (p) => `<a href="${esc(p.url)}" target="_blank" rel="noopener">${esc(p.name)}</a>`;
  const appStats = { ...R.app.stats, dayBias: R.app.day.bias, nightBias: R.app.night.bias };
  const cov = R.coverageApp;
  const sens = R.sensitivity;
  const sensWindowTxt = (side) => {
    if (!side || !side.window) return "-";
    const w = side.worst;
    return `${fmtHour(side.window.startT)}-${fmtHour(side.window.endT)} · ${w ? FLAG_NAME[lang][w.level] : ""} ${w ? w.wbgtF.toFixed(1) : ""}°F`;
  };
  root.innerHTML = `
    <p>${S.intro({ points: w.points, totalHours: w.totalHours, fromLabel: fmtDay(w.from), toLabel: fmtDay(w.to), issuedLabel: fmtDay(w.issued) + " MST" }, { hours: hw.hours })}</p>
    <div class="vtiles">
      <div class="vtile"><h3>${esc(S.tileHi)}</h3><p class="vbig">${R.hi.stats.mae.toFixed(2)}°F</p><p class="vlabel">${esc(S.mae)}</p><p class="small">${esc(S.tileHiSub(R.hi.stats))}</p></div>
      <div class="vtile"><h3>${esc(S.tileWs)}</h3><p class="vbig">${R.app.stats.mae.toFixed(2)}°F</p><p class="vlabel">${esc(S.mae)}</p><p class="small">${esc(S.tileWsSub(appStats, R.cautious, R.coverageApp))}</p></div>
      <div class="vtile"><h3>${esc(S.tileWa)}</h3><p class="vbig">${R.fallback.stats.mae.toFixed(2)}°F</p><p class="vlabel">${esc(S.mae)}</p><p class="small">${esc(S.tileWaSub(R.fallback.stats, R.inputs, R.coverageFallback))}</p></div>
    </div>
    ${cov && cov.nonGreen === 0 ? `<p class="small vcoverage"><strong>${esc(S.coverageLine(cov))}.</strong> ${esc(S.coverageUntested)} ${esc(S.coverageBaseline(cov))}</p>` : ""}
    <div class="grid2 vcharts">
      <figure><figcaption>${esc(S.chartHi)}</figcaption><div class="chart" id="vChartHi" role="img" aria-label="${esc(S.chartHiAria(R.hi.stats))}"></div></figure>
      <figure><figcaption>${esc(S.chartWb)}</figcaption><div class="chart" id="vChartWb" role="img" aria-label="${esc(S.chartWbAria(R.app.stats))}"></div></figure>
    </div>
    <ul class="legend small">
      <li><span class="sw dot sw-hidot"></span>${esc(S.hiDot)}</li>
      <li><span class="sw dot sw-daydot"></span>${esc(S.day)}</li>
      <li><span class="sw dot sw-nightdot"></span>${esc(S.night)}</li>
      <li><span class="sw diag"></span>${esc(S.oneToOne)}</li>
      <li><span class="sw bandk"></span>${esc(S.band)}</li>
    </ul>
    <details><summary>${esc(S.tablePts)}</summary>
      <div class="table-wrap" tabindex="0" role="region" aria-label="${esc(S.tablePts)}"><table>
        <thead><tr><th scope="col">${esc(S.thPoint)}</th><th scope="col">${esc(S.thN)}</th><th scope="col">${esc(S.thWbMae)}</th><th scope="col">${esc(S.thWbBias)}</th></tr></thead>
        <tbody>${R.perPoint.map((p) => `<tr><th scope="row">${esc(p.name)}</th><td>${p.n}</td><td>${p.mae.toFixed(2)}°F</td><td>${sg(p.bias)}°F</td></tr>`).join("")}</tbody>
      </table></div>
    </details>

    <h3 class="vh">${esc(S.replayTitle)}</h3>
    <p>${esc(S.replayIntro())}</p>
    <dl class="vfacts">
      <div><dt>${esc(S.rPeakHi)}</dt><dd>${rp.peakHi.hiF.toFixed(0)}°F</dd><dd class="small muted">${esc(S.rAt(obsT(rp.peakHi.t)))} (${rp.peakHi.tempF}°F, ${Math.round(rp.peakHi.rh)}% RH)</dd></div>
      <div><dt>${esc(S.rPeakW)}</dt><dd>${rp.peakWbgt.wbgtF.toFixed(1)}°F</dd><dd class="small muted">${esc(S.rAt(obsT(rp.peakWbgt.t)))}</dd></div>
      <div><dt>${esc(S.rBlack)}</dt><dd>${rp.flagHours.black}</dd><dd class="small muted">${esc(S.rBlackSub(rp.flagHours.black, rp.flagHours.red))}</dd></div>
      <div><dt>${esc(S.rBest)}</dt><dd>${esc(bestTxt)}</dd><dd class="small muted">${esc(S.rBestSub(bestMax.toFixed(1), FLAG_NAME[lang][rp.bestRows[0]?.flag] || ""))}</dd></div>
    </dl>
    <figure><figcaption>${esc(S.replayChart)}</figcaption><div class="chart" id="vChartReplay" role="img" aria-label="${esc(S.replayAria(rp.flagHours.black, bestTxt))}"></div></figure>
    <ul class="legend small">
      ${AIA_FLAGS.map((f) => `<li><span class="sw sw-flag-${f}"></span>${esc(FLAG_NAME[lang][f])}</li>`).join("")}
      <li><span class="sw line"></span>${esc(S.legHi)}</li><li><span class="sw boxk"></span>${esc(S.legBest)}</li>
    </ul>
    <details class="vsensitivity"><summary>${esc(S.sensitivityTitle(sens.changedFlags, sens.totalHours))}</summary>
      <div class="table-wrap" tabindex="0" role="region" aria-label="${esc(S.sensitivityTitle(sens.changedFlags, sens.totalHours))}"><table>
        <thead><tr><th scope="col"></th><th scope="col">${esc(S.rBest)}</th></tr></thead>
        <tbody>
          <tr><th scope="row">${esc(S.withSunData)}</th><td>${esc(sensWindowTxt(sens.withSun))}</td></tr>
          <tr><th scope="row">${esc(S.withoutSunData)}</th><td>${esc(sensWindowTxt(sens.withoutSun))}</td></tr>
        </tbody>
      </table></div>
      <p class="small muted">${esc(S.sensitivityLimit)}</p>
    </details>
    <p class="small">${esc(S.replayCheck(rp.rows.length, R.iemDiff.toFixed(2)))} ${esc(S.replayNote)}</p>

    <details class="vmethods"><summary>${esc(S.methodsTitle)}</summary>${S.methods({ points: w.points, issued: esc(fmtDay(w.issued) + " MST") })}</details>
    <p class="small"><span>${esc(S.sources)}</span>
      NWS gridpoint forecasts (${c.nws.points.map(fnwsLink).join(", ")}) ·
      <a href="https://www.weather.gov/documentation/services-web-api" target="_blank" rel="noopener">NWS API documentation</a> ·
      <a href="https://www.wpc.ncep.noaa.gov/html/heatindex_equation.shtml" target="_blank" rel="noopener">NWS heat index equation</a> ·
      <a href="https://open-meteo.com/en/docs" target="_blank" rel="noopener">Open-Meteo forecast API</a> ·
      <a href="https://open-meteo.com/en/docs/historical-weather-api" target="_blank" rel="noopener">Open-Meteo historical (ERA5) API</a> ·
      <a href="${esc(c.day.sources.observations)}" target="_blank" rel="noopener">KPHX hourly reports, Iowa Environmental Mesonet</a> ·
      <a href="https://www.weather.gov/psr/phoenixrecorddata" target="_blank" rel="noopener">NWS Phoenix record data (122°F, Jun 26 1990)</a> ·
      <a href="https://www.weather.gov/psr/ExtremeTemps" target="_blank" rel="noopener">NWS Phoenix extreme temperatures</a> ·
      <a href="https://aiaonline.org/files/18079/article-43-sports-medicine.pdf" target="_blank" rel="noopener">AIA Article 43 Sports Medicine (WBGT table)</a> ·
      <a href="https://github.com/draarivpatel-ui/Heatwise/tree/main/data/validation" target="_blank" rel="noopener">archived data and script</a></p>`;
  drawAll();
}

function drawAll() {
  if (!cache) return;
  const R = cache.results;
  scatter(document.getElementById("vChartHi"), R.hi.pairs, () => "#57534e", 2, V[lang]?.xIem || V.en.xIem);
  scatter(document.getElementById("vChartWb"), R.app.pairs, (p) => (p.day ? "#7c2d12" : "#2563eb"), 2, V[lang]?.xNws || V.en.xNws);
  replayChart(document.getElementById("vChartReplay"), R.replay);
}

function scatter(box, pairs, color, band, xLabel) {
  if (!box) return;
  const S = V[lang] || V.en;
  const W = Math.max(280, Math.min(520, Math.round(box.clientWidth || 480)));
  const H = Math.round(W * 0.8), L = 42, Rm = 10, T = 10, B = 40;
  const vals = pairs.flatMap((p) => [p.nws, p.hw]);
  const lo = Math.floor(Math.min(...vals) / 5) * 5, hi = Math.ceil(Math.max(...vals) / 5) * 5;
  const x = (v) => L + ((v - lo) * (W - L - Rm)) / (hi - lo);
  const y = (v) => T + ((hi - v) * (H - T - B)) / (hi - lo);
  let s = `<svg viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" xmlns="http://www.w3.org/2000/svg" font-size="12" font-family="system-ui, sans-serif" aria-hidden="true" focusable="false">`;
  const step = hi - lo > 30 ? 10 : 5;
  for (let v = lo; v <= hi; v += step) {
    s += `<line x1="${L}" x2="${W - Rm}" y1="${y(v).toFixed(1)}" y2="${y(v).toFixed(1)}" stroke="#000" stroke-opacity="0.07"/><line y1="${T}" y2="${H - B}" x1="${x(v).toFixed(1)}" x2="${x(v).toFixed(1)}" stroke="#000" stroke-opacity="0.07"/>`;
    s += `<text x="${L - 6}" y="${(y(v) + 4).toFixed(1)}" text-anchor="end" fill="#57534e">${v}°</text><text x="${x(v).toFixed(1)}" y="${H - B + 16}" text-anchor="middle" fill="#57534e">${v}°</text>`;
  }
  s += `<polygon points="${x(lo)},${y(lo + band)} ${x(hi - band)},${y(hi)} ${x(hi)},${y(hi)} ${x(hi)},${y(hi - band)} ${x(lo + band)},${y(lo)} ${x(lo)},${y(lo)}" fill="#a8a29e" fill-opacity="0.18"/>`;
  s += `<line x1="${x(lo)}" y1="${y(lo)}" x2="${x(hi)}" y2="${y(hi)}" stroke="#1c1917" stroke-width="1.4" stroke-dasharray="5 4"/>`;
  for (const p of pairs) s += `<circle cx="${x(p.nws).toFixed(1)}" cy="${y(p.hw).toFixed(1)}" r="2.3" fill="${color(p)}" fill-opacity="0.4"/>`;
  s += `<text x="${(L + W - Rm) / 2}" y="${H - 6}" text-anchor="middle" fill="#1c1917" font-weight="600">${esc(xLabel)} (°F)</text>`;
  s += `<text transform="translate(12 ${(T + H - B) / 2}) rotate(-90)" text-anchor="middle" fill="#1c1917" font-weight="600">${esc(S.yHw)} (°F)</text>`;
  box.innerHTML = s + "</svg>";
}

function replayChart(box, rp) {
  if (!box) return;
  const W = Math.max(300, Math.min(1000, Math.round(box.clientWidth || 960)));
  const H = W < 520 ? 250 : 300, L = 40, Rm = 10, T = 12, B = 34;
  const n = rp.rows.length;
  const lo = Math.floor(Math.min(...rp.rows.map((r) => r.wbgtF)) / 5) * 5 - 5, hi = Math.ceil(Math.max(...rp.rows.map((r) => r.hiF)) / 5) * 5 + 2;
  const x = (i) => L + (i * (W - L - Rm)) / n, bw = (W - L - Rm) / n;
  const y = (v) => T + ((hi - v) * (H - T - B)) / (hi - lo);
  let s = `<svg viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" xmlns="http://www.w3.org/2000/svg" font-size="12" font-family="system-ui, sans-serif" aria-hidden="true" focusable="false">`;
  for (let v = lo; v <= hi; v += 10) s += `<line x1="${L}" x2="${W - Rm}" y1="${y(v).toFixed(1)}" y2="${y(v).toFixed(1)}" stroke="#000" stroke-opacity="0.07"/><text x="${L - 6}" y="${(y(v) + 4).toFixed(1)}" text-anchor="end" fill="#57534e">${v}°</text>`;
  rp.rows.forEach((r, i) => {
    s += `<rect x="${(x(i) + 1).toFixed(1)}" y="${y(r.wbgtF).toFixed(1)}" width="${(bw - 2).toFixed(1)}" height="${(y(lo) - y(r.wbgtF)).toFixed(1)}" fill="${FLAG_FILL[r.flag]}" stroke="${FLAG_STROKE[r.flag]}" stroke-width="1.2"/>`;
  });
  AIA_EDGES.forEach((f, k) => { s += `<line x1="${L}" x2="${W - Rm}" y1="${y(f)}" y2="${y(f)}" stroke="${FLAG_STROKE[AIA_FLAGS[k + 1]]}" stroke-width="1" stroke-dasharray="4 4" stroke-opacity="0.8"/>`; });
  if (rp.best) s += `<rect x="${x(rp.best.start).toFixed(1)}" y="${T}" width="${(bw * (rp.best.end - rp.best.start + 1)).toFixed(1)}" height="${H - T - B}" fill="none" stroke="#15803d" stroke-width="3" rx="4"/>`;
  s += `<polyline points="${rp.rows.map((r, i) => `${(x(i) + bw / 2).toFixed(1)},${y(r.hiF).toFixed(1)}`).join(" ")}" fill="none" stroke="#431407" stroke-width="2.5" stroke-linejoin="round"/>`;
  const every = W < 520 ? 6 : 3, offset = W < 520 ? 3 : 0;  // narrow: 3 AM, 9 AM, 3 PM, 9 PM
  rp.rows.forEach((r, i) => {
    if ((i - offset) % every) return;
    const cx = x(i) + bw / 2;
    s += `<line x1="${cx.toFixed(1)}" x2="${cx.toFixed(1)}" y1="${H - B}" y2="${H - B + 4}" stroke="#78716c"/>`;
    s += `<text x="${cx.toFixed(1)}" y="${H - B + 17}" text-anchor="${i === 0 ? "start" : "middle"}" fill="#57534e">${esc(fmtHour(r.t))}</text>`;
  });
  box.innerHTML = s + "</svg>";
}

let rt = 0;
if (typeof window !== "undefined") window.addEventListener("resize", () => { clearTimeout(rt); rt = setTimeout(drawAll, 150); });
