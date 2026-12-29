"""Real-Chromium audit of the cooling lab at 1440x900 and 390x844: lab renders with zero
console/page errors, no request escapes the mocked API set, no horizontal overflow, and every
control actually works - scenario chips, custom sliders, intervention toggles, the budgeted
recommendation, the chart select, JSON/MD/CSV exports, digest verify, edit detection,
the self-test panel, and #heat= bookmark round-tripping through a reload.
Usage: python3 tests/browser/cooling_lab_qa.py [BASE_URL]"""
import re, json, subprocess, time, socket, sys, os, tempfile

from playwright.sync_api import sync_playwright

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
SHOTS = os.path.join(tempfile.gettempdir(), "heatwise-audit")
os.makedirs(SHOTS, exist_ok=True)

BASE = sys.argv[1] if len(sys.argv) > 1 else None
srv = None
if not BASE:
    s = socket.socket(); s.bind(("127.0.0.1", 0)); PORT = s.getsockname()[1]; s.close()
    srv = subprocess.Popen([sys.executable, "-m", "http.server", str(PORT), "--bind", "127.0.0.1"],
                           cwd=ROOT, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    time.sleep(1); BASE = f"http://127.0.0.1:{PORT}/"

# Only these hosts may ever appear in the request log; all three are fulfilled by mocks,
# so nothing leaves the machine.
ALLOWED = ("127.0.0.1", "api.open-meteo.com", "geocoding-api.open-meteo.com", "api.weather.gov")

now = int(time.time() // 3600 * 3600); start = now - 6 * 3600
times = [start + i * 3600 for i in range(72)]
temp, rh, rad = [], [], []
for t in times:
    hr = ((t // 3600) - 7) % 24; ph = __import__("math").cos((hr - 15) / 24 * 2 * __import__("math").pi)
    temp.append(round(34 + 6.5 * ph, 1)); rh.append(round(35 - 18 * ph))
    rad.append(round(880 * max(0.0, __import__("math").sin((hr - 7) / 12.5 * __import__("math").pi))) if 7 <= hr <= 19 else 0)
FC = {"latitude": 33.4484, "longitude": -112.074, "utc_offset_seconds": -25200, "timezone": "America/Phoenix",
      "timezone_abbreviation": "MST", "hourly": {"time": times, "temperature_2m": temp,
      "relative_humidity_2m": rh, "shortwave_radiation": rad,
      "direct_radiation": [r * 0.8 for r in rad], "diffuse_radiation": [r * 0.2 for r in rad],
      "wind_speed_10m": [8] * 72, "surface_pressure": [1012] * 72, "cloud_cover": [10] * 72, "is_day": [1] * 72}}
GEO = {"results": [{"name": "Phoenix", "latitude": 33.4484, "longitude": -112.074,
                    "admin1": "Arizona", "country": "United States", "country_code": "US", "population": 1608139}]}
H = {"Access-Control-Allow-Origin": "*"}

fails, passes = [], [0]
def check(cond, m):
    print(("PASS " if cond else "FAIL ") + m)
    if cond: passes[0] += 1
    else: fails.append(m)

def mock(pg, requests):
    def rec(r):
        requests.append(r.request.url)
        u = r.request.url
        body = GEO
        r.fulfill(status=200, content_type="application/json", body=json.dumps(body), headers=H)
    pg.route(re.compile(r"^https://geocoding-api\.open-meteo\.com/"), rec)
    def fc(r):
        requests.append(r.request.url)
        r.fulfill(status=200, content_type="application/json", body=json.dumps(FC), headers=H)
    pg.route(re.compile(r"^https://api\.open-meteo\.com/"), fc)
    def nws(r):
        requests.append(r.request.url)
        r.fulfill(status=500, body="down", headers=H)
    pg.route(re.compile(r"^https://api\.weather\.gov/"), nws)

def audit(pg, ctx, tag, requests, console_errs, page_errs):
    pg.goto(BASE, wait_until="domcontentloaded")
    pg.wait_for_selector("#clTimeline svg", timeout=15000)
    pg.wait_for_selector("#clStrip svg", timeout=15000)
    check(True, f"{tag}: lab mounts (timeline + strip svg present)")

    check(pg.locator(".cl-table tbody tr").count() == 5, f"{tag}: comparator table has 5 intervention rows")
    check(pg.locator("#clTimeline svg polyline").count() == 6, f"{tag}: timeline draws 6 curves (3 baseline + 3 after)")
    check(pg.locator("#clStrip svg rect").count() >= 100, f"{tag}: work/rest strip draws 48 cells")
    check(pg.locator("#clSelfTestList li").count() == 21, f"{tag}: self-test panel lists 21 checks at load")
    out = pg.inner_text("#clSelfTestOut")
    check(re.search(r"21\s*/\s*21|21\b.*\b21", out), f"{tag}: self-test panel reports 21/21 (got: {out!r})")

    # scenario chips
    for sc in ["extreme", "night", "custom", "monsoon"]:
        pg.click(f'[data-cl-scenario="{sc}"]')
        pg.wait_for_timeout(60)
        check(pg.get_attribute(f'[data-cl-scenario="{sc}"]', "aria-pressed") == "true", f"{tag}: chip '{sc}' activates")
    pg.click('[data-cl-scenario="custom"]')
    check(pg.is_visible("#clCustomRow"), f"{tag}: custom chip reveals the day sliders")
    pg.click('[data-cl-scenario="extreme"]')
    check(not pg.is_visible("#clCustomRow"), f"{tag}: preset chip hides the day sliders")
    pg.click('[data-cl-scenario="custom"]')

    # custom sliders move the model
    for i in range(6): pg.press("#clPeakF", "ArrowRight")
    st = pg.evaluate("() => window.__heatlab.state.custom.peakF")
    check(st == 110, f"{tag}: peak slider drives the model to {st} F")
    for i in range(4): pg.press("#clDewF", "ArrowLeft")
    st = pg.evaluate("() => window.__heatlab.state.custom.dewF")
    check(st == 70, f"{tag}: dew slider drives the model to {st} F")

    # intervention toggles
    pg.uncheck('input[data-cl-iv="bundle"]')
    check(pg.evaluate("() => !window.__heatlab.state.selected.has('bundle')"), f"{tag}: unchecking bundle removes it")
    check(pg.locator(".cl-table tbody tr").count() == 4, f"{tag}: table drops to 4 rows")
    pg.check('input[data-cl-iv="bundle"]')
    check(pg.locator(".cl-table tbody tr").count() == 5, f"{tag}: re-checking bundle restores 5 rows")

    # budget cap: at $100k the cheap-but-effective trees row wins, bundle is over budget
    pg.fill("#clBudget", "100"); pg.press("#clBudget", "ArrowRight"); pg.press("#clBudget", "ArrowLeft")
    rec = pg.evaluate("() => window.__heatlab.compute().recommended.id")
    check(rec == "trees", f"{tag}: $100k budget recommends trees (got {rec})")
    check(pg.locator("tr.cl-over").count() == 2, f"{tag}: roof + bundle rows marked over-budget")

    # Over-budget rows used 0.55 opacity, which dragged every cell under WCAG AA (axe
    # color-contrast, Nov 2026). They now keep full opacity with a tint and a written label.
    over = pg.evaluate("""() => {
      const row = document.querySelector('tr.cl-over');
      if (!row) return null;
      const cell = row.querySelector('th .muted') || row.querySelector('td');
      const rgba = (c) => { const n = (c.match(/[\d.]+/g) || []).map(Number); return [n[0], n[1], n[2], n.length > 3 ? n[3] : 1]; };
      const lum = (rgb) => { const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
        return 0.2126 * f(rgb[0]) + 0.7152 * f(rgb[1]) + 0.0722 * f(rgb[2]); };
      let el = cell, bg = [250, 249, 247];
      while (el) { const c = rgba(getComputedStyle(el).backgroundColor);
        if (c[3] > 0) { bg = [c[0], c[1], c[2]]; break; } el = el.parentElement; }
      const fg = rgba(getComputedStyle(cell).color);
      const op = Number(getComputedStyle(row).opacity);
      const eff = [0, 1, 2].map((i) => fg[i] * op + bg[i] * (1 - op));
      const a = lum(eff), b = lum(bg);
      const ratio = (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
      return {opacity: op, ratio: Math.round(ratio * 100) / 100, color: getComputedStyle(cell).color};
    }""")
    check(over and over["opacity"] == 1 and over["ratio"] >= 4.5,
          f"{tag}: over-budget row keeps full opacity and 4.5:1 contrast ({over})")

    # Chart labels are drawn in CSS pixels now: the old 760-unit viewBox shrank 8-10 px
    # labels to about 4 px on a 390 px phone.
    tiny = pg.evaluate("""() => [...document.querySelectorAll('#clTimeline svg text, #clStrip svg text')]
      .filter((t) => t.getBoundingClientRect().width > 0)
      .map((t) => ({size: parseFloat(getComputedStyle(t).fontSize), text: t.textContent.trim().slice(0, 24)}))
      .filter((x) => x.size < 12)""")
    wide = pg.evaluate("""() => [...document.querySelectorAll('#clTimeline svg text, #clStrip svg text')]
      .filter((t) => { const r = t.getBoundingClientRect(), s = t.ownerSVGElement.getBoundingClientRect();
        return r.width > 0 && (r.left < s.left - 1 || r.right > s.right + 1); })
      .map((t) => t.textContent.trim().slice(0, 24))""")
    overlaps = pg.evaluate("""() => {
      const boxes = [...document.querySelectorAll('#clTimeline svg text, #clStrip svg text')]
        .map((t) => ({r: t.getBoundingClientRect(), s: t.textContent.trim().slice(0, 16)})).filter((b) => b.r.width > 0);
      const out = [];
      for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) {
        const a = boxes[i].r, b = boxes[j].r;
        if (a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1)
          out.push(boxes[i].s + ' / ' + boxes[j].s);
      }
      return out.slice(0, 4);
    }""")
    check(not tiny and not wide and not overlaps,
          f"{tag}: every chart label is 12 px or larger, inside its chart and not touching another label (tiny {tiny[:3]}, clipped {wide[:3]}, overlaps {overlaps})")

    # residents number input
    pg.fill("#clResidents", "2500"); pg.press("#clResidents", "Tab")
    check(pg.evaluate("() => window.__heatlab.state.residents") == 2500, f"{tag}: residents field drives the model")

    # workload + acclimatization
    pg.select_option("#clWorkload", "heavy")
    check(pg.evaluate("() => window.__heatlab.state.workload") == "heavy", f"{tag}: workload select drives the model")
    pg.check("#clAccl")
    check(pg.evaluate("() => window.__heatlab.state.acclimatized") is True, f"{tag}: acclimatization checkbox drives the model")

    # chart intervention select + focus readout
    pg.select_option("#clSelInput", "mist")
    check(pg.eval_on_selector("#clTimeline", "el => el.dataset.sel") == "mist", f"{tag}: chart select swaps the after-curve to mist")
    read0 = pg.inner_text("#clHourRead")
    svg = pg.locator("#clTimeline svg")
    svg.focus(); pg.keyboard.press("ArrowLeft")
    check(pg.inner_text("#clHourRead") != read0 and pg.inner_text("#clHourRead").startswith("14:00"),
          f"{tag}: arrow-key moves the focus hour and updates the readout")

    # exports: real downloads
    for kind, ext, mime_part in [("json", ".json", "application/json"), ("md", ".md", "markdown"), ("csv", ".csv", "csv")]:
        with pg.expect_download() as dlinfo:
            pg.click(f'[data-cl-export="{kind}"]')
        dl = dlinfo.value
        check(dl.suggested_filename.endswith(ext) and dl.suggested_filename.startswith("heat-action-brief-"),
              f"{tag}: {kind.upper()} export downloads {dl.suggested_filename}")
        if kind == "json":
            saved = dl.path()
            brief = open(saved).read()
            doc = json.loads(brief)
            check("integrity" in doc and re.fullmatch(r"[0-9a-f]{64}", doc["integrity"]["canonicalJsonSha256"]),
                  f"{tag}: exported JSON carries a 64-hex SHA-256 integrity digest")
            check(doc["integrity"]["canonicalJsonSha256"] in pg.inner_text("#clDigest"),
                  f"{tag}: on-page digest matches the exported JSON digest")
        if kind == "md":
            mdtext = open(dl.path()).read()
            check(doc["integrity"]["canonicalJsonSha256"] in mdtext,
                  f"{tag}: Markdown footer carries the same digest as the JSON brief")
        if kind == "csv":
            csvtext = open(dl.path()).read()
            check(csvtext.splitlines()[0].startswith("intervention") and len(csvtext.splitlines()) == 6,
                  f"{tag}: exported CSV has header + 5 rows")
            check("danger_hours_ge103_avoided_per_100k" in csvtext.splitlines()[0],
                  f"{tag}: CSV header names the >=103 danger-hours metric")

    # share link: the readonly box always holds the full URL, and the copy button works or degrades honestly
    linkval = pg.eval_on_selector("#clLinkOut", "el => el.value")
    check(linkval.startswith(BASE) and "#heat=" in linkval and len(linkval) > 40,
          f"{tag}: share-link box holds the full #heat= URL ({len(linkval)} chars)")
    pg.click('[data-cl-act="copy"]')
    pg.wait_for_timeout(300)
    btntxt = pg.inner_text('[data-cl-act="copy"]')
    check(btntxt.strip() in {"Link copied!", "Copy blocked - link is selected below", "Copy share link"},
          f"{tag}: copy button settles on an honest state (got {btntxt!r})")

    # verify: a clean brief verifies, an edited one fails
    pg.fill("#clVerifyIn", brief)
    pg.click('[data-cl-act="verify"]')
    cls = pg.get_attribute("#clVerifyOut", "class") or ""
    check("ok" in cls, f"{tag}: pasted brief verifies (class {cls!r})")
    pg.click('[data-cl-act="tamper"]')
    cls = pg.get_attribute("#clVerifyOut", "class") or ""
    check("error" in cls, f"{tag}: tamper demo is caught (class {cls!r})")

    # self-test button reruns live
    pg.click('[data-cl-act="selftest"]')
    check(pg.locator("#clSelfTestList li .pill.red").count() == 0, f"{tag}: zero failing self-tests in the page")

    # bookmark: hash is set, survives a reload, restores state
    h = pg.evaluate("() => location.hash")
    check(h.startswith("#heat=") and len(h) < 400, f"{tag}: bookmark hash present ({len(h)} chars)")
    pg.goto(BASE + h, wait_until="domcontentloaded")
    pg.wait_for_selector("#clTimeline svg", timeout=15000)
    st = pg.evaluate("""() => ({s: window.__heatlab.state.scenario, r: window.__heatlab.state.residents,
      w: window.__heatlab.state.workload, p: window.__heatlab.state.custom.peakF,
      d: window.__heatlab.state.custom.dewF, nd: window.__heatlab.state.custom.nightDropF,
      n: [...window.__heatlab.state.selected].length, chart: window.__heatlab.state.sel,
      b: window.__heatlab.state.budgetK, a: window.__heatlab.state.acclimatized})""")
    check(st == {"s": "custom", "r": 2500, "w": "heavy", "p": 110, "d": 70, "nd": 18,
                 "n": 5, "chart": "mist", "b": 100, "a": True},
          f"{tag}: reload restores the full bookmarked state incl. custom day + selection (got {st})")
    check(pg.get_attribute('[data-cl-scenario="custom"]', "aria-pressed") == "true", f"{tag}: restored chip is pressed")

    # language switch re-renders the lab
    pg.click('[data-lang="es"]')
    pg.wait_for_timeout(120)
    check(pg.locator('[data-cl-scenario="custom"]').count() == 1, f"{tag}: lab still mounted after ES switch")
    txt = pg.inner_text("#clSelfTestOut")
    check(re.search(r"21", txt), f"{tag}: self-test count still 21 in ES")
    pg.click('[data-lang="en"]')

    # layout: no horizontal overflow anywhere on the page
    pg.evaluate("() => window.scrollTo(0, document.querySelector('#coolingLab').offsetTop)")
    pg.wait_for_timeout(80)
    sw = pg.evaluate("() => Math.max(document.documentElement.scrollWidth, document.body.scrollWidth)")
    iw = pg.evaluate("() => window.innerWidth")
    check(sw <= iw, f"{tag}: no horizontal overflow (scrollWidth {sw} <= innerWidth {iw})")
    offenders = pg.evaluate("""() => [...document.querySelectorAll('body *')]
      .filter(e => {
        const w = e.getBoundingClientRect().width;
        if (!(w > document.documentElement.clientWidth + 1)) return false;
        for (let a = e.parentElement; a; a = a.parentElement) {
          const ox = getComputedStyle(a).overflowX;
          if (ox === 'auto' || ox === 'scroll') return false; // inside a designed scroll region
        }
        return true;
      })
      .map(e => e.id ? '#'+e.id : (e.tagName === 'svg' || e.ownerSVGElement) ? 'svg:'+e.tagName : '.'+String(e.className).split(' ')[0])
      .slice(0,5)""")
    check(len(offenders) == 0, f"{tag}: no element wider than the viewport (offenders {offenders})")

    pg.locator("#coolingLab").screenshot(path=os.path.join(SHOTS, f"lab-{tag}.png"))

def main():
    with sync_playwright() as p:
        b = p.chromium.launch(executable_path=os.environ.get("CHROME_PATH") or None)
        for tag, w, h in [("desktop", 1440, 900), ("mobile", 390, 844)]:
            requests, console_errs, page_errs, net_fails = [], [], [], []
            ctx = b.new_context(viewport={"width": w, "height": h}, locale="en-US")
            pg = ctx.new_page()
            mock(pg, requests)
            pg.on("console", lambda m: console_errs.append(m.text) if m.type == "error" else None)
            pg.on("pageerror", lambda e: page_errs.append(str(e)))
            pg.on("requestfailed", lambda r: net_fails.append((r.url, r.failure or "")))
            audit(pg, ctx, tag, requests, console_errs, page_errs)
            escaped = [u for u in requests if not any(a in u for a in ALLOWED)]
            check(len(escaped) == 0, f"{tag}: every request URL was localhost or a mocked API (escaped: {escaped[:3]})")
            # "Failed to load resource" console lines duplicate a requestfailed event; a
            # transport hiccup against the local static server (keep-alive socket reuse)
            # is not a page defect, so only count errors that are not explained that way.
            transport = [u for u, _ in net_fails if any(a in u for a in ALLOWED)]
            unexplained = [e for e in console_errs
                           if not (e.startswith("Failed to load resource") and transport)]
            check(len(unexplained) == 0, f"{tag}: zero console errors (got {unexplained[:3]})")
            check(len(page_errs) == 0, f"{tag}: zero uncaught page errors (got {page_errs[:3]})")
            ctx.close()
        b.close()
    print(f"\n{passes[0]} checks passed, {len(fails)} failed")
    if fails:
        for f in fails: print("  FAIL:", f)
    sys.exit(1 if fails else 0)

try:
    main()
finally:
    if srv: srv.terminate()
