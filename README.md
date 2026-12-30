# HeatWise

**Live:** https://aariv.xyz/Heatwise/ · **Record-day replay:** https://aariv.xyz/Heatwise/?replay=phx1990 · **Demo day (synthetic, labelled):** https://aariv.xyz/Heatwise/?sample=1

HeatWise is a free web app that helps coaches, band directors, athletes, and outdoor workers plan around the heat, hour by hour.

![HeatWise heat plan for Phoenix's record day (Jun 26, 1990, historical replay): hottest hour 4 PM at the black zone, WBGT 93.9 °F in the sun; safest window 6 AM to 8 AM, green](docs/hero.png)

*The finished plan from the one-click [record-day replay](https://aariv.xyz/Heatwise/?replay=phx1990) (a historical replay, not a forecast). Real screenshot of the app at 1280 px, regenerated from the current app with isolated headless Chromium.*

## Features

HeatWise turns a free weather forecast into a personal heat-safety plan for student athletes, marching-band members, coaches, and outdoor workers. You tell it *where*, *what you're doing*, and *for how long*; it tells you:

- **This hour:** your heat level right now, either as an **AIA (Arizona Interscholastic Association) WBGT zone** (athletics and marching band) or against the **OSHA/NIOSH heat-stress limit** for *your* workload, acclimatization, and clothing
- **Safest window:** the best time in the next 48 hours to schedule your session (within the hours you allow), with a warning if even that window hits a flag that caps practice length
- **Hour-by-hour chart and table** of estimated WBGT in the sun vs. the flag lines or your limit, plus the familiar NWS heat index
- **Water plan** from NIOSH hydration guidance (plus the AIA's monitoring rules in athletics mode)
- **Acclimatization planner** (NIOSH day-by-day build-up for people new to the heat)
- **Warning signs and first aid** from OSHA and the NWS, in **English and Spanish**
- **Shareable link and printable plan**, so a coach can send the whole team the same plan
- **Works with no signal** after one online visit: a small service worker (`sw.js`, cache `hw-27`) keeps the app's own files, and the last forecast for each place (saved in the browser, up to 3 hours old, always labelled with its age) still shows at a field or job site with no connection
- **One-page coach plan** for any day in the plan: the safest practice window, an hour-by-hour flag strip, the rules for each flag that day, water, a before-practice checklist, and first aid. Print it (or save as PDF) in **English, Spanish, or both** (one page per language), or share it as plain text for a team chat
- **Interactive water and rest-break timeline:** a tappable hour-by-hour strip shows when water breaks and rest breaks are needed under the current AIA zone or OSHA/NIOSH limit. Tap or focus any hour to see the exact rule (for example, orange zone: at least 4 minutes of rest every 15 minutes).
- **Parent quick view:** a one-tap simplified view for parents and guardians shows a large GO / CAUTION / NO-GO banner, the safest practice window in plain language, and three clear action items, with no technical detail.
- **CSV data export:** download the full 48-hour table (local time, air temperature, relative humidity, heat index, WBGT, risk level) as a formula-injection-safe CSV for spreadsheet analysis by coaches and athletic directors.
- **One-click replay of Phoenix's record day** ("Replay Phoenix's record day (Jun 26, 1990)" at the top of the page): runs the archived Sky Harbor (KPHX) weather from the day Phoenix hit 122 °F, its all-time record, through the normal plan view, clearly labelled as a historical replay, so judges and coaches can see what HeatWise does on a dangerous day even when today's forecast is mild
- **Urban cooling lab:** pick a brutal summer day (dry heatwave, humid monsoon surge, or a hot night, or set your own peak/dew point) and compare five cooling interventions, cool roofs, tree canopy, misting shelters, cooling centers, and a bundled package, against the same hour-by-hour physics. The lab reports the peak heat-index and WBGT drop in °F and °C, Danger-band and risk hours avoided, work minutes restored under ACGIH screening, cooling-access lift, and Danger hours avoided per `$100k`, with a budget-capped recommendation. A heat-action brief with a pure-JS SHA-256 integrity digest (JSON, CSV, Markdown, replay-verified in the page; a checksum, not a signature), a `#heat=` share bookmark, and 21 live self-tests are built in. Everything runs offline; unit rates are disclosed planning-model numbers, not measured city telemetry.

Originally built for **EurekaDev 2026** (earlier version), Coding Track, Problem in the Community.

## Judge it in 60 seconds

1. Open **https://aariv.xyz/Heatwise/?replay=phx1990**: Phoenix's record day (Jun 26, 1990, 122 °F at Sky Harbor) runs through the normal plan view, labelled HISTORICAL REPLAY. For football it picks 6 to 8 AM (green) as the safest window, while 10 AM to 6 PM runs red, black, or orange (black from noon through 4 PM).
2. Type your own town in **Where** (any U.S. place uses the National Weather Service grid). Switch **EN / ES** at the top; everything, including the Evaluation drawer and printed coach sheet, changes language.
3. Run the tests (Node 18+, no install):
   ```bash
   npm test                        # full Node suite, zero failures: 473 tests total = 88 (heat) + 4 (docs) + 381 (node:test: physics, lab, integrity-brief, DOM, self-tests, planner, validation, breaks/CSV/parent-view)
   npm run eval:check              # benchmark thresholds, five live probes and three documented study limits
   ```
   Optional browser checks (rate limits, offline, print) are listed under **Tests** below; GitHub Actions runs them on every push.

---

## Why I built this

In the Phoenix metro, football and marching band practices happen in brutal heat, and outdoor workers don't get to pick their hours.

- U.S. heat-related deaths rose from 1,069 in 1999 to **2,325 in 2023**, the highest in the 25-year study period ([Howard et al., *JAMA*, 2024](https://jamanetwork.com/journals/jama/fullarticle/2822854)).
- Maricopa County recorded **645 heat-associated deaths in 2023**, the most since its heat surveillance program began ([Maricopa County Department of Public Health, Heat Surveillance](https://www.maricopa.gov/1858/Heat-Surveillance)).
- OSHA notes outdoor workers have died of heat stroke on days when the maximum heat index was **only 86°F**, and that the weather-app heat index can underestimate real risk because it ignores workload, sun, and wind ([OSHA](https://www.osha.gov/heat-exposure/hazards)).

Most weather apps answer "how hot is it?" HeatWise answers the question a coach or worker actually has: **"Is it safe for *us* to do *this*, and if not, when?"**

## How it works

1. **Forecast:** for **U.S. places**, hourly temperature, humidity, and 10 m wind come from the **National Weather Service gridded forecast** ([api.weather.gov](https://www.weather.gov/documentation/services-web-api) `/points` to `forecastGridData`, the same NDFD grid behind the NWS heat index and WBGT forecasts). Solar radiation and surface pressure come from [Open-Meteo](https://open-meteo.com/), because the NWS grid has no sunshine value. **Outside the U.S., or if the NWS request fails or times out**, every input comes from Open-Meteo. Both are free with no API key. The plan says which source it used (and links to the NWS forecast for that spot); when it had to fall back inside the U.S., it says so and warns that the backup read WBGT low in testing. See [`js/forecast.js`](js/forecast.js).
2. **WBGT in the sun** (wet-bulb globe temperature, the index OSHA, NIOSH, the military, and the AIA use) is estimated with the **Liljegren et al. (2008)** physics model: it solves the heat balance of a black globe and a wet wick using the sun's angle (NOAA solar-position equations), sunshine, wind (scaled from 10 m to 2 m), humidity, and temperature, then `WBGT = 0.7·Tnwb + 0.2·Tg + 0.1·Ta`. The JavaScript port is tested against the open-source reference implementation (pywbgt) to within 0.05 °C. If sun or wind data are missing it falls back to the Australian Bureau of Meteorology approximation `WBGT ≈ 0.567·T + 0.393·e + 3.94` and marks hours where that estimate likely reads high.
3. **AIA mode** (athletics and marching band): WBGT is compared with the Arizona Interscholastic Association's Article 43 sports-medicine WBGT zones (green below 82.0 °F, yellow 82.0 to 86.9, orange 87.0 to 90.0, red 90.1 to 91.9, black 92.0 and above), and HeatWise shows the AIA's rest-break, equipment, and practice-length rules for each zone (orange: 2 h max, red: 1 h max, black: no outdoor workouts; a WBGT reading on the playing surface every 30 minutes whenever it is over 80 °F). The AIA table prints its bands as 82.1 to 86.9 and above 92.0; HeatWise puts the boundary hours (exactly 82.0 and exactly 92.0) in the more cautious zone.
4. **Work mode:** effective WBGT = WBGT + clothing adjustment (OSHA/NIOSH: 0 °C for work clothes up to +11 °C for vapor-barrier coveralls), compared with the OSHA/NIOSH limit (unacclimatized / acclimatized):

   | Workload | Limit |
   |---|---|
   | Light | 28 / 30 °C |
   | Moderate | 25 / 28 °C |
   | Heavy | 23 / 26 °C |
   | Very heavy | 21 / 25 °C |

   HeatWise bands: < −2 °C *lower risk*, −2 to 0 *caution*, 0 to +2 *high*, > +2 *extreme*. (The limit is OSHA/NIOSH's; the ±2 °C bands are a HeatWise design choice.)
5. **Safest window:** among every run of consecutive allowed hourly timestamps of your session length, choose the one whose *worst* hour is coolest (a minimax problem). It runs in **O(n)** using a monotonic-deque sliding-window maximum, and the test suite checks it against brute force on 500 regular and 100 irregular timestamp series. Missing, repeated, invalid or out-of-order timestamps break a run.
6. **Activity presets** (football practice, band rehearsal, mowing, a mail route…) pick the guideline and the closest OSHA workload category.
7. **Heat index** (shade, for familiarity only) uses the NWS Rothfusz regression with its published adjustments.

## Validation study: does HeatWise agree with independent references?

HeatWise's numbers come from code, so I checked them against independent references: the **National Weather Service's own gridded forecast** for 8 Phoenix-area points (Downtown Phoenix, Encanto Park, Papago Park, South Mountain, Sky Harbor, Mesa, Scottsdale, Tempe) over every forecast hour the NWS grid had (**1,360 point-hours**, Dec 28, 4 PM to Jan 4, 5 PM MST, from the forecast issued Dec 28, 2026 at 4:02 PM MST), and the **archived July 2023 Sky Harbor hourly reports** (Phoenix's hottest month on record, with a 31-day streak of 110 °F+ days). It is framed as **agreement, not accuracy**: the NWS numbers are forecasts too, and the archived reports are observations. The same results, with charts, are in the app's **Validation** section, which recomputes every number in the browser from the archived data.

| Comparison | Hours | Bias (HeatWise - reference) | Mean abs. difference | Other |
|---|---|---|---|---|
| **Heat index**, HeatWise formula vs the Iowa Environmental Mesonet's independently computed heat index on the archived July 2023 Sky Harbor reports | 738 | **+0.00 °F** | **0.03 °F** | 100% within 1 °F, max 0.17 °F; 98.0% identical after rounding to whole °F; r = 1.000 |
| **WBGT, end to end, the app in the U.S.**: the archived NWS grid rebuilt in the API's format and run through the app's own input code (`nwsHourly()` + `mergeInputs()` in `js/forecast.js`: NWS temperature, humidity and wind, Open-Meteo sunshine and pressure), then HeatWise's Liljegren WBGT, vs the NWS WBGT forecast | 1,360 | **+0.54 °F** (day +2.65, night -1.25) | 2.16 °F (day 3.22, night 1.26) | AIA zone matched in **100.0%** of hours, within one zone in 100.0%; r = 0.962. Identical to feeding the NWS weather straight from the snapshot, so the app's input code adds no error. |
| **WBGT, backup path** (all inputs from Open-Meteo: the app outside the U.S. or when the NWS fails) vs the NWS WBGT forecast | 1,360 | -0.40 °F | 2.39 °F | AIA zone matched in 100.0% of hours; r = 0.905. Over these hours Open-Meteo's forecast was on average 1.9 °F warmer and 19.8 RH points drier than the NWS forecast. |

**What this shows.** (1) Across 738 archived hours, the heat-index code differs from the Mesonet's independent calculation by 0.03 °F on average (max 0.17 °F). (2) Given the same weather, HeatWise's physics-based WBGT differs from the NWS's operational WBGT forecast by 2.16 °F on average across 1,360 point-hours and runs slightly warmer in the sun, which errs on the side of caution. (3) This snapshot was issued in late December, so all 1,360 reference hours sit in the green zone on both sides (max NWS 65.0 °F, max HeatWise 68.7 °F, both below the 82.0 °F green edge): the 100% zone-agreement figure is honest but untested by hot hours, and an always-green rule would also match 100%. The July 2023 archive checks heat index only (it has zero finite reference WBGT cells), and the 1990 replay uses modeled zones. (4) The backup path read 0.4 °F low on this snapshot, and the app says so when it falls back. Open-Meteo stays as the source for sunshine and as the fallback.

### Replay: Phoenix's record heat, Jun 26, 1990

On Jun 26, 1990, Sky Harbor Airport (KPHX) reached **122 °F**, Phoenix's all-time record, a mark that still stands; the heat grounded flights at the airport ([NWS Phoenix record data](https://www.weather.gov/psr/phoenixrecorddata); [NWS Phoenix extreme temperatures](https://www.weather.gov/psr/ExtremeTemps)). Running KPHX's archived hourly reports (Iowa Environmental Mesonet ASOS archive) plus archived sunshine (Open-Meteo ERA5) through HeatWise:

- Heat index peaked at **120 °F** (the 4 PM report: 122 °F, 11% RH). WBGT in the sun peaked at **93.9 °F** (4 PM report).
- The AIA zone was **black (no outdoor workouts) for 5 hours** (noon through 4 PM) and red for 3 more (10 and 11 AM, 5 PM).
- The planner's safest 2-hour window between 6 AM and 9 PM was **6 to 8 AM, green zone, WBGT <= 77.3 °F**.
- Cross-check: HeatWise's heat index matched the Iowa Environmental Mesonet's independently computed heat index for all 24 reports to within 0.12 °F. The temperature fell from 122 °F to 101 °F by midnight.

### Method and limits
- NWS data: `https://api.weather.gov/points/{lat},{lon}` to `forecastGridData` (Phoenix office, NDFD). Grid values cover 1 to N hours each (ISO-8601 durations) and are expanded to hourly steps. Only hours valid at or after the issue time are used. Missing values (null, and -120 °F) are dropped.
- Heat index is compared only at >= 80 °F, where it is defined (below that the NWS reports the air temperature); the July 2023 archive contributes 738 such hours.
- Replay: each archived report stands for its own hour; airports do not measure sunshine, so solar radiation and pressure come from the ERA5 reanalysis.
- Limits: one cool-season forecast issue in one region (few hot hours, so zone agreement is barely tested at the hot end); agreement with a forecast is not the same as matching a WBGT meter on a field; the NWS WBGT uses its own method and inputs (sky cover rather than measured sunshine).
- Reproduce: `node scripts/fetch-validation-data.mjs` re-downloads everything into `data/validation/`; the tests (`node tests/heat.test.mjs`) re-run the comparisons on the archived snapshot.

## Evaluation & failure-mode benchmark (Nov 15 enhancement)

The NWS study above measures agreement with an external forecast. Benchmark version 1.2.0 (Dec 29, 2026) measures agreement with a frozen synthetic corpus and published chart values. Its five-tab Evaluation drawer, including labels, cases, warnings, status pills and accessible names, is available in English and Spanish. Language changes keep the open state, selected tab and computed report.

| Task | Metric | Verified value |
| --- | --- | --- |
| AIA zone classification (9 published boundaries) | Accuracy / F1 / Brier | 1.0000 / 1.0000 / 0.0000 |
| OSHA/NIOSH workload limit lookup (8 cases) | Accuracy / F1 | 1.0000 / 1.0000 |
| Heat index vs 7 published NWS chart cells | MAE / RMSE / max diff | 0.266 °F / 0.295 °F / 0.40 °F |
| Heat index within 1 °F of chart | Share | 100% |
| Safest-window minimax selection (5 cases) | Accuracy / F1 | 1.0000 / 1.0000 |
| All-clear decision (3 cases) | Accuracy | 1.0000 |
| Latency, one local run of 200 repeats | Mean per operation / full 32-operation suite | 0.0001 ms / 0.0047 ms |

Heat-index rows retain full-precision predictions and differences. MAE and RMSE are aggregated from those unrounded differences, then formatted for display. The raw results are 0.2661364714284896 °F MAE and 0.29528618682151814 °F RMSE. The whole-degree NWS chart labels are authored reference data.

**Baseline comparison.** The baseline always answers `green`, uses air temperature as heat index, and uses a fixed workload limit. Its window comparator chooses the first complete consecutive allowed run of the requested duration, including overnight windows and timestamp gaps. It scores AIA accuracy 0.1111, workload-limit accuracy 0.2500, heat-index MAE 13.714 °F, window accuracy 0.8000 and all-clear accuracy 0.6667. Measured gains are AIA accuracy +0.8889, limit accuracy +0.7500, heat-index MAE -13.448 °F, window accuracy +0.2000 and all-clear accuracy +0.3333. Mean reduction in the selected window's worst margin is 0.80 °C across five cases. In the later-cooler case, the first allowed run has worst margin -1 °C and the optimized run has -5 °C, a genuine 4.00 °C reduction. Baseline latency is unmeasured and reported as `null`; the engine latency above is one local measurement excluding network and rendering. The benchmark makes zero network requests and adds zero server cost.

| Window case | First allowed run | Optimized run | Worst-margin reduction |
| --- | --- | --- | --- |
| `win-coolest-pair` | 0-1 | 0-1 | 0.00 °C |
| `win-avoid-peak` | 0-1 | 0-1 | 0.00 °C |
| `win-allowed-window` | 2-3 | 2-3 | 0.00 °C |
| `win-overnight` | 2-3 | 2-3 | 0.00 °C |
| `win-later-cooler` | 0-1 | 4-5 | 4.00 °C |

Eight failure conditions are documented. Five production-path probes run on every benchmark. The one-region cool-season study, dependence on one provider outside U.S. coverage, and absence of a clinical outcome study are explicitly static limitations with status `documented`; they are not reported as successful live probes. Outside-U.S. plans show the NWS coverage label. Failed or stale U.S. NWS requests show the backup-bias warning from `STRINGS`; that warning does not quantify bias in other regions.

The scores establish agreement with the stated reference data. They do not establish field-meter accuracy or heat-illness outcomes. The rules model is a planning and screening aid.

Files include `js/evaluation.js`, `js/evaluation-ui.js`, `js/i18n.js`, `scripts/run-evaluation.mjs`, `tests/evaluation.test.mjs`, and `tests/evaluation-dom.test.mjs`. The complete Node suite runs with zero failures or skips.

## Urban cooling lab (Nov 22 enhancement)

The cooling lab answers a second question a judge, a city, or a coach asks: *what would actually change this block's heat?* It runs the same hour-by-hour engine as the planner, offline and deterministically.

- **Scenarios:** Extreme heatwave (dry 45 °C peak, 113 °F), Monsoon surge (38.5 °C, 24 °C dew point), Hot night (little relief after dark), and a Custom day (peak temperature, dew point, overnight drop sliders). Each is a 24-hour air-temperature + humidity curve driven by a single dew point, so humidity rises exactly when the air cools, the way a real diurnal day behaves.
- **Physics:** Stull (2011) wet bulb capped at the dry bulb, the same NWS Rothfusz heat index as the planner, the app's own Liljegren WBGT estimate in the sun (clear-sky solar radiation computed for a Phoenix planning block at 33.45 N), and the ACGIH/NIOSH work-rest screening table (TLV for acclimatized crews, Action Limit otherwise). Misting is the one intervention that *adds* humidity; it conserves wet-bulb temperature by inverting the Stull curve, so its relief fades honestly as the air gets wetter.
- **Five interventions** with disclosed per-block planning rates: high-albedo cool roofs (`$180k`), tree canopy +30% (`$60k`), misting + shade transit shelters (`$90k`, 11:00-19:00), extended cooling-center hours + shuttle (`$40k`), and a heat-resilience package (`$370k`, effects combined at 85% for overlap). Cooling centers change who can *reach* cooling, not the weather, so the lab shows their access lift and leaves the curves alone.
- **Comparator metrics:** peak heat-index and WBGT drop (°F and °C), hours above the NWS Danger band (heat index >= 103 °F) and the >= 90 °F risk band avoided, work minutes restored under the ACGIH schedule, cooling-access lift, vulnerable-resident danger-hours avoided, and Danger hours avoided per `$100k`. A budget slider marks unaffordable rows and recommends the most cost-effective option inside the cap.
- **24-hour SVG timeline:** baseline vs intervention heat index, WBGT, and air temperature over shaded NWS bands (80/90/103/125 °F) and OSHA screening lines, with green safe-window underlays, a keyboard/pointer focus hour, and a work/rest + NIOSH water strip (1 cup per 15-20 min of work, capped at 48 oz/h).
- **Integrity-checked heat-action brief:** a pure-JavaScript SHA-256 (FIPS 180-4, no dependencies) digest over key-sorted canonical JSON travels with the whole comparison; the page exports JSON, CSV (formula-injection safe), and Markdown, and replays any pasted brief to catch accidental edits or truncation. It is a checksum, not a signature: no secret key, so it does not prove authorship. A `#heat=` base64url bookmark carries the scenario and context in the URL.
- **21 in-page self-tests** re-run the physics anchors (NOAA heat-index chart points, the wet-bulb physical bound), safety invariants (no intervention ever warms an hour), CSV escaping, digest edit-detection, canonical-JSON stability, and the SHA-256 known-answer vectors, live in the browser. The deeper Stull-vs-psychrometric-solver cross-check lives in the Node suite.

The lab's unit rates and effect sizes are published, disclosed planning-model numbers. They are not measured city telemetry, and the page says so next to the controls.

Files: `js/cooling-lab.js` (engine + crypto + codec + self-tests), `js/cooling-lab-ui.js` (DOM + SVG), `tests/cooling-lab.test.mjs`, `tests/report.test.mjs`, `tests/cooling-dom.test.mjs`, `tests/selftest.test.mjs`, `tests/browser/cooling_lab_qa.py`.

## Tech

- Plain **HTML, CSS, and JavaScript (ES modules)**. No framework, no build step, no backend, no tracking.
- Works on phones, and you can print the plan or save it as a PDF.
- **NWS API** (api.weather.gov) for U.S. temperature, humidity, and wind, and **Open-Meteo** Forecast and Geocoding APIs (free, no key). The two forecast requests run in parallel. NWS usage rules followed: the API asks for an identifying User-Agent; browsers don't let a page set that header, so the browser sends its own (the API accepts browser requests and returns `Access-Control-Allow-Origin: *`), while the Node data script sends a descriptive one. Only CORS-safelisted headers are sent (`Accept: application/geo+json`), so there is no preflight; coordinates are rounded to 4 decimals (more decimals get a redirect); a 429/5xx from the grid endpoint is retried once; a 9 s timeout and a stale-grid check (> 36 h old) fall back to Open-Meteo. Grid hours before the issue time are ignored (they aren't refreshed). If Open-Meteo fails but the NWS works, the plan uses NWS data with the simpler WBGT formula. If neither loads (offline, rate limits), HeatWise says so, shows a clearly labelled **synthetic sample day**, keeps your place in the link, and offers **Try again**.
- All math lives in pure functions in [`js/heat.js`](js/heat.js) with a dependency-free test suite in [`tests/heat.test.mjs`](tests/heat.test.mjs).
- **Keyboard and screen reader (Oct 11, 2026):** headless Chromium at 1280 and 390 px, English and Spanish, keyboard only: place search, the place picker (arrow keys, Esc), "Refresh now / Actualizar ahora" and the saved/stale forecast labels. Focus order, a visible focus ring at every stop, no keyboard trap, every status change (searching, picker, saved forecast, "service didn't answer", "Forecast updated", not found, search down) announced through the `aria-live` status line, and axe-core WCAG 2.0/2.1 A/AA + best practice: **0 violations** in all 7 states × 4 runs (156 checks, plus 28 in the Refresh-now check).
- **Lighthouse (mobile, run against the live site https://aariv.xyz/Heatwise/, Oct 11, 2026, 3 runs):** Performance 98 to 99, Accessibility 100, Best Practices 100, SEO 100; first paint 1.3 to 1.4 s, layout shift 0. No CSS, fonts, or scripts are loaded from other sites (the two font families are self-hosted; see **Third-party licences**). The page ships its English text in the HTML (so nothing jumps when the scripts translate it), preloads its ES modules, and computes the validation study (~1,000 hours of WBGT) only when you scroll near it.

```
index.html        UI markup
styles.css        styles (incl. print stylesheet)
js/heat.js        heat math: Liljegren WBGT, heat index, AIA zones, OSHA/NIOSH limits, best window, hydration, acclimatization
js/i18n.js        English/Spanish strings + activity presets
js/forecast.js    forecast inputs: NWS grid (U.S.) + Open-Meteo sunshine, Open-Meteo fallback, source label data
js/places.js      place search: Open-Meteo geocoding with an 8 s timeout, state-hint + population ranking, when to skip the picker
js/app.js         rendering (SVG chart), sharing, record-day replay, coach plan sheet
js/plan.js        replay hours (KPHX Jun 26, 1990) and the one-page coach plan (per-day window, zone strip, share text)
js/validation.js  validation study math: NWS grid parsing, agreement statistics, 1990 replay
js/validation-ui.js  the Validation section (loads data/validation/, draws the charts)
js/evaluation.js  deterministic evaluation and failure-mode benchmark math
js/evaluation-ui.js  the Evaluation drawer (recomputes every number live)
js/cooling-lab.js  cooling lab: Stull wet bulb, scenarios, 5 interventions, comparator metrics,
                  SHA-256 integrity digest, CSV/Markdown export, #heat= codec, 21 self-tests
js/cooling-lab-ui.js  the lab section (controls, SVG timeline, work/rest strip, brief panel)
js/breaks.js      water/rest-break timeline rules, parent quick-view verdict, CSV export (pure functions)
data/validation/  archived Phoenix data: nws-psr.json + openmeteo.json (NWS + Open-Meteo forecast snapshot, Dec 28, 2026), phx-heat-2023-07.json (July 2023 Sky Harbor archive), replay-phx-1990-06-26.json (Jun 26, 1990 replay)
scripts/fetch-validation-data.mjs  re-downloads the validation data from the NWS, Open-Meteo and IEM
scripts/run-evaluation.mjs  CLI for the deterministic benchmark suite
tests/heat.test.mjs  unit tests (node tests/heat.test.mjs)
tests/evaluation.test.mjs  evaluation unit tests
tests/evaluation-dom.test.mjs  evaluation drawer DOM/UI tests
tests/cooling-lab.test.mjs  lab physics: Stull vs psychrometric solver, bounds, scenarios, interventions, budget
tests/report.test.mjs     SHA-256 vs node:crypto oracle, canonical JSON, CSV escaping, digest verify + edit catch, codec
tests/cooling-dom.test.mjs  lab DOM/i18n/CSS/service-worker wiring, disclosures, no-network and no-inline-style scans
tests/selftest.test.mjs   the in-page runSelfTests() contract
tests/breaks.test.mjs   water/rest-break rules, parent verdict, CSV export, DOM/i18n wiring
tests/make_reference.py  regenerates the pywbgt/pvlib reference values in tests/fixtures/
sw.js             service worker: offline copy of the app's own files (network first)
tests/browser/           optional Chromium checks (429/offline, coach sheet, replay, full plan)
```

## Run it

**Online:** https://aariv.xyz/Heatwise/ (GitHub Pages from `main` / root).

**Locally:**
```bash
git clone https://github.com/draarivpatel-ui/Heatwise.git
cd Heatwise
python3 -m http.server 8000     # ES modules need http://, not file://
# open http://localhost:8000  (try http://localhost:8000/?sample=1 for the demo day)
```

**Tests** (Node 18+):
```bash
node tests/heat.test.mjs
```
The tests check the Liljegren globe and wet-bulb temperatures and end-to-end WBGT against pywbgt reference values, the sun position against NREL SPA (pvlib), the heat index against NWS chart values, the BoM fallback against BoM's worked example (29.4 °C / 59% RH gives ~30 °C), the AIA zone edges, OSHA/NIOSH limits and clothing factors, the best-window algorithm (including the brute-force comparison), hydration and acclimatization math, DST-aware local hours, that every English string has a Spanish one, and that the guidance text quotes the same numbers as the code. Eight more tests cover the validation study: NWS duration parsing and missing-value handling, the agreement statistics, the archived July 2023 Sky Harbor reports (heat index MAE < 0.1 °F), the live Phoenix snapshot (WBGT zone agreement > 85%), and the 1990 replay (122 °F, heat index equal to IEM's within 0.15 °F, safest window in the early morning). Twelve cover the forecast inputs: the NWS-area check, the grid parser on a real api.weather.gov response (multi-hour values, °F and m/s units, −120 °F missing values, RH from dewpoint, pre-issue hours), the merge (NWS temperature/humidity/wind, Open-Meteo sunshine/pressure), every fallback with a fake fetch (NWS 500, grid 503 retried once, outside the U.S. with no NWS request, `/points` 404, stale grid, timeout, Open-Meteo down gives NWS-only, both down gives error), that the app's U.S. path reproduces the NWS-weather validation result and errs warm, and that the source labels exist in both languages and quote the measured backup bias. Five cover the record-day replay and the coach plan: the replay through the plan view gives exactly the validation replay's WBGT and flags; the coach plan for Jun 26, 1990 picks 6 to 8 AM (green) and counts every black-zone hour; edge cases (no window fits, whole-day hours, a forecast spanning three local days across the end of daylight saving time); the share text in English and Spanish (every hour, the window, 911, the replay label, no English words left in the Spanish); and the page wiring (button above the form, print CSS that prints only the sheet with one page per language). Five cover place search (`js/places.js`): Phoenix-area towns such as Phoenix and Mesa open straight away while truly ambiguous names (Glendale AZ vs CA) still ask, a ", AZ" style state hint decides it, a stalled connection gives up after 8 seconds instead of hanging on "Searching…", and on a phone the plan's answer comes before the source notes, and same-looking choices (two "Springfield, Missouri, US") get their county or coordinates so the list never shows the same label twice. One checks the time-zone label: it comes from the place's IANA zone and shows both abbreviations ("EDT to EST") when the 48 hours cross a clock change. Seven cover the saved forecast and **Refresh now**: a repeat lookup within 30 minutes makes no new requests, a rate limit (HTTP 429) after that falls back to the saved answer for up to 3 hours, the app still works with no storage, a forced refresh skips the 30-minute reuse and re-saves, a forced refresh hit by a 429 keeps the saved answer and labels it honestly, the English/Spanish labels and the button wiring, and the keyboard/screen-reader behaviour (results announced in the status line, focus put back after a refresh, a visible focus ring on the status line). Two cover going offline: with no connection at all the saved forecast still stands in (labelled), with nothing saved it fails fast instead of hanging, and the app then says you're offline (in English or Spanish, re-worded when you switch) rather than "try again in a minute". One checks the offline service worker (`sw.js`): it caches every file the page loads plus the replay data, answers from the network first, never caches the weather APIs, and deletes only old HeatWise caches. One more re-computes every validation and replay number quoted in this README (738 hours, 0.03 °F, r = 1.000, -0.40 to +0.54 °F, 100.0% of 1,360 hours, 120 °F / 93.9 °F, 5 black + 3 red hours, 6 to 8 AM), so a later change can't quietly make the page wrong. One checks that every status line the app can show is re-worded when you switch language, and that the acclimatization box is kept to 10 to 720 minutes. One is a table of real Open-Meteo answers for state hints ("Bluefield, West Virginia" opens West Virginia, not a West Virginia/Virginia list; "Salem, Oregon" never matches Salem, Massachusetts). One is a table of shared-link values: `?lang=`, `?preset=`, `?wl=`, and `?cl=` accept only the app's own keys, never built-in names such as `constructor` or `toString`. One checks that every outside link is https, and one that the link preview (Open Graph + large Twitter card) points at the live page and a committed 1200x630 preview PNG, and one that the README hero caption quotes the replay's own numbers. Four are a primary-source audit: all 135 cells of the NWS heat index chart ([weather.gov/tsa/heatindex](https://www.weather.gov/tsa/heatindex); 126 match after rounding, every cell within 1 °F except the humid corner where the NWS's own >85% RH adjustment sits up to 2 °F above Steadman's chart) plus four worked examples printed on NWS pages (96 °F/65% gives 121, 96/50 gives 108, 100/55 gives 124, 100/15 gives 96); the Rothfusz coefficients, both adjustments and the simple-formula switch exactly as on the [WPC page](https://www.wpc.ncep.noaa.gov/html/heatindex_equation.shtml); OSHA Table 2, the clothing factors, the BoM formula and the 0.7/0.2/0.1 WBGT weights; and every AIA zone edge (81.9 green, 82.0 yellow ... 92.0 black). 88 tests in total; all 88 pass (re-run Dec 29, 2026). One of them checks that the plan defines WBGT in plain words in both languages.

**Browser checks** (optional; Python 3 + Playwright + Chromium + poppler's `pdfinfo`/`pdftotext`; set `CHROME_PATH=/usr/bin/chromium` to use a system Chromium). Each serves the folder locally and stubs the weather APIs; the print checks render real Letter PDFs. GitHub Actions (`.github/workflows/tests.yml`) runs the unit tests and all nine on every push.
```bash
python3 tests/browser/offline_429_qa.py   # 16 checks: Open-Meteo rate limit (HTTP 429) and a device that goes offline, with and without a saved forecast, EN/ES;
                                          # with the service worker, a shared link reloads with no signal and the record-day replay still loads
python3 tests/browser/axe_states_qa.py    # 180 checks: axe-core 0 violations in 9 states (landing, AIA, sample, forecast plan, picker, not found, forecast down, location denied, replay) x 390/1280 px x EN/ES, again after switching language mid-flow, no sideways scroll
python3 tests/browser/axe_baseline_qa.py  # 8 checks: WCAG 2.2 AA + best-practice axe-core guard at 360/1280 px, incl. target-size (WCAG 2.5.8, off by default in axe): fails only on a serious/critical violation not in the Oct 12, 2026 audit baseline
python3 tests/browser/lang_flash_qa.py    # 15 checks: a Spanish visitor (browser language or ?lang=es) never sees the English page flash before js/app.js runs; ?lang=en/fr still English; 3 s fail-safe if the script never arrives
python3 tests/browser/edge_inputs_qa.py   # 58 checks at 390 px, EN/ES: acclimatization 5000/5/0/blank/junk and session 0/99/2.5/-3/blank -> the box shows the value the plan used; same start/finish hour explained; 1-letter search; every status line re-worded on a language switch; typed values and the plan kept
python3 tests/browser/coach_print_qa.py   # 90 coach-sheet PDFs: football/roofing, also midnight-to-midnight (all 24 hours, plus a hot day with every flag level)
                                          # x EN/ES page x 3 days x sheet EN/ES/Both -> 1 Letter page per language
python3 tests/browser/place_picker_qa.py  # 13 checks at 390 px, EN/ES: a 58-letter place name and three same-looking Springfields -> distinct labels,
                                          # no sideways scroll with the picker open or on the long-named place's plan,
                                          # time-zone label, and no visible text (incl. the WBGT formula) under 12 px
python3 tests/browser/url_params_qa.py    # 93 checks at 390 px: 31 shared links, real and hostile (?lang=constructor, ?wl=toString, dur=99, e=24, pd=2026-13-45, lat=999)
                                          # -> no script error, no blank menu, unknown values fall back to the defaults, valid ones apply exactly
python3 tests/browser/print_plan_qa.py    # 54 checks: the Jun 26, 1990 replay coach sheet says "Historical replay ... not a forecast" (EN/ES) and stays 1 page per language;
                                          # the full "Print / save PDF" plan (48-hour table) prints the HISTORICAL REPLAY banner only for the replay,
                                          # and its table header repeats on each page instead of sticking over the rows
python3 tests/browser/cooling_lab_qa.py   # 98 checks at 1440x900 and 390x844: lab mounts, 5-row comparator, 6-curve timeline, 48-cell work/rest strip (every chart label 12 px, inside its chart and clear of its neighbours, over-budget rows at full opacity and 4.5:1 contrast),
                                          # 21/21 in-page self-tests, all 4 scenario chips, custom sliders, intervention toggles, $100k budget pick,
                                          # chart select, real JSON/MD/CSV downloads, digest verify + edit catch, #heat= bookmark round-trip
                                          # through a reload, ES re-render, zero console/page errors, zero un-mocked requests, zero sideways scroll
```
Headless Chromium CDP verification of the current Phoenix app passed 28/28 checks at 390x844 and 1280x800 (default, replay and sample views: 0 console errors, 0 page errors, 0 px horizontal overflow, default city Phoenix). The optional browser QA suites under `tests/browser/` are updated for Phoenix, the Jun 26, 1990 replay, the AIA guideline, and the monsoon scenario. Earlier browser QA work also fixed three defects: the over-budget comparator row used 0.55 opacity (axe color-contrast), the lab's charts drew an unlabelled role=img SVG inside another role=img (axe svg-img-alt) with its KPI tiles outside any dl (axe dlitem), and the fixed 760-unit viewBox shrank the 8-10 px chart labels to about 4 px on a 390 px phone; charts now draw in CSS pixels with 12 px labels.

## Limitations (being honest)

- WBGT here is **estimated from a forecast**, not measured. The Liljegren model is the standard physics approach, but the inputs are a forecast for a grid cell, not your field or roof: clouds, wind, and humidity can differ, and artificial turf, asphalt, and bowl-shaped stadiums can be hotter. OSHA recommends an on-site WBGT meter, and the AIA requires a WBGT reading on the playing surface every 30 minutes during practice whenever it is over 80 °F. HeatWise is for **planning ahead**, not for that check.
- When the forecast has no sun or wind data, the simple BoM fallback is used; it tends to read **high at night, in clouds, or in wind** (HeatWise marks those hours with *).
- The validation study found the Open-Meteo-only backup path read WBGT about 0.4 °F lower than the NWS-based path on the archived Phoenix snapshot (bias -0.40 °F vs +0.54 °F). U.S. plans use the NWS grid, but **places outside the U.S., and U.S. plans when the NWS doesn't answer, still use Open-Meteo alone**; the study can't say how far off the backup is in other climates. The app labels those plans.
- The validation is one cool-season forecast issue in one region, plus one archived July month and one record-day replay; the NWS WBGT is itself a forecast, not a meter reading.
- Personal factors (medications, illness, fitness, prior heat illness) are not modeled.
- **Safari (iPhone, iPad, Mac):** WebKit deletes a site's script-writable storage, including LocalStorage and the service worker's cache, "after seven days of Safari use without user interaction on the site" ([WebKit](https://webkit.org/blog/10218/full-third-party-cookie-blocking-and-more/)). So the no-signal copy only works if HeatWise was opened in Safari within about the last week; web apps added to the Home Screen are not expected to be affected. HeatWise saves no plans or personal data (only the last forecast, which it stops using after 3 hours), so nothing else is lost.
- The Spanish text was written for this project and checked against the English, but it has **not yet been reviewed by a native speaker**.
- The cooling lab's intervention costs and effect sizes are **planning-model unit rates** (disclosed in the UI), not measured results from a real block, and its clear-sky WBGT ignores shade structures, clouds and wind.
- HeatWise is a **screening and planning tool, not medical advice**. When in doubt, cool the person and call 911.

## What's next

- Repeat the validation over a full summer, and against on-site WBGT meter readings
- Team mode: a coach dashboard with roster acclimatization tracking
- Alerts when the next practice window turns high-risk
- More languages, reviewed by native speakers
- A native-speaker review of the Spanish

## Data sources

- **Live forecast:** National Weather Service gridded forecast (api.weather.gov) for U.S. temperature, humidity, and wind; Open-Meteo Forecast API for sunshine and pressure, and for everything outside the U.S. or when the NWS fails; Open-Meteo Geocoding for place search. Free, no API keys.
- **Validation snapshot** (`data/validation/`): `nws-psr.json` and `openmeteo.json`, the NWS (Phoenix office) and Open-Meteo forecasts for 8 Phoenix-area points archived on Dec 28, 2026; `phx-heat-2023-07.json`, 738 archived July 2023 Sky Harbor (KPHX) hourly reports from the Iowa Environmental Mesonet ASOS archive; `replay-phx-1990-06-26.json`, the 24 KPHX reports for Jun 26, 1990 from the same archive, plus Open-Meteo ERA5 sunshine and pressure.
- **Rules and thresholds:** AIA Article 43 sports-medicine WBGT zones, OSHA/NIOSH heat-stress limits, NWS heat-index equation (full list below).

## Sources

- OSHA, *Heat Hazard Recognition* (NIOSH limits, clothing factors, workload table): https://www.osha.gov/heat-exposure/hazards
- OSHA, *Water. Rest. Shade.*: https://www.osha.gov/heat-exposure/water-rest-shade
- OSHA, *Heat-Related Illnesses and First Aid*: https://www.osha.gov/heat-exposure/illness-first-aid
- NWS, *Heat Cramps, Exhaustion, Stroke*: https://www.weather.gov/safety/heat-illness
- AIA, *Article 43 - Sports Medicine* (WBGT activity zones, practice-length caps, monitoring): https://aiaonline.org/files/18079/article-43-sports-medicine.pdf
- Liljegren JC et al. (2008), *Modeling the Wet Bulb Globe Temperature Using Standard Meteorological Measurements*, J Occup Environ Hyg 5(10):645-655: https://doi.org/10.1080/15459620802310770
- CDC/NIOSH, *Workplace Recommendations* (hydration, acclimatization): https://www.cdc.gov/niosh/heat-stress/recommendations/index.html
- Australian Bureau of Meteorology, *Thermal Comfort observations* (fallback WBGT approximation): https://www.bom.gov.au/info/thermal_stress/
- NOAA/NWS WPC, *The Heat Index Equation*: https://www.wpc.ncep.noaa.gov/html/heatindex_equation.shtml
- Stull R (2011), *Wet-Bulb Temperature from Relative Humidity and Air Temperature*, J Appl Meteor Climatol 50(11):2267-2269: https://doi.org/10.1175/JAMC-D-11-0143.1
- NIST, *FIPS 180-4 Secure Hash Standard* (SHA-256 known-answer vectors): https://csrc.nist.gov/publications/detail/fips/180/4/final
- ACGIH, *Heat Stress and Strain TLV* (work/rest screening values used in the cooling lab): https://www.acgih.org/heat-stress-and-strain-tlv/
- Howard JT et al. *Trends of Heat-Related Deaths in the US, 1999-2023.* JAMA. 2024;332(14):1203-1204: https://jamanetwork.com/journals/jama/fullarticle/2822854
- Maricopa County Department of Public Health, *Heat Surveillance Report* (645 heat-associated deaths in 2023): https://www.maricopa.gov/1858/Heat-Surveillance
- National Weather Service API (gridpoint forecasts, used for validation): https://www.weather.gov/documentation/services-web-api
- NWS Phoenix, *Phoenix Record Data* (122 °F on Jun 26, 1990): https://www.weather.gov/psr/phoenixrecorddata
- NWS Phoenix, *Extreme Temperatures*: https://www.weather.gov/psr/ExtremeTemps
- Iowa Environmental Mesonet, ASOS/METAR archive (KPHX hourly reports): https://mesonet.agron.iastate.edu/request/download.phtml
- Open-Meteo Historical Weather API (ERA5): https://open-meteo.com/en/docs/historical-weather-api
- Weather data by [Open-Meteo.com](https://open-meteo.com/) (CC BY 4.0)

## Third-party licences

HeatWise ships no third-party code. What it does use from others, with licence and source (checked Oct 13, 2026):

| What | How HeatWise uses it | Licence | Source |
|---|---|---|---|
| Public Sans 400/600/800 (latin subsets) | self-hosted in `fonts/` | SIL Open Font License 1.1 (GSA's changes are CC0) | https://github.com/uswds/public-sans |
| IBM Plex Mono Medium (latin subset) | self-hosted in `fonts/` | SIL Open Font License 1.1, © 2017 IBM Corp., Reserved Font Name "Plex" | https://github.com/IBM/plex |
| Font licence and notices | full OFL text shipped as `fonts/OFL.txt` | n/a | n/a |
| National Weather Service API | live forecast; archived in `data/validation/` | Public domain, unless noted; no implied NWS endorsement, and changed data isn't presented as official | https://www.weather.gov/disclaimer |
| Open-Meteo Forecast, Historical (ERA5) and Geocoding APIs | live forecast and place search; archived in `data/validation/` | CC BY 4.0; the app shows "Weather data by Open-Meteo.com" next to the data, as the licence asks | https://open-meteo.com/en/licence |
| Place names returned by Open-Meteo Geocoding | place search | GeoNames, CC BY 4.0 | https://www.geonames.org/ |
| Iowa Environmental Mesonet ASOS archive (KPHX hourly reports) | July 2023 archive and 1990 record-day replay, `data/validation/phx-heat-2023-07.json` and `data/validation/replay-phx-1990-06-26.json` | Public domain; IEM asks for attribution (credited above) | https://mesonet.agron.iastate.edu/disclaimer.php |

Test tooling only (runs in CI, never shipped to users): Playwright (Apache-2.0) and axe-core (MPL-2.0).

## Code provenance

AI coding tools wrote most of the code and tests under solo human direction. Every validation figure and benchmark score is deterministic and recomputed from the archived data by the test suite.

## License

MIT. See [LICENSE](LICENSE).
