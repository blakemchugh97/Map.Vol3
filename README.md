# T2C Dispatch Intelligence Map

A dispatch intelligence map for the federal **National Type 2 Firefighter Crew** contract field.
It ranks every crew by the NICC dispatch-cost formula and supports incident simulation,
competitive-radius analysis, rate sensitivity, moat / rate-desert / company-coverage overlays,
FY2025 vs FY2026 comparison, and a planning workspace (rate sweep with rate headroom, site
finder, redundancy, external-threat cushion).

| Contract year | File | Crews | Companies |
| --- | --- | --- | --- |
| FY2025 | `crews.json` | 802 | 108 |
| FY2026 (default) | `crews_2026.json` | 880 | 119 |

Vanilla JS ES modules + [Leaflet](https://leafletjs.com/). **No build step, no bundler.**

---

## Run it locally

The app loads data with ES modules + `fetch()`, which browsers **block on `file://`** — so you
can't just double-click `index.html`. Serve it over HTTP instead.

**Easiest (macOS):** double-click **`serve.command`**. It starts a local server and opens your
browser. It also pulls the latest daily IMSR data from GitHub in the background (skipped silently
when you are offline). The first time, macOS may ask Terminal for permission to access the
folder — click OK.

**Manual (any OS):**
```bash
python3 -m http.server 8000
```
then open <http://localhost:8000/>.

The map libraries (Leaflet, MarkerCluster, esri-leaflet, MapLibre) load from `unpkg.com`, so the
first load needs an internet connection.

---

## Project structure

```
index.html                 app shell
crews.json                 FY2025 field (802 crews, pre-ranked)
crews_2026.json            FY2026 field (880 crews, pre-ranked)
dispatch_zones.geojson     133 NIFC dispatch-center boundaries
gacc_regions.geojson       10 dissolved GACC regions
imsr-live.json             daily IMSR extract (rebuilt by GitHub Actions — do not edit by hand)
css/app.css                design tokens + layout
js/
  config.js                constants, tunables, global STATE / DATA
  dispatch.js              PURE math: haversine, NICC cost, PL thinning, ranking, simulations
  map.js                   Leaflet: markers, clustering, overlays, live layers, basemaps
  ui.js                    sidebar, panels, filters, modes, keyboard, glossary (entry point)
  compare.js               read-only FY2025 vs FY2026 comparison: companies by rate ladder (sorted
                           rates, position by position); crew ids flagged where the slot was re-used
  planner.js               planning-workspace scenario fields + result folding (pure)
  valuation.js             reference definition of the area-basis scoring (pure) — NOT imported by
                           the app: the tools fold the same accounting from ranks they already hold,
                           and the engine tests hold the two together. Its single-crew default is the
                           un-masked 350 mi disc; pass `landMask` for the on-screen (US-land) figure
  cushion.js               external-threat cushion (pure)
  sweep.js                 rate sweep, cliff detection, sibling inheritance (pure)
  imsr_live.js             flag-gated live IMSR surface (IMSR_LIVE.enabled)
tools/                     offline Python pipeline (crew data build, geocoding, IMSR refresh)
tests/
  coverage.test.html       64 engine tests — open it through the local server
  ui-flows.test.html       51 checks that drive the real app in a frame (incident, keyboard,
                           what-if labels, planner, workspace tabs, home company, help tips,
                           layout at 1440 / 1024 / 390 px)
  compare.test.html        9 tests of the year-to-year comparison (rate ladders, crew-id slots)
  imsr/                    IMSR parser fixtures, validator and the bot's daily working files
.github/workflows/
  imsr-daily.yml           daily IMSR refresh (15:00 UTC) — commits imsr-live.json
serve.command              double-click local launcher (macOS)
CHANGELOG.md               what changed, newest first
```

The rule that keeps the numbers trustworthy: **every rank and every dollar comes from
`dispatch.js`.** The other pure modules only decide which crews are in the evaluated field and
fold the engine's outputs — they never compute a cost or a rank themselves.

## Core model

```js
// NICC dispatch cost — dist is straight-line air miles (haversine)
niccCost(crew, dist) = crew.base_cost + (crew.rate * 20 / 50) * dist * 2
// base_cost = rate * 20 people * 14 days * 8 hrs
```

**PL thinning** models the cheapest crews already being committed to other fires (higher PL =
fewer competitors available). Thinning is **global** (by rate), never by cost to the point being
scored, and the analyzed crew is always available — it is the hypothesis being tested — so the
moat, the radius simulation and the incident table always agree on a crew's rank.

**Area domain.** Every area tool — moat, company coverage, cushion, sweep, and (since 2026-11) the
radius simulation and the planner's site finder — counts US land only: cells or sample
points in the ocean, Canada or Mexico are left out, and the radius simulation says how many.
`ZONE_SIM.landMask` in `js/config.js` turns that off for the radius simulation.

## Screen layout (since 2026-11-15)

- **Sidebar** — navy brand bar with the **Contract year** strip (the year and the number of crews
  in it), search, the **Home company** card, the hourly-rate chart with its slider, the tier chips
  and the crew list. The list never leaves the screen on a desktop: it is how crews are picked for
  every tool.
- **Field card** (top-left of the map) — preparedness level with each level's share, a meter of
  the crews left in the field, filter intensity and the thinning source.
- **Workspace** (under the Field card) — crew, company, incident, hypothetical, coverage, planner,
  shared-base and dossier panels. One shows at a time; a tab row appears when two or more are
  open, `Esc` closes the one in front. While the Planner is in front, picking a crew changes the
  Planner's subject instead of leaving it.
- **Planner** (`P`) — three questions, one on screen at a time: *What should it charge?* (the
  **Rate sweep**: one run gives the rate headroom — the highest rate that still ranks in the
  chosen band across half its map — plus the map of ground lost and gained as the rate moves;
  a second view, Margin, is the external-threat cushion), *Where
  could it be based?* (candidate finder) and *Does it add new ground?* (redundancy, for one crew
  or every crew in a company). Under the crew's name it says in how many map cells the crew is
  top-20 right now. A hypothetical crew is placed, priced, moved and removed inside the Planner
  or inside Coverage; neither opens another panel on its own.
- **Toolbar** (top-right) — Drop Incident, then three groups: **Analyze** (Planner, Hypo DDL),
  **Overlays** (Moat, Coverage, Desert, Compare — analysis surfaces, one at a time) and **Layers**
  (Zones, Wildfires, Alerts — boundaries and live feeds). A layer shows its own options row while
  it is on (zone view, wildfire filters, alert type). Zones cannot share the map with an analysis
  overlay; switching one on switches the other off and a message says so.
- **"Map is narrowed" note** (above the legend) — appears whenever the dots are not the whole
  field, e.g. an incident (dropped, or started by clicking a fire) limits them to its 30
  lowest-cost crews. It carries a **Clear incident** button.
- **Legend / map key** (bottom-right).

A few controls (contract year, hourly rate, preparedness level, filter intensity, thinning, and
the Analyze / Overlays buttons) show a short methodology note on hover or keyboard focus; the
underlined terms also open on click. The notes are the `TIPS` table in `js/ui.js`, condensed from
the Help text.

The **home company** (Torres Contracting to start with; any company panel has **Set as home**) is a
display preference kept in this browser: a violet ring on its dots, a violet mark in the list and
the rate chart. It never affects a ranking.

## Keyboard shortcuts

`I` drop / clear incident · `H` hypothetical DDL · `P` planner · `/` search · `?` help ·
`Z` zones · `M` moat (crew selected) · `C` coverage · `D` rate desert · `X` compare years ·
`Y` switch year · `W` wildfires · `A` weather alerts · `F` fire filters · `T` theme · `Esc` close.
In the crew list: `↑` `↓` move, `Enter` opens the crew. After an incident pin is placed the map is
back to normal clicking — drag the pin or use **Move pin** to relocate it.

## Screen sizes

Below 1100 px the field-settings card starts collapsed and the overlay legend moves into the
workspace column; below 760 px the crew browser becomes a slide-over drawer, the tools sit behind a **Tools**
button and panels become a bottom sheet. The breakpoints live at the end of `css/app.css` and are
mirrored by `mqNarrow` / `mqCompact` in `js/ui.js`.

## Live IMSR data

`imsr-live.json` is rebuilt once a day by `.github/workflows/imsr-daily.yml`
(`tools/imsr_refresh.py`: fetch the NICC report → text → extract → match → build). It carries
per-GACC preparedness levels, national totals and exact-matched incidents. It is **review data**:
it never changes ranking, NICC math or crew membership, every accessor fails safe to "nothing
shown", and data more than a day old is flagged stale and ignored by the experimental sit-rep
thinning mode. Set `IMSR_LIVE.enabled = false` in `js/imsr_live.js` to switch the whole surface off.

## Working on it

1. `git pull` first — the bot commits to `main` every day.
2. Make changes on a branch: `git checkout -b short-description`.
3. Test: run the map, then open `tests/coverage.test.html` (expect 64/64) and
   `tests/ui-flows.test.html` (expect 51/51) through the local server.
4. `git add -A && git commit -m "What changed and why"` → `git push -u origin short-description`
   → open a pull request on GitHub → merge → delete the branch.
5. Mark milestones with a tag instead of a dated backup folder:
   `git tag v2026.09 && git push --tags`.
