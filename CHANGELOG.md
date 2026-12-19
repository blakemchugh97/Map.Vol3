# Changelog

Newest first. One entry per meaningful change set; the commit history has the detail.

## 2026-12-19 — Home company: no default, chosen on each visit

No engine formula, data file or contract rule changed.

### Changed
- The map no longer opens with a home company. Until one is chosen, a list of every company on
  the rate sheet sits under the search box, and the Guide's first entry ("Choose your home
  company") leads to it. **Set as home** in any company panel still works.
- The choice lasts for the visit only. It is not stored in the browser, and a value stored by an
  earlier version is cleared when the map opens.
- With no home company there is no violet ring or mark, no home line in the map key or the
  incident ranking, and the Guide shows only the questions that need no company.
- Help and README say the same.

### Tests
- `tests/ui-flows.test.html`: one new check for the empty start (78 in all). The suite then
  picks its example company from the list, as a user would.

## 2026-12-18 — Planner: questions with their answers, exact rate limits

Detail and the number checks: `WORKLOG_2026-12-18_planner.md`. No engine formula, data file or
contract rule changed.

### Checked
- Every Planner figure recomputed by an independent program: 19,372 of 19,372 agree for the old
  Planner, 14,354 of 14,354 for the new exact limits, 105 of 105 for what the new panel prints.

### Fixed
- A real crew's Planner results were not re-worked when a test crew was placed, moved or
  re-priced. Answers are now tied to the year, availability scenario, band settings and test crew.

### Changed
- The Planner is a list of questions, each with its answer under it. No Run buttons; answers follow
  every change. Crew: rate, other companies, bases, overlap. Company: crew rates, overlap.
- "Up to what rate does it hold top-N" is exact to the cent (`rankLimitsAt`, `limitRate`,
  `shareAtRate` in `js/planner.js`), in place of a grid of rates tested $1 apart. The cent is
  confirmed against the engine's own ranks.
- Rate detail: the three limits, a chart of the exact curves, the limits under each preparedness
  level, the Rate map. The Rate map reads in map cells kept / to a sister crew / to another company
  / gained; the area index is behind an i dot.
- New "who is in the top 20 nearby" list by company (`localLeaders`).
- Possible bases: one row per town, compared with the current base; "Put a test crew here".
- Company rates: each crew's rate, the rate it holds to, and the room between them, sortable.
- The band settings (50% of places within 200 mi) sit behind one line.
- Help and glossary entries rewritten for the above.

### Tests
- coverage 76/76 (4 new), compare 9/9, ui-flows 77/77 (Planner tests rewritten; `?only=` filter
  added to the ui-flows page).

## 2026-12-18 — Fixes circled in the review gallery

The screenshot gallery was marked up by circling spots in comments (16 threads). Detail, with what
each circle was on: `WORKLOG_2026-12-18.md`. No engine formula, data file or contract rule changed.

### First screen and sidebar
- **Guide** is a toolbar button (also `G` and the brand title) instead of a panel that opens by
  itself. A first visit shows a one-time "New here? Open the guide" pointer. The "Show this when the
  map opens" checkbox is gone.
- Rate tier chips sit two by two with the count over the range; nothing runs out of its box.
- The Available pill says "All crews", or "628 of 880 crews · PL3". The contract year is shown once
  (the year switch); the pill names it only while the sidebar is collapsed.
- The "⌂6" base-count pill is gone from the crew list rows. The crew panel still says how many
  crews share a base.
- The map key keeps its dots and loses its paragraph (it is the key's title text now).

### Ranks
- A shared rank says **tied** in words, in the crew list, crew panel, company panel and incident
  table. The bare "=" read as a typo, and a column of "#132=" for crews in different zones read as
  a logic error. It is not one: 131 crews charge less than $58.75 and 10 charge exactly $58.75.
- Company panel: the lowest-rate card reads "132nd lowest of 880 rates, tied with 9 others"; the
  column is named "Rate rank"; the footnote says the rank counts price only across the whole field
  and that rank at a fire adds travel. The "Which of these 26 crews..." sentence is removed and the
  scope of the competitive-position check is behind an i dot.

### Incident
- The card under Drop Incident only guides placing (or moving) the pin. Max mob time, the ring,
  Move pin and Clear incident sit at the top of the ranking panel, above the list they act on, and
  only once there is a list.

### Coverage legend
- The paragraph of cell counts is one bar: share of the ground within reach where a selected crew
  ranks top 10, top 20, or not at all. Exact counts are behind the i dot. Two companies get a
  three-part bar (A only, both, B only) above the three counts.

### Compare
- `compare.js` adds `mean_from`, `mean_to`, `d_mean` per company: the average rate over every crew
  the company fields in a year, whichever ID each crew carries.
- Overview: "Companies in both years: average rate per crew" (pricier / unchanged / cheaper) and
  the largest **company** moves replace the same-slot crew-ID bar and crew-ID movers.
- Companies tab opens on a dumbbell chart, one line per company (open dot FY2025, filled dot
  FY2026, green lower, red higher), ordered by change, rate now or crews, home company first. A
  line opens the company's rate ladder. The ladder table is behind the Table button. The whole
  field is drawn the same way at five positions of the rate ladder.
- The tab scrolls as one page and keeps its place when a click redraws it.

### Planner (quick wins; the full Planner pass comes next)
- Rate test: a chart first (share of sampled points in top-5 / top-10 / top-20 at each tested
  rate, the target line, the current rate, the highest passing rate). The table opens on request
  and stays open for the session. The long caveat is behind an i dot; "not a price recommendation"
  stays on screen.
- Cost gap: one line of explanation, the rest behind an i dot.

### Tests
- ui-flows 77/77 (two new tests; ten updated for the above), coverage 72/72, compare 9/9 (the
  Torres fixture now also checks the per-crew average: $61.83 to $62.21).

## 2026-11-30 (third pass) — Six workstreams from the review

Brief, evidence and acceptance checks: `WORKLOG_2026-11-30.md`, "Third pass". No engine formula,
data file or contract rule changed. Code editing was done sequentially by one lead (the changes
overlap in `ui.js` and `app.css`); only the audits ran in parallel.

### Crew list and rate tiers
- Sort-fade regression test (PL3, select / deselect, sort round trip). The bug was already fixed in
  this copy; the test fails if the fix is reverted (checked). "Set aside" now reads as a labelled
  status, not a fade alone.
- Rate readout shows the year's real range at the slider ends (FY2026 $47.93–$89.00, FY2025
  $51.00–$67.15). Default lower limit kept at "none" (a $55 floor would hide the whole #1 group).
- Tier names and edges come from one table (`TIERS`): Under $59.50 · $59.50 to $60.99 · $61.00 to
  $62.99 · $63.00 and up, with an info note giving each year's counts and the rationale.

### Shared workspace
- Info notes open on click or Enter only, one at a time, and close with Esc (focus returns),
  an outside click, scroll or resize. No hover tips anywhere.
- The field card folds away when a panel opens (the saved preference is untouched); its title
  keeps "kept / total crews · PL · year".
- Panel size: Compact / Standard / Expanded (S M L), arrow keys, remembered; Expanded only where
  it fits.

### Planner by subject
- Three subjects: the open **crew**, its **company** (audit), a **test crew**. A real crew is ranked
  in the market as it is or without sister crews you tick; it is never "new" or "joining".
- Test crew: New company / Joins a company / Replaces crews, each with what it changes, and a
  company picker (home company by default), so Overlap works without visiting Coverage.
- Four questions, one line each, Run first; "Possible bases" now tests the crew's current rate,
  so it agrees with the Rate table at the current base.

### Coverage and company audit
- "Map dots: All crews / Only analyzed crews" no longer rebuilds the panel (it jumped to the top on
  every click), says why when no crew is ticked, and keeps the open crew's dot.
- "Low-cost area" renamed **Crew coverage** in everything a user reads (ids and saved keys kept).
- Company audit names its scope, draws its cells (one crew only / shared by 2+), and outlines a
  crew's unique (solid) and shared (dashed) cells on hover, focus or click.
- Tier chips show ticked / total and expose pressed / mixed / not pressed.

### Test crew and site finder
- Rate control: − / + by $0.25 (Shift $1), typed value, slider over both years' span with the
  median marked; held to $35–$100 with a note when a value is changed (was a silent $1 floor and
  no ceiling). Standing: "#N of M (tied with k)", tier and distance to the next, base cost,
  share of crews it undercuts, and "was #N" after a change. Focus stays on the control.
- Finder table: town (from the address) with distance under it, "Passes to", share at the
  cheapest rate, going rate nearby, definitions behind info dots. Category fix: a site passing
  only in the bottom third was labelled "mid-range".
- Candidate sites are coloured rings with a halo in a pane above the crew dots (they sat under
  them and could not be seen).

### Rate map, Compare, Local rates
- Cliff list: one summary line, Raising (losses first, then largest) and Cutting groups, five each
  then "Show all", a size bar per row. A row lists every crew crossed, moves the slider to that
  rate and pans the map; hover and focus flash its cells. Slider, map diff and hover kept.
- Compare: an Overview above the tabs (both years' rates on one axis, counts that open their list,
  same-slot pricier / unchanged / cheaper, largest moves that find the crew). Lists unchanged.
- Local rates: the legend keeps "Avg rate of cheapest 15 available" and its colour ramp; the rest
  is a bar at the bottom-left counting the cells at each rate in the map's colours, with the
  $58 / $64 scale ends marked; hover or focus a bar to outline its cells. The colour scale itself
  is unchanged (see WORKLOG for why).

### Tests
- ui-flows 75/75 (was 60 in this README; 70 before workstreams 5–6), coverage 72/72, compare 9/9,
  IMSR fixtures 4/4. One old test changed meaning on purpose: the test crew's $1 floor is now
  $35–$100, as asked.

## 2026-11-30 (second pass) — Answers first, for a new user

A product-quality pass after the review below: what a new user sees first, answers before
mechanics, results compared with the current state, and honest empty, small and failed states.
The brief and evidence are in `WORKLOG_2026-11-30.md`. No engine formula changed.

### Starting and finding things
- **Start panel** ("What do you want to know?") opens with the map: what the product ranks, what
  a rank is not, what is data / calculated / assumed, and seven questions that open the right tool
  already pointed at the home company. The brand title reopens it; it can be turned off.
- **Help** opens with a plain intro (acronyms spelled out), a contents list, Quick start before
  Data sources.
- **Keyboard:** skip links to search and to the map tools; ↓ from search moves into the results
  and Enter opens the first; a page heading for screen readers; the crew fly-to respects reduced
  motion.

### Answers before mechanics
- **Company panel: Competitive position.** On demand (about 0.25 s per crew), which crews rank
  top-20 somewhere and which nowhere, with top-20 / top-10 cell counts (Torres FY2026: 10 of 26;
  341 cells together). Same cell math as Coverage; scope stated.
- **Incident:** the home company's best crew with its gap to #1 in dollars (whole assignment and
  per day); "N crews within 6 h" instead of "available" when a time limit hides rows; an empty
  state when the limit hides everyone; a note when the pin is outside the US land outline; Dist
  and the mobilization buffer explained; company under the crew ID so Cost is always visible.
- **Compare:** the home company pinned at the top of the company table with a one-line summary;
  FY2025's provenance in the header; plainer labels.

### Compared with now; small bases
- **Possible bases** pins the crew's current base first, adds a "vs now" column and a one-sentence
  answer; reading notes fold away; the table scrolls inside the panel.
- **Rate map** opens on the current rate (it opened on the top of the range).
- **Small bases:** below an index of 5 (rate map) or 10 cells (cost gap, overlap) results show
  counts or differences, not percentages ("+3223%" from a 0.5 index is gone). With no held cells
  the cost gap says so instead of showing "—" and "0 · 0%".
- **"Settings changed since this run"** now also fires when the tool's own inputs change (band,
  share, rate range, radius, sweep range, cost-gap threshold).
- **Overlap** no longer says "competing as itself" above a result computed for the crew's company.
- **Cancel** on the progress chip stops coverage, low-cost area, local rates and every Planner run.

### Advice and jargon removed
- Removed: "raise the preparedness level", "an opening for premium entry", "strong position".
- Renamed in legends and panels: Company / Two-company moat → Coverage; Footprint score → Area
  index (relative); Lose-rate surface → the rate at which each cell drops out; siblings → sister
  crews; DDL → Home base; Base cost marked as calculated; "(persisted)", "exact engine, chunked",
  "≈ N cost calculations", "Sit-rep (exp.)", "Hypothetical DDL" replaced.

### States
- **Data loading:** each year is loaded and checked on its own. If FY2025 is missing or damaged
  the app opens with FY2026, switches off the year toggle and Compare, and says why. A missing,
  unreachable, invalid-JSON, empty or malformed active-year file gets its own message.
- **Offline basemap:** local region outlines are drawn so the map is still readable.

### Presentation
- Filled accent controls meet AA (white on #2563eb, 5.2:1).
- 12 px floor for body text, hints and tables (`--text-sm` 11 → 12 px).
- Toolbar fits on one line per group at 1100 px; tablet portrait (761–900 px) opens with the crew
  list folded and the toolbar clear of the workspace column; a larger toast close target.

### Tests
- `tests/ui-flows.test.html` 54 → 60: Start panel, rate-rank ties, company position (10 of 26),
  incident gap / empty / off-land, Planner input-change flag and rate-map default, Cancel.

## 2026-11-30 — Truthful rankings and plain language for business users

A review pass aimed at operators, planners and executives. Details, evidence and the open
questions are in `WORKLOG_2026-11-30.md`.

### Ranking engine (`dispatch.js`, `planner.js`, `map.js`)

- **One tie rule.** Before: the incident table ranked by sort position (equal costs got different
  numbers in crew-ID order) while the low-cost area used "1 + strictly cheaper" (the subject won
  ties). Now every surface uses competition rank: equal costs share a rank, and the incident
  table marks ties with `=`. Why: the research brief says ties are settled by a drawing, so no
  crew should be shown ahead of an equal one.
- **Availability as a rate threshold.** Before: the PL cut removed a share of the field after
  sorting, split crews with equal rates by ID, and moved by one crew depending on which crew was
  selected. Now `thinCutoff` turns the share into a threshold computed from the real field (test
  crews and rate what-ifs never move it), tie groups are kept or set aside whole, and the result
  does not depend on order or selection. FY2026 PL3 keeps 628 of 880 (was 616). The analyzed crew
  is always kept.
- **Overlap** judges sister crews as if the subject were absent (it used to rank them against a
  field that still contained it). Two-company coverage ranks each company over its own field
  (it used to exempt both). The Planner's market includes a placed test crew.
- **Cost gap $/day** divides the whole-assignment gap by the 8 days of the assignment (it divided
  by 14, the shift hours under the brief's reading, understating every figure by 43%). The $250
  "thin" default was not changed and now flags fewer cells.
- Formula labels: 14 = hours per shift, 8 = days per assignment (per the brief; the product, and
  every cost, is unchanged). The clause text is not in this copy, so the formula is marked
  unverified.

### What the screen says

- The Field card is the **Availability assumption**: "all crews available" by default, scenario
  buttons described as an uncalibrated stress test, and how many crews are set aside below what
  rate. The crew list dims and counts those crews; the incident panel says where the home company
  stands or why it is missing.
- Plain names: Test crew (was Hypo DDL), Low-cost area (Moat), Local rates (Rate desert), Cost
  gap (External-threat cushion), Rate table (Headroom / optimizer), Overlap (Redundancy), Main
  competitors (Threats). The rate question is "How does its rate affect its standing?" and no
  tool is described as a price or site recommendation. Site groups are descriptive.
- Rate table: the answer's position on the tested range ("≥" at the top, a clear "none pass"),
  a grid that follows the crew's rate, and the current rate always tested.
- Help opens with "what this can / cannot tell you" and a data-sources list; terms rewritten for
  the new model. Crew panel flags city-centre geocodes and same-rate crews. Coverage shows cell
  counts (and only / only / both for two companies) instead of a unitless score, and offers the
  home company in one click.
- IMSR: future or impossible report dates count as out of date; out-of-date levels are drawn
  faint and labelled; a file that fails to load says why on the Field card.

### Tests

Engine 72 (was 64), UI flows 54 (was 50). Changed expectations are commented with the reason
(kept count ≥ nominal with whole tie groups; ranks non-decreasing with shared ranks only for equal
costs; the sweep cliff moved 2.87 → 3.04 because PL3 now keeps the $59.25 tie group).

## 2026-11-29 — Planner: one question at a time, and no panel opens on its own

The owner's report: from Coverage, adding a hypothetical crew sets off a chain — the
Hypothetical DDL panel, then the Planner with redundancy, company audit, sweep, cushion and
optimizer all on offer — and it is confusing at first sight; the tools should be assessed for
overlap. Navigation and wording only: every tool, input and result is computed exactly as
before, and `dispatch.js`, `planner.js`, `cushion.js`, `sweep.js` and `config.js` are untouched.

### Why panels opened by themselves

- Every panel's render function also un-hides the panel. Placing, re-rating or cancelling a
  hypothetical always re-rendered the Hypothetical DDL panel, so it opened whether or not
  anyone had asked for it. From Coverage, "Add hypothetical crew" switched to that panel
  outright.
- A flag meant to bring the Planner back after a placement started there was not cleared when
  the placement was cancelled with Esc, so a later placement from anywhere else could pull the
  Planner to the front.
- Now: a placement started from Coverage or from the Planner **stays in that panel** (a message
  says to click the map; the button shows the armed state; Esc cancels and opens nothing). The
  Hypothetical DDL panel is refreshed only if it is already open. The flag is gone.

### The assessment (110 FY2026 crews, every eighth by rate rank, at PL none and PL3)

- **Optimizer and Sweep answer the same question.** Asked the same thing ("highest rate that
  still makes top-10 at half the sampled places"), the two rank crews identically (r = 0.98)
  but the Optimizer's rate is higher in 160 of 162 cases and never lower, by $1.50–$1.60 on
  average. The only cause is the area: 200 mi around the base against a fixed 350 mi. Two tools,
  two different "safe rates", no explanation on screen.
- **The crew panel's competitive radius and rate sensitivity are single rows of the Optimizer**
  (same function; an existing engine test pins that).
- **The Cushion is rarely informative.** It measures the gap to the *cheapest* outside
  competitor, so it is above $0 only where the crew undercuts every other company. It was above
  $0 in a quarter or more of the held cells for 2 of 110 crews at PL none and 25 of 110 at PL3.
  Its other output, the main outside threat, is also in the crew panel's threats table and in
  the Sweep's "crossed" column.
- **Most crews have nothing to map at PL none.** 71 of 110 were top-20 in no cell within 350 mi
  (37 of 110 at PL3). For them the moat, sweep, cushion and redundancy come back empty, and
  nothing said so before they were run.
- **The Company audit has no subject.** It is redundancy for every crew of a company and reads
  the same footprints the Coverage overlay draws, yet it sat inside a panel built around one
  crew. The Finder is the Optimizer at 40 nearby sites — a different question (where).

### What changed

- **Three questions instead of five tabs:** *What should it charge?* · *Where could it be
  based?* · *Does it add new ground?* One is on screen at a time. The rate question has three
  views — **Headroom** (optimizer, the default), **Rate map** (sweep), **Margin** (cushion).
- **"Competing as …"** replaces the Scenario block: one sentence ("a new company, against the
  market as it is" / "an addition to Torres Contracting (26 crews)"), with the three-way choice
  behind **change**. The test settings (band, share, rate grid, radius) are one line the same
  way. A hypothetical added to a company from Coverage starts as an addition to that company.
- **Where the crew stands**, under its name, before anything is run: "top-20 in 182 of 415 map
  cells within 350 mi (top-10 in 91)" — the same count the Margin view reports. When it is
  zero the panel says the map views will be empty and points to Headroom.
- **The hypothetical is handled in place:** rate, Move it and Remove in the Planner's crew card;
  Coverage gained "Price or place it in the Planner".
- Headroom results explain the $1.50 gap to the Rate map; the Margin view says when it is
  meaningful.

### Left for the owner (each would remove or change something)

- Fold **Headroom into the Rate map** as one rate tool with one radius. The numbers above say
  they are one analysis at two radii.
- **Retire the Margin (cushion) view**, or keep it only for crews that are cheapest somewhere.
- Move the **company audit** into the Coverage panel, where the company is chosen.
- Fold the crew panel's **competitive radius / rate sensitivity** into Headroom, or the reverse.

### Checks

- `tests/ui-flows.test.html` 50/50 (three new checks, two rewritten for the new layout),
  `tests/coverage.test.html` 64/64, `tests/compare.test.html` 9/9, IMSR 4/4.
- Not verified: Safari / Firefox, a real phone, the Planner at phone width by eye.

## 2026-11-29 — Rate chart on one axis, Layers group, and saying when the map is narrowed

Three things the owner found confusing in the hybrid interface. Display only: no cost, rank,
thinning or data file changed, and a given $ range still passes exactly the same crews.

### "Crews appear when I click the desert and the wildfires, and stay after Wildfires is off"

- Traced: a click on a fire icon starts an **incident** at that fire, and an incident limits the
  map to its 30 lowest-cost crews. A fire incident has no pin of its own; turning Wildfires off
  did not clear it; and the one note that explained it sat inside the map key, which every
  overlay legend (Desert included) replaces. So the map showed 30 unexplained crews near a fire
  that was no longer drawn.
- Now: a fire click says so in a message ("Ranked every available crew for the X fire. The map
  now shows only its 30 lowest-cost crews…"). The note is its own box above whichever legend is
  up, names the fire, and has a **Clear incident** button. Turning **Wildfires off clears an
  incident that came from a fire** (and says so); a pin you dropped yourself is left alone.

### Rate chart

- **One axis for both years.** The slider and the chart span the widest range of the two years
  ($47–$89) whichever year is on screen, and bar heights share one scale. FY2025 used to draw
  as 17 wide bars on $51–$68 and FY2026 as 42 thin ones on $47–$89, so two similar
  distributions looked nothing alike. A rate limit set in one year now carries over as set
  (it used to be clamped into the other year's range and restored on the way back).
- A **tier strip** under the bars marks the four rate tiers at their true dollar positions, and
  the tier chips moved into the same card, so bars, chips and map dots are read off one scale.
- The **floating tier chips** that sat over the map while the sidebar was hidden are gone (the
  map key carries the tier colours); the Field card moves up into their place.

### Toolbar

- **Layers** (was "Live") now holds **Zones, Wildfires, Alerts** — the boundary layer and the two
  live feeds. **Overlays** keeps the analysis surfaces: Moat, Coverage, Desert, Compare.
- **Fire filters is no longer a toolbar button.** A small options row appears under the toolbar
  while Wildfires is on (the pattern Zones and Alerts already used) with the **Filters** button
  and its active-filter count. Opening the filters with `F` while the layer is off turns the
  layer on; turning the layer off closes them.
- **Zones is still exclusive with Moat / Coverage / Desert** (its polygons and their cells would
  lie on top of each other and fight for clicks). That used to happen silently; now a message
  says which one was switched off. Making Zones truly independent would mean reworking the
  overlay state and is left as an option.

### Checks

- `tests/ui-flows.test.html` 47/47 (three new checks; the rate-cap check now expects the cap to
  carry over unchanged), `tests/coverage.test.html` 64/64, `tests/compare.test.html` 9/9, IMSR 4/4.
- Not verified: a click on a real fire icon (the live feed returned no fires while testing; the
  path was driven through the same handler by a test hook), Safari / Firefox, a real phone.

## 2026-11-29 — August audit follow-up: the last open items

The 2026-08-03 audit listed three bugs and about twenty smaller items. Checked against today's
code, all three bugs and nearly every smaller item were already fixed by the 09-20 and 11-14 / 15
entries below. This closes what was left. **Display, comments and tests only** — no cost, rank,
thinning, filter or data file changed; `dispatch.js`, `planner.js`, `cushion.js`, `sweep.js`,
`config.js`, `map.js` and `index.html` are untouched by this entry. Written while the Compare
entry below was being built in the same folder; the two were agreed between the sessions first
and tested together at the end.

### Fixed

- **Unavailable controls lit up under the pointer.** Six hover rules did not leave out controls
  that are switched off, and each out-ranked the rule that grays them. Measured before the fix:
  Moat with no crew selected went from muted text on no fill to full-strength text on the hover
  fill; "Sit-rep (exp.)" with no current report went from muted to full-strength text; a disabled
  plain or primary button changed its border colour; a locked PL preset had the same rule. They
  now keep their resting look, and still say why they are unavailable when clicked. (`css/app.css`:
  `:where(:not([disabled], [aria-disabled="true"]))` on `.btn`, `.btn-primary`, `.btn-gold`,
  `.pl-btn`, `.seg-btn` and the toolbar-group hover rules. `:where()` adds no weight, so no other
  rule wins or loses differently than before.)
- **The cushion legend left out the safest colour.** Cells are painted red → amber → lime → teal
  up to 4× the thin threshold and on toward sky up to 6×, but the bar stopped at teal — the sky
  the legend's own sentence calls "the safest cells" was not on it. The "thin" label also sat in
  the middle of the bar, about a sixth of its length away from the amber it names. The bar now carries
  all five colours and four ticks sit under them: `≤$0`, `$250 thin`, `$500`, `$1,500+` at the
  default threshold (`$10k` style from $10,000 up). What is painted on the map is unchanged.

### Decided from what the code is for (the audit had left these as questions)

- **`valuation.js` stays, stays un-wired, and is now tested.** It is the plan's Step-1 definition
  of the area-basis accounting, and later steps cite its `marginalValue`. The shipped tools do not
  call it because they fold the same accounting from ranks the overlays have already computed;
  calling it would rank every cell a second time. Routing every tool through it would be a wide
  change to scoring code for no change on screen, and deleting it would lose the one written
  definition (the file has never been committed). So it stays the reference, and five engine tests
  now recount its figures through the functions the app itself calls: `score` equals the sum of
  `computeCrewFootprint` scores cell for cell (both years, PL none and PL3); with `landMask` it is
  the on-screen moat domain; `companyScore` counts every union cell once at the company's best
  rank, as Coverage does; `marginalValue` is never negative; the weight tables swap without
  touching a rank. Its header claimed every tool scores through it — corrected. Revert: delete
  `valuationTests` in `tests/coverage.test.js`.
- **Sweep keeps red / amber / green for a cell's fate.** The plan specifies it (Step 3), `sweep.js`
  holds the single definition later steps must import, and crew dots are grayed while it shows, so
  only one red–green scale is on screen. The blue–orange pair is for the difference between two
  runs (moat pin, year compare), which is a different thing from a fate.
- **Light theme: `--surface3` stays darker than `--surface2`.** The comment said hover is "always
  one step brighter". That is the dark theme. The rule both themes follow is "one step further
  from the panel surface"; a brighter hover on a white panel would fade into it. Comment corrected,
  and a check now pins the order in both themes.
- **Esc in the search box keeps leaving the field; it does not clear it.** The audit asked for
  clearing. The behaviour written into the keyboard handler since 09-20 is that Esc leaves a field
  and the × clears it, so one key never throws away what was typed. Request withdrawn.

### Tests

- `tests/coverage.test.html` 59 → 64 (the five `valuation` tests). They passed on first run, so
  they were also run against a copy with the fold deliberately broken (worst rank per cell, mask
  ignored): three of the five failed there, as they should.
- `tests/ui-flows.test.html` three more checks: unavailable controls keep their resting look
  (a script cannot hover, so the check re-issues the stylesheet with `:hover` as a class — the
  real cascade — over every unavailable control on screen plus one of each button family); the
  surface tokens step the same way in each theme; at every point along the cushion bar the colour
  shown is the colour the map paints for the value the ticks give there. The first and third
  failed before their fixes.

### How it was checked

- The morning's files plus only these changes: 64/64, 43/43, IMSR 4/4. Then the whole folder as
  it stood at 22:43 with the Compare work in it: 64/64, 44/44, compare 9/9, IMSR 4/4.
- A real pointer over Moat with no crew: it stays gray; Desert beside it lights up.
- The legend at thresholds of $250, $1,000 and $5,000: ticks under their colours, none touching.
- **Not checked:** Safari and Firefox (`:where()` needs Safari 14 / Firefox 78, older than the
  `:has()` the stylesheet already relies on); the legend ticks in the dark theme by eye; a locked
  PL preset in the running app (it needs a same-day IMSR report — the check uses a stand-in button).

### Seen and left alone

- `runSweep` keeps an unused `held` set on every step (memory only, no effect on results).
- `.dossier-btn` is 10 px text on a control; the token note reserves 10 px for fine print.
- The marks in four panel titles and two buttons (⚲ ▦ ⧉) are text characters, not inline SVG.

## 2026-11-29 — Compare years: companies by rate ladder, not by crew ID

The owner's observation: in Compare, crews "move" from a very low rate to a very high one while
keeping their ID, and the by-ID reading is misleading; what matters per company is how its
cheapest crews and its most expensive crews did. The data agrees.

### What the two crew files show

- **A crew ID is a contract slot, not a fixed crew.** Of the 721 IDs present in both years, 273
  are still at the same home base. 448 sit more than a mile from where they were, 325 of them
  more than 100 miles. No ID changed company (58 look as if they did only because 13 companies
  were renamed). A company keeps its IDs and re-issues them across its bases and rates.
- So "T2C232: $66.55 → $58.75" is two different crews that happened to carry the same number.
- Torres Contracting, read by ID: its 18 held IDs changed $4.24 on average. Read as a ladder
  (rates sorted, position by position): $1.56. Cheapest third $58.39 → $58.97, median
  $61.43 → $60.25, priciest third $65.68 → $67.30, with 18 → 26 crews.
- Whole field: cheapest 10% $58.70 → $58.25, median $61.90 → $60.50, priciest 10%
  $66.50 → $68.77. The ladder stretched at both ends.

### What changed (comparison only — it has never fed a ranking, and still does not)

- `js/compare.js`: each company now carries a **rate ladder** per year — cheapest crew, mean of
  the cheapest third, median, mean of the priciest third, priciest crew, spread — and the
  change at each point; how many of its crews are at or below the field's 25th-percentile rate
  (and at or above the 75th) each year; and a check of the by-ID reading against the ladder
  (`reshuffled` when the IDs it kept changed at least twice as much as its ladder, and at least
  $1 — nine companies). Each held ID is flagged `stayed` (same company, within 1 mile of its
  FY2025 base). A whole-field ladder is returned too. Companies are still bridged across years
  by the majority of their IDs: that vote agrees with the name in all 93 cases where the names
  match and catches the 13 renames a name match misses.
- Compare panel: **Companies · rate ladder** is the first tab and the default. Columns: crews,
  cheapest third, median, priciest third, crews in the field's cheapest quarter, and the
  crew-ID check; sortable; a click opens the company's two ladders as a chart. The **Crew IDs**
  tab says what an ID is, lists the 273 same-base IDs first, and has a switch for the 448
  re-used ones and for all.
- Map dots in Compare: only an ID at the same company and base gets a cheaper / pricier colour;
  a re-used ID is a small gray dot.
- Help text and the Compare tip say the same. New `tests/compare.test.html` (9 tests: ladder
  arithmetic; shuffling which ID carries which rate leaves a company's ladder exactly unchanged
  while the by-ID figure jumps; the 721 / 273 / 448 / 325 counts recounted from the files;
  Torres recomputed by hand; every company's counts). One new check in `tests/ui-flows.test.html`.

### Not done / worth knowing

- "Same base" is a distance test (1 mile). 456 FY2026 crews were geocoded afresh; only 9 IDs
  fall between 0.1 and 1 mile, so the threshold is not sensitive.
- The zone roll-up was already by zone median, not by ID, and is unchanged.
- The ladder compares prices. It does not yet say how a company's cheap end *competes* (its
  footprint on the map) in each year; that would mean running coverage for both years.

## 2026-11-15 — Hybrid interface: the chosen parts of the UI v2 preview, in this app

The owner compared this app with the separate `t2c-dispatch-map_UI-v2` preview and asked for a
considered hybrid. Nothing was copied over from the preview: its `ui.js` / `map.js` date from
2026-09 and do not have the fixes in the two entries below, so the chosen ideas were rebuilt here.
**Display only** — no cost, rank, thinning, filter or data file changed; `dispatch.js`,
`planner.js`, `cushion.js`, `sweep.js`, `config.js` and every data file are untouched.
`tests/ui-flows.test.html` is now 40/40 (9 new checks); `tests/coverage.test.html` still 59/59.

### What came from UI v2

- **Navy brand bar** with the two-line "Dispatch Intelligence" title.
- **Home company card** under the search box, and with it a small **company panel** (rate range,
  median against the field, crews per tier, crew list, buttons that filter to the company or open
  Coverage with it). A crew panel's company name opens that company; any company panel has
  **Set as home**. Home crews carry a violet ring on the map and a violet mark in the list.
- **Rate chart** above the hourly-rate slider. Changed from the preview to be easier to read: a
  linear scale (the preview used a square-root scale, which made a 3-crew bar look a third as tall
  as a 100-crew bar), bars stacked in the exact tier colours (the preview coloured a whole bar by
  its majority tier), a $10 axis, and the bars sit exactly above the slider positions.
- **Cleaner crew rows**: crew ID and zone on one line, company under it, the rate as plain
  tabular text. The tier is carried by the dot; 880 coloured rate pills are gone.

### What stayed from this app

- The **top-right toolbar** (Drop Incident, Analyze, Overlays, Live) is unchanged.
- The **crew list stays on screen**. In the preview a tool page replaces the list, so picking a
  different subject for the Planner means Back → pick → return. Here the list is the picker.

### What is new in both

- **Contract year** has its own labelled strip under the title, next to the crew count it
  changes ("FY2025 | FY2026 · 880 crews"), and left the Field card. In the preview it was two
  unlabelled chips beside the title.
- **Field card** is PL only, and says what PL does in crews: each level shows its share
  (PL3 70%), a meter and "616 of 880 crews · 264 lowest-cost set aside" (the same arithmetic as
  the engine's global thinning; checked against `thinFieldGlobal` in the tests). The preview's
  60-px rail hid all of this behind hover titles.
- **Workspace: one panel at a time.** The dock used to stack every open panel in one scrolling
  column. Now one shows; a tab row appears when two or more are open; `Esc` closes the one in
  front and the one used before it returns. Exceptions written into the code: with the Planner
  in front, picking a crew changes the Planner's subject and keeps the Planner there (the crew's
  tab pulses); a hypothetical placed from the Planner returns to the Planner; the Planner and
  Hypo DDL buttons bring an open-but-hidden panel forward instead of closing it; the crew
  panel's incident badge goes back to the incident list. The year-compare table now starts to
  the right of the workspace instead of covering it.
- **Planner tools grouped by question** — "What to charge" (Optimizer, Sweep, Cushion) and
  "Where to base" (Finder, Redundancy) — with one sentence saying what the chosen tool answers.
  All five tools, their inputs and their results are unchanged.
- **Help tips** on 12 controls (contract year, hourly rate, PL, filter intensity, thinning, and
  the Analyze / Overlays buttons): a short note condensed from the glossary, shown on hover
  after a pause and on keyboard focus; underlined terms also open on click or tap. The native
  `title` tooltips on those controls were removed so the two do not double up.
- **Rate desert keeps the crew dots' tier colours.** They were grayed there on purpose (one
  red–green scale at a time), which holds for the moat, coverage, cushion and sweep — those colour
  by rank. The desert colours by rate, the same thing a dot's tier shows, and gray dots read as
  "crews switched off". Dots are now tier-coloured with a dark edge; the legend explains what a
  dot means there and has a Rate tier / Gray switch.
- "Group nearby dots" moved from the filter stack to a footer under the list (it is a map display
  option, not a filter).

### Left for the owner

- **Planner scope.** Kept all five tools. Optimizer, Sweep and Cushion all answer "what should
  this crew charge" from different samples (a radius disc and a band threshold; a 350-mi lattice
  and area; $/day per held cell), and the crew panel's own rate sensitivity is a fourth. Whether
  to fold Optimizer into Sweep, or move the Company audit out of Redundancy, is a product
  decision and was not made here.
- The preview's company "crews strip" along the bottom of the map, zone-position chart, search
  drop-down, saved preferences (year, PL, basemap) and bundled fonts / map libraries were not
  brought over.

### Not verified

- A real mouse hover (the tip was driven by a synthetic pointer event and by click), Safari /
  Firefox, a real phone, a screen reader.
- Live wildfire / alert layers were not exercised in this pass.

## 2026-11-14 (second pass) — Open model questions settled, three code reviews, more fixes

The owner's instruction for this pass: keep testing, fix what turns up, and decide each open
question from what the code is for. The NICC cost formula, the ranking rule, tie-breaking and PL
thinning are still untouched. Three things below DO change numbers on screen and are marked
**(numbers change)**. `tests/coverage.test.html` is now 59/59 and `tests/ui-flows.test.html` 31/31.

### Decisions on the questions left open in the entry below

- **Radius simulation now counts US-land points only (numbers change).** The sample grid fills the
  whole circle, so for border and coastal crews part of it lay in Canada, Mexico or the ocean and
  still counted — places no dispatch happens, where the crew looks strong only because inland
  competitors are far away. FY2026 at 200 mi: 605 of 880 crews had such points (about 21 of 100);
  T2C967 (Columbia Falls MT) read top-10 54% and is 32% on land. The moat, coverage, cushion and
  sweep were already cut to US land; the radius sim, rate sensitivity and the planner's optimizer
  and finder now use the same domain (`zoneSamplePoints`). Inland crews are unchanged. The result
  says how many points were left out. One-line revert: `ZONE_SIM.landMask = false` in `config.js`.
- **Cushion in Add / Replace: the company you are joining is not a threat (numbers change for a
  hypothetical).** A hypothetical added to a company had that company's own crews counted as its
  "external" threats. They now count as siblings, as the sweep already treated them. Real crews
  analysed inside their own company are unchanged; the 2026-07 ruling (sibling = same company)
  stands.
- **Two companies selected in Coverage: "the company" is one of them.** The planner used the whole
  selection as the company, so the rival's crews were exempt from thinning, counted as ground
  "already covered", and could "inherit" a cell as a sibling. The scope is now the subject's own
  side (the hypothetical's assigned company; company A for an outside crew) and the panel says so.
- **Finder's rate-desert figure = the overlay's (numbers change slightly).** It scored the site's
  single point; the overlay scores a 1° cell over four points — up to ~$2/hr apart at the same
  place. The finder now reads the overlay cell the site sits in.
- **Left as they are, on purpose:** the selected crew wins exact cost ties (written design: the
  subject is the hypothesis); in a probe sweep only siblings that survive PL thinning can inherit
  (a committed crew cannot take the dispatch); `bandScore(10)` is 0.703 not 0.70 (no behaviour
  depends on it and every area score would shift); IMSR stays "stale after 1 day" (the browser
  cannot tell a weekly off-season report from a broken refresh, so it fails safe to the PL preset).
- **Not touched — needs a source document:** FY2025 crews T2C087 and T2C222 (zone name and zone
  code disagree). **Still the owner's:** committing the IMSR extractor fix together with
  `js/imsr_live.js`. `valuation.js` is still imported by nothing; the README now says so.

### Wrong numbers or wrong state shown

- **A cliff right at the current rate was hidden.** The sweep inserts the current rate between two
  grid points, which split that one step into two shorter ones, each under the threshold (T2C232
  at PL3: −1.5% and −1.4% for a −2.9% step; 73 FY2026 crews at PL4). That step is now judged whole.
- **Sweep cut off the rate increases it exists to test.** Past 120 steps the grid was truncated
  from the top (a $0.05 step swept a $60 crew only up to $59.95). The step is now widened so the
  whole band is always covered, and the panel says what step was used.
- **Cliffs that "cross —, lose 0 cells".** A drop caused by slipping rank inside the band named no
  competitor and no region. It now names who was crossed and where. Steps below the current rate
  are worded as what a rate cut would win, and a crew with no area at its current rate is measured
  against its peak instead of printing "−0.0%".
- **Lose-rate surface never showed red.** Its colours started at −10%, but a held cell can only be
  lost above the current rate. The scale now starts at the current rate.
- **Results stayed on screen, unflagged, after the scenario changed.** Optimizer, finder, cushion
  and sweep results now name the scenario and company scope they were run under and show "settings
  changed" when the scenario, scope or replace list differs.
- **Dossier said "not a threat" / "not crossed" when it was.** It read the 8-row threat table and
  the cliff list instead of the full results. It now reports the exact share and every crossing.
- **Redundancy called a crew with no competitive footprint "high overlap".** It now says the crew
  is top-20 nowhere; the company audit lists such crews last.
- **PL wording ignored the intensity slider and sit-rep** in the preset line, incident subtitle,
  moat tooltip and the radius sim's "PL @ run" cell.
- **Closing the crew panel during an incident left the table ranked around the closed crew.**
- **Radius-sim results were not refreshed when the hypothetical changed the field.**
- **Year switch with a hypothetical placed could serve cached moat / desert / coverage cells that
  still contained it.**
- **A rate cap set by hand was lost on a year round trip** ($70 in FY2026 → FY2025 → back).
- **Wildfire filter "Lightning" matched nothing** — the feed calls those fires "Natural". Unticking
  every State or GACC box showed all fires instead of none.
- **Rate desert drew nothing along the 49° border** and skipped 45 other border / coast cells that
  contain US land (75 cells in all; 902 are now drawn).
- **Replace list survived a year switch** (crew ids repeat across years) and could include the
  subject itself. **Sweep region labels** (NE / E …) ignored that longitude degrees are shorter
  than latitude degrees. **Finder "Premium"** was unreachable on a truncated rate grid.

### Things that broke or got stuck

- An overlay button pressed while a planner tool was computing was wiped when the tool finished;
  two jobs sharing the progress chip could hide it for each other.
- Coverage "only analyzed crews" with the company cleared blanked the map with no switch to undo it.
- Finder dots were painted over (and made unclickable) by any overlay switched on afterwards.
- Home bases a few yards apart drew one dot on top of the other; the hidden crews could not be
  opened from the map. A click now offers every crew at that spot.
- Every recompute (PL, slider, one crew tick) re-framed the map to the whole moat or footprint.
- A hypothetical priced outside the year's rate range never appeared in the crew list.
- A tab left open past midnight kept "sit-rep" selected after the report went stale; the IMSR age
  was counted in UTC days (a day early in US evenings); the IMSR file load could hold up start-up
  with no time limit; IMSR text reached the page unescaped.

### Usability

- Finder rows show each site's street address (the host-unit name alone repeated).
- The crew-overlap chooser says when crews come from neighbouring home bases.
- Planner context line shows the crews actually in the field ("616 of 880 available").

### Not verified / not done

- Not run in a browser by hand: the alert-polygon ordering fix, the wildfire status change, a real
  pin drag, Safari / Firefox, real phones, a screen reader, true offline use.
- Known and left: the wildfire icon set is not re-fetched after a failed first load; a filter
  change while a feed request is in flight may leave the button's spinner on (not confirmed).

## 2026-11-14 — Logic audit and usability pass

Code audit (engine, planner modules, IMSR pipeline) plus browser testing at 1440, 1280, 1024 and
390 px in both themes and both contract years. The NICC cost model, ranking rules and PL thinning
are unchanged. One engine line changed (below); everything else is UI, map layer, help text and
tests. `tests/coverage.test.html` is now 41/41 (33 before + 8 new) and the new
`tests/ui-flows.test.html` drives the real app through 22 checks.

### Wrong numbers or wrong state shown

- **A what-if at a crew's own rate changed its rank** (engine, `dispatch.js` `baseCostFor`). The
  data files store the exact base cost (131801.6); recomputing it in floating point lands a
  trillionth of a dollar off for 108 FY2025 / 183 FY2026 crews. A what-if copy of the crew was
  therefore a hair dearer than the real crew and lost every exact cost tie to its same-DDP,
  same-rate neighbours. T2C216 (FY2026): rate sensitivity at an **unchanged** rate reported top-10
  70% → 45%; the planner's rate sweep, optimizer and finder started from the same wrong baseline for
  affected crews. `baseCostFor` now removes the floating-point noise (rounds to a millionth of a
  dollar) and equals the stored value for all 1,682 crews. No formula, rank rule or tie rule changed.
- **Clicking a crew dot during an incident moved the incident.** After a pin was dropped the cursor
  went back to normal but the map stayed armed, so a click meant to inspect a crew relocated the
  incident to that crew's home base. The map now returns to normal clicking once the pin lands;
  **Move pin** (or dragging the pin) relocates it, and Esc cancels a move without clearing.
- **Radius simulation run at a test rate was not labelled.** With a rate in the what-if box, "Run
  simulation" used it but the results looked like the crew's real standing. The button now names the
  rate it will use and the results carry a what-if note and chip.
- **"Tie rate vs #1 threat" could show a rate that loses.** It was rounded to the nearest cent under
  the words "charge ≤ $X to tie" (above the true tie in about 60% of cases). Now rounded down.
- **Sit-rep thinning could be shown as selected while the app was thinning by PL** (stale or empty
  IMSR totals). The option is now unavailable, with the reason, unless today's report can drive it.
  When it does drive thinning, the PL presets and slider are locked and every label, chip and the
  incident panel say "sit-rep" instead of the unused PL preset.
- **IMSR: regions with no level in the report looked like PL1** (default blue outline). They are now
  gray with a "no data" legend entry; popups and the incident block carry the "Nd old" flag; the file
  is fetched without the browser cache (a day-old copy could be served for hours after a pull); an
  empty or undated file no longer counts as loaded.
- **Planner sweep counted siblings that PL thinning had removed** ("29 siblings" when 20 could
  inherit). The label now gives both numbers.
- **Help text**: the rate-desert methodology still said "~6 sub-points" (it is 4); the Planner and
  Compare were not documented at all. Fixed, with a five-step quick start at the top.

### Things that broke or got stuck

- **Controls overlapped.** At 1440×900 the incident bar covered part of the Zones button; at 1024 it
  covered the PL bar and two toolbar rows. The map chrome is now two flex columns (settings card +
  panel dock on the left; toolbar, incident card, progress, messages and legend on the right), so
  the pieces cannot collide and the dock no longer depends on hand-tuned viewport offsets.
- **The Planner opened off-screen** under an open crew panel (only its header showed). Panels the
  user opens now scroll into view.
- **A hypothetical rate below $1** (typed, or −50¢ from $1.00) left the planner's Sweep tab unable
  to render. The $1 floor the box advertises is now enforced; the sweep step has the same 1¢ floor as
  the optimizer grid.
- **Selecting a crew in the first instant after load could fail** (fly-to on a map with no size yet).
- **Live layers failed silently.** If the wildfire or weather feed (or its plugin) cannot be reached
  the button now shows it and a message says so; unreachable basemap tiles get one message too.
- **Run-snapshot export** included whole crew objects despite its "summarized" note.

### Usability

- Field-settings card (PL, intensity, year, thinning) with a one-line summary; collapsible.
- Toolbar regrouped and captioned: Analyze (Planner, Hypo DDL) · Overlays (Zones, Moat, Coverage,
  Desert | Compare) · Live (Wildfires, Fire filters, Alerts). The incident card opens under its button.
- Sidebar: tier chips labelled as the color key, crew-list sort, "x of N crews" with Reset, an empty
  state that names the filters, hover labels on map dots, a default map key.
- Short status messages for things that used to happen silently (year switch and what it cleared,
  Moat needing a crew, a filtered list on a phone, unavailable layers).
- Keyboard and screen readers: the crew list is one tab stop with arrow keys and Enter; the 400+ map
  dots left the tab order; toggle buttons report pressed state; Help is a real dialog; icon-only
  buttons and unnamed inputs have names. Light-theme text colors that measured 1.9–2.9:1 (active
  labels, green/red deltas, gold and orange text) and dark-theme faint text (3.5:1) now pass 4.5:1.
- Small screens: tablet and phone layouts (see README "Screen sizes"). The theme choice is remembered.

### Not changed — for the owner to decide

(Most of these were settled in the second pass above.) Listed in the audit report: Cushion vs Sweep disagree on who is a sibling in Add/Replace; the subject
wins cost ties while unselected crews tie-break by numeric id (so a rank can shift by one on click);
the radius sim is not land-masked while the moat is; the finder's desert figure samples one point
where the overlay averages four; two FY2025 crews (T2C087, T2C222) carry contradictory zone fields;
`valuation.js` is not imported by anything; the IMSR extractor fix (0.3.0) is still uncommitted, so
the daily GitHub job keeps writing empty national totals.

## 2026-09-20 — Debug pass

Full code audit plus scripted browser testing (headless Chromium, every panel and mode, both
years, both themes). No change to the NICC cost model, PL thinning or ranking math — every fix
below is in the UI / map layer, the compare diff or the offline IMSR pipeline. The 33 engine tests
in `tests/coverage.test.html` pass before and after. Pre-change files are kept in the sibling
folder `t2c-dispatch-map_BACKUP_2026-09-20_pre-debug`.

### Wrong numbers or wrong state shown

- **Compare · "DDP moves" was inflated** (649 shown, 457 real). Addresses were compared as text,
  so punctuation changes between years counted as moves. Now a move means the location moved.
- **Planner results leaked across subjects.** Runs were matched on crew id only, so FY2026 results
  appeared under the same id in FY2025, and a re-placed / re-rated hypothetical kept its old
  results. Runs are now tied to year + id + location + rate, and every results block and map
  legend is stamped with the year / PL it was computed under (with a "re-run" note when the live
  settings have changed since).
- **Coverage could show stale numbers under a new PL label** when the intensity slider was dragged
  while a coverage job finished. The slider now only previews while dragging.
- **Re-placing the hypothetical DDL while it was the selected crew** left every analysis on the old
  location (and could throw, aborting the moat recompute).
- **Ghost HYPO row** in a crew marker's shared-DDP panel after the hypothetical was removed.
- **Rate filter**: switching year could empty the map (a $70+ floor carried into FY2025) or hide
  the nine cheapest FY2026 crews; tier chips set cent-exact bounds that the 0.5-step slider then
  rounded away; readouts rounded $59.49 to "$59" and $59.50 to "$60".
- **Rate sensitivity panel**: "New global rank" used a different tie convention from the header
  rank (a $47.93 crew listed as #9 read "#1" at an unchanged rate) — it now shows current → new in
  the same convention; the test rate rendered as "+61.50" and a negative cost delta as "$-1,120".
- **Rate desert** advertised 6 samples per cell but has always computed 4 (2×2); label corrected.
- **Sit-rep thinning** can no longer use stale IMSR data (it falls back to the PL preset).

### Things that broke or got stuck

- **Closing the Planner wiped an active moat / desert / coverage** (cells and legend gone, button
  still "on"), crew dots could stay gray, and a year switch left cushion / sweep cells on the map.
  Planner map layers now hand the shared cell layer over cleanly in both directions.
- **With Zones (or weather alerts) on, "Drop Incident" and hypothetical placement did nothing** —
  the polygons swallowed the click and filtered the crew list instead.
- **Keyboard**: Cmd/Ctrl+C toggled Coverage (tearing down the active overlay), Cmd/Ctrl+P opened
  the Planner and blocked Print; shortcuts died after touching any slider; `?` did nothing; hotkeys
  fired underneath the help window; `Esc` could not close the dossier; `/` typed into a hidden search box.
- **Year switch** left the "Region: X" chip, the shared-DDP panel, the dossier and the Planner
  showing the previous year.
- **Cluster-radius slider** brought back every crew dot during an incident, and double-plotted
  dots underneath the compare layer.
- **Dark theme**: if the dark basemap failed to load (or the theme was toggled twice quickly) the
  map lost its basemap in both themes until reload. It now falls back to the topo basemap.
- **Boot**: a slow connection left the "Still loading…" card covering a working app forever; a
  blocked map library was reported as "crews.json could not be fetched"; blocked browser storage
  left a half-working app.
- **Incident radius ring** blocked hover and clicks on everything under it.
- **Clicking a wildfire after a manual incident** left the old pin and ring behind.
- Progress chip stuck after closing a crew mid-moat; minimized panels re-opened header-only;
  Planner lost scroll position and swallowed the first "Run" click after editing a number;
  the wildfire layer ignored the drawer's default filters if toggled quickly after load;
  zone popups opened at the polygon centre and panned the map away.

### Look and feel (small, targeted)

- Keyboard focus ring is visible on every control (it was cancelled on 15 of 66 tab stops).
- The expand-sidebar button is fully on-screen when the sidebar is collapsed.
- Panel dock no longer stays lifted for the rest of the session after one use of Zones.
- Legend, zoom buttons and the compare table move out from under the wildfire filter drawer.
- Light theme: "Incident active" and active Planner / Hypo DDL labels are readable.
- Native checkboxes, selects and scrollbars follow the dark theme.

### Offline IMSR pipeline

- `tools/imsr_extract.py` 0.3.0: NICC added a PL column to the page-1 summary table in June 2026,
  which silently broke the national-totals parse — every daily `imsr-live.json` since mid-June
  carried empty national totals and no national PL, and only the 7–9 GACCs with narrative sections
  got a PL. Both are fixed; the four verified fixtures parse byte-identically.
