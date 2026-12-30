# HeatWise medicine-event upgrade notes

## Phoenix edition (Dec 29, 2026)

The app is configured around Phoenix, AZ (33.4484, -112.0740) using the AIA (Arizona Interscholastic Association) Article 43 sports-medicine WBGT zones (edges 82.0 / 87.0 / 90.1 / 92.0 °F, fail-closed at the boundaries). The archived validation data comes from Phoenix sources: `data/validation/nws-psr.json` + `openmeteo.json` (NWS Phoenix office + Open-Meteo snapshot, Dec 28, 2026, 8 Phoenix-area points, 1,360 point-hours), `phx-heat-2023-07.json` (738 archived July 2023 Sky Harbor reports), and `replay-phx-1990-06-26.json` (the Jun 26, 1990 record day, 122 °F, Phoenix's all-time record). Benchmark version is 1.2.0.

The Nov 15 upgrade adds a deterministic benchmark beside the existing archived NWS agreement study. The suite runs locally without network requests or new dependencies.

## Changes ready for the next review

| Area | Current implementation |
| --- | --- |
| Heat-index error | Raw predictions and differences are retained through MAE and RMSE aggregation. Rounding happens at display. |
| Window comparator | The baseline selects the first full consecutive allowed run of the requested duration. The optimizer and comparator receive the same hours. |
| Optimization case | A later allowed cooler window produces a measured improvement, independent of allowed-hour filtering. |
| Forecast gaps | Missing, duplicate, invalid and out-of-order hourly timestamps break candidates. Tests cover filtered provider data, midnight and irregular series. |
| Limits | Five live probes and three explicitly documented study/provider limits replace unrelated success checks. Provider descriptions match the actual source labels and backup warning. |
| Localization | All drawer copy comes from `STRINGS`; language switching re-renders all five views and preserves state and focus. |
| Screenshot | `docs/hero.png` was regenerated from the record-day replay. Current time formatters emit ASCII hyphens, and the captured 6 AM to 8 AM label has no long dash. All documentation PNGs were inspected. |
| Offline | Cache version `hw-28` includes the evaluation modules, the breaks/CSV/parent-view module, the Phoenix validation data and updated language strings. |
| Breaks timeline | Interactive hour-by-hour water/rest-break strip (`js/breaks.js` `hourBreaks()`) shows AIA rest minimums per zone and NIOSH water rules; tap/focus any hour for the exact rule. EN/ES parity. |
| Parent quick view | One-tap simplified GO/CAUTION/NO-GO banner with safest window and three action items (`js/breaks.js` `parentVerdict()`), persisted as `?pv=1` in shared links. EN/ES parity. |
| CSV export | Formula-injection-safe CSV download of the 48-hour table (`js/breaks.js` `planCsv()` + `csvSafe()`), localized headers, Blob download pattern. |
| Tests | Full Node suite passing: 473 tests total = 88 (heat) + 4 (docs) + 381 (node:test), comprising heat, docs, evaluation, evaluation DOM, robustness, lab, report, URL, self-test, static integrity, planner decision, planner DOM, plan origin, validation coverage and breaks/CSV/parent-view checks. |

## Evaluation

The existing archive compares the app with NWS forecasts for 8 Phoenix-area points, covering 1,360 point-hours, plus 738 archived July 2023 Sky Harbor reports for the heat-index cross-check. The frozen synthetic suite contains 9 AIA zone cases, 8 workload limits, 7 published chart cells, 5 window cases and 3 all-clear cases. Benchmark version 1.2.0 uses the same functions as the planner and can run in the CLI or drawer.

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

## Failure conditions and limits

Eight failure conditions are documented. Five production-path probes run on every benchmark. The one-region cool-season study, dependence on one provider outside U.S. coverage, and absence of a clinical outcome study are explicitly static limitations with status `documented`; they are not reported as successful live probes. Outside-U.S. plans show the NWS coverage label. Failed or stale U.S. NWS requests show the backup-bias warning from `STRINGS`; that warning does not quantify bias in other regions.

1. The forecast-based WBGT model is not an on-site measurement. A live probe exercises the physics model.
2. Missing sun inputs force the BoM approximation. A live probe exercises this fallback.
3. OSHA risk bands are a project design choice. A live probe checks the bands.
4. One cool-season forecast issue in one region is a documented study scope, with no live regional-validity claim.
5. One-provider dependence outside U.S. coverage is a documented integration limit. The drawer shows the actual coverage label and failed-U.S.-request warning in the active language.
6. The window optimizer uses one scalar. A live probe exercises minimax selection.
7. Extreme inputs have no clinical validation. A live probe confirms the current finite-input behavior.
8. No clinical outcome study was performed. This is a documented study limit.

The benchmark measures reference agreement, not accuracy against an on-site meter or a clinical outcome. The baseline is an illustrative comparator. Engine latency is a local measurement; baseline latency is unmeasured.

## Reproduce

Run `npm test` for the full Node suite, `node scripts/run-evaluation.mjs --check` for thresholds and live probes with static limits explicitly documented, or `npm run eval:json` for full-precision results. Syntax checks cover every `.js` and `.mjs` file. No commit or push is part of this verification.
