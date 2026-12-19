# T2C Dispatch Intelligence Map

A dispatch intelligence map for the federal **National Type 2 Firefighter Crew** contract field.
It ranks every crew by the dispatch-cost formula (as quoted in the project's research brief) and
supports incident ranking, competitive-radius analysis, rate sensitivity, low-cost-area /
local-rates / company-coverage overlays, FY2025 vs FY2026 comparison, and a Planner (rate limit,
nearby companies, possible bases, overlap, company rates).

**What it is and is not.** A rank is a position on the cost list, not a prediction of who gets an
order: dispatch also depends on availability and acceptance, which the app does not know. The
availability scenarios (PL2–PL5) are uncalibrated stress tests, not contract rules. No tool
recommends a rate or a site. The Help (`?`) opens with a "what this can and cannot tell you" box
and a data-sources list.

**Where to start.** The **Guide** button in the toolbar (or `G`, or the "Dispatch Intelligence"
title) opens a panel of questions ("What do you want to know?"); each opens its tool already
pointed at the home company once one is chosen (there is no default; until then the Guide's first
entry asks for it). The
Guide never opens by itself: a first visit shows a small "New here? Open the guide" pointer, which
goes away once the Guide is opened or the pointer is dismissed (`?nostart` suppresses it). If the FY2025 file is missing or damaged the app still
opens with FY2026 and says why; the year switch and Compare are then off.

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
  coverage.test.html       72 engine tests — open it through the local server
  ui-flows.test.html       77 checks that drive the real app in a frame (incident, keyboard,
                           what-if labels, planner subjects, workspace tabs and panel sizes,
                           home company, click-only info notes, coverage switch, company
                           audit, test crew rate, site finder, cliffs, compare overview,
                           local rates bar, layout at 1440 / 1024 / 390 px)
  compare.test.html        9 tests of the year-to-year comparison (rate ladders, crew-id slots)
  imsr/                    IMSR parser fixtures, validator and the bot's daily working files
.github/workflows/         (not present in this copy — see Live IMSR data)
serve.command              double-click local launcher (macOS)
CHANGELOG.md               what changed, newest first
```

The rule that keeps the numbers trustworthy: **every rank and every dollar comes from
`dispatch.js`.** The other pure modules only decide which crews are in the evaluated field and
fold the engine's outputs — they never compute a cost or a rank themselves.

## Core model

```js
// Ranking cost — dist is straight-line air miles (haversine)
niccCost(crew, dist) = crew.base_cost + (crew.rate * 20 / 50) * dist * 2
// base_cost = rate * 20 people * 14 (hour shift) * 8 (day assignment), per the research brief
```

The formula is as quoted in the project's research brief; the contract clause itself is not in
this copy, so it is unverified against the agreement text.

**Ties.** Ranks are competition ranks: rank = 1 + the number of strictly cheaper crews. Crews with
exactly equal cost share a rank (the brief says the agreement settles ties by a drawing; the app
shows the best place a tied crew could draw) and the UI marks them. One rule in `dispatch.js`
serves every surface.

**Availability assumption (PL scenarios).** A stress test, not a contract rule: the agreement has
no preparedness-level rule, and the shares (PL2 ≈ 90%, PL3 ≈ 70%, PL4 ≈ 43%, PL5 ≈ 18% kept) are
uncalibrated planning assumptions. `thinCutoff` turns the share into a **rate threshold**
computed from the real field only (test crews and rate what-ifs never move it); crews with the
same rate are kept or set aside together, so the result does not depend on crew order or on
which crew is selected. The crew being analyzed is always kept. The Field card, crew list and
incident panel say how many crews are set aside and below what rate.

**Area domain.** Every area tool — moat, company coverage, cushion, sweep, and (since 2026-11) the
radius simulation and the planner's optimizer / finder — counts US land only: cells or sample
points in the ocean, Canada or Mexico are left out, and the radius simulation says how many.
`ZONE_SIM.landMask` in `js/config.js` turns that off for the radius simulation.

## Screen layout (since 2026-11-15)

- **Sidebar** — navy brand bar with the **Contract year** strip (the year and the number of crews
  in it), search, the **Home company** card, the hourly-rate chart with its slider, the tier chips
  and the crew list. The list never leaves the screen on a desktop: it is how crews are picked for
  every tool.
- **Field card** (top-left of the map, collapsed to one line by default) — the availability
  assumption in force ("all crews available" by default), the scenario buttons, extra
  tightening, and how many crews are set aside below what rate.
- **Workspace** (under the Field card) — crew, company, incident, hypothetical, coverage, planner,
  shared-base and dossier panels. One shows at a time; a tab row appears when two or more are
  open, `Esc` closes the one in front. While the Planner is in front, picking a crew changes the
  Planner's subject instead of leaving it.
- **Planner** (`P`) — a list of questions, each shown with its answer; there is no Run button,
  and every answer follows the year, the availability scenario, the test crew and the subject.
  For a crew: *How does its rate affect its standing?* (the highest rate, to the cent, at which
  it still holds top-5 / top-10 / top-20 at the set share of places within the set radius; a
  chart of the curves, the same limits under each preparedness level, and the Rate map),
  *How does it compare with other companies?* (which companies are in the top 20 nearby, and the
  cost gap), *Where else could it be based?* (existing base towns only, one row per town,
  compared with where it is now) and *What does it add to its company?* (overlap with its sister
  crews). For a company: *How do its crews stand on rate?* (each crew's rate, the rate it holds
  to, and the room between them) and *Which crews cover the same ground?*. A hypothetical crew
  is placed, priced, moved and removed inside the Planner or inside Coverage; it can be a new
  company, join a company, or replace ticked crews. The wording stays descriptive: it shows how
  the ranking responds to a rate, not a price recommendation.
- **Toolbar** (top-right) — Drop Incident, then three groups: **Analyze** (Planner, Test crew),
  **Overlays** (Crew coverage, Coverage, Local rates, Compare — analysis surfaces, one at a time) and **Layers**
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

The **home company** is chosen by the user on each visit: there is no default and the choice is
not stored. Until one is chosen, a list of every company sits under the search box (any company
panel also has **Set as home**). It is a display preference: a violet ring on its dots, a violet
mark in the list and the rate chart. It never affects a ranking.

## Keyboard shortcuts

`I` drop / clear incident · `H` test crew · `P` planner · `/` search · `?` help ·
`Z` zones · `M` low-cost area (crew selected) · `C` coverage · `D` local rates · `X` compare years ·
`Y` switch year · `W` wildfires · `A` weather alerts · `F` fire filters · `T` theme · `Esc` close.
In the crew list: `↑` `↓` move, `Enter` opens the crew. After an incident pin is placed the map is
back to normal clicking — drag the pin or use **Move pin** to relocate it.

## Screen sizes

Below 1100 px the field-settings card starts collapsed and the overlay legend moves into the
workspace column; below 760 px the crew browser becomes a slide-over drawer, the tools sit behind a **Tools**
button and panels become a bottom sheet. The breakpoints live at the end of `css/app.css` and are
mirrored by `mqNarrow` / `mqCompact` in `js/ui.js`.

## Live IMSR data

`imsr-live.json` was rebuilt daily by a GitHub workflow in the main repository
(`tools/imsr_refresh.py`: fetch the NICC report → text → extract → match → build). This copy has
no workflow, so its file only changes when copied in; the file here was built by an older parser
and carries levels for 3 of the 10 GACCs. It carries
per-GACC preparedness levels, national totals and exact-matched incidents. It is **review data**:
it never changes ranking, NICC math or crew membership, every accessor fails safe to "nothing
shown", and data more than a day old, undated or dated in the future is drawn faint, marked OUT
OF DATE and ignored by the experimental sit-rep thinning mode. A file that fails to load says why
on the Field card. Set `IMSR_LIVE.enabled = false` in `js/imsr_live.js` to switch the whole surface off.

## Working on it

1. `git pull` first — the bot commits to `main` every day.
2. Make changes on a branch: `git checkout -b short-description`.
3. Test: run the map, then open `tests/coverage.test.html` (expect 76/76),
   `tests/ui-flows.test.html` (expect 77/77) and `tests/compare.test.html` (9/9) through the
   local server.
4. `git add -A && git commit -m "What changed and why"` → `git push -u origin short-description`
   → open a pull request on GitHub → merge → delete the branch.
5. Mark milestones with a tag instead of a dated backup folder:
   `git tag v2026.09 && git push --tags`.
