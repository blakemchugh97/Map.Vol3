/* ============================================================
   ui.js — entry point. Sidebar, panels, filters, modes,
   glossary, theme. Wires DOM <-> map.js <-> dispatch.js.
   ============================================================ */

import {
  STATE, DATA, YEARS, PL_CONFIG, PL_SLIDER, HYPO_CONFIG, RATE_BOUNDS, ZONE_SIM,
  MOAT_CONFIG, DESERT_CONFIG, TIERS, WATCHES_CONFIG, effectiveKeepFraction, tierForRank,
  setKeepFractionOverride, keepLabel,
} from './config.js';
import {
  rankIncident, runZoneSimulation, rateSensitivity, breakevenRate,
  makeRateVariant, baseCostFor, zoneStats, gaccStats, selectCoverageCrews,
  auditMoatPoint, pointInGeometry, runChunked, bandScore, haversine,
} from './dispatch.js';
import {
  composeScenarioField, evalPlacement, rateGrid, headroomFromRows,
  premiumViability, candidateSites, nearestSites, crewCompetitiveCells,
  redundancyFold,
} from './planner.js';
import {
  externalThreatCushionCell, cushionLattice, cushionSummary, CUSHION_DEFAULTS,
} from './cushion.js';
import {
  FATE, FATE_COLORS, sweepGrid, effectiveFieldFor, sweepCellRow, sweepLattice,
  runSweep, classifyFates, detectCliffs, loseRateSurface,
} from './sweep.js';
import { buildCompare } from './compare.js';
import * as MapView from './map.js';
import * as ImsrLive from './imsr_live.js';  // IMSR-LIVE (removable)

/* ---------- tiny DOM helpers ---------- */
const $  = (id) => document.getElementById(id);
const el = (sel, root = document) => root.querySelector(sel);
const fmtMoney  = (n) => '$' + Math.round(n).toLocaleString();
const fmtRate   = (n) => '$' + Number(n).toFixed(2);
const fmtMiles  = (n) => Math.round(n).toLocaleString() + ' mi';
const fmtHours  = (h) => h < 1 ? Math.round(h * 60) + 'm' : h.toFixed(1) + 'h';
const esc = (s) => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const rgbCss = (a) => `rgb(${a[0]},${a[1]},${a[2]})`; // [r,g,b] → css (two-company swatches)

/* ---------- browser storage (may be blocked: private mode, sandboxed frame) ----------
   Persistence is a nicety, never a reason to break the app. */
const lsGet = (k) => { try { return localStorage.getItem(k); } catch (e) { return null; } };
const lsSet = (k, v) => { try { localStorage.setItem(k, v); } catch (e) { /* not persisted; fine */ } };
const THEME_LS = 't2c_theme';                 // 'light' | 'dark'
const PL_COLLAPSED_LS = 't2c_pl_collapsed';   // '1' | '0'
const HOME_LS = 't2c_home_company';           // normalised company key (display preference)
const DESERT_DOTS_LS = 't2c_desert_dots';     // 'tier' | 'gray' (display preference)

/* ---------- screen-size helpers ----------
   Narrow = phone layout (crew drawer, bottom-sheet panels). Compact = tablet / small
   laptop (legend joins the dock). Mirrors the two @media blocks at the end of app.css. */
const mqNarrow  = window.matchMedia('(max-width: 760px)');
const mqCompact = window.matchMedia('(max-width: 1100px)');
const isNarrow = () => mqNarrow.matches;

/* ---------- status messages ----------
   Short, self-dismissing notes in the top-right column (an aria-live region, so they are
   also announced). Used for things the user would otherwise have to guess: why a button
   did nothing, what a year switch cleared, that a live feed could not be reached. */
const _toastSeen = new Map();
function toast(msg, { kind = 'info', ms = 5200, key = null } = {}) {
  const box = $('toasts');
  if (!box) return;
  // Keyed messages are not repeated within 20 s (a dead feed fails once per request).
  if (key) { const t = _toastSeen.get(key); if (t && Date.now() - t < 20000) return; _toastSeen.set(key, Date.now()); }
  const node = document.createElement('div');
  node.className = `toast ${kind}`;
  const text = document.createElement('span');
  text.textContent = msg;
  const x = document.createElement('button');
  x.className = 'toast-x'; x.type = 'button'; x.textContent = '×';
  x.setAttribute('aria-label', 'Dismiss message');
  const close = () => node.remove();
  x.addEventListener('click', close);
  node.append(text, x);
  box.append(node);
  while (box.children.length > 3) box.firstChild.remove();
  if (ms > 0) setTimeout(close, ms);
}

/* ============================================================
   Workspace — ONE panel at a time (2026-11-15)
   The dock used to stack every open panel in one scrolling column: a crew panel, the
   Planner, the hypothetical tool and Coverage could all be open at once, each a third
   visible. Now exactly one shows; a tab row (present when two or more are open) switches
   between them, and closing the one in front brings back the one used before it.
   Panels keep their ids, their own render functions and their `hidden` attribute — this
   only decides which open panel is displayed. The year-compare table is not part of it
   (it is docked along the bottom of the screen).
   ============================================================ */
const DOCK_PANELS = ['detail-panel', 'company-panel', 'incident-panel', 'hypo-panel', 'coverage-panel', 'planner-panel', 'ddp-panel', 'dossier-panel'];
const DOCK_META = {
  'detail-panel':   { label: () => (STATE.selectedCrew ? STATE.selectedCrew.id : 'Crew'), color: 'var(--accent)' },
  'company-panel':  { label: () => 'Company',     color: 'var(--home)' },
  'incident-panel': { label: () => 'Incident',    color: 'var(--gold)' },
  'hypo-panel':     { label: () => 'Hypo DDL',    color: 'var(--violet)' },
  'coverage-panel': { label: () => 'Coverage',    color: 'var(--accent)' },
  'planner-panel':  { label: () => 'Planner',     color: 'var(--violet)' },
  'ddp-panel':      { label: () => 'Shared base', color: 'var(--text-muted)' },
  'dossier-panel':  { label: () => 'Dossier',     color: 'var(--teal)' },
};
let dockActive = null;          // id of the panel on show
const dockOrder = [];           // open panels, least → most recently shown
const dockSeen = new Set();     // panels already known to be open ("just opened" vs "re-rendered")
function dockOpenIds() { return DOCK_PANELS.filter(id => $(id) && !$(id).hidden); }

/* Show `id` now (a tab click, "back to the incident list"). */
function dockActivate(id) {
  const p = $(id);
  if (!p || p.hidden || !DOCK_PANELS.includes(id)) return;
  dockSeen.add(id);
  dockActive = id;
  const i = dockOrder.indexOf(id);
  if (i >= 0) dockOrder.splice(i, 1);
  dockOrder.push(id);
  dockSync();
  p.classList.remove('revealed');
  void p.offsetWidth;                 // restart the highlight animation
  p.classList.add('revealed');
}
/* A user action opened or refreshed `id`: bring it to the front — except the crew panel
   while the Planner is in front. There the crew just picked is the Planner's SUBJECT (the
   Planner re-renders for it), so the Planner stays and the crew's tab pulses instead. */
function dockShow(id) {
  const p = $(id);
  if (!p || p.hidden || !DOCK_PANELS.includes(id)) return;
  dockSeen.add(id);
  if (id === 'detail-panel' && dockActive === 'planner-panel' && !$('planner-panel').hidden) {
    if (!dockOrder.includes(id)) dockOrder.unshift(id);
    dockSync({ pulse: id });
    return;
  }
  dockActivate(id);
}
/* Called by every panel's render function right after it un-hides the panel. */
function dockNote(id) {
  if (!DOCK_PANELS.includes(id)) return;
  if (!dockSeen.has(id)) dockShow(id); else dockSync();
}
function dockSync({ pulse = null } = {}) {
  const tabs = $('dock-tabs');
  if (!tabs) return;
  const open = dockOpenIds();
  for (const id of [...dockSeen]) if (!open.includes(id)) dockSeen.delete(id);
  for (let i = dockOrder.length - 1; i >= 0; i--) if (!open.includes(dockOrder[i])) dockOrder.splice(i, 1);
  for (const id of open) if (!dockOrder.includes(id)) dockOrder.unshift(id);
  if (!open.includes(dockActive)) dockActive = dockOrder[dockOrder.length - 1] || null;
  for (const id of DOCK_PANELS) { const p = $(id); if (p) p.classList.toggle('dock-off', !p.hidden && id !== dockActive); }
  const hadFocus = document.activeElement && document.activeElement.classList.contains('dock-tab');
  tabs.hidden = open.length < 2;
  tabs.innerHTML = tabs.hidden ? '' : open.map(id =>
    `<button type="button" role="tab" class="dock-tab${id === pulse ? ' pulse' : ''}" data-dock="${id}" aria-selected="${id === dockActive}" aria-controls="${id}" tabindex="${id === dockActive ? 0 : -1}" style="--dt-c:${DOCK_META[id].color}"><span class="dt-label">${esc(DOCK_META[id].label())}</span></button>`).join('');
  if (hadFocus && !tabs.hidden) { const t = el('[aria-selected="true"]', tabs); if (t) t.focus({ preventScroll: true }); }
}
/* Close a workspace panel the way its own close button does. */
function dockClose(id) {
  if (id === 'detail-panel') return closeDetail();
  if (id === 'company-panel') return closeCompany();
  if (id === 'incident-panel') return clearIncident();
  if (id === 'hypo-panel') return closeHypoTool();
  if (id === 'coverage-panel') return clearActiveOverlay();
  if (id === 'planner-panel') return closePlanner();
  return closePanel(id);
}
function wireDock() {
  const tabs = $('dock-tabs');
  tabs.addEventListener('click', (e) => { const b = e.target.closest('[data-dock]'); if (b) dockActivate(b.dataset.dock); });
  tabs.addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight' && e.key !== 'Home' && e.key !== 'End') return;
    const open = dockOpenIds(), i = open.indexOf(dockActive);
    if (i < 0) return;
    e.preventDefault();
    const j = e.key === 'Home' ? 0 : e.key === 'End' ? open.length - 1 : (i + (e.key === 'ArrowRight' ? 1 : -1) + open.length) % open.length;
    dockActivate(open[j]);
  });
  // Safety net: a panel hidden or shown without going through dockNote / closePanel.
  const mo = new MutationObserver((muts) => {
    for (const m of muts) if (!m.target.hidden) dockNote(m.target.id);
    dockSync();
  });
  for (const id of DOCK_PANELS) if ($(id)) mo.observe($(id), { attributes: true, attributeFilter: ['hidden'] });
  dockSync();
}
/* Kept under its old name: the places that used to scroll a panel into view now show it. */
function revealPanel(id) { dockShow(id); }

/* ---------- module state ---------- */
let lastIncidentRows = [];
let incidentFireMeta = null; // { name, id } when the active incident came from a fire click, else null
let lastZoneResult = null;
let zoneRadius = ZONE_SIM.defaultRadius;
let testRate = null;
let zonesGeojsonFailed = false;
// crew.id -> GACC abbreviation, by TRUE point-in-polygon membership against the
// dispatch-zone geometry (built once on first Zones load). Drives GACC stats and
// region list-filtering, so both match where each crew's dot actually sits — unlike
// the old disp_unit_id lookup, which misfiled ~17% of crews near region edges.
let crewGacc = null;
// Pending rate for the hypothetical DDL (the value shown before a pin is placed,
// and retained between placements). Initialized in init() from HYPO_CONFIG.
let hypoDraftRate = HYPO_CONFIG.defaultRate;

// While an incident is active, the map shows only the top-N crews for that
// incident; all other dots are hidden until the incident is cleared.
const INCIDENT_TOP_N = 30;
let incidentTopIds = null; // Set<crewId> when an incident is active, else null

// Sample dots are a debugging aid only — hidden in normal use to keep the map
// clean. Enable by loading the app with ?debugDots in the URL.
const DEBUG_DOTS = new URLSearchParams(location.search).has('debugDots');

// Company coverage view state. Supports one OR two companies: Company A is the
// primary slot, Company B is optional. When both are set, the overlay switches from
// the single red→emerald gradient to the four-case two-company coloring (see
// startCoverage / showCoverageLegend). `coverageSelectedIds` is the single source of
// truth for which crews are in the analysis and spans BOTH companies' crews.
let coverageCompanyA = null;         // primary company name or null
let coverageCompanyB = null;         // optional second company name or null
let coverageSelectedIds = new Set(); // crew ids included, across both companies
let coverageTimer = null;            // debounce handle for startCoverage()
// When a hypothetical DDL exists, optionally layer it onto the selected crews as one
// more analyzed crew in the moat union. Guarded by STATE.hypoCrew, so it has no
// effect (and the control is hidden) when no hypo is placed.
let coverageIncludeHypo = false;
// Which company the hypo counts for in two-company mode: 'A' or 'B'. Ignored in
// single-company mode (the gradient doesn't distinguish companies). Defaults to A.
let coverageHypoGroup = 'A';
// Map-dot visibility while the coverage overlay is active. false = show all crew
// dots (current behavior); true = show only the crews in the company analysis.
let coverageShowOnlyAnalyzed = false;

// The selected companies, A first, with blanks dropped.
function coverageCompanies() { return [coverageCompanyA, coverageCompanyB].filter(Boolean); }
// Two-company mode is active only when BOTH slots are filled (with distinct names).
function coverageIsDuo() { return !!(coverageCompanyA && coverageCompanyB); }
// Every crew belonging to the selected companies (A's crews then B's), cheapest
// first within each — the candidate pool the tier chips and checklists act on.
function coverageAllCompanyCrews() { return coverageCompanies().flatMap(companyCrews); }
// Which company a crew id belongs to in the current view: 'A', 'B', or null. The
// hypo follows its assigned group; real crews follow their company field.
function coverageGroupOf(id) {
  if (STATE.hypoCrew && id === STATE.hypoCrew.id) return coverageHypoGroup;
  const c = DATA.byId[id];
  if (!c) return null;
  if (c.company === coverageCompanyA) return 'A';
  if (c.company === coverageCompanyB) return 'B';
  return null;
}

// Crew ids currently in the coverage analysis: the selected crews (both companies),
// plus the hypothetical DDL when it exists and is toggled on.
function coverageAnalyzedIds() {
  const ids = new Set(coverageSelectedIds);
  if (coverageIncludeHypo && STATE.hypoCrew) ids.add(STATE.hypoCrew.id);
  return ids;
}

// Draw / update the violet competitive-radius circle for the selected crew.
function showRadiusCircle() {
  if (!STATE.selectedCrew) return;
  MapView.setRadiusCircle(STATE.selectedCrew.lat, STATE.selectedCrew.lng, zoneRadius);
}

// Compare mode (Phase 4): read-only FY2025-vs-FY2026 diff, computed ONCE from the
// two frozen canonicals and cached. Never feeds the engine or mutates active state.
let compareData = null;
let compareMode = false;
let compareSort = 'rate_delta';    // crew diff table sort key
let compareTab = 'companies';      // companies (rate ladder, the primary view) | crews (by id) | flux | zones
let compareCoSort = 'count_to', compareCoDir = -1;   // companies table sort
let compareCoOpen = null;          // company whose ladder chart is open, or null
let compareIdFilter = 'stayed';    // crew-ID tab: 'stayed' (same company + base) | 'reassigned' | 'all'
function getCompare() {
  return (compareData ||= buildCompare(DATA.crewsByYear[2025], DATA.crewsByYear[2026]));
}
// DispUnitID -> hucc_code (stable 1:1) + zone median-rate deltas, for the compare
// zone choropleth (colors the dispatch-zone overlay by FY25→FY26 median-rate shift).
let _unitToHucc = null, _zoneDeltaByCode = null;
function unitToHucc() {
  if (_unitToHucc) return _unitToHucc;
  _unitToHucc = new Map();
  for (const y of [2026, 2025]) for (const c of DATA.crewsByYear[y]) if (!_unitToHucc.has(c.disp_unit_id)) _unitToHucc.set(c.disp_unit_id, c.hucc_code);
  return _unitToHucc;
}
function compareZoneFill(unitId) {
  if (!_zoneDeltaByCode) _zoneDeltaByCode = new Map(getCompare().zoneRollup.map(z => [z.hucc_code, z.median_rate_delta]));
  const code = unitToHucc().get(unitId);
  const d = code != null ? _zoneDeltaByCode.get(code) : null;
  if (d == null) return { fillColor: '#64748b', fillOpacity: 0.10, color: '#64748b', weight: 1 };
  const neutral = [148, 163, 184], green = [45, 212, 127], red = [240, 82, 82];
  const t = Math.max(-1, Math.min(1, d / 3));   // zone medians move less than single crews; clamp ±$3
  const to = t < 0 ? green : red, k = Math.abs(t);
  const rgb = neutral.map((n, i) => Math.round(n + (to[i] - n) * k));
  return { fillColor: `rgb(${rgb[0]},${rgb[1]},${rgb[2]})`, fillOpacity: 0.55, color: '#fff', weight: 1 };
}

/* ============================================================
   Bootstrap
   ============================================================ */
// NOTE: init() is CALLED at the very end of this module (see bottom of file), after
// every top-level let/const has been initialised, and any boot failure is routed to
// the error screen instead of leaving the splash spinning.

async function init() {
  $('error-retry').addEventListener('click', () => location.reload());
  try {
    // Load BOTH contract years up front into SEPARATE frozen canonicals; they are
    // never merged into one competitive field. FY2026 is the default active year.
    const loaded = await Promise.all(Object.entries(YEARS).map(async ([y, cfg]) => {
      const res = await fetch(cfg.file);
      if (!res.ok) throw new Error(`${cfg.file}: HTTP ${res.status}`);
      return [Number(y), await res.json()];
    }));
    for (const [y, crews] of loaded) loadYear(y, crews);
    selectYear(STATE.year, { resetFilter: true });   // activate FY2026 (default)
  } catch (err) {
    return showError('Failed to load crew data', `Crew data could not be fetched (${err.message}). Serve over HTTP (e.g. python3 -m http.server) and retry.`);
  }

  // Presentation preference only (never analysis state): restore the saved theme before
  // the map is built so the right basemap loads first time.
  const savedTheme = lsGet(THEME_LS);
  if (savedTheme === 'light' || savedTheme === 'dark') {
    STATE.theme = savedTheme;
    document.documentElement.setAttribute('data-theme', savedTheme);
  }

  window.__compare = getCompare;   // debug hook: inspect the cross-year diff in console
  // The crew data loaded fine at this point; if the map library did not, say so
  // (the old path threw "L is not defined" and the watchdog blamed crews.json).
  if (typeof L === 'undefined' || typeof L.map !== 'function' || typeof L.markerClusterGroup !== 'function') {
    return showError('Map library failed to load',
      'Leaflet could not be loaded from unpkg.com. Check your internet connection (or a content blocker) and retry.');
  }
  MapView.initMap({
    onMapClick: handleMapClick,
    onMarkerClick: handleMarkerClick,
    onZoneClick: handleZoneClick,
    onHypoMarkerClick: handleHypoMarkerClick,
    onFireClick: handleFireClick,
    onIncidentDrag: (lat, lng) => dropIncident(lat, lng),   // the pin itself can be dragged to a new spot
    onLayerStatus: handleLayerStatus,                        // live feeds / basemap: loading, loaded, unreachable
    // map.js asks this before letting an alert polygon keep a click for its popup
    isPlacing: () => STATE.mode === 'incident' || STATE.mode === 'hypo_placing',
  });
  // Sync the basemap to the current theme at boot so the two never diverge (dark
  // theme must show the dark vector basemap immediately, no toggle required).
  MapView.setTheme(STATE.theme);
  MapView.setHomeTest(isHomeCrew);   // home-company ring on the dots (display only)
  MapView.buildMarkers(DATA.crews, DATA.ddpGroups, STATE.clusterRadius);

  buildGlossary();
  wireControls();
  wireKeyboard();
  wireFireFilters();
  wireWatchFilter();
  wireResponsive();
  wireA11y();
  wireDock();
  wireTips();
  fillPlShares();
  $('home-card').addEventListener('click', () => { const n = homeCompanyName(); if (n) openCompany(n); });
  await initImsrLive();   // IMSR-LIVE (removable): no-op unless IMSR_LIVE.enabled
  updatePlSummary();
  updateRateFill();
  updateClusterFill();
  updatePlSliderReadout();
  ffUpdateAcresReadout();
  applyFiltersAndRender();
  // Populate the wildfire filter facets (distinct states/GACCs + total count) in
  // the background — non-blocking, so a slow/failed ArcGIS call never holds the app.
  populateFireFacets();

  $('splash').hidden = true;
  $('error-screen').hidden = true;   // the 8s watchdog may have shown "Still loading…" on a slow connection
  $('app').hidden = false;
  window.__t2cBooted = true;
  MapView.invalidate();
}

function showError(title, msg) {
  $('splash').hidden = true;
  $('error-title').textContent = title;
  $('error-message').textContent = msg;
  $('error-screen').hidden = false;
}

/* Build ONE year's FROZEN canonical dataset (+ frozen derived lookups + rate
   bounds). Called once per year at startup. The frozen crews/objects turn any
   accidental cross-year mutation into a throw rather than silently wrong numbers. */
function loadYear(year, rawCrews) {
  const crews = rawCrews.slice().sort((a, b) => a.rank - b.rank);
  const byId = {};
  const ddpGroups = {};
  for (const c of crews) {
    // Marker/tier color is the ABSOLUTE-$ tier (tierForRank), the same scale for
    // both years — NOT the JSON's intra-year rank color. Set before freezing.
    c.color = tierForRank(c.rate);
    byId[c.id] = c;
    const key = `${c.lat.toFixed(4)},${c.lng.toFixed(4)}`;
    (ddpGroups[key] ||= []).push(c);
    Object.freeze(c);
  }
  // keep each ddp group sorted by rank so the cheapest drives the marker color
  for (const k in ddpGroups) { ddpGroups[k].sort((a, b) => a.rank - b.rank); Object.freeze(ddpGroups[k]); }
  const rates = crews.map(c => c.rate);
  DATA.crewsByYear[year]      = Object.freeze(crews);
  DATA.byIdByYear[year]       = Object.freeze(byId);
  DATA.ddpGroupsByYear[year]  = Object.freeze(ddpGroups);
  DATA.rateBoundsByYear[year] = { min: Math.floor(Math.min(...rates)), max: Math.ceil(Math.max(...rates)) };
}

/* Make `year` the ACTIVE field. Swaps the working views (mutable copies of the
   frozen canonicals so the hypo tool can inject), repoints RATE_BOUNDS, resets the
   year-specific GACC lookup, and syncs the slider + toggle chrome. Does NOT rebuild
   markers / re-render — init() and switchYear() own that. */
/* The rate limits the USER asked for (null = no limit on that side). Kept apart from
   STATE.rateFilter, which is clamped into each year's range: FY2025 tops out at $67.15, so
   a $70 cap set in FY2026 became "$68 = the end of the slider" there and was then read as
   "no cap" on the way back, silently returning 64 crews to the list. */
let rateWish = { min: null, max: null };

function selectYear(year, { resetFilter = false } = {}) {
  STATE.year = year;
  // fresh mutable working copies (frozen crew objects are shared; arrays/maps new)
  DATA.crews = DATA.crewsByYear[year].slice();
  DATA.byId = { ...DATA.byIdByYear[year] };
  DATA.ddpGroups = {};
  const src = DATA.ddpGroupsByYear[year];
  for (const k in src) DATA.ddpGroups[k] = src[k].slice();
  crewGacc = null;   // year-specific GACC membership rebuilds lazily on next Zones use

  // ONE rate axis for both contract years (2026-11-29): the slider and the rate chart span
  // the widest range of the two years, whichever year is on screen. Each year used to get
  // its own axis ($51–$68 in FY2025, $47–$89 in FY2026), so two similar distributions drew
  // as 17 wide bars and 42 thin ones and could not be compared by eye. Which crews pass a
  // given $ range is unchanged; a limit set in one year now simply carries over as it is.
  const b = allYearsRateBounds();
  RATE_BOUNDS.min = b.min; RATE_BOUNDS.max = b.max;
  // Each side is judged on its own: no limit asked for (rateWish null) stays unlimited in
  // the new year (FY2026 starts ~$3 below FY2025, so a carried-over $51 floor would
  // silently hide the nine cheapest FY2026 crews). A limit the user set is clamped into
  // the new range — the wish itself is kept, so it comes back intact on the return trip —
  // and if the clamped window matches no crew in the new year (e.g. $70+ carried into
  // FY2025) the window opens fully, so the map can never go empty on a year switch.
  if (resetFilter) rateWish = { min: null, max: null };
  let lo = rateWish.min == null ? b.min : Math.min(Math.max(rateWish.min, b.min), b.max);
  let hi = rateWish.max == null ? b.max : Math.max(Math.min(rateWish.max, b.max), b.min);
  if (lo > hi || !DATA.crews.some(c => c.rate >= lo && c.rate <= hi)) { lo = b.min; hi = b.max; }
  STATE.rateFilter = { min: lo, max: hi };
  applyYearBoundsToSlider();

  document.querySelectorAll('#year-bar .yr-btn').forEach(btn =>
    btn.classList.toggle('active', Number(btn.dataset.year) === year));
  const sub = $('brand-sub');
  if (sub) sub.textContent = `${DATA.crewsByYear[year].length.toLocaleString()} crews`;
  updatePlSummary();
  renderHomeCard();

  // Debug hook for the moat/incident consistency audit (rebound to the active field):
  // select a crew, then run __moatAudit(lat, lng) in the console. e.g. __moatAudit(41.2, -114.0)
  window.__moatAudit = (lat, lng) =>
    auditMoatPoint(STATE.selectedCrew, lat, lng, DATA.crews, STATE.plKey, STATE.timeFilter);
}

/* The widest hourly-rate span over every loaded contract year (whole dollars). */
function allYearsRateBounds() {
  const all = Object.values(DATA.rateBoundsByYear);
  return { min: Math.min(...all.map(x => x.min)), max: Math.max(...all.map(x => x.max)) };
}

/* Push the rate bounds + current selection into the slider DOM. */
function applyYearBoundsToSlider() {
  const rmin = $('rate-min'), rmax = $('rate-max');
  if (rmin && rmax) {
    rmin.min = rmax.min = RATE_BOUNDS.min;
    rmin.max = rmax.max = RATE_BOUNDS.max;
    rmin.value = STATE.rateFilter.min;
    rmax.value = STATE.rateFilter.max;
  }
  if ($('rate-lo')) $('rate-lo').textContent = fmtRateShort(STATE.rateFilter.min);
  if ($('rate-hi')) $('rate-hi').textContent = fmtRateShort(STATE.rateFilter.max);
  updateRateFill();
}
/* "$51" for whole dollars, "$59.49" when the bound carries cents (tier chips set exact
   cent bounds; toFixed(0) used to print $59.50 as "$60" and $59.49 as "$59"). */
function fmtRateShort(v) { return Number.isInteger(v) ? `$${v}` : `$${v.toFixed(2)}`; }

/* Year toggle. Preserve incident context (pin, PL, time, radius, theme, search) so
   the user can flip years on the SAME incident; drop year-specific selection/analysis
   (selected crew, zone/gacc filter, overlays, coverage, hypo, tier chip). */
function switchYear(year) {
  if (year === STATE.year || !DATA.crewsByYear[year]) return;
  // What this switch is about to drop — reported afterwards, so nothing vanishes silently.
  const cleared = [];
  if (STATE.selectedCrew) cleared.push('selected crew');
  if (STATE.hypoCrew) cleared.push('hypothetical DDL');
  if (STATE.activeOverlay) cleared.push(`${STATE.activeOverlay} overlay`);
  if (coverageSelectedIds.size) cleared.push('coverage selection');
  if (STATE.zoneFilter || STATE.gaccFilter) cleared.push('zone filter');
  if (cushionDrawn || sweepDrawn) cleared.push('planner map layer');
  // Moat / desert / coverage cells are cached per year + crew + PL, not per field: cells
  // computed while a hypothetical was in the field would be served again after it is gone
  // ("cheapest competitor: HYPO" on a map with no hypothetical).
  if (STATE.hypoCrew) MapView.invalidateOverlayCaches();
  removeHypotheticalCrewFromAnalysis();
  // The hypo is out of the data now — its map pin and panel must go too, or the
  // map keeps a dead violet pin (with no Remove path: the panel reverts to draft
  // state, which has no Remove button) and the panel claims a live "standing".
  MapView.clearHypoPin();
  if (!$('hypo-panel').hidden) closeHypoTool();
  if (STATE.activeOverlay) clearActiveOverlay();
  resetCoverageSelection();
  if (STATE.selectedCrew || !$('detail-panel').hidden) closeDetail();
  STATE.zoneFilter = null;
  STATE.gaccFilter = null;
  renderActiveFilters();          // the "Region: X ×" chip must go with the filter it describes
  closePanel('ddp-panel');        // shared-DDP chooser + dossier hold the OLD year's crews/rates
  closePanel('dossier-panel');
  // Planner work belongs to the old year's field: stop any running job and take its
  // cushion/sweep cells, legend and finder dots off the map (they are not an activeOverlay).
  cancelPlannerJob();
  releasePlannerLayers();
  MapView.clearPlannerSites();
  // The company panel names a company of the OLD year. If it was the home company and in
  // front, it comes back for the new year (the home company is matched across years).
  const companyBack = companyOpenName && companyKey(companyOpenName) === homeKey && dockActive === 'company-panel';
  if (companyOpenName) closeCompany();
  const hadTier = activeTier != null;
  activeTier = null;
  document.querySelectorAll('.stat-chips .chip').forEach(ch => ch.classList.remove('muted'));

  // A tier chip's rate window is year-specific (the chip is dropped above), so the
  // window goes with it; a hand-set slider range is carried over (clamped) as before.
  selectYear(year, { resetFilter: hadTier });

  MapView.buildMarkers(DATA.crews, DATA.ddpGroups, STATE.clusterRadius);
  // buildMarkers re-adds the crew dots; in compare mode the delta layer replaces
  // them, so re-assert it or both marker systems double-plot on the map.
  if (compareMode) MapView.showCompareLayer(getCompare(), { showMoves: compareShowMoves });
  if (STATE.incidentPin) renderIncident();   // re-rank the SAME incident on the new year's field
  applyFiltersAndRender();
  refreshPlannerIfOpen();   // subject/hypo may be gone — never leave the old year's planner on screen
  if (companyBack && homeCompanyName()) openCompany(homeCompanyName());
  toast(`Now showing ${YEARS[year].label} — ${DATA.crewsByYear[year].length} crews.`
    + (STATE.incidentPin ? ' The incident was kept and re-ranked.' : '')
    + (cleared.length ? ` Cleared (they belonged to the other year): ${cleared.join(', ')}.` : ''),
    { kind: 'ok', ms: 6500 });
}

function toggleYear() { switchYear(STATE.year === 2026 ? 2025 : 2026); }

/* Clear the company-coverage selection (crew ids reference the old year's field). */
function resetCoverageSelection() {
  coverageCompanyA = null; coverageCompanyB = null;
  coverageSelectedIds = new Set();
  coverageIncludeHypo = false; coverageHypoGroup = 'A'; coverageShowOnlyAnalyzed = false;
  // The Replace checklist is made of this selection's crews. Crew ids repeat across the
  // two contract years, so a crew ticked in FY2026 came back pre-ticked in FY2025.
  hypoReplaceIds = new Set();
}

/* ============================================================
   Compare mode (Phase 4) — READ-ONLY FY2025 vs FY2026.
   Renders the cross-year diff (compare.js) into a tabbed panel. Never
   mutates active-year state and never feeds the dispatch engine.
   ============================================================ */
let compareSortDir = 1;   // 1 asc / -1 desc, paired with compareSort
let compareShowMoves = false;  // Wave 2: draw FY25→FY26 DDP movement lines on the delta layer

function toggleCompare() { compareMode ? exitCompareMode() : enterCompareMode(); }

function enterCompareMode() {
  compareMode = true;
  STATE.compareYear = 2025;            // record only — never drives the engine
  $('btn-compare').classList.add('active');
  renderComparePanel();
  $('compare-panel').hidden = false;
  MapView.showCompareLayer(getCompare(), { showMoves: compareShowMoves });   // read-only delta layer
  refreshZonesForCompare();
  updateMapKeyNote();
}
function exitCompareMode() {
  compareMode = false;
  STATE.compareYear = null;
  $('btn-compare').classList.remove('active');
  closePanel('compare-panel');
  MapView.hideCompareLayer();
  refreshZonesForCompare();
  applyFiltersAndRender();             // restore the normal active-year dots + filter state
  updateMapKeyNote();
}
// Re-tint an already-open dispatch-zone overlay when compare mode flips (the zone
// choropleth colors by FY25→FY26 median-rate delta only while compare mode is on).
function refreshZonesForCompare() {
  if (STATE.activeOverlay === 'zones' && STATE.zoneMode === 'dispatch') { MapView.hideZones(); renderZones(); }
}
function setCompareTab(t) { compareTab = t; renderComparePanel(); }
function setCompareSort(k) {
  if (compareSort === k) compareSortDir *= -1; else { compareSort = k; compareSortDir = 1; }
  renderComparePanel();
}

// delta formatters: NEGATIVE = cheaper / better rank = "good" (green).
const _dCls = (n) => (n < 0 ? 'cmp-good' : n > 0 ? 'cmp-bad' : 'cmp-flat');
const dNum = (n, dp = 2, suf = '') => (n == null ? '—' : `<span class="${_dCls(n)}">${n > 0 ? '+' : ''}${Number(n).toFixed(dp)}${suf}</span>`);
const dInt = (n) => (n == null ? '—' : `<span class="${_dCls(n)}">${n > 0 ? '+' : ''}${n}</span>`);
const sInt = (n) => (n == null ? '—' : (n > 0 ? '+' : '') + n);
const _tdot = (c) => `<span class="tdot" style="background:var(--${c})"></span>`;

function renderComparePanel() {
  const c = getCompare();
  const body = compareTab === 'flux' ? cmpFluxHtml(c)
    : compareTab === 'companies' ? cmpCompaniesHtml(c)
    : compareTab === 'zones' ? cmpZonesHtml(c)
    : cmpCrewsHtml(c);
  const tab = (id, label) => `<button class="cmp-tab${compareTab === id ? ' active' : ''}" data-ctab="${id}">${label}</button>`;
  const panel = $('compare-panel');
  panel.innerHTML = `
    <div class="panel-head">
      <div>
        <div class="panel-title">⇄ FY2025 → FY2026 compare</div>
        <div class="panel-sub">Read-only · companies compared by rate ladder, not crew ID · field grew ${c.counts.from} → ${c.counts.to}</div>
      </div>
      <div class="panel-head-btns">
        <button class="panel-min" data-min title="Minimize">–</button>
        <button class="panel-close" data-pc="compare-panel" title="Close (Esc)">×</button>
      </div>
    </div>
    <div class="cmp-tabs">
      ${tab('companies', `Companies · rate ladder · ${c.companyRollup.length}`)}
      ${tab('crews', `Crew IDs · ${c.counts.held}`)}
      ${tab('flux', `Entered ${c.counts.entered} / Exited ${c.counts.exited}`)}
      ${tab('zones', `Zones · ${c.zoneRollup.length}`)}
    </div>
    <div class="cmp-legend">Map dots:
      <span class="cmp-sw sw-green"></span> cheaper
      <span class="cmp-sw sw-red"></span> pricier
      <span class="hint" title="A rate colour is only drawn for an ID that is with the same company at the same home base in both years">(same company &amp; base only)</span>
      <span class="cmp-sw sw-slot"></span> re-used ID
      <span class="cmp-sw sw-ring"></span> entered
      <span class="cmp-sw sw-ghost"></span> exited
      <label class="cmp-moves" title="Dashed gold lines from each moved crew's FY2025 DDP to its FY2026 DDP"><input type="checkbox" id="cmp-moves-cb"${compareShowMoves ? ' checked' : ''}> DDP moves · ${c.held.filter(h => h.ddp_moved).length}</label></div>
    <div class="panel-body cmp-body">${body}</div>`;
  panel.querySelectorAll('.cmp-tab').forEach(b => b.addEventListener('click', () => setCompareTab(b.dataset.ctab)));
  const movesCb = el('#cmp-moves-cb', panel);
  if (movesCb) movesCb.addEventListener('change', () => {
    compareShowMoves = movesCb.checked;
    MapView.showCompareLayer(getCompare(), { showMoves: compareShowMoves });
  });
  panel.querySelectorAll('[data-sort]').forEach(h => h.addEventListener('click', () => setCompareSort(h.dataset.sort)));
  panel.querySelectorAll('[data-cosort]').forEach(h => h.addEventListener('click', () => {
    const k = h.dataset.cosort;
    if (compareCoSort === k) compareCoDir *= -1; else { compareCoSort = k; compareCoDir = k === 'company' ? 1 : -1; }
    renderComparePanel();
  }));
  const openCo = (tr) => { if (!tr) return; compareCoOpen = compareCoOpen === tr.dataset.co ? null : tr.dataset.co; renderComparePanel(); };
  panel.querySelectorAll('tr[data-co]').forEach(tr => {
    tr.addEventListener('click', () => openCo(tr));
    tr.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openCo(tr); } });
  });
  panel.querySelectorAll('[data-idf]').forEach(b => b.addEventListener('click', () => { compareIdFilter = b.dataset.idf; renderComparePanel(); }));
  // a re-render rebuilds the table: keep the opened company in view
  const openRow = compareCoOpen && [...panel.querySelectorAll('tr[data-co]')].find(tr => tr.dataset.co === compareCoOpen);
  if (openRow && compareTab === 'companies') openRow.scrollIntoView({ block: 'nearest' });
  el('[data-pc]', panel).addEventListener('click', exitCompareMode);
  wireMinimize(panel);
}

function cmpCrewsHtml(c) {
  // A crew ID is a contract slot the company re-uses, so only the ids still with the same
  // company at the same home base are a like-for-like change — those are shown first.
  const keep = compareIdFilter === 'all' ? () => true : compareIdFilter === 'reassigned' ? (h) => !h.stayed : (h) => h.stayed;
  const rows = c.held.filter(keep).sort((a, b) => ((a[compareSort] ?? 0) - (b[compareSort] ?? 0)) * compareSortDir);
  const idf = (k, label, n) => `<button class="seg-btn${compareIdFilter === k ? ' active' : ''}" data-idf="${k}">${label} · ${n}</button>`;
  const sh = (key, label) => `<th class="num sortable${compareSort === key ? ' sorted' : ''}" data-sort="${key}">${label}${compareSort === key ? (compareSortDir > 0 ? ' ▲' : ' ▼') : ''}</th>`;
  const body = rows.map(r => {
    const coChanged = r.company_from !== r.company_to;
    const company = coChanged
      ? `<span title="'25: ${esc(r.company_from)}&#10;'26: ${esc(r.company_to)}">${esc(r.company_to)} <span class="cmp-alias" title="name changed since FY2025">✎</span></span>`
      : `<span title="${esc(r.company_to)}">${esc(r.company_to)}</span>`;
    const zone = r.zone_moved
      ? `<span class="cmp-moved" title="${esc(r.zone_name_from)} → ${esc(r.zone_name_to)}">${r.zone_from}→${r.zone_to}</span>`
      : `${r.zone_to} ${esc(r.zone_name_to)}`;
    const ddp = r.ddp_moved ? `<span class="cmp-moved" title="${esc(r.ddp_from)}&#10;→ ${esc(r.ddp_to)}">${r.miles_moved} mi</span>` : '—';
    const slot = r.stayed ? '<span class="cmp-same">same crew slot</span>'
      : !r.company_same ? '<span class="cmp-moved" title="This ID belongs to a different company in FY2026">other company</span>'
      : `<span class="cmp-moved" title="Same company, but the ID is based ${r.miles_moved} mi from where it was in FY2025">moved base</span>`;
    return `<tr class="${r.stayed ? '' : 'cmp-reused'}">
      <td>${esc(r.id)}</td>
      <td>${slot}</td>
      <td class="t-company">${company}</td>
      <td class="num">${r.rate_from.toFixed(2)}→${r.rate_to.toFixed(2)}</td>
      ${'<td class="num">' + dNum(r.rate_delta) + '</td>'}
      <td class="num">${dNum(r.rate_pct_delta, 1, '%')}</td>
      <td class="num">${r.rank_from}→${r.rank_to}</td>
      <td class="num">${dInt(r.rank_delta)}</td>
      <td class="nowrap">${_tdot(r.color_from)}→${_tdot(r.color_to)}</td>
      <td>${zone}</td>
      <td class="num">${ddp}</td>
    </tr>`;
  }).join('');
  return `
    <div class="cmp-note"><b>A crew ID is a contract slot, not a fixed crew.</b> Of ${c.counts.held} IDs in both years, <b>${c.counts.stayed}</b> are with the same company at the same home base — only those are a like-for-like rate change. The other <b>${c.counts.reassigned}</b> are now based somewhere else, so their Δ describes the slot, not a crew that re-priced. For a company's prices use the <b>Companies · rate ladder</b> tab. Rank Δ also reflects the field growing ${c.counts.from}→${c.counts.to}.</div>
    <div class="cmp-filter"><span class="cmp-filter-l">Show</span>
      <div class="seg seg-sm" role="group" aria-label="Which crew IDs to list">
        ${idf('stayed', 'Same company &amp; base', c.counts.stayed)}${idf('reassigned', 'Re-used IDs', c.counts.reassigned)}${idf('all', 'All', c.counts.held)}
      </div></div>
    <div class="cmp-table-wrap">
      <table class="dtable cmp-table">
        <thead><tr>
          <th>ID</th><th>Slot</th><th>Company (FY2026)</th><th class="num">Rate '25→'26</th>
          ${sh('rate_delta', 'Δ$')}${sh('rate_pct_delta', 'Δ%')}
          <th class="num">Rank '25→'26</th>${sh('rank_delta', 'ΔRank')}
          <th>Tier</th><th>Zone</th>${sh('miles_moved', 'DDP move')}
        </tr></thead>
        <tbody>${body}</tbody>
      </table>
    </div>`;
}

function cmpFluxHtml(c) {
  const list = (arr) => arr.slice().sort((a, b) => a.rate - b.rate).map(x =>
    `<tr><td>${esc(x.id)}</td><td class="t-company" title="${esc(x.company)}">${esc(x.company)}</td><td class="num">$${x.rate.toFixed(2)}</td><td>${esc(x.hucc)}</td></tr>`).join('');
  const tbl = (arr) => `<table class="dtable cmp-table"><thead><tr><th>ID</th><th>Company</th><th class="num">Rate</th><th>Zone</th></tr></thead><tbody>${list(arr)}</tbody></table>`;
  return `
    <div class="cmp-note">Crews present in only one year — joined by ID. These are disjoint sets.</div>
    <div class="cmp-flux">
      <div class="cmp-flux-col">
        <div class="cmp-flux-head cmp-enter">▲ Entered — FY2026 only · ${c.entered.length}</div>
        <div class="cmp-table-wrap short">${tbl(c.entered)}</div>
      </div>
      <div class="cmp-flux-col">
        <div class="cmp-flux-head cmp-exit">▼ Exited — FY2025 only · ${c.exited.length}</div>
        <div class="cmp-table-wrap short">${tbl(c.exited)}</div>
      </div>
    </div>`;
}

/* ---- Companies by RATE LADDER (2026-11-29) ----
   Each company's rates are sorted in each year and compared by position: the average of
   its cheapest third, its median, the average of its priciest third. Which crew id carries
   which rate plays no part (compare.js explains why ids cannot be trusted for this). */
const cmpMoney = (n) => (n == null ? '—' : n.toFixed(2));
function ladderCell(lf, lt, key, d) {
  if (!lf && !lt) return '—';
  if (!lf) return `<span class="hint">—</span> → ${cmpMoney(lt[key])}`;
  if (!lt) return `${cmpMoney(lf[key])} → <span class="hint">—</span>`;
  return `${cmpMoney(lf[key])} → ${cmpMoney(lt[key])} <b class="cmp-d">${dNum(d)}</b>`;
}
/* Two ladders as step lines: x = position in the company's own line-up (cheapest on the
   left), y = hourly rate. FY2025 dashed gray, FY2026 solid. */
function ladderSvg(a, b) {
  const W = 620, H = 132, L = 46, R = 10, T = 10, B = 20;
  const all = [...a, ...b];
  const lo = Math.floor(Math.min(...all)), hi = Math.max(lo + 1, Math.ceil(Math.max(...all)));
  const x = (p) => L + p * (W - L - R), y = (v) => T + (hi - v) / (hi - lo) * (H - T - B);
  const steps = (s) => s.map((v, i) => `${i ? 'L' : 'M'}${x(i / s.length).toFixed(1)},${y(v).toFixed(1)} L${x((i + 1) / s.length).toFixed(1)},${y(v).toFixed(1)}`).join(' ');
  const grid = [lo, (lo + hi) / 2, hi].map(v => `<line x1="${L}" x2="${W - R}" y1="${y(v).toFixed(1)}" y2="${y(v).toFixed(1)}" class="cl-grid"/><text x="${L - 6}" y="${(y(v) + 3.5).toFixed(1)}" text-anchor="end" class="cl-tick">$${Number.isInteger(v) ? v : v.toFixed(1)}</text>`).join('');
  return `<svg viewBox="0 0 ${W} ${H}" class="cmp-ladder-svg" role="img" aria-label="Rate ladders: FY2025 dashed, FY2026 solid, cheapest crews on the left">
    ${grid}
    ${a.length ? `<path d="${steps(a)}" class="cl-from"/>` : ''}
    ${b.length ? `<path d="${steps(b)}" class="cl-to"/>` : ''}
    <text x="${L}" y="${H - 5}" class="cl-tick">cheapest crews</text>
    <text x="${W - R}" y="${H - 5}" text-anchor="end" class="cl-tick">priciest crews</text>
  </svg>`;
}
function cmpCompanyDetail(r) {
  const lf = r.ladder_from, lt = r.ladder_to;
  const share = (n, of) => (of ? `${n} of ${of} (${Math.round(n / of * 100)}%)` : '—');
  const renamed = r.names_from.filter(n => n !== r.company);
  const idLine = r.id_held
    ? `The <b>${r.id_held}</b> crew ID${r.id_held === 1 ? '' : 's'} this company kept changed by <b>$${r.id_mean_abs.toFixed(2)}</b> on average; its ladder moved <b>$${(r.ladder_gap ?? 0).toFixed(2)}</b> per position.${r.reshuffled ? ' <span class="cmp-flag">IDs re-issued</span> The per-ID changes overstate what happened: the company gave its IDs different rates.' : ''}`
    : 'No crew ID is held by this company in both years.';
  return `<tr class="cmp-ladder-row"><td colspan="7">
    <div class="cmp-ladder">
      <div class="cmp-ladder-chart">${ladderSvg(lf ? lf.rates : [], lt ? lt.rates : [])}
        <div class="cmp-ladder-key"><span><i class="k-from"></i>FY2025 · ${lf ? lf.n : 0} crews</span><span><i class="k-to"></i>FY2026 · ${lt ? lt.n : 0} crews</span></div></div>
      <div class="cmp-ladder-text">
        ${lf && lt ? `<div>Range <b>$${cmpMoney(lf.min)}–$${cmpMoney(lf.max)}</b> → <b>$${cmpMoney(lt.min)}–$${cmpMoney(lt.max)}</b> · spread $${cmpMoney(lf.spread)} → $${cmpMoney(lt.spread)}</div>` : `<div>${lt ? 'New in FY2026' : 'Not in FY2026'} — nothing to compare.</div>`}
        <div>In the field's cheapest quarter: <b>${share(r.cheap_from, r.count_from)}</b> → <b>${share(r.cheap_to, r.count_to)}</b></div>
        <div>In the field's priciest quarter: <b>${share(r.pricey_from, r.count_from)}</b> → <b>${share(r.pricey_to, r.count_to)}</b></div>
        <div class="hint">${idLine}</div>
        ${renamed.length ? `<div class="hint">FY2025 name: ${renamed.map(esc).join(' · ')}</div>` : ''}
      </div>
    </div></td></tr>`;
}
function cmpCompaniesHtml(c) {
  const val = (r) => (compareCoSort === 'company' ? r.company : r[compareCoSort]);
  const rows = [...c.companyRollup].sort((a, b) => {
    const x = val(a), y = val(b);
    if (x == null && y == null) return a.company.localeCompare(b.company);
    if (x == null) return 1;            // companies with nothing to compare go last, either direction
    if (y == null) return -1;
    return (typeof x === 'string' ? x.localeCompare(y) : x - y) * compareCoDir || a.company.localeCompare(b.company);
  });
  const sh = (key, label, title, cls = 'num') => `<th class="${cls} sortable${compareCoSort === key ? ' sorted' : ''}" data-cosort="${key}" title="${title}">${label}${compareCoSort === key ? (compareCoDir > 0 ? ' ▲' : ' ▼') : ''}</th>`;
  const body = rows.map(r => {
    const lf = r.ladder_from, lt = r.ladder_to, open = compareCoOpen === r.company;
    const state = !lf ? ' <span class="cmp-enter">new</span>' : !lt ? ' <span class="cmp-exit">left</span>' : '';
    const check = r.reshuffled
      ? `<span class="cmp-flag" title="By crew ID these crews changed $${r.id_mean_abs.toFixed(2)} on average; the rate ladder moved only $${r.ladder_gap.toFixed(2)} per position. The company re-issued its IDs across its rates.">IDs re-issued</span>`
      : r.id_held ? `<span class="hint" title="Mean change by crew ID for the ${r.id_held} IDs this company kept, against the ladder's mean change per position">ID $${r.id_mean_abs.toFixed(2)} · ladder $${(r.ladder_gap ?? 0).toFixed(2)}</span>` : '<span class="hint">—</span>';
    return `<tr class="clickable${open ? ' me' : ''}" data-co="${esc(r.company)}" tabindex="0" aria-expanded="${open}">
      <td class="t-company" title="${esc(r.company)}">${esc(r.company)}${state}</td>
      <td class="num">${r.count_from} → ${r.count_to}</td>
      <td class="num">${ladderCell(lf, lt, 'low', r.d_low)}</td>
      <td class="num">${ladderCell(lf, lt, 'median', r.d_median)}</td>
      <td class="num">${ladderCell(lf, lt, 'high', r.d_high)}</td>
      <td class="num">${r.cheap_from} → ${r.cheap_to}</td>
      <td>${check}</td>
    </tr>${open ? cmpCompanyDetail(r) : ''}`;
  }).join('');
  const field = c.fieldLadder.filter(f => f.p > 0 && f.p < 1).map(f =>
    `<span><span class="cmp-field-l">${f.label}</span> $${f.from.toFixed(2)} → $${f.to.toFixed(2)} ${dNum(f.delta)}</span>`).join('');
  return `
    <div class="cmp-note"><b>Compared by rate ladder, not by crew ID.</b> Each company's rates are sorted in each year and set side by side: the average of its <b>cheapest third</b>, its <b>median</b> and the average of its <b>priciest third</b>. Which ID carries which rate plays no part. Green = lower rate. Click a company for its ladder.</div>
    <div class="cmp-field" title="The whole field's rate ladder in each year, read at the same positions"><span class="cmp-field-h">Whole field</span>${field}</div>
    <div class="cmp-table-wrap">
      <table class="dtable cmp-table cmp-co-table">
        <thead><tr>
          ${sh('company', 'Company (FY2026 name)', 'Companies are bridged across years by the majority of their crew IDs, which also catches renames', '')}
          ${sh('count_to', "Crews '25→'26", 'Number of crews in each year')}
          ${sh('d_low', 'Cheapest third', 'Average rate of the cheapest third of the company’s crews, each year')}
          ${sh('d_median', 'Median', 'The company’s median crew rate, each year')}
          ${sh('d_high', 'Priciest third', 'Average rate of the priciest third of the company’s crews, each year')}
          ${sh('cheap_to', 'In field’s cheapest ¼', 'How many of the company’s crews are at or below the field’s 25th-percentile rate, each year')}
          <th title="How the by-crew-ID reading compares with the ladder">Crew-ID check</th>
        </tr></thead>
        <tbody>${body}</tbody>
      </table>
    </div>`;
}

function cmpZonesHtml(c) {
  const money = (n) => (n == null ? '—' : '$' + n.toFixed(2));
  const body = c.zoneRollup.map(r => `<tr>
    <td>${r.hucc_code} ${esc(r.hucc_name || '')}</td>
    <td class="num">${r.count_from} → ${r.count_to}</td>
    <td class="num">${sInt(r.count_delta)}</td>
    <td class="num">${money(r.median_rate_from)} → ${money(r.median_rate_to)}</td>
    <td class="num">${dNum(r.median_rate_delta)}</td>
  </tr>`).join('');
  return `
    <div class="cmp-note">Aggregated by <b>hucc_code</b>. "Median rate Δ" is the change in each zone's median crew rate (FY2026 − FY2025).</div>
    <div class="cmp-table-wrap">
      <table class="dtable cmp-table">
        <thead><tr><th>Zone (hucc_code)</th><th class="num">Crews '25→'26</th><th class="num">Δ</th><th class="num">Median rate '25→'26</th><th class="num">Δ median</th></tr></thead>
        <tbody>${body}</tbody>
      </table>
    </div>`;
}

/* ============================================================
   Filtering pipeline
   ============================================================ */
function visibleCrews() {
  const q = STATE.searchQuery.trim().toLowerCase();
  // A thumb parked at the end of the slider means "no limit on that side" — so a
  // hypothetical priced outside the year's own range (say $70 in FY2025) is still listed.
  const min = STATE.rateFilter.min <= RATE_BOUNDS.min ? -Infinity : STATE.rateFilter.min;
  const max = STATE.rateFilter.max >= RATE_BOUNDS.max ? Infinity : STATE.rateFilter.max;
  return DATA.crews.filter(c => {
    if (c.rate < min || c.rate > max) return false;
    if (STATE.zoneFilter && c.disp_unit_id !== STATE.zoneFilter) return false;
    if (STATE.gaccFilter && (!crewGacc || crewGacc[c.id] !== STATE.gaccFilter)) return false;
    if (q) {
      const hay = (c.id + ' ' + c.company + ' ' + c.hucc).toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}

/* The crew ids whose dots belong on the map right now. ONE definition, shared by the
   normal render and the cluster-radius rebuild, so they can never disagree. */
function currentMapIds(vis = visibleCrews()) {
  // When an incident is active, the map is restricted to that incident's top-N
  // crews; the sidebar list/chips still reflect the normal filters.
  let mapIds = incidentTopIds || new Set(vis.map(c => c.id));
  // Company coverage "Show only analyzed crews": hide dots not in the analysis.
  if (STATE.activeOverlay === 'coverage' && coverageShowOnlyAnalyzed) {
    const analyzed = coverageAnalyzedIds();
    // Nothing analyzed (company cleared): show the normal dots rather than an empty map
    // with the "show all" switch no longer on screen.
    if (analyzed.size) mapIds = new Set([...mapIds].filter(id => analyzed.has(id)));
  }
  return mapIds;
}

function applyFiltersAndRender() {
  const vis = visibleCrews();
  MapView.applyFilter(currentMapIds(vis));
  renderList(vis);
  renderStatChips(vis);
  updatePlField();          // the field size changes with the year and with a hypothetical
}

/* Refresh map dots after a coverage selection change — only needed when the
   "Show only analyzed crews" mode is active (otherwise dot visibility is fixed). */
function refreshCoverageDots() {
  if (STATE.activeOverlay === 'coverage' && coverageShowOnlyAnalyzed) applyFiltersAndRender();
}

/* ============================================================
   Crew list
   ============================================================ */
/* List order is a DISPLAY choice only — it never touches a rank. 'rate' is the data
   order (global rate rank, ties by numeric crew id). */
let crewSort = 'rate';
const crewNum = (id) => { const m = /\d+/.exec(id); return m ? Number(m[0]) : Infinity; };
function sortForList(vis) {
  if (crewSort === 'rate') return vis;
  const out = vis.slice();
  if (crewSort === 'rate_desc') out.reverse();
  else if (crewSort === 'id') out.sort((a, b) => crewNum(a.id) - crewNum(b.id) || a.id.localeCompare(b.id));
  else if (crewSort === 'company') out.sort((a, b) => a.company.localeCompare(b.company) || a.rank - b.rank);
  return out;
}

/* Which list filters are on, in words — for the "x of N" count, Reset, and the empty state. */
function activeListFilters() {
  const out = [];
  const q = STATE.searchQuery.trim();
  if (q) out.push(`search “${q}”`);
  const { min, max } = STATE.rateFilter;
  if (min > RATE_BOUNDS.min || max < RATE_BOUNDS.max) {
    out.push(activeTier ? `${TIERS[activeTier].label} tier` : `rate ${fmtRateShort(min)}–${fmtRateShort(max)}`);
  }
  if (STATE.gaccFilter) out.push(`region ${STATE.gaccFilter}`);
  if (STATE.zoneFilter) out.push('dispatch zone');
  return out;
}
function resetListFilters() {
  const search = $('search');
  search.value = ''; STATE.searchQuery = ''; $('search-clear').hidden = true;
  STATE.rateFilter = { min: RATE_BOUNDS.min, max: RATE_BOUNDS.max };
  rateWish = { min: null, max: null };
  activeTier = null;
  STATE.zoneFilter = null; STATE.gaccFilter = null;
  syncRateSliders();
  renderActiveFilters();
  applyFiltersAndRender();
}

function renderList(vis) {
  const listEl = $('crew-list');
  const total = DATA.crews.length;
  const filters = activeListFilters();
  $('crew-count').textContent = vis.length === total
    ? `${total.toLocaleString()} crew${total === 1 ? '' : 's'}`
    : `${vis.length.toLocaleString()} of ${total.toLocaleString()} crews`;
  $('filters-reset').hidden = filters.length === 0;
  if (vis.length === 0) {
    listEl.innerHTML = `<div class="list-empty">No crews match<br><b>${filters.map(esc).join(' · ') || 'these filters'}</b>.<br>
      <button id="list-empty-reset" class="btn btn-sm" type="button">Reset filters</button></div>`;
    $('list-empty-reset').addEventListener('click', resetListFilters);
    return;
  }
  const CAP = 300;
  const ordered = sortForList(vis);
  const shown = ordered.slice(0, CAP);
  // Roving tabindex: the list is ONE tab stop; arrow keys move inside it (see wireCrewList).
  const selId = STATE.selectedCrew ? STATE.selectedCrew.id : null;
  const focusIdx = Math.max(0, shown.findIndex(c => c.id === selId));
  const rows = shown.map((c, i) => {
    const groupN = DATA.ddpGroups[`${c.lat.toFixed(4)},${c.lng.toFixed(4)}`].length;
    const ddp = groupN > 1 ? `<span class="crew-ddp-badge" title="${groupN} crews share this home base (DDP)">⌂${groupN}</span>` : '';
    const sel = selId === c.id;
    const home = isHomeCrew(c);
    return `<div class="crew-item${sel ? ' selected' : ''}${home ? ' home' : ''}" role="option" aria-selected="${sel}" tabindex="${i === focusIdx ? 0 : -1}" data-id="${esc(c.id)}">
      <span class="crew-rank" title="Rate rank in ${YEARS[STATE.year].label} — 1 is the lowest hourly rate">#${c.rank}</span>
      <span class="crew-dot" style="background:var(--${c.color})" title="${esc(TIERS[c.color].label)}"></span>
      <span class="crew-main">
        <span class="crew-line1"><span class="crew-id">${esc(c.id)}</span><span class="crew-zone" title="Dispatch zone ${esc(c.hucc)}">${esc(c.hucc_name || c.hucc)}</span>${ddp}</span>
        <span class="crew-company" title="${esc(c.company)}${home ? ' — home company' : ''}">${esc(c.company)}</span>
      </span>
      <span class="crew-rate">${fmtRate(c.rate)}</span>
    </div>`;
  }).join('');
  const more = vis.length > CAP
    ? `<div class="list-more">Showing the first ${CAP} of ${vis.length.toLocaleString()} — search or filter to narrow the list</div>`
    : '';
  listEl.innerHTML = rows + more;
}

/* One delegated click + key handler for the whole list (rows are re-rendered constantly). */
function wireCrewList() {
  const listEl = $('crew-list');
  const pick = (node) => {
    const crew = node && DATA.byId[node.dataset.id];
    if (!crew) return;
    selectCrew(crew, { fly: true, reveal: true });
    if (isNarrow() && STATE.sidebarOpen) toggleSidebar();   // phone: get the drawer out of the way of the map + panel
  };
  listEl.addEventListener('click', (e) => pick(e.target.closest('.crew-item')));
  listEl.addEventListener('keydown', (e) => {
    const cur = e.target.closest('.crew-item');
    if (!cur) return;
    const items = [...listEl.querySelectorAll('.crew-item')];
    const i = items.indexOf(cur);
    let j = null;
    if (e.key === 'ArrowDown') j = Math.min(items.length - 1, i + 1);
    else if (e.key === 'ArrowUp') j = Math.max(0, i - 1);
    else if (e.key === 'Home') j = 0;
    else if (e.key === 'End') j = items.length - 1;
    else if (e.key === 'PageDown') j = Math.min(items.length - 1, i + 8);
    else if (e.key === 'PageUp') j = Math.max(0, i - 8);
    else if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      const id = cur.dataset.id;
      pick(cur);
      // selection re-renders nothing here, but keep focus on the row for the next arrow key
      const again = listEl.querySelector(`.crew-item[data-id="${CSS.escape(id)}"]`);
      if (again && !isNarrow()) again.focus({ preventScroll: true });
      return;
    }
    if (j == null) return;
    e.preventDefault();
    cur.tabIndex = -1;
    items[j].tabIndex = 0;
    items[j].focus();
  });
}

function renderStatChips(vis) {
  const counts = { green: 0, yellow: 0, orange: 0, red: 0 };
  const ratesByTier = { green: [], yellow: [], orange: [], red: [] };
  for (const c of vis) {
    counts[c.color]++;
    ratesByTier[c.color].push(c.rate);
  }
  for (const tier of ['green', 'yellow', 'orange', 'red']) {
    $(`chip-${tier}`).textContent = counts[tier].toLocaleString();
    const rangeEl = $(`chip-range-${tier}`);
    if (rangeEl) rangeEl.textContent = counts[tier] ? TIERS[tier].range : '';
  }
  // The chips are toggles: say so to assistive tech, and keep the look in step with the
  // state however it changed (chip click, slider drag, Reset, year switch).
  document.querySelectorAll('.stat-chips .chip').forEach(ch => {
    ch.setAttribute('aria-pressed', String(activeTier === ch.dataset.tier));
    ch.classList.toggle('muted', !!activeTier && ch.dataset.tier !== activeTier);
  });
  // (The floating copy of these chips that sat over the map while the sidebar was hidden was
  // removed 2026-11-29 at the owner's request; the map key carries the tier colours there.)
}

/* clicking a stat chip filters list to that tier's rate window (quick filter) */
let activeTier = null;
function toggleTierFilter(tier) {
  if (activeTier === tier) {
    activeTier = null;
    STATE.rateFilter = { min: RATE_BOUNDS.min, max: RATE_BOUNDS.max };
  } else {
    const inTier = DATA.crews.filter(c => c.color === tier);
    if (!inTier.length) return; // empty tier: Math.min/max(...[]) would poison the rate filter with ±Infinity
    activeTier = tier;
    STATE.rateFilter = {
      min: Math.min(...inTier.map(c => c.rate)),
      max: Math.max(...inTier.map(c => c.rate)),
    };
  }
  rateWish = { min: null, max: null };   // a tier chip replaces any hand-set limits (and is year-specific)
  syncRateSliders();
  document.querySelectorAll('.stat-chips .chip').forEach(ch =>
    ch.classList.toggle('muted', activeTier && ch.dataset.tier !== activeTier));
  applyFiltersAndRender();
}

/* ============================================================
   Controls wiring
   ============================================================ */
function wireControls() {
  // search
  const search = $('search');
  search.addEventListener('input', () => {
    STATE.searchQuery = search.value;
    $('search-clear').hidden = !search.value;
    applyFiltersAndRender();
  });
  $('search-clear').addEventListener('click', () => {
    search.value = ''; STATE.searchQuery = ''; $('search-clear').hidden = true;
    applyFiltersAndRender(); search.focus();
  });

  // crew list: delegated click + arrow-key navigation, sort order, reset
  wireCrewList();
  $('crew-sort').addEventListener('change', (e) => { crewSort = e.target.value; applyFiltersAndRender(); });
  $('filters-reset').addEventListener('click', resetListFilters);

  // field-settings card: collapse / expand
  $('pl-toggle').addEventListener('click', () => setPlCollapsed(!$('pl-bar').classList.contains('collapsed')));

  // rate dual slider
  const rmin = $('rate-min'), rmax = $('rate-max');
  const onRate = () => {
    let lo = parseFloat(rmin.value), hi = parseFloat(rmax.value);
    if (lo > hi) { [lo, hi] = [hi, lo]; }
    // remember what was asked for, one side at a time (only the thumb that moved)
    if (lo !== STATE.rateFilter.min) rateWish.min = lo > RATE_BOUNDS.min ? lo : null;
    if (hi !== STATE.rateFilter.max) rateWish.max = hi < RATE_BOUNDS.max ? hi : null;
    STATE.rateFilter = { min: lo, max: hi };
    activeTier = null;
    document.querySelectorAll('.stat-chips .chip').forEach(ch => ch.classList.remove('muted'));
    $('rate-lo').textContent = fmtRateShort(lo);
    $('rate-hi').textContent = fmtRateShort(hi);
    updateRateFill();
    applyFiltersAndRender();
  };
  rmin.addEventListener('input', onRate);
  rmax.addEventListener('input', onRate);

  // cluster radius
  const cr = $('cluster-radius');
  cr.addEventListener('input', () => {
    STATE.clusterRadius = parseInt(cr.value, 10);
    $('cluster-readout').textContent = STATE.clusterRadius ? STATE.clusterRadius + 'px' : 'off';
    updateClusterFill();
  });
  cr.addEventListener('change', () => {
    // Rebuilding the cluster group used to bring back EVERY dot (ignoring an active
    // incident's top-30 restriction / coverage "only analyzed") and, in compare mode,
    // re-added the crew dots underneath the delta layer.
    MapView.setClusterRadius(STATE.clusterRadius, currentMapIds());
    if (compareMode) MapView.showCompareLayer(getCompare(), { showMoves: compareShowMoves });
  });

  // stat chips
  document.querySelectorAll('.stat-chips .chip').forEach(c =>
    c.addEventListener('click', () => toggleTierFilter(c.dataset.tier)));

  // PL bar (scoped to #pl-bar so the year toggle's segmented buttons aren't caught)
  document.querySelectorAll('#pl-bar .pl-btn').forEach(btn => {
    btn.addEventListener('click', () => setPL(btn.dataset.pl));
  });

  // Year toggle (FY2025 / FY2026) — segmented control under the PL bar
  document.querySelectorAll('#year-bar .yr-btn').forEach(btn => {
    btn.addEventListener('click', () => switchYear(Number(btn.dataset.year)));
  });

  // PL fine-tune slider: live readout on drag (cheap), recompute on release
  // (expensive overlays) — mirrors the rate / cluster sliders.
  const pls = $('pl-slider');
  // While DRAGGING, only preview the readout. STATE.plSlider changes on release (change →
  // setPlSlider), together with the recompute. Mutating it mid-drag let a coverage job
  // that finished during the drag cache its cells under the NEW slider value, so the
  // release found a "cached" result and showed stale numbers under the new PL label.
  pls.addEventListener('input', () => updatePlSliderReadout(parseInt(pls.value, 10)));
  pls.addEventListener('change', () => setPlSlider(parseInt(pls.value, 10)));

  // sidebar toggle
  $('sidebar-toggle').addEventListener('click', toggleSidebar);

  // action buttons
  $('btn-incident').addEventListener('click', toggleIncidentMode);
  $('btn-planner').addEventListener('click', togglePlanner);
  $('btn-hypo').addEventListener('click', toggleHypoTool);
  $('btn-zones').addEventListener('click', toggleZones);
  document.querySelectorAll('#zone-mode .seg-btn').forEach(b =>
    b.addEventListener('click', () => setZoneMode(b.dataset.zmode)));
  $('btn-moat').addEventListener('click', toggleMoat);
  $('btn-coverage').addEventListener('click', toggleCoverage);
  $('btn-desert').addEventListener('click', toggleDesert);
  $('btn-compare').addEventListener('click', toggleCompare);
  $('btn-wildfire').addEventListener('click', toggleWildfire);
  $('btn-watches').addEventListener('click', toggleWatches);
  $('btn-theme').addEventListener('click', toggleTheme);
  $('btn-help').addEventListener('click', () => openModal('glossary'));

  // incident controls
  $('ic-clear').addEventListener('click', clearIncident);
  $('ic-move').addEventListener('click', toggleIncidentMove);
  document.querySelectorAll('#time-filter .seg-btn').forEach(b => {
    b.addEventListener('click', () => {
      document.querySelectorAll('#time-filter .seg-btn').forEach(x => x.classList.remove('active'));
      b.classList.add('active');
      STATE.timeFilter = b.dataset.hr ? parseFloat(b.dataset.hr) : null;
      if (STATE.incidentPin) renderIncident();
    });
  });
  const ir = $('incident-radius');
  ir.addEventListener('input', () => {
    STATE.incidentRadius = parseInt(ir.value, 10);
    $('incident-radius-readout').textContent = STATE.incidentRadius >= 2000 ? 'whole map'
      : STATE.incidentRadius === 0 ? 'off' : STATE.incidentRadius + ' mi';
    if (STATE.incidentPin) MapView.setIncidentRadius(STATE.incidentPin.lat, STATE.incidentPin.lng, STATE.incidentRadius);
  });

  // modal close
  document.querySelectorAll('[data-close]').forEach(b =>
    b.addEventListener('click', () => closeModal(b.dataset.close)));
}

function syncRateSliders() {
  $('rate-min').value = STATE.rateFilter.min;
  $('rate-max').value = STATE.rateFilter.max;
  $('rate-lo').textContent = fmtRateShort(STATE.rateFilter.min);
  $('rate-hi').textContent = fmtRateShort(STATE.rateFilter.max);
  updateRateFill();
}

/* Paint the gradient "selected range" between the two rate thumbs. */
function updateRateFill() {
  renderRateHist();
  const span = RATE_BOUNDS.max - RATE_BOUNDS.min || 1;
  let lo = parseFloat($('rate-min').value), hi = parseFloat($('rate-max').value);
  if (lo > hi) [lo, hi] = [hi, lo];
  const ds = el('.dual-slider');
  if (!ds) return;
  ds.style.setProperty('--lo', ((lo - RATE_BOUNDS.min) / span * 100) + '%');
  ds.style.setProperty('--ro', ((hi - RATE_BOUNDS.min) / span * 100) + '%');
}

/* Paint the gradient fill on the single cluster-radius slider. */
function updateClusterFill() {
  const cr = $('cluster-radius');
  if (!cr) return;
  const pct = (cr.value - cr.min) / ((cr.max - cr.min) || 1) * 100;
  cr.style.setProperty('--fill', pct + '%');
}

/* ============================================================
   PL
   ============================================================ */
function setPL(plKey) {
  STATE.plKey = plKey;
  document.querySelectorAll('#pl-bar .pl-btn').forEach(b => b.classList.toggle('active', b.dataset.pl === plKey));
  updatePlDesc();
  updatePlSliderReadout();
  recomputeAnalyses();
}

/* The line under the PL presets: what the availability model is doing right now. */
function updatePlDesc() {
  const d = $('pl-desc');
  if (!d) return;
  d.textContent = sitrepActive()
    ? 'Sit-rep thinning is on — the PL preset and intensity are not used'
    : keepLabel(effectiveKeepFraction(STATE.plKey))
      + (STATE.plSlider > 0 ? ` (${STATE.plKey === 'none' ? 'no PL preset' : STATE.plKey} + intensity ${STATE.plSlider})` : '');
}

/* One-line summary on the settings card header — still readable when the card is
   collapsed (default on small screens): "FY2026 · PL3 +20 · 62% kept". */
function updatePlSummary() {
  const out = $('pl-summary-text');
  if (!out) return;
  const keep = effectiveKeepFraction(STATE.plKey);
  const txt = `${YEARS[STATE.year].label} · ${sitrepActive() ? 'Sit-rep' : plStampText()} · ${Math.round(keep * 100)}% kept`;
  out.textContent = txt;
  $('pl-toggle').setAttribute('aria-label', `Field settings: ${txt}. Show or hide the controls.`);
  updatePlField();
}
function setPlCollapsed(collapsed, persist = true) {
  $('pl-bar').classList.toggle('collapsed', collapsed);
  $('pl-toggle').setAttribute('aria-expanded', String(!collapsed));
  if (persist) lsSet(PL_COLLAPSED_LS, collapsed ? '1' : '0');
}

/* Fine-tune slider committed (on release): apply the new intensity everywhere. */
function setPlSlider(value) {
  STATE.plSlider = value;
  updatePlSliderReadout();
  updatePlDesc();            // the line under the presets states the effective share too
  recomputeAnalyses();
}

/* Paint the slider fill + show the effective "% of field kept" and whether the
   current setting is lighter / nominal / heavier than the preset. */
function updatePlSliderReadout(previewValue = STATE.plSlider) {
  const slider = $('pl-slider');
  if (slider) {
    const pct = (slider.value - slider.min) / ((slider.max - slider.min) || 1) * 100;
    slider.style.setProperty('--fill', pct + '%');
  }
  const out = $('pl-slider-readout');
  if (out) {
    const keep = effectiveKeepFraction(STATE.plKey, previewValue);
    const word = sitrepActive() ? 'sit-rep' : previewValue <= PL_SLIDER.min ? 'nominal' : 'heavier';
    out.textContent = `${Math.round(keep * 100)}% kept · ${word}`;
  }
  updatePlSummary();
  updatePlField(previewValue);   // the meter previews while the slider is dragged
}

/* Re-run only the on-screen ANALYSES (incident table, open detail panel, and
   any active overlay). Used when the PL preset / fine-tune slider changes:
   crew-set membership is unchanged, so the sidebar list and markers are left
   alone, and overlay caches are keyed by `plKey|plSlider` so they miss naturally
   for the new setting (no manual invalidation needed). */
function recomputeAnalyses() {
  // A planner job still running was started under the previous PL / field — stop it
  // rather than let it finish and present itself as current. Finished runs are kept;
  // their results + legends carry the context they were computed under (runCtxBanner).
  cancelPlannerJob();
  if (STATE.incidentPin) renderIncident();
  if (STATE.selectedCrew && !$('detail-panel').hidden) renderDetail(STATE.selectedCrew);
  if (STATE.activeOverlay === 'moat' && STATE.selectedCrew) startMoat();
  if (STATE.activeOverlay === 'desert') startDesert();
  if (STATE.activeOverlay === 'coverage') startCoverage();
  refreshPlannerIfOpen();   // the planner's "PL · field N crews" line must follow the live PL
}

/* ============================================================
   IMSR-LIVE (removable): first live IMSR integration wiring.
   Inert unless ImsrLive.IMSR_LIVE.enabled AND imsr-live.json loaded. The default
   thinning mode stays 'pl' (existing behavior, untouched). Remove this section +
   the `// IMSR-LIVE` hooks elsewhere (imports, init, renderZones, handleFireClick,
   renderIncident) plus js/imsr_live.js + imsr-live.json to fully revert.
   ============================================================ */
let imsrThinningMode = 'pl';   // 'pl' (default = current behavior) | 'sitrep' (experimental)

async function initImsrLive() {
  if (!ImsrLive.IMSR_LIVE.enabled) return;   // master switch OFF → app unchanged
  await ImsrLive.loadImsrLive();             // fails safe; helpers stay inert on failure
  if (!ImsrLive.isReady()) return;
  injectThinningToggle();
  // A tab left open across midnight: the report that was current when the page loaded goes
  // stale. Re-check when the tab is looked at again and every 10 minutes, so the age flags
  // stay true and — if sit-rep thinning was on — the app SAYS it is back on the PL preset
  // instead of quietly falling back behind a control that still reads "Sit-rep".
  let wasStale = ImsrLive.isStale();
  const recheck = () => {
    const stale = ImsrLive.isStale();
    if (stale === wasStale) return;
    wasStale = stale;
    if (imsrThinningMode === 'sitrep' && !sitrepUsable()) {
      const why = ImsrLive.sitrepUnavailableReason();
      setThinningMode('pl');   // clears the override, drops overlay caches, re-runs what is on screen
      toast(`Sit-rep thinning switched off: ${why}. Thinning by the PL preset again.`, { kind: 'warn', ms: 9000 });
    } else {
      updateThinningUI();
    }
    updateImsrPlLegend();
  };
  document.addEventListener('visibilitychange', () => { if (!document.hidden) recheck(); });
  setInterval(recheck, 10 * 60 * 1000);
  window.__imsrRecheck = recheck;   // test hook (tests/ui-flows)
}

// Small "Thinning" segmented control appended to the PL bar (mirrors #zone-mode).
function injectThinningToggle() {
  const bar = $('pl-bar');
  if (!bar || $('imsr-thin-mode')) return;
  const box = document.createElement('div');
  box.id = 'imsr-thin-mode';
  box.className = 'imsr-thin-mode';
  box.innerHTML = `
    <button type="button" class="tip-term imsr-thin-label" data-tip="thinning">Thinning</button>
    <div class="seg imsr-thin-seg">
      <button class="seg-btn active" data-tmode="pl">PL</button>
      <button class="seg-btn" data-tmode="sitrep" title="Experimental: derive thinning from IMSR national crew totals (review-only)">Sit-rep (exp.)</button>
    </div>
    <span id="imsr-thin-readout" class="imsr-thin-readout"></span>`;
  ($('pl-body') || bar).appendChild(box);
  box.querySelectorAll('.seg-btn').forEach(b =>
    b.addEventListener('click', () => setThinningMode(b.dataset.tmode)));
  updateThinningUI();
}

/* Sit-rep thinning is really in effect: the mode is selected AND today's IMSR file yields
   a usable keep-fraction. Stale / missing data means the engine is on the PL preset — and
   every label must say PL, not sit-rep. */
function sitrepUsable() { return ImsrLive.isReady() && ImsrLive.sitrepKeepFraction() != null; }
function sitrepActive() { return imsrThinningMode === 'sitrep' && sitrepUsable(); }

function setThinningMode(mode) {
  if (mode === imsrThinningMode) return;
  // Never let the control claim "Sit-rep" while the engine would silently use the PL
  // preset: with stale / missing national totals the option is unavailable, and says why.
  if (mode === 'sitrep' && !sitrepUsable()) {
    toast(`Sit-rep thinning is unavailable: ${ImsrLive.sitrepUnavailableReason()}. Still thinning by the PL preset.`, { kind: 'warn' });
    updateThinningUI();
    return;
  }
  imsrThinningMode = mode;
  // Install / clear the keep-fraction override. config.js ignores a null/invalid
  // return, so a missing/invalid sit-rep value fails safe back to PL behavior.
  if (mode === 'sitrep') setKeepFractionOverride(() => ImsrLive.sitrepKeepFraction());
  else setKeepFractionOverride(null);
  updateThinningUI();
  updatePlSliderReadout();             // readout reflects the now-active keep-fraction
  MapView.invalidateOverlayCaches();   // keep-fraction changed though plKey/plSlider didn't
  recomputeAnalyses();                 // same refresh path a PL change uses
}

function updateThinningUI() {
  const box = $('imsr-thin-mode');
  if (!box) return;
  box.querySelectorAll('.seg-btn').forEach(b =>
    b.classList.toggle('active', b.dataset.tmode === imsrThinningMode));
  const usable = sitrepUsable(), on = sitrepActive();
  const sr = box.querySelector('[data-tmode="sitrep"]');
  if (sr) {
    sr.setAttribute('aria-disabled', String(!usable));
    sr.title = usable
      ? 'Experimental: derive thinning from IMSR national crew totals (review-only)'
      : `Unavailable: ${ImsrLive.sitrepUnavailableReason()}`;
  }
  const out = $('imsr-thin-readout');
  if (out) {
    out.textContent = on ? ImsrLive.sitrepReadout() : usable ? '' : `Sit-rep unavailable — ${ImsrLive.sitrepUnavailableReason(true)}`;
    out.title = on || usable ? '' : `Sit-rep thinning needs today's IMSR report with national crew totals: ${ImsrLive.sitrepUnavailableReason()}.`;
    out.classList.toggle('muted', !on);
  }
  const bar = $('pl-bar');
  if (bar) bar.classList.toggle('imsr-sitrep-active', on);
  // While sit-rep drives the keep-fraction the PL preset + intensity are ignored by the
  // engine (config.js effectiveKeepFraction) — lock them so they cannot be mistaken for live.
  document.querySelectorAll('#pl-bar .pl-btn').forEach(b => { b.disabled = on; });
  const pls = $('pl-slider');
  if (pls) pls.disabled = on;
  updatePlDesc();
  updatePlSummary();
}

/* Full recompute after the crew FIELD changes (hypothetical DDL add/re-rate/
   remove): overlay caches share the same plKey|plSlider key but now describe a
   different field, so they must be dropped; the sidebar list / markers refresh
   to add or remove the hypo; then the analyses re-run. */
function recomputeForFieldChange() {
  MapView.invalidateOverlayCaches();
  // A radius simulation on screen was computed over the OLD field (it may even list the
  // removed hypothetical as a threat). Re-run it for the selected crew below; drop it
  // otherwise. The shared-DDP chooser can hold a dead hypothetical row — close it.
  const rerunZone = !!(lastZoneResult && STATE.selectedCrew && lastZoneResult.crewId === STATE.selectedCrew.id && !$('detail-panel').hidden);
  lastZoneResult = null;
  closePanel('ddp-panel');
  // Planner runs + their map layers describe the OLD field (hypo position/rate): stop
  // any running job and clear cushion/sweep cells so nothing stale stays on the map.
  cancelPlannerJob();
  releasePlannerLayers();
  // The hypo's region membership is cached per year; rebuild it so a placed/moved hypo
  // shows up under (only) the GACC region it actually sits in.
  if (crewGacc) { crewGacc = null; if (DATA.zones) buildCrewGacc(); }
  // Zone popups snapshot their crew stats when the layer is drawn — redraw so the
  // numbers include/exclude the hypo too.
  if (STATE.activeOverlay === 'zones' && DATA.zones) { MapView.hideZones(); renderZones(); }
  // Refresh list/markers (hypo in/out). Safe during an incident too: the map keeps the
  // incident's top-N restriction (currentMapIds), only the sidebar list/chips update.
  applyFiltersAndRender();
  // Coverage panel shows an "Include hypothetical DDL" control that only exists
  // while a hypo is placed; rebuild it so the row appears/updates/disappears in
  // step with the hypo. recomputeAnalyses() below handles the footprint recompute.
  if (STATE.activeOverlay === 'coverage') renderCoveragePanel();
  // The Planning workspace reads STATE.hypoCrew as a subject; recomputeAnalyses() ends
  // with refreshPlannerIfOpen(), which keeps it in step with the hypo.
  recomputeAnalyses();
  if (rerunZone && STATE.selectedCrew && $('zone-results')) runZoneAnalysis(STATE.selectedCrew);
}

/* ============================================================
   Sidebar / theme
   ============================================================ */
function toggleSidebar() {
  STATE.sidebarOpen = !STATE.sidebarOpen;
  const app = $('app');
  app.classList.toggle('sidebar-collapsed', !STATE.sidebarOpen);
  $('sidebar-toggle').classList.toggle('flipped', !STATE.sidebarOpen);
  $('sidebar-toggle').title = STATE.sidebarOpen ? 'Collapse sidebar' : 'Expand sidebar';
  $('sidebar-toggle').setAttribute('aria-label', STATE.sidebarOpen ? 'Collapse sidebar' : 'Expand sidebar');
  $('sidebar-toggle').setAttribute('aria-expanded', String(STATE.sidebarOpen));
  $('sidebar-scrim').hidden = !STATE.sidebarOpen;   // only ever visible on narrow screens (CSS)
  MapView.invalidate();
}

function toggleTheme() {
  STATE.theme = STATE.theme === 'dark' ? 'light' : 'dark';
  // data-theme drives which sun/moon SVG is shown (see app.css #btn-theme rules)
  document.documentElement.setAttribute('data-theme', STATE.theme);
  MapView.setTheme(STATE.theme);
  lsSet(THEME_LS, STATE.theme);   // a look-and-feel preference; analysis state is never persisted
}

/* ---------- screen-size behaviour ----------
   Phone: the crew browser is a drawer (closed to start), tools sit behind a menu button.
   Tablet and down: the settings card starts collapsed and the legend joins the panel dock
   (so it cannot share the bottom edge with the panels). All reversible by the user. */
function placeLegend() {
  const leg = $('legend'), dock = $('panel-dock'), key = $('map-key');
  if (!leg || !dock || !key) return;
  if (mqCompact.matches) { if (leg.parentElement !== dock) dock.prepend(leg); }
  else if (leg.nextElementSibling !== key) key.parentElement.insertBefore(leg, key);
}
function setToolsOpen(open) {
  $('action-stack').classList.toggle('tools-open', open);
  $('btn-tools').setAttribute('aria-expanded', String(open));
}
function wireResponsive() {
  $('sidebar-scrim').addEventListener('click', () => { if (STATE.sidebarOpen) toggleSidebar(); });
  // Tablet / phone: the overlay legend lives in the dock; tapping its title folds it away.
  $('legend').addEventListener('click', (e) => {
    if (mqCompact.matches && e.target.closest('.legend-title')) $('legend').classList.toggle('collapsed');
  });
  $('btn-tools').addEventListener('click', () => setToolsOpen(!$('action-stack').classList.contains('tools-open')));
  // Phone: choosing a tool closes the menu so the map (and whatever the tool opened) is visible.
  $('tool-groups').addEventListener('click', (e) => {
    if (isNarrow() && e.target.closest('.action-btn')) setToolsOpen(false);
  });
  const saved = lsGet(PL_COLLAPSED_LS);
  setPlCollapsed(saved != null ? saved === '1' : mqCompact.matches, false);
  if (isNarrow() && STATE.sidebarOpen) toggleSidebar();
  $('sidebar-scrim').hidden = !STATE.sidebarOpen;
  $('sidebar-toggle').setAttribute('aria-expanded', String(STATE.sidebarOpen));
  placeLegend();
  // Re-sync only when a breakpoint is actually CROSSED (phones fire `resize` every time the
  // on-screen keyboard or URL bar moves — that must not close the drawer being typed in).
  // Listens to both the media queries and plain `resize`: some embedded web views deliver
  // one late or not at all.
  let wasNarrow = isNarrow(), wasCompact = mqCompact.matches;
  const sync = () => {
    const n = isNarrow(), c = mqCompact.matches;
    if (n === wasNarrow && c === wasCompact) return;
    placeLegend();
    if (n && !wasNarrow && STATE.sidebarOpen) toggleSidebar();
    if (!n) setToolsOpen(false);
    wasNarrow = n; wasCompact = c;
    MapView.invalidate();
  };
  mqCompact.addEventListener('change', sync);
  mqNarrow.addEventListener('change', sync);
  window.addEventListener('resize', sync);
}

/* ---------- accessibility plumbing ----------
   Toggle buttons across the app mark their state with the `active` class; mirror it to
   aria-pressed in ONE place (a mutation observer) instead of at every call site, so
   assistive tech hears "pressed" for PL / year / overlay / segmented controls — including
   ones rendered later into panels. */
const TOGGLE_SEL = '[data-toggle], .pl-btn, .yr-btn, .seg-btn, .cmp-tab, .cov-vis, .cov-hgrp, .finder-sort';
function syncPressed(root = document) {
  const list = root.matches && root.matches(TOGGLE_SEL) ? [root] : [];
  if (root.querySelectorAll) list.push(...root.querySelectorAll(TOGGLE_SEL));
  for (const b of list) {
    const v = String(b.classList.contains('active'));
    if (b.getAttribute('aria-pressed') !== v) b.setAttribute('aria-pressed', v);
  }
}
function wireA11y() {
  syncPressed();
  const scope = $('app');
  new MutationObserver((muts) => {
    for (const m of muts) {
      if (m.type === 'attributes') { if (m.target.nodeName === 'BUTTON') syncPressed(m.target); }
      else for (const n of m.addedNodes) if (n.nodeType === 1 && !n.classList.contains('leaflet-marker-icon')) syncPressed(n);
    }
  }).observe(scope, { subtree: true, childList: true, attributes: true, attributeFilter: ['class'] });
}

/* Moat needs a selected crew. The button stays focusable + clickable while unavailable
   (aria-disabled, not disabled) so it can SAY what it needs instead of silently doing nothing. */
function setMoatAvailable(on) {
  const b = $('btn-moat');
  if (on) b.removeAttribute('aria-disabled'); else b.setAttribute('aria-disabled', 'true');
}

/* ---------- live-layer feedback ----------
   map.js reports each live feed's loading / loaded / error. A feed that cannot be reached
   used to leave its button "on" over an empty map with no explanation. */
const LAYER_UI = {
  wildfire: { btn: 'btn-wildfire', name: 'wildfire feed' },
  watches:  { btn: 'btn-watches',  name: 'weather-alert feed' },
};
function handleLayerStatus(kind, status) {
  if (kind === 'basemap') {
    if (status === 'error') toast('Basemap tiles could not be loaded (offline, or the tile service is blocked). Crew dots, rankings and overlays still work — only the background map is missing.', { kind: 'warn', key: 'basemap', ms: 9000 });
    return;
  }
  const ui = LAYER_UI[kind];
  const btn = ui && $(ui.btn);
  if (!btn) return;
  if (status === 'error-held') { btn.classList.remove('is-loading'); btn.classList.add('has-error'); return; }
  btn.classList.toggle('is-loading', status === 'loading');
  if (status === 'loaded') btn.classList.remove('has-error');
  if (status === 'error') {
    btn.classList.add('has-error');
    toast(`The live ${ui.name} could not be reached — that layer may be empty or incomplete. Crew data and analysis are not affected. It retries as you move the map.`, { kind: 'warn', key: kind, ms: 8000 });
  }
}

/* ============================================================
   Crew selection / detail panel
   ============================================================ */
function selectCrew(crew, { fly = false, reveal = true } = {}) {
  if (!crew) return;
  STATE.selectedCrew = crew;
  testRate = null;
  setMoatAvailable(true);
  // Drop any radius circle / dots from a previously analyzed crew.
  MapView.clearRadiusCircle();
  MapView.clearSampleDots();
  MapView.highlightCrew(crew);
  if (fly) MapView.flyToCrew(crew);
  closePanel('ddp-panel');
  // The incident ranking AND the moat are computed with the selected crew as the
  // Model-D subject (it is exempt from PL thinning; competitors are thinned around
  // it). So when the selection changes, BOTH must be recomputed for the new subject —
  // otherwise the detail badge / incident table / moat still describe the PREVIOUS
  // crew's hypothesis. This only drifts once PL thinning is active: at PL none nobody
  // is thinned, so the exempt subject is irrelevant and every crew's rank is the same
  // regardless of who is selected. (A locally-cheap crew is rank #1 on its own moat
  // but gets thinned out of a table ranked around a DIFFERENT subject — the exact
  // "moat says #1, incident says thinned out" contradiction seen at PL3/PL5.)
  if (STATE.incidentPin) renderIncident();          // re-rank with the new subject → fresh lastIncidentRows
  if (STATE.activeOverlay === 'moat') startMoat({ focus: true });  // redraw (and frame) the moat for the newly selected crew
  renderDetail(crew);                               // reads the now-current lastIncidentRows
  if (reveal) revealPanel('detail-panel');          // a user pick: make sure the crew panel is on screen
  // refresh list selection state
  syncListSelection();
  if (companyOpenName) renderCompanyPanel();   // its "selected" row follows
  refreshPlannerIfOpen(); // the newly-selected real crew is now an available subject
}

/* Reflect STATE.selectedCrew on the sidebar rows (class + aria-selected) without re-rendering. */
function syncListSelection() {
  const id = STATE.selectedCrew ? STATE.selectedCrew.id : null;
  document.querySelectorAll('.crew-item').forEach(n => {
    const on = n.dataset.id === id;
    n.classList.toggle('selected', on);
    n.setAttribute('aria-selected', String(on));
  });
}

function renderDetail(crew) {
  const panel = $('detail-panel');
  const groupKey = `${crew.lat.toFixed(4)},${crew.lng.toFixed(4)}`;
  const group = DATA.ddpGroups[groupKey] || [crew];
  const shareNote = group.length > 1
    ? `<div class="hint">⌂ Shares this DDP with ${group.length - 1} other crew${group.length > 2 ? 's' : ''}.</div>` : '';

  // incident rank badge
  let incidentBadge = '';
  if (STATE.incidentPin && lastIncidentRows.length) {
    const row = lastIncidentRows.find(r => r.crew.id === crew.id);
    // The selected crew is the Model-D subject, so PL thinning never removes it; the
    // only reason it can be absent is the time filter putting the incident out of reach.
    incidentBadge = row
      ? `<button type="button" class="rank-badge-lg" id="detail-to-incident" title="Rank at the active incident — click for the full incident list">◎ Rank #${row.rank} at incident · ${fmtMoney(row.cost)}</button>`
      : `<div class="note-flag">${STATE.timeFilter ? `Beyond the ${STATE.timeFilter}h mobilization window` : 'Not in the available field'} for the active incident.</div>`;
  }

  const noteFlag = crew.notes
    ? `<div class="note-flag">⚑ ${esc(crew.notes)}</div>` : '';

  panel.innerHTML = `
    <div class="panel-head">
      <div>
        <div class="panel-title">${esc(crew.id)} · ${fmtRate(crew.rate)}/hr <span class="yr-tag">${YEARS[STATE.year].label}</span></div>
        <div class="panel-sub">${crew.hypo ? esc(crew.company) : `<button type="button" class="link-btn co-link" data-company title="Open this company: its crews, rates and coverage">${esc(crew.company)}</button>${isHomeCrew(crew) ? ' <span class="hint">· home company</span>' : ''}`}</div>
      </div>
      <div class="panel-head-btns">
        <button class="panel-min" data-min title="Minimize">–</button>
        <button class="panel-close" data-pc="detail-panel" title="Close (Esc)">×</button>
      </div>
    </div>
    <div class="panel-body">
      ${incidentBadge}
      ${noteFlag}
      <div class="kv-grid">
        <div class="kv"><span class="kv-label">Global rank · ${YEARS[STATE.year].label}</span><span class="kv-val big">#${crew.rank}</span></div>
        <div class="kv"><span class="kv-label">Rate tier</span><span class="kv-val"><span class="tdot" style="background:var(--${crew.color})"></span>${capitalize(crew.color)}</span></div>
        <div class="kv"><span class="kv-label">Base cost</span><span class="kv-val">${fmtMoney(crew.base_cost)}</span></div>
        <div class="kv"><span class="kv-label">Dispatch zone</span><span class="kv-val" style="font-size:var(--text-base)">${esc(crew.hucc)}</span></div>
      </div>
      <div class="kv"><span class="kv-label">DDL</span><span class="kv-val" style="font-size:var(--text-sm);font-weight:500">${esc(crew.ddl)}</span></div>
      ${shareNote}

      <!-- Zone analysis -->
      <div class="section">
        <div class="section-title"><span><span class="accent">◈</span> Competitive radius</span>
          <span class="filter-readout" id="zr-readout">${zoneRadius} mi</span></div>
        <input id="zone-radius" class="range" type="range" min="${ZONE_SIM.minRadius}" max="${ZONE_SIM.maxRadius}" step="25" value="${zoneRadius}" aria-label="Competitive radius in miles" />
        <div class="btn-row" style="margin-top:9px">
          <button id="run-zone" class="btn btn-primary full">${validTestRate() && testRate !== crew.rate ? `Run simulation at test rate ${fmtRate(testRate)}` : 'Run simulation (~100 pts)'}</button>
        </div>
        <div id="zone-results"></div>
      </div>

      <!-- Rate sensitivity -->
      <div class="section">
        <div class="section-title"><span><span class="accent">$</span> Rate sensitivity</span></div>
        <div class="nudge-row">
          <button class="btn nudge" data-nudge="-0.5">−50¢</button>
          <button class="btn nudge" data-nudge="-0.1">−10¢</button>
          <input id="rate-test" class="input" type="number" step="0.01" min="1" aria-label="Test hourly rate" value="${(testRate ?? crew.rate).toFixed(2)}" />
          <button class="btn nudge" data-nudge="0.1">+10¢</button>
          <button class="btn nudge" data-nudge="0.5">+50¢</button>
          <button class="btn nudge" id="rate-reset" title="Reset to current rate">↺</button>
        </div>
        <div id="rate-results" class="hint" style="margin-top:8px">Adjust rate, then run the simulation above to see the impact.</div>
      </div>

      <!-- Moat -->
      <div class="section">
        <div class="section-title"><span><span class="accent">▦</span> Moat overlay</span></div>
        <button id="detail-moat" data-toggle class="btn full ${STATE.activeOverlay === 'moat' ? 'active' : ''}">${STATE.activeOverlay === 'moat' ? 'Hide moat map' : 'Show competitive moat (350mi)'}</button>
      </div>

      <!-- Planning workspace -->
      <div class="section">
        <div class="section-title"><span><span class="accent"><svg class="i i-sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="6" cy="19" r="3"/><path d="M9 19h8.5a3.5 3.5 0 0 0 0-7h-11a3.5 3.5 0 0 1 0-7H15"/><circle cx="18" cy="5" r="3"/></svg></span> Planning workspace</span></div>
        <button id="detail-planner" class="btn full">Analyze this crew in Planner</button>
        <div class="hint" style="margin-top:5px">What it should charge, where it could be based, and whether it adds new ground — for this crew.</div>
      </div>
    </div>`;

  panel.hidden = false; dockNote(panel.id);
  wireMinimize(panel);

  // wire detail interactions
  el('[data-pc]', panel).addEventListener('click', () => closeDetail());
  const coLink = el('[data-company]', panel);
  if (coLink) coLink.addEventListener('click', () => openCompany(crew.company));
  const toIncident = $('detail-to-incident');
  if (toIncident) toIncident.addEventListener('click', () => dockActivate('incident-panel'));
  const zr = $('zone-radius');
  zr.addEventListener('input', () => {
    zoneRadius = parseInt(zr.value, 10);
    $('zr-readout').textContent = zoneRadius + ' mi';
    showRadiusCircle(); // live-update the visible radius circle
  });
  $('run-zone').addEventListener('click', () => runZoneAnalysis(crew));
  panel.querySelectorAll('.nudge[data-nudge]').forEach(b =>
    b.addEventListener('click', () => nudgeRate(crew, parseFloat(b.dataset.nudge))));
  $('rate-reset').addEventListener('click', () => { testRate = null; $('rate-test').value = crew.rate.toFixed(2); $('rate-results').innerHTML = 'Reset to current rate.'; syncRunZoneLabel(crew); });
  $('rate-test').addEventListener('change', () => {
    const v = parseFloat($('rate-test').value);
    testRate = Number.isFinite(v) ? v : null;   // emptied box = no test rate (never NaN)
    if (testRate == null) { $('rate-test').value = crew.rate.toFixed(2); $('rate-results').innerHTML = 'Reset to current rate.'; syncRunZoneLabel(crew); return; }
    runRateAnalysis(crew);
  });
  $('detail-moat').addEventListener('click', toggleMoat);
  $('detail-planner').addEventListener('click', () => openPlanner('real'));

  // re-render persisted results if present
  if (lastZoneResult && lastZoneResult.crewId === crew.id) renderZoneResults(lastZoneResult);
}

function closeDetail() {
  closePanel('detail-panel');
  STATE.selectedCrew = null;
  testRate = null;
  lastZoneResult = null;
  MapView.clearHighlight();
  MapView.clearSampleDots();
  MapView.clearRadiusCircle();
  syncListSelection();
  if (companyOpenName) renderCompanyPanel();                  // its "selected" row
  if (STATE.activeOverlay === 'moat') clearActiveOverlay();   // also hides the progress chip of a cancelled run
  setMoatAvailable(false);
  // The incident table was ranked with this crew as the always-available subject; with no
  // crew selected it must be ranked again, or it keeps a row (and a rank order) that the
  // next re-render silently drops.
  if (STATE.incidentPin) renderIncident();
  refreshPlannerIfOpen(); // the real-crew subject is no longer selected
}

/* ============================================================
   Zone analysis
   ============================================================ */
/* A usable what-if rate: finite and positive. An emptied/garbage box is "no test rate". */
function validTestRate() { return Number.isFinite(testRate) && testRate > 0; }

function runZoneAnalysis(crew) {
  const useTest = validTestRate();
  const sourceCrew = useTest ? makeRateVariant(crew, testRate) : crew;
  const pool = useTest ? DATA.crews.map(c => c.id === crew.id ? sourceCrew : c) : DATA.crews;
  const result = runZoneSimulation(sourceCrew, zoneRadius, pool, STATE.plKey);
  result.crewId = crew.id;
  // Run-context snapshot (display-only): what state these numbers were computed
  // under, so the panel can keep saying it even if the live state changes.
  result.ctx = { year: STATE.year, plKey: STATE.plKey, plSlider: STATE.plSlider, thin: sitrepStamp(), radius: zoneRadius,
    // A what-if run must never pass for the contract rate: remember the rate it used.
    testRate: useTest && testRate !== crew.rate ? testRate : null, baseRate: crew.rate };
  lastZoneResult = result;
  renderZoneResults(result);
  // Visible radius boundary for the analysis (separate from the incident circle).
  showRadiusCircle();
  // Sample dots are debug-only; hidden in normal use.
  if (DEBUG_DOTS) MapView.showSampleDots(result.points.slice(0, ZONE_SIM.sampleDotsOnMap));
  else MapView.clearSampleDots();
}

function renderZoneResults(r) {
  const box = $('zone-results');
  if (!box) return;

  // Defensive guard: under Model D the analyzed crew is always present, so this
  // only triggers if no grid points were generated for the radius.
  if (r.total_pts === 0) {
    box.innerHTML = `<div class="hint" style="margin-top:11px">${r.off_land > 0
      ? 'No US land lies within this radius, so there is nothing to simulate — widen the radius.'
      : 'No sample points generated for this radius.'}</div>`;
    return;
  }
  // Sample points in the ocean / Canada / Mexico are not counted (ZONE_SIM.landMask): say so,
  // because the shares below are then "of the US land inside the circle", over fewer points.
  const offLandNote = r.off_land > 0
    ? `<div class="hint" style="margin-top:6px">${r.off_land} of ${r.total_pts + r.off_land} sample points fell in the ocean, Canada or Mexico and are not counted — the shares are over the <b>${r.total_pts}</b> points on US land.</div>`
    : '';

  const threats = r.threat_list.length
    ? `<div class="section-title" style="margin-top:11px"><span>Threats (beat you ≥30%)</span></div>
       <table class="dtable"><thead><tr><th>Crew</th><th>Company</th><th class="num">Rate</th><th class="num">Beat%</th><th></th></tr></thead>
       <tbody>${r.threat_list.map(t => `
         <tr class="clickable" data-id="${t.id}">
           <td><span class="tdot" style="background:var(--${t.crew.color})"></span>${esc(t.id)}</td>
           <td class="t-company" title="${esc(t.crew.company)}">${esc(t.crew.company)}</td>
           <td class="num">${fmtRate(t.crew.rate)}</td>
           <td class="num">${t.beat_pct}%</td>
           <td><button class="btn btn-sm dossier-btn icon-btn" data-dossier="${esc(t.id)}" title="Competitor dossier — join every run's read on this crew" aria-label="Open competitor dossier for ${esc(t.id)}"><svg class="i i-sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/><path d="M8 13h8"/><path d="M8 17h5"/></svg></button></td>
         </tr>`).join('')}</tbody></table>`
    : `<div class="hint" style="margin-top:9px">No crew beats you in ≥30% of sampled incidents — strong position.</div>`;

  box.innerHTML = `
    <div class="result-grid" style="margin-top:11px">
      <div class="result-cell"><div class="rc-val">${r.top10_pct}%</div><div class="rc-label">Top-10</div></div>
      <div class="result-cell"><div class="rc-val">${r.top20_pct}%</div><div class="rc-label">Top-20</div></div>
      <div class="result-cell"><div class="rc-val">${r.avg_rank}</div><div class="rc-label">Avg rank</div></div>
      <div class="result-cell"><div class="rc-val">${r.median_rank}</div><div class="rc-label">Median rank</div></div>
      <div class="result-cell"><div class="rc-val">${r.total_pts}</div><div class="rc-label">${r.off_land > 0 ? 'US-land pts' : 'Pts sampled'}</div></div>
      <div class="result-cell"><div class="rc-val"${r.ctx && r.ctx.thin ? ' style="font-size:var(--text-sm)"' : ''}>${r.ctx && (r.ctx.thin || r.ctx.plSlider > 0 || PL_CONFIG[r.ctx.plKey].keepFraction < 1) ? esc(plStampText(r.ctx.plKey, r.ctx.plSlider, r.ctx.thin || null)) : '—'}</div><div class="rc-label">${r.ctx && r.ctx.thin ? 'Thinning @ run' : 'PL @ run'}</div></div>
    </div>
    ${r.ctx && r.ctx.testRate != null ? `<div class="note-flag" style="margin-top:8px"><b>What-if:</b> simulated at the test rate <b>${fmtRate(r.ctx.testRate)}/hr</b>, not the contract rate ${fmtRate(r.ctx.baseRate)}/hr. Press ↺ in Rate sensitivity and re-run for the real standing.</div>` : ''}
    ${offLandNote}
    ${ctxStamp(...(r.ctx ? [YEARS[r.ctx.year].label, plStampText(r.ctx.plKey, r.ctx.plSlider, r.ctx.thin || null), r.ctx.testRate != null ? `test rate ${fmtRate(r.ctx.testRate)}` : null, `${r.ctx.radius} mi disc · ${r.total_pts} pts`, 'availability: global thinning'] : []))}
    <div style="margin-top:8px;display:flex;gap:4px;flex-wrap:wrap">
      <span style="display:inline-block;padding:2px 7px;border-radius:999px;font-size:10px;font-weight:600;background:rgba(16,185,129,.18);border:1px solid rgba(16,185,129,.5)">1–5: ${r.band1_5}</span>
      <span style="display:inline-block;padding:2px 7px;border-radius:999px;font-size:10px;font-weight:600;background:rgba(132,204,22,.18);border:1px solid rgba(132,204,22,.5)">6–10: ${r.band6_10}</span>
      <span style="display:inline-block;padding:2px 7px;border-radius:999px;font-size:10px;font-weight:600;background:rgba(234,179,8,.18);border:1px solid rgba(234,179,8,.5)">11–20: ${r.band11_20}</span>
      <span style="display:inline-block;padding:2px 7px;border-radius:999px;font-size:10px;font-weight:600;background:rgba(249,115,22,.18);border:1px solid rgba(249,115,22,.5)">21+: ${r.band21plus}</span>
    </div>
    <div class="hint" style="margin-top:5px;font-size:var(--text-xs)">#1 win rate: ${r.win_pct}% · top-5: ${r.top5_pct}% — diagnostic</div>
    ${threats}
    ${ASSUMPTIONS_DETAILS}`;

  box.querySelectorAll('tr.clickable').forEach(tr =>
    tr.addEventListener('click', () => selectCrew(DATA.byId[tr.dataset.id], { fly: true })));
  box.querySelectorAll('[data-dossier]').forEach(b =>
    b.addEventListener('click', (e) => { e.stopPropagation(); openDossier(b.dataset.dossier); }));
}

/* ============================================================
   Rate sensitivity
   ============================================================ */
function nudgeRate(crew, delta) {
  const cur = validTestRate() ? testRate : crew.rate;
  testRate = Math.round((cur + delta) * 100) / 100;
  $('rate-test').value = testRate.toFixed(2);
  runRateAnalysis(crew);
}
/* The "Run simulation" button names the rate it will use — the contract rate, or the
   what-if rate currently in the Rate-sensitivity box. */
function syncRunZoneLabel(crew) {
  const b = $('run-zone');
  if (b) b.textContent = validTestRate() && testRate !== crew.rate ? `Run simulation at test rate ${fmtRate(testRate)}` : 'Run simulation (~100 pts)';
}

function runRateAnalysis(crew) {
  syncRunZoneLabel(crew);
  if (testRate == null || isNaN(testRate)) return;
  if (testRate <= 0) {   // a $0/negative rate produces nonsense NICC numbers
    $('rate-results').innerHTML = '<span class="note-flag">Enter a positive test rate.</span>';
    return;
  }
  const r = rateSensitivity(crew, testRate, zoneRadius, DATA.crews, STATE.plKey);
  const diff = testRate - crew.rate;
  const sign = (n) => (parseFloat(n) > 0 ? '+' : '');
  const cls = (n, invert = false) => {
    const v = parseFloat(n) * (invert ? -1 : 1);
    return v > 0 ? 'pos' : v < 0 ? 'neg' : '';
  };

  // Rank at the CURRENT rate in the same convention as new_gl_rank (1 + strictly cheaper
  // crews, ties share a rank). The header's "Global rank" is the data file's sequential
  // rank, which numbers tied crews 1..n in arbitrary order — so a $47.93 crew listed as
  // "#9" used to read "New global rank #1" at an UNCHANGED rate. Show like against like.
  const curGlRank = DATA.crews.filter(c => c.id !== crew.id && c.rate < crew.rate).length + 1;
  const signedMoney = (v) => (v < 0 ? '−' : v > 0 ? '+' : '') + fmtMoney(Math.abs(v));

  // breakeven vs top threat
  const topThreat = r.base.threat_list[0]?.crew;
  // Rounded DOWN to the cent: the copy says "charge ≤ $X to tie", and rounding to nearest
  // showed a rate half a cent above the exact tie in ~60% of cases — at which the crew loses.
  const beExact = topThreat ? breakevenRate(crew, topThreat, crew.lat, crew.lng) : null;
  const be = beExact != null ? Math.floor(beExact * 100 + 1e-7) / 100 : null;

  $('rate-results').innerHTML = `
    <div class="result-grid">
      <div class="result-cell"><div class="rc-val ${diff > 0 ? 'neg' : diff < 0 ? 'pos' : ''}">${fmtRate(testRate)}</div><div class="rc-label">Test rate (${sign(diff)}${diff.toFixed(2)})</div></div>
      <div class="result-cell"><div class="rc-val">#${curGlRank} → #${r.new_gl_rank}</div><div class="rc-label">Rate rank · ties share a rank</div></div>
      <div class="result-cell"><div class="rc-val ${diff > 0 ? 'neg' : diff < 0 ? 'pos' : ''}">${signedMoney(r.delta_base)}</div><div class="rc-label">Δ base cost</div></div>
      <div class="result-cell"><div class="rc-val ${cls(r.delta_top10)}">${sign(r.delta_top10)}${r.delta_top10}%</div><div class="rc-label">Δ top-10</div></div>
      <div class="result-cell"><div class="rc-val ${cls(r.delta_rank, true)}">${sign(r.delta_rank)}${r.delta_rank}</div><div class="rc-label">Δ avg rank</div></div>
      <div class="result-cell"><div class="rc-val">${be ? fmtRate(be) : '—'}</div><div class="rc-label">Tie rate vs #1 threat</div></div>
    </div>
    ${be ? `<div class="hint" style="margin-top:7px">Tie rate vs top threat <b>${esc(topThreat.id)}</b> (${fmtRate(topThreat.rate)}) at zone center: charge ≤ <b>${fmtRate(be)}</b> to tie its delivered cost. A competitive tie-point, not an economic break-even.</div>` : ''}`;
}

/* ============================================================
   Standalone hypothetical DDL tool
   A user-placed "what-if" crew. Once dropped it is injected into DATA.crews and
   therefore participates — as a normal competitor — in every analysis that runs
   over the crew set: incident ranking, competitive radius, moat, and rate desert.
   The rank/color fields are display-only; all NICC math keys off base_cost / rate
   / lat / lng, so the hypo is exact in the analysis without re-ranking real crews.
   ============================================================ */

/* Global rate-rank position among REAL crews (for display only; does not mutate
   any real crew's rank). */
function globalRankForRate(rate) {
  let n = 1;
  for (const c of DATA.crews) { if (!c.hypo && c.rate < rate) n++; }
  return n;
}

/* Build a full crew object — same shape as a real crew — for the hypo DDL. */
function createHypotheticalCrew(lat, lng, rate) {
  const r = Math.round(Number(rate) * 100) / 100;
  const rank = globalRankForRate(r);
  return {
    id: HYPO_CONFIG.id,
    company: 'Hypothetical DDL',
    hucc_code: '', hucc_name: 'Hypothetical', hucc: 'Hypothetical placement',
    disp_unit_id: null,
    ddl: `Hypothetical @ ${lat.toFixed(3)}, ${lng.toFixed(3)}`,
    rate: r,
    base_cost: baseCostFor(r),
    lat, lng,
    geo_quality: 'hypothetical', notes: '',
    rank, color: tierForRank(r),   // tier from RATE (like real crews), not rank
    hypo: true,
  };
}

/* Inject the hypo crew into the live data structures (single instance). */
function addHypotheticalCrewToAnalysis(crew) {
  removeHypotheticalCrewFromAnalysis();
  DATA.crews.push(crew);
  DATA.crews.sort((a, b) => a.rank - b.rank);
  DATA.byId[crew.id] = crew;
  const key = `${crew.lat.toFixed(4)},${crew.lng.toFixed(4)}`;
  (DATA.ddpGroups[key] ||= []).push(crew);
  STATE.hypoCrew = crew;
}

/* Remove the hypo crew from the live data structures. */
function removeHypotheticalCrewFromAnalysis() {
  const existing = STATE.hypoCrew || DATA.byId[HYPO_CONFIG.id];
  if (!existing) return;
  DATA.crews = DATA.crews.filter(c => c.id !== HYPO_CONFIG.id);
  delete DATA.byId[HYPO_CONFIG.id];
  const key = `${existing.lat.toFixed(4)},${existing.lng.toFixed(4)}`;
  const g = DATA.ddpGroups[key];
  if (g) {
    // Splice IN PLACE: when the hypo was dropped on an existing crew's dot, that map
    // marker holds this same array — reassigning a filtered copy left a ghost HYPO in
    // the marker's group ("2 crews · shared DDP" with a dead row) until a year switch.
    for (let i = g.length - 1; i >= 0; i--) if (g[i].id === HYPO_CONFIG.id) g.splice(i, 1);
    if (g.length === 0) delete DATA.ddpGroups[key];
  }
  STATE.hypoCrew = null;
}

/* Open / close the tool panel. */
function toggleHypoTool() {
  const panel = $('hypo-panel');
  if (!panel.hidden && STATE.mode !== 'hypo_placing') {
    if (dockActive !== 'hypo-panel') { dockActivate('hypo-panel'); return; }   // behind another tab → show it
    closeHypoTool();
    return;
  }
  $('btn-hypo').classList.add('active');
  renderHypotheticalDDLTool();
}
function closeHypoTool() {
  if (STATE.mode === 'hypo_placing') { STATE.mode = 'browse'; hypoPlaceOrigin = null; MapView.setCrosshair(false); }
  closePanel('hypo-panel');
  $('btn-hypo').classList.remove('active');
}

/* Render the tool panel (placement, rate, and — once placed — standing). */
function renderHypotheticalDDLTool() {
  const panel = $('hypo-panel');
  const h = STATE.hypoCrew;
  const placing = STATE.mode === 'hypo_placing';
  const rateVal = (h ? h.rate : hypoDraftRate).toFixed(2);
  panel.innerHTML = `
    <div class="panel-head">
      <div>
        <div class="panel-title" style="color:var(--violet-text)">⚲ Hypothetical DDL</div>
        <div class="panel-sub">${h ? esc(h.ddl) : 'Place a what-if crew on the map'}</div>
      </div>
      <div class="panel-head-btns">
        <button class="panel-min" data-min title="Minimize">–</button>
        <button class="panel-close" data-pc="hypo-panel" title="Close">×</button>
      </div>
    </div>
    <div class="panel-body">
      <div class="hint">A fully-simulated competitor. Once placed it’s ranked by exact NICC cost and counted in incident, competitive-radius, moat &amp; rate-desert analysis — just like a real crew.</div>

      <div class="section" style="border-top:none;padding-top:0">
        <div class="section-title"><span><span class="accent">⚑</span> Placement</span></div>
        <button id="hypo-place" data-toggle class="btn full ${placing ? 'active' : ''}">${placing ? 'Click the map to drop the pin… (Esc cancels)' : h ? 'Re-place pin' : 'Click map to place DDL'}</button>
        ${h ? `<div class="hint" style="margin-top:6px">Location: ${h.lat.toFixed(3)}, ${h.lng.toFixed(3)}</div>` : ''}
      </div>

      <div class="section">
        <div class="section-title"><span><span class="accent">$</span> Rate ($/hr)</span></div>
        <div class="nudge-row">
          <button class="btn nudge" data-hnudge="-0.5">−50¢</button>
          <button class="btn nudge" data-hnudge="-0.1">−10¢</button>
          <input id="hypo-rate" class="input" type="number" step="0.01" min="1" value="${rateVal}" aria-label="Hypothetical crew hourly rate" />
          <button class="btn nudge" data-hnudge="0.1">+10¢</button>
          <button class="btn nudge" data-hnudge="0.5">+50¢</button>
        </div>
      </div>

      ${h ? `
      <div class="section">
        <div class="section-title"><span><span class="accent">◈</span> Standing in the field</span></div>
        <div class="result-grid">
          <div class="result-cell"><div class="rc-val">#${h.rank}</div><div class="rc-label">Rate rank</div></div>
          <div class="result-cell"><div class="rc-val"><span class="tdot" style="background:var(--${h.color})"></span>${capitalize(h.color)}</div><div class="rc-label">Tier</div></div>
          <div class="result-cell"><div class="rc-val">${fmtMoney(h.base_cost)}</div><div class="rc-label">Base cost</div></div>
        </div>
        <div class="hint" style="margin-top:6px">Live in incident, competitive-radius, moat &amp; coverage analysis. Adjust the rate or re-place the pin above; everything recomputes instantly.</div>
        <div class="btn-row" style="margin-top:9px">
          <button id="hypo-remove" class="btn full">Remove hypothetical DDL</button>
        </div>`
      : `<div class="hint">Set a rate, then place the pin. Default $${HYPO_CONFIG.defaultRate.toFixed(2)} ≈ field median.</div>`}
      ${h ? `
      <div class="section">
        <button id="hypo-open-planner" class="btn full"><span class="accent"><svg class="i i-sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="6" cy="19" r="3"/><path d="M9 19h8.5a3.5 3.5 0 0 0 0-7h-11a3.5 3.5 0 0 1 0-7H15"/><circle cx="18" cy="5" r="3"/></svg></span>&nbsp; Open in Planning workspace</button>
        <div class="hint" style="margin-top:5px">What it should charge, where it could be based, and whether it adds new ground (press <b>P</b>).</div>
      </div>` : ''}
    </div>`;
  panel.hidden = false; dockNote(panel.id);
  wireMinimize(panel);

  el('[data-pc]', panel).addEventListener('click', closeHypoTool);
  $('hypo-place').addEventListener('click', () => enterHypoPlacement());
  const rateInput = $('hypo-rate');
  rateInput.addEventListener('change', () => commitHypoRate(parseFloat(rateInput.value)));
  panel.querySelectorAll('.nudge[data-hnudge]').forEach(b =>
    b.addEventListener('click', () => commitHypoRate((parseFloat(rateInput.value) || hypoDraftRate) + parseFloat(b.dataset.hnudge))));
  if ($('hypo-remove')) $('hypo-remove').addEventListener('click', removeHypoCrew);
  if ($('hypo-open-planner')) $('hypo-open-planner').addEventListener('click', () => openPlanner('hypo'));
}

/* Arm placement mode — next map / marker click drops the hypo DDL. */
/* `show: false` arms placement WITHOUT switching to the Hypo DDL panel — used when the
   placement is started from the Planner or from Coverage, so the user stays in the panel
   they are working in. `origin` is remembered until the pin lands. */
let hypoPlaceOrigin = null;     // 'planner' | 'coverage' | null — where a placement was started
function refreshHypoToolIfOpen() { if (!$('hypo-panel').hidden) renderHypotheticalDDLTool(); }
function refreshCoverageIfOpen() { if (STATE.activeOverlay === 'coverage' && !$('coverage-panel').hidden) renderCoveragePanel(); }
function enterHypoPlacement({ show = true, origin = null } = {}) {
  // One placement at a time: an incident that was armed but never placed is cancelled;
  // a placed incident simply stops being "moved".
  if (incidentArmed() && !STATE.incidentPin) clearIncident();
  STATE.mode = 'hypo_placing';
  hypoPlaceOrigin = origin;
  syncIncidentBar();            // un-arms "Move pin" and turns the crosshair on for the hypo
  if (show) { renderHypotheticalDDLTool(); revealPanel('hypo-panel'); }
  else {
    refreshHypoToolIfOpen();
    toast('Click the map where the hypothetical crew should be based. Esc cancels.', { key: 'hypo-arm', ms: 6000 });
  }
  refreshPlannerIfOpen();       // their "place" buttons show the armed state
  refreshCoverageIfOpen();
}
/* Esc while placing: back to normal clicking, nothing placed, no panel opened. */
function cancelHypoPlacement() {
  STATE.mode = 'browse';
  hypoPlaceOrigin = null;
  MapView.setCrosshair(false);
  refreshHypoToolIfOpen();
  refreshPlannerIfOpen();
  refreshCoverageIfOpen();
}

/* Drop the hypo DDL at a point with the current draft rate, inject, and refresh. */
function placeHypoCrew(lat, lng) {
  STATE.mode = 'browse';
  MapView.setCrosshair(false);
  // If the hypo is the crew open in the detail panel, the selection must follow it to
  // the new object/location — otherwise every analysis keeps running on the OLD spot
  // (and renderDetail threw on the deleted DDP group, aborting the moat recompute).
  const wasSelected = STATE.selectedCrew && STATE.selectedCrew.id === HYPO_CONFIG.id;
  const crew = createHypotheticalCrew(lat, lng, hypoDraftRate);
  addHypotheticalCrewToAnalysis(crew);
  if (wasSelected) {
    STATE.selectedCrew = crew;
    lastZoneResult = null;            // radius sim belonged to the old location
    MapView.clearRadiusCircle();
    MapView.clearSampleDots();
  }
  MapView.setHypoPin(lat, lng);
  // Placed from the Planner: it becomes the Planner's subject. The Hypo DDL panel is only
  // refreshed if it is already open — rendering it used to OPEN it, which is how a panel
  // nobody asked for kept appearing after a placement.
  if (hypoPlaceOrigin === 'planner') plannerSubjectKind = 'hypo';
  // Added to a company from Coverage: it is being studied as an addition to that company, so
  // the Planner's "competing as" starts there instead of at "new company". One click changes
  // it back, and the Planner states which is in force.
  if (hypoPlaceOrigin === 'coverage' && coverageCompanies().length && hypoScenario === 'probe') hypoScenario = 'add';
  hypoPlaceOrigin = null;
  refreshHypoToolIfOpen();
  recomputeForFieldChange();
}

/* Apply a new rate to the (placed) hypo DDL, keeping its location. */
function commitHypoRate(rate) {
  if (isNaN(rate) || rate <= 0) return;
  // The box says min $1 but a typed value / −50¢ nudge was not held to it; sub-$1 rates are
  // meaningless here and broke the planner's sweep grid (empty grid → panel failed to render).
  hypoDraftRate = Math.max(1, Math.round(rate * 100) / 100);
  if (STATE.hypoCrew) {
    const { lat, lng } = STATE.hypoCrew;
    const wasSelected = STATE.selectedCrew && STATE.selectedCrew.id === HYPO_CONFIG.id;
    const crew = createHypotheticalCrew(lat, lng, hypoDraftRate);
    addHypotheticalCrewToAnalysis(crew); // replaces the existing instance
    if (wasSelected) { STATE.selectedCrew = crew; lastZoneResult = null; }   // old-rate sim results must not re-render under the new rate
    refreshHypoToolIfOpen();
    recomputeForFieldChange();
  } else {
    refreshHypoToolIfOpen();     // just update the draft value shown
    refreshPlannerIfOpen();
  }
}

/* Remove the hypo DDL entirely and restore the real field. Tears down the whole
   hypo workflow: close the detail panel if the hypo was selected, close the hypo
   panel itself, and clear the pin — nothing stale is left on screen. The coverage
   panel re-renders via recomputeForFieldChange() and reverts to its "Add
   hypothetical crew" entry point. */
function removeHypoCrew() {
  const wasSelected = STATE.selectedCrew && STATE.selectedCrew.id === HYPO_CONFIG.id;
  coverageIncludeHypo = false; // drop it from any active coverage analysis
  removeHypotheticalCrewFromAnalysis();
  MapView.clearHypoPin();
  if (wasSelected) closeDetail();
  closeHypoTool();
  recomputeForFieldChange();
}

/* Clicking the hypo map marker: drop incident here / re-place / open its panel.
   The hypo panel is the crew's home, so a normal click reopens it rather than
   bouncing into the generic crew-detail/analysis panel. */
function handleHypoMarkerClick() {
  const h = STATE.hypoCrew;
  if (!h) return;
  if (STATE.mode === 'incident') return dropIncident(h.lat, h.lng);
  if (STATE.mode === 'hypo_placing') return placeHypoCrew(h.lat, h.lng);
  $('btn-hypo').classList.add('active');
  renderHypotheticalDDLTool();
}

/* ============================================================
   Part 1 planning tools — shared scenario state + three output panels
   (rate sweep, candidate DDL finder, redundancy). All ranking flows
   through the unmodified engine via planner.js composition helpers; this
   block owns only UI state, panel rendering, and chunked run driving.
   Nothing here executes unless its tool is opened and Run is clicked, so
   existing outputs are untouched while these tools are inactive.
   ============================================================ */

/* -- Shared planning state (module lets, mirroring the coverage-state pattern) -- */
let hypoScenario = 'probe';     // 'probe' | 'add' | 'replace' (approved scenario semantics)
let hypoReplaceIds = new Set(); // explicit replacement scope for 'replace'
let plannerBand = 'top10';      // competitiveness band: top5 | top10 | top20 (NO top-30)
let plannerThreshold = 50;      // X% — share of sampled points that must sit in the band
let plannerRateGrid = { min: 56, max: 66, step: 1 }; // user-visible, user-editable
// Site finder's sample radius. Starts at the moat reach (350 mi) so a site's headroom there is
// measured over the same distance as the rate sweep's (2026-11-29; it was 200 mi, and the same
// test read about $1.50 higher at 200 mi than at 350 mi). Still a user setting.
let plannerRadius = MOAT_CONFIG.maxRadius;
let plannerMaxCandidates = 40;  // finder bound: nearest-K candidate sites
let finderSort = 'headroom';    // 'headroom' | 'volume' | 'desert'
let plannerJob = null;          // active chunked run (cancel handle)
let finderRun = null;           // last finder result snapshot
let redundRun = null;           // last redundancy result snapshot
let auditRun = null;            // last company-audit result snapshot
let cushionRun = null;          // last external-threat-cushion result snapshot
let cushionDrawn = false;       // cushion cells currently on the map (for teardown)
let sweepRun = null;            // last rate-sweep result snapshot (Step 3)
let sweepDrawn = false;         // sweep cells currently on the map (for teardown)
let sweepView = 'diff';         // 'diff' (R/A/G at slider rate) | 'surface' (lose-rate isochrones)
let sweepRateIdx = null;        // slider position = index into the swept grid
let sweepGridCfg = { minPct: -10, maxPct: 25, step: 0.25 }; // spec defaults, user-editable
let sweepNoisePct = 2;          // cliff noise threshold, % of current-rate score
// Thin threshold ($/day) — DEC-2 default $250, user-configurable AND persisted
// (spec acceptance criterion). localStorage survives reloads; bad values fall
// back to the default rather than guessing.
const CUSHION_THIN_LS = 't2c_cushion_thin_perday';
// (lsGet / lsSet are defined with the DOM helpers at the top of this file.)
let cushionThinPerDay = (() => {
  const v = parseFloat(lsGet(CUSHION_THIN_LS));
  return isFinite(v) && v > 0 ? v : CUSHION_DEFAULTS.thinPerDay;
})();
// Workspace UI state (the planner now lives in its own dedicated panel).
let plannerOpen = false;        // Planning workspace panel open
let plannerTool = 'sweep';      // 'sweep' | 'cushion' | 'finder' | 'redund'
let plannerSubjectKind = 'hypo';// preferred subject: 'real' | 'hypo' (resolver falls back)
let redundMode = 'placement';   // 'placement' (subject vs company) | 'audit' (company internal)
let finderSelectedKey = null;   // finder row/marker linkage

const PLANNER_BANDS = [['top5', 'Top-5'], ['top10', 'Top-10'], ['top20', 'Top-20']];
// Scenario metadata: label, full sentence, and a badge color (reused by the pill).
const SCENARIO_META = {
  probe:   { label: 'Probe',   color: '#38bdf8', full: 'New company (probe) — scored vs the unmodified market' },
  add:     { label: 'Add',     color: '#10b981', full: 'Add to company (injection) — company field exempt from thinning' },
  replace: { label: 'Replace', color: '#f59e0b', full: 'Replace crews (injection) — replaced crews removed from the field' },
};
// Tool applicability (deliverable C) — shown in the UI so routing is explicit.
const TOOL_INFO = {
  finder:    { name: 'Candidate finder', applies: 'Real crew or hypothetical, as a rate template',
    q: 'Which existing home bases nearby would give a crew at these rates the most room?' },
  redund:    { name: 'Redundancy', applies: 'Real crew or hypothetical vs a company — or a whole-company audit',
    q: 'Does this crew add new competitive ground for the company, or cover what its other crews already hold?' },
  cushion:   { name: 'External-threat cushion', applies: 'Real crew or hypothetical (single subject)',
    q: 'How safely does it hold the ground it holds today — the $/day gap to the best competitor from another company?' },
  sweep:     { name: 'Rate sweep', applies: 'Real crew or hypothetical (single subject) — cliffs & sibling inheritance',
    q: 'How high can the rate go and still land in the chosen band (top-5 / 10 / 20) across its map — and as it moves, where is ground lost, gained or passed to a sister crew, and at which rate does it fall off a cliff?' },
};
/* The Planner is organised by QUESTION, one on screen at a time (2026-11-29). The owner's
   report: five tool tabs plus a scenario switch plus four inputs, all at once, is confusing.

   ONE RATE TOOL (owner's decision, same day). There used to be two: the Optimizer (a table of
   band shares over a rate grid, sampled on ~100 points within 200 mi) and the Sweep (the map
   as the rate moves, on the 350-mi moat lattice). Measured on 110 FY2026 crews they ranked
   crews identically (r = 0.98) but the Optimizer's passing rate was higher in 160 of 162
   cases, by ~$1.50, purely because of the shorter distance. They are now one tool on one
   distance: the Rate sweep also reports the RATE HEADROOM (the highest swept rate at which the
   crew is still in the band in at least X% of its map cells), read off the ranks the sweep
   already computes — see sweepHeadroom(). No rank, cost or thinning rule changed.
   The Cushion ("Margin") stays as a second view of the rate question. */
const PLANNER_QUESTIONS = [
  { key: 'rate',    label: 'What should it charge?',   tools: ['sweep', 'cushion'] },
  { key: 'site',    label: 'Where could it be based?', tools: ['finder'] },
  { key: 'overlap', label: 'Does it add new ground?',  tools: ['redund'] },
];
const RATE_VIEWS = {
  sweep:   ['Rate sweep', 'Rate headroom, and the map as the rate moves: ground kept, lost, gained or passed to a sister crew'],
  cushion: ['Margin',     'Where it undercuts every other company, and by how many dollars a day'],
};
const questionOf = (tool) => PLANNER_QUESTIONS.find(q => q.tools.includes(tool)) || PLANNER_QUESTIONS[0];
let lastRateTool = 'sweep';          // the rate view to come back to
const plFold = { scn: false, inputs: false };   // which "change…" folds the user has opened

/* ---------- Shared honesty affordances (display-only) ----------
   ASSUME_HTML: the Phase-1 short label (unchanged wording) plus a universal
   expandable list of the model assumptions already encoded in the engine.
   ctxStamp(): a uniform run-context chip row (year · PL · domain · scenario)
   so every output states WHAT state it was computed under. Neither touches
   any computation — they only describe what the code already does. */
const ASSUMPTIONS_DETAILS = `
  <details class="assume"><summary>Assumptions</summary><div>
    Straight-line air miles at 50 mph — no roads, terrain, or drive time
    · +3 h mobilization buffer
    · cost basis = 20-person crew × 14-day rotation × 8 h/day
    · availability (PL) = deterministic thinning — the cheapest share of the field is removed entirely, not probabilistically
    · competitors are static (no re-pricing response)
    · the analyzed subject is always available (Model D exemption)
    · demand assumed uniform across US land area (ocean, Canada and Mexico are not sampled)
  </div></details>`;
const ASSUME_HTML = `<div class="hint" style="margin-top:4px;opacity:.75">demand: uniform (v0) · competitors: static</div>${ASSUMPTIONS_DETAILS}`;

/* PL wording for stamps: "PL none" | "PL3" | "PL3 +20" (slider adds intensity). */
/* `thin` is the sit-rep label when sit-rep thinning produced the numbers (the PL preset
   and slider are then NOT what the engine used, so stamping them would mislabel the run).
   Live callers omit it (→ the current state); frozen run contexts pass `ctx.thin || null`. */
function sitrepStamp() {
  return sitrepActive() ? `sit-rep ${Math.round(ImsrLive.sitrepKeepFraction() * 100)}% kept` : null;
}
function plStampText(plKey = STATE.plKey, plSlider = STATE.plSlider, thin = sitrepStamp()) {
  if (thin) return thin;
  const base = plKey === 'none' ? 'PL none' : plKey;
  return plSlider > 0 ? `${base} +${plSlider}` : base;
}
/* Plain-words availability line for the incident panel. */
function availabilityText() {
  if (sitrepActive()) return `sit-rep thinning · ${ImsrLive.sitrepReadout()}`;
  return keepLabel(effectiveKeepFraction(STATE.plKey)) + (STATE.plSlider > 0 ? ` (${plStampText()})` : '');
}
/* Uniform context-chip row. Pass ordered parts; falsy parts are dropped. */
function ctxStamp(...parts) {
  return `<div class="ctx-stamp">${parts.filter(Boolean).map(p => `<span>${p}</span>`).join('')}</div>`;
}
/* The live app context (year + PL). Callers append domain/scenario parts. */
function liveCtxParts() { return [YEARS[STATE.year].label, plStampText()]; }

/* ---- Run identity + frozen run context (planner snapshots) ----
   A snapshot is only valid for the exact subject it was computed for. Crew ids repeat
   across contract years (721 of them) and the hypothetical's id is always 'HYPO', so
   matching on id alone showed FY2026 results under an FY2025 crew, and an old hypo's
   results under a re-placed / re-rated one. The key pins year + id + location + rate. */
function subjectKey(c) { return `${STATE.year}|${c.id}|${c.lat.toFixed(4)},${c.lng.toFixed(4)}|${c.rate}`; }
function runIsFor(run, crew) { return !!run && !!crew && run.subjectKey === subjectKey(crew); }
/* The app context a run was COMPUTED under, frozen into its snapshot so results and
   map legends keep telling the truth after the live year / PL / scenario changes. */
/* `spec` (the composed scenario field) pins WHICH market the run saw: scenario + the
   company crews in scope + the crews replaced. Changing any of those changes the numbers
   (FY2026 T2C553 at PL4: headroom $62 as a new company, $61 added to a 26-crew company),
   so a kept result must be able to say so. kind 'audit' = a company audit, which has no
   scenario of its own. */
function specSig(spec) {
  return spec && spec.ok !== false
    ? `${spec.scenario}|${spec.mates.map(c => c.id).sort().join(',')}|${spec.removed.map(c => c.id).sort().join(',')}` : null;
}
function runCtx(spec = null, kind = 'tool') {
  return { year: STATE.year, plKey: STATE.plKey, plSlider: STATE.plSlider, thin: sitrepStamp(), scenario: hypoScenario,
    kind, specSig: specSig(spec), mates: spec && spec.mates ? spec.mates.length : 0, removed: spec && spec.removed ? spec.removed.length : 0 };
}
function runCtxParts(ctx) { return ctx ? [YEARS[ctx.year].label, plStampText(ctx.plKey, ctx.plSlider, ctx.thin || null)] : liveCtxParts(); }
/* One-line stamp above a results block: what it was computed under, and a plain
   warning when the live settings have moved on since (results are kept, not hidden). */
function runCtxBanner(run) {
  const c = run && run.ctx;
  if (!c) return '';
  let moved = c.year !== STATE.year || c.plKey !== STATE.plKey || c.plSlider !== STATE.plSlider
    || (c.thin || null) !== sitrepStamp();
  let scen = null;
  if (c.kind === 'tool' && c.specSig) {
    const m = SCENARIO_META[c.scenario];
    scen = `scenario: ${m ? m.label : c.scenario}${c.scenario !== 'probe' ? ` · ${c.mates} company crew${c.mates === 1 ? '' : 's'}${c.removed ? `, ${c.removed} replaced` : ''}` : ''}`;
    if (specSig(buildPlannerSpec()) !== c.specSig) moved = true;   // scenario, company scope or replace set differs now
  }
  return ctxStamp(YEARS[c.year].label, plStampText(c.plKey, c.plSlider, c.thin || null), scen,
    moved ? '<b style="color:var(--orange-text)">settings changed since this run — re-run to update</b>' : null);
}
// Candidate categories (deliverable D) — a categorical read from TWO already-shown
// components (rate headroom position + low-rate band share). NOT a composite score.
const CAT = {
  premium:  { label: 'Premium',  color: '#a78bfa' },
  balanced: { label: 'Balanced', color: '#14b8a6' },
  volume:   { label: 'Volume',   color: '#f59e0b' },
  none:     { label: '—',        color: '#94a3b8' },
};
const PLANNER_NUM_LABELS = {
  'pl-threshold': 'Share of sampled points that must land in the band, percent',
  'pl-gmin': 'Rate grid minimum, dollars per hour', 'pl-gmax': 'Rate grid maximum, dollars per hour', 'pl-gstep': 'Rate grid step, dollars',
  'pl-radius': 'Sample radius in miles', 'pl-cushion-thin': 'Thin-cushion threshold, dollars per day',
  'pl-sweep-min': 'Sweep band lower bound, percent of current rate', 'pl-sweep-max': 'Sweep band upper bound, percent of current rate',
  'pl-sweep-step': 'Sweep step, dollars per hour', 'pl-sweep-noise': 'Cliff threshold, percent of current area',
};
const plannerNum = (id, val, step, min, max, w = 62) =>
  `<input id="${id}" class="input" type="number" step="${step}" min="${min}" max="${max}" value="${val}" style="width:${w}px" aria-label="${PLANNER_NUM_LABELS[id] || id}">`;

function cancelPlannerJob() { if (plannerJob) { plannerJob.cancel(); plannerJob = null; hideProgress(); } }

/* Real market = the live crew set minus any injected hypo (non-destructive). */
function plannerRealCrews() { return DATA.crews.filter(c => !c.hypo); }

/* Company scope (approved): the Coverage panel's selected-crew set.
   With TWO companies in the Coverage panel that set holds both companies' crews, but
   "existing company adding / replacing crews" is about ONE company — the other one is the
   competition it is being compared with. Treating both as "the company" made the rival's
   crews exempt from PL thinning, counted the rival's footprint as ground "the company
   already covers" (redundancy / audit), and let a rival crew "inherit" a ceded cell as a
   sibling (sweep). So in two-company mode the scope is the selection on the SUBJECT's
   side only: a real crew of company A or B → its own company; the hypothetical → the
   company it is assigned to in the Coverage panel (A by default); any other crew → A,
   the primary slot. One-company mode is unchanged (the whole selection). */
function plannerCompanySide(subjCrew) {
  if (!coverageIsDuo()) return null;
  if (subjCrew && subjCrew.hypo) return coverageHypoGroup;
  return (subjCrew && coverageGroupOf(subjCrew.id)) || 'A';
}
function plannerScopeCrews(subjCrew = (plannerSubject() || {}).crew) {
  const all = [...coverageSelectedIds].map(id => DATA.byId[id]).filter(c => c && !c.hypo);
  const side = plannerCompanySide(subjCrew);
  return side ? all.filter(c => coverageGroupOf(c.id) === side) : all;
}
/* Plain-words note for the planner when the Coverage selection spans two companies. */
function plannerDuoNote(subjCrew = (plannerSubject() || {}).crew) {
  const side = plannerCompanySide(subjCrew);
  if (!side) return '';
  const mine = side === 'A' ? coverageCompanyA : coverageCompanyB;
  const other = side === 'A' ? coverageCompanyB : coverageCompanyA;
  const why = subjCrew && subjCrew.hypo ? 'the hypothetical is assigned to it in the Coverage panel'
    : subjCrew && coverageGroupOf(subjCrew.id) ? 'the subject\'s own company' : 'the primary company';
  return `<div class="hint" style="margin-top:4px">Two companies are selected in Coverage. The company here is <b>${esc(mine)}</b> (${why});
    <b>${esc(other)}</b>'s crews are treated as competitors.</div>`;
}

/* Compose the scenario field spec from current UI state (planner.js does the
   composition; the engine does all ranking). */
function buildPlannerSpec() {
  // The subject cannot replace itself: ticked, it used to be listed as "replaced" while its
  // own numbers were computed exactly as in Add (removed, then put back as the subject).
  const subj = plannerSubject();
  const replaceIds = subj ? new Set([...hypoReplaceIds].filter(id => id !== subj.crew.id)) : hypoReplaceIds;
  return composeScenarioField({
    scenario: hypoScenario,
    realCrews: plannerRealCrews(),
    scopeCrews: plannerScopeCrews(),
    replaceIds,
    plKey: STATE.plKey,
  });
}

/* Crews left in the field after thinning (thinFieldGlobal drops floor(n × (1 − keep))). */
function plannerFieldSize(spec) {
  return spec.keep >= 1 ? spec.field.length : spec.field.length - Math.floor(spec.field.length * (1 - spec.keep));
}
/* Human-readable context line for a run snapshot (inputs are always shown). */
function plannerContextHtml(spec, extra = '') {
  const removed = spec.removed && spec.removed.length
    ? ` · replaced: ${spec.removed.map(c => esc(c.id)).join(', ')}` : '';
  // Probe hands the engine the whole market and lets it thin; Add / Replace arrive already
  // thinned. Show the number of crews the subject is really ranked against in both cases
  // ("PL3 · field 880 crews" next to "field 624 crews" invited a false comparison).
  const avail = plannerFieldSize(spec);
  const fieldTxt = avail === spec.field.length ? `field ${avail} crews` : `field ${avail} of ${spec.field.length} crews available`;
  return `<div class="hint">${esc(SCENARIO_META[spec.scenario].full)} · ${esc(plStampText())} ·
    ${fieldTxt}${spec.mates.length ? ` (${spec.mates.length} company crews exempt)` : ''}${removed}
    · ${ZONE_SIM.landMask ? 'up to ' : ''}${ZONE_SIM.points} ${ZONE_SIM.landMask ? 'US-land ' : ''}pts/site · radius ${plannerRadius} mi${extra}</div>`;
}

/* The reason a scenario can't run yet (scope problems are surfaced, never guessed). */
function plannerBlockedHtml(spec) {
  if (spec.reason === 'no-scope') return `
    <div class="hint">This scenario needs a company scope — the crews selected in the
    <b>Company coverage</b> panel. None are selected.</div>
    <button id="planner-open-cov" class="btn full" style="margin-top:7px">Open Coverage panel</button>`;
  if (spec.reason === 'no-replace') return `
    <div class="hint">Replace scenario: mark at least one company crew as replaced
    (checklist in the Hypo DDL panel), so old crews are not silently left active.</div>`;
  return `<div class="hint">Scenario not ready.</div>`;
}

/* ============================================================
   Planning workspace — one dedicated panel (subject picker · scenario ·
   tool switcher · inputs · results · map linkage). Everything below is UI +
   run driving; every rank/cost/share comes from the unmodified engine via
   planner.js. Nothing runs unless the workspace is open and a Run is clicked.
   ============================================================ */

/* ---- Subject model (deliverable B): a real selected crew and/or the hypo. */
function plannerSubjectOptions() {
  const opts = [];
  if (STATE.selectedCrew && !STATE.selectedCrew.hypo) opts.push({ kind: 'real', crew: STATE.selectedCrew });
  if (STATE.hypoCrew) opts.push({ kind: 'hypo', crew: STATE.hypoCrew });
  return opts;
}
function plannerSubject() {
  const opts = plannerSubjectOptions();
  if (!opts.length) return null;
  return opts.find(o => o.kind === plannerSubjectKind) || opts[0];
}

/* ---- Workspace open/close ---- */
function openPlanner(preferKind) {
  if (preferKind && plannerSubjectOptions().some(o => o.kind === preferKind)) plannerSubjectKind = preferKind;
  plannerOpen = true;
  $('btn-planner').classList.add('active');
  renderPlannerPanel();
  revealPanel('planner-panel');   // it sits last in the dock — under an open crew panel it used to open off-screen
}
function togglePlanner() {
  if (plannerOpen && !$('planner-panel').hidden) {
    // open but behind another tab: the button (or P) brings it to the front; in front, it closes
    if (dockActive !== 'planner-panel') { dockActivate('planner-panel'); return; }
    closePlanner(); return;
  }
  openPlanner();
}
function closePlanner() {
  plannerOpen = false;
  cancelPlannerJob();
  MapView.clearPlannerSites();
  clearCushionLayer();
  clearSweepLayer();
  $('btn-planner').classList.remove('active');
  closePanel('planner-panel');
}
// Re-render if the workspace is open (called when the subject field changes:
// hypo placed/removed, crew selected/deselected). Never touches other tools.
function refreshPlannerIfOpen() { if (plannerOpen && !$('planner-panel').hidden) renderPlannerPanel(); }

/* ---- Panel assembly ---- */
/* True while a mouse/touch press is in flight. A number box commits on blur, and the
   blur is often CAUSED by pressing Run: rebuilding the panel between that mousedown and
   its mouseup replaced the button under the pointer, so the first Run click did nothing. */
let plannerPointerDown = false;
document.addEventListener('pointerdown', () => { plannerPointerDown = true; }, true);
document.addEventListener('pointerup',   () => { plannerPointerDown = false; }, true);
document.addEventListener('pointercancel', () => { plannerPointerDown = false; }, true);
function renderPlannerPanelSoon() {
  if (!plannerPointerDown) return renderPlannerPanel();
  // wait for the press to finish (its click fires first), then rebuild
  document.addEventListener('pointerup', () => setTimeout(() => refreshPlannerIfOpen(), 0), { once: true });
}

function renderPlannerPanel() {
  const panel = $('planner-panel');
  const prevBody = el('.panel-body', panel);
  const prevScroll = prevBody ? prevBody.scrollTop : 0;   // rebuilt below — keep the user's place
  const ae = document.activeElement;                       // …and keyboard focus (arrow-keying the sweep slider)
  const focusId = ae && ae.id && panel.contains(ae) ? ae.id : null;
  const subj = plannerSubject();
  const info = TOOL_INFO[plannerTool];
  const activeQ = questionOf(plannerTool);
  if (RATE_VIEWS[plannerTool]) lastRateTool = plannerTool;
  const subLabel = subj ? (subj.kind === 'hypo' ? 'hypothetical' : subj.crew.id) : 'no crew picked';
  panel.innerHTML = `
    <div class="panel-head">
      <div>
        <div class="panel-title"><span class="accent"><svg class="i i-sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="6" cy="19" r="3"/><path d="M9 19h8.5a3.5 3.5 0 0 0 0-7h-11a3.5 3.5 0 0 1 0-7H15"/><circle cx="18" cy="5" r="3"/></svg></span> Planner</div>
        <div class="panel-sub">${esc(subLabel)} · ${activeQ.label}</div>
      </div>
      <div class="panel-head-btns">
        <button class="panel-min icon-btn" id="pl-export" title="Export run snapshots (JSON) — analyst record of every run's inputs and results" aria-label="Export run snapshots as JSON"><svg class="i i-sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><path d="m7 10 5 5 5-5"/><path d="M12 15V3"/></svg></button>
        <button class="panel-min" data-min title="Minimize">–</button>
        <button class="panel-close" data-pc="planner-panel" title="Close (P / Esc)">×</button>
      </div>
    </div>
    <div class="panel-body">
      ${subjectSectionHtml(subj)}
      <div class="pl-qnav" id="pl-tools" role="group" aria-label="What do you want to know?">
        <div class="pl-qrow">${PLANNER_QUESTIONS.map(q => `<button type="button" class="pl-q${q === activeQ ? ' active' : ''}" data-q="${q.key}"${q.key === 'rate' ? '' : ` data-tool="${q.tools[0]}"`} aria-pressed="${q === activeQ}">${q.label}</button>`).join('')}</div>
        <div class="pl-views"${activeQ.key === 'rate' ? '' : ' hidden'}>
          <span class="pl-views-l">View</span>
          <div class="seg" role="group" aria-label="Ways to look at the rate question">${PLANNER_QUESTIONS[0].tools.map(k => `<button class="seg-btn${plannerTool === k ? ' active' : ''}" data-tool="${k}" title="${esc(RATE_VIEWS[k][1])}">${RATE_VIEWS[k][0]}</button>`).join('')}</div>
        </div>
      </div>
      <div class="pl-toolq"><b>${info.name}.</b> ${info.q}</div>
      ${toolBodyHtml(subj)}
    </div>`;
  panel.hidden = false; dockNote(panel.id);
  const body = el('.panel-body', panel);
  if (body && prevScroll) body.scrollTop = prevScroll;
  if (focusId && $(focusId)) $(focusId).focus({ preventScroll: true });
  wireMinimize(panel);
  wirePlannerWorkspace(panel);
  drawFinderSites();
}

function subjectSectionHtml(subj) {
  const opts = plannerSubjectOptions();
  const placing = STATE.mode === 'hypo_placing';
  if (!opts.length) return `
    <div class="section" style="border-top:none;padding-top:0">
      <div class="section-title"><span><span class="accent">◎</span> Crew</span></div>
      <div class="hint">Pick the crew to study: click a row in the crew list or a dot on the map — or place a hypothetical crew.</div>
      <button id="pl-new-hypo" class="btn full${placing ? ' active' : ''}" data-toggle style="margin-top:7px"><span style="color:var(--violet)">⚲</span>&nbsp; ${placing ? 'Click the map to place it… (Esc cancels)' : 'Place a hypothetical crew'}</button>
    </div>`;
  const seg = opts.length > 1
    ? `<div class="seg" id="pl-subject">${opts.map(o => `<button class="seg-btn${subj && subj.kind === o.kind ? ' active' : ''}" data-subj="${o.kind}">${o.kind === 'hypo' ? 'Hypothetical' : esc(o.crew.id)}</button>`).join('')}</div>` : '';
  const c = subj.crew;
  const where = subj.kind === 'hypo' ? (c.hucc_name || 'placement') : c.hucc;
  // The hypothetical is edited right here — no trip to the Hypothetical DDL panel.
  const hypoCtl = subj.kind === 'hypo' ? `
      <div class="ic-row ic-filters pl-hypo-ctl">
        <span class="ic-label">Rate</span>
        <input id="pl-hypo-rate" class="input" type="number" step="0.01" min="1" value="${c.rate.toFixed(2)}" style="width:78px" aria-label="Hypothetical crew hourly rate">
        <span class="hint">$/hr</span>
        <button id="pl-hypo-place" class="btn btn-sm${placing ? ' active' : ''}" data-toggle title="Click, then click the map where it should be based">${placing ? 'Click the map…' : 'Move it'}</button>
        <button id="pl-hypo-remove" class="btn btn-sm" title="Take the hypothetical crew out of the field">Remove</button>
      </div>`
    : !STATE.hypoCrew ? `<button id="pl-new-hypo" class="link-btn" type="button" style="margin-top:5px">${placing ? 'Click the map to place it… (Esc cancels)' : '+ or study a hypothetical crew: place one on the map'}</button>` : '';
  return `
    <div class="section" style="border-top:none;padding-top:0">
      <div class="section-title"><span><span class="accent">◎</span> Crew</span>
        <span class="filter-readout">${subj.kind === 'hypo' ? 'hypothetical' : 'real crew'}</span></div>
      ${seg}
      <div class="hint" style="margin-top:6px"><b>${esc(c.id)}</b> · ${fmtRate(c.rate)}/hr · ${esc(where)}<br>${esc(c.ddl)}</div>
      ${hypoCtl}
      ${plannerStandingHtml(subj)}
    </div>`;
}

/* Where the crew stands right now, before any tool is run: in how many of the map cells
   within the moat radius it ranks top-20 (and top-10) at the current setting. Same lattice,
   field and rank as the Rate map view at the crew's own rate, so the two always agree.
   Two in three sampled crews are top-20 NOWHERE at PL none — the rate map, margin and
   new-ground views then come back empty, which the panel now says before you run them. */
const plannerStandCache = new Map();
function plannerStanding(subj) {
  if (!subj) return null;
  const spec = buildPlannerSpec();
  if (!spec.ok) return null;
  const key = [subjectKey(subj.crew), specSig(spec), STATE.plKey, STATE.plSlider, sitrepStamp() || ''].join('|');
  let v = plannerStandCache.get(key);
  if (!v) {
    const crew = subj.crew, none = new Set();
    const eff = effectiveFieldFor(crew, spec.field, spec.keep);
    const cells = sweepLattice(crew).map(([la, ln]) => sweepCellRow(crew, la, ln, eff, none));
    const st = cells.length ? runSweep(crew, [crew.rate], cells)[0] : { heldCount: 0, ranks: [] };
    let top10 = 0;
    for (const r of st.ranks) if (r <= 10) top10++;
    v = { cells: cells.length, held: st.heldCount, top10 };
    if (plannerStandCache.size > 40) plannerStandCache.clear();
    plannerStandCache.set(key, v);
  }
  return v;
}
function plannerStandingHtml(subj) {
  const v = plannerStanding(subj);
  if (!v || !v.cells) return '';
  const at = esc(plStampText()), mi = MOAT_CONFIG.maxRadius;
  if (v.held === 0) return `<div class="note-flag pl-stand" id="pl-stand" data-held="0">At ${at}, <b>${esc(subj.crew.id)}</b> is not in the top ${MOAT_CONFIG.bandOuter} anywhere within ${mi} mi. Its map, the <b>Margin</b> view and the <b>new ground</b> view are empty at this rate. Run the <b>rate sweep</b> to see what rate would get it in, or raise the preparedness level.</div>`;
  return `<div class="hint pl-stand" id="pl-stand" data-held="${v.held}">At ${at} it ranks top-${MOAT_CONFIG.bandOuter} in <b>${v.held}</b> of ${v.cells} map cells within ${mi} mi (top-10 in ${v.top10}).</div>`;
}

/* Scenario chooser + company scope + replacement checklist (shared by every tool
   that composes a market field). */
function scenarioCompanyLabel() {
  const side = plannerCompanySide((plannerSubject() || {}).crew);
  const name = side === 'B' ? coverageCompanyB : (coverageCompanyA || coverageCompanyB);
  return name ? esc(plainCompany(name)) : 'the company picked in Coverage';
}
function scenarioSectionHtml() {
  const scope = plannerScopeCrews();
  const subjId = (plannerSubject() || { crew: {} }).crew.id;
  const spec = buildPlannerSpec();
  const nRepl = scope.filter(c => c.id !== subjId && hypoReplaceIds.has(c.id)).length;
  const scopeBlock = hypoScenario === 'probe' ? '' : `
    <div class="hint" style="margin-top:6px">Company scope: <b>${scope.length}</b> crew${scope.length === 1 ? '' : 's'}
      from the Coverage selection${scope.length ? '' : ' — <b>none selected</b>'}. <a href="#" id="pl-open-cov">Open Coverage…</a></div>
    ${plannerDuoNote()}
    ${hypoScenario === 'replace' && scope.length ? `
    <div class="cov-crewlist" style="margin-top:6px;max-height:120px">
      ${scope.filter(c => c.id !== subjId).map(c => `<label class="cov-crew"><input type="checkbox" data-replace="${esc(c.id)}"${hypoReplaceIds.has(c.id) ? ' checked' : ''}>
        <span class="tdot" style="background:var(--${c.color})"></span><span class="cov-crew-id">${esc(c.id)}</span>
        <span class="hint">replace</span><span class="rate-badge ${c.color}">${fmtRate(c.rate)}</span></label>`).join('')}
    </div>
    <div class="hint" style="margin-top:4px">${nRepl} marked replaced — removed from the field, never silently active.${
      scope.some(c => c.id === subjId) ? ` ${esc(subjId)} is the subject, so it is not offered here.` : ''}</div>` : ''}`;
  // One sentence says who the crew is competing as; the three-way choice and its company
  // details sit behind "change" unless something there needs attention.
  const as = hypoScenario === 'probe' ? 'a <b>new company</b>, against the market as it is'
    : hypoScenario === 'add' ? `an <b>addition to ${scenarioCompanyLabel()}</b> (${scope.length} crew${scope.length === 1 ? '' : 's'})`
    : `a <b>replacement in ${scenarioCompanyLabel()}</b> (${nRepl} crew${nRepl === 1 ? '' : 's'} replaced)`;
  const open = plFold.scn || !spec.ok || hypoScenario === 'replace';
  return `
    <details class="section pl-fold" data-fold="scn"${open ? ' open' : ''}>
      <summary><span>Competing as ${as}</span><span class="pl-change">change</span></summary>
      <div class="seg" id="pl-scenario" style="margin-top:8px">
        <button class="seg-btn${hypoScenario === 'probe' ? ' active' : ''}" data-scn="probe" title="A new company entering: scored against the market exactly as it is">New company</button>
        <button class="seg-btn${hypoScenario === 'add' ? ' active' : ''}" data-scn="add" title="An existing company adds this crew: that company's crews are its sisters, never thinned out">Joins a company</button>
        <button class="seg-btn${hypoScenario === 'replace' ? ' active' : ''}" data-scn="replace" title="An existing company swaps crews: the ones you tick leave the field">Replaces crews</button>
      </div>
      <div class="hint" style="margin-top:5px">${SCENARIO_META[hypoScenario].full}.</div>
      ${scopeBlock}
    </details>`;
}

/* Band + threshold + rate grid + radius — the site finder's test settings. */
function inputsSectionHtml() {
  const bandLabel = PLANNER_BANDS.find(([k]) => k === plannerBand)[1];
  return `
    <details class="section pl-fold" data-fold="inputs"${plFold.inputs ? ' open' : ''}>
      <summary><span>Test: <b>${bandLabel}</b> at ≥ ${plannerThreshold}% of points · rates $${plannerRateGrid.min}–$${plannerRateGrid.max} by $${plannerRateGrid.step} · ${plannerRadius} mi</span><span class="pl-change">change</span></summary>
      <div class="section-title" style="margin-top:8px"><span>Competitiveness target</span></div>
      <div class="ic-row ic-filters">
        <span class="ic-label">Band</span>
        <div class="seg seg-sm" id="pl-band">${PLANNER_BANDS.map(([k, l]) => `<button class="seg-btn${plannerBand === k ? ' active' : ''}" data-band="${k}">${l}</button>`).join('')}</div>
        <span class="ic-op" title="Share of sampled points that must land in the band">≥</span>${plannerNum('pl-threshold', plannerThreshold, 5, 0, 100, 52)}<span class="hint">%</span>
      </div>
      <div class="ic-row ic-filters"><span class="ic-label">Rate grid</span>${plannerNum('pl-gmin', plannerRateGrid.min, 0.25, 40, 90, 56)} <span class="ic-op">–</span> ${plannerNum('pl-gmax', plannerRateGrid.max, 0.25, 40, 90, 56)} <span class="hint">step</span> ${plannerNum('pl-gstep', plannerRateGrid.step, 0.05, 0.05, 10, 48)}</div>
      <div class="ic-row ic-filters"><span class="ic-label">Radius</span>${plannerNum('pl-radius', plannerRadius, 25, ZONE_SIM.minRadius, ZONE_SIM.maxRadius, 56)}<span class="hint" title="Sample points inside the radius; points in the ocean, Canada or Mexico are not counted">mi · ${ZONE_SIM.landMask ? '≤' : ''}${ZONE_SIM.points} pts</span></div>
    </details>`;
}

/* Dispatch to the active tool's body. */
function toolBodyHtml(subj) {
  if (plannerTool === 'finder') return finderBodyHtml(subj);
  if (plannerTool === 'cushion') return cushionBodyHtml(subj);
  if (plannerTool === 'sweep') return sweepBodyHtml(subj);
  return redundBodyHtml(subj);
}

/* ============ Candidate finder — nearest-K real DDP sites × rate grid. ============ */
function finderBodyHtml(subj) {
  if (!subj) return '<div class="section"><div class="hint">Choose a subject above (its rate is the template carried to each candidate site).</div></div>';
  const spec = buildPlannerSpec();
  const { rates, truncated } = rateGrid(plannerRateGrid);
  let run;
  if (!spec.ok) run = plannerBlockedHtml(spec);
  else {
    const totalSites = candidateSites(plannerRealCrews()).length;
    const k = Math.min(plannerMaxCandidates, totalSites);
    const sims = k * rates.length;
    const evals = sims * ZONE_SIM.points * plannerFieldSize(spec);
    run = `${plannerContextHtml(spec)}
      <div class="ic-row ic-filters" style="margin-top:6px"><span class="ic-label">Candidates</span>
        <input id="pl-finder-max" class="input" type="number" step="5" min="5" max="${totalSites}" value="${plannerMaxCandidates}" style="width:62px" aria-label="Number of candidate sites">
        <span class="hint">nearest of ${totalSites} real DDP sites to ${esc(subj.crew.id)}</span></div>
      <div class="hint" style="margin-top:5px">Cost: ${k} sites × ${rates.length} rates${truncated ? ' (grid truncated)' : ''}
        = ${sims} sims × ${ZONE_SIM.points} pts × ${plannerFieldSize(spec)} crews ≈ ${evals.toLocaleString()} exact engine evaluations —
        never approximated; shrink candidates/rates to go faster.</div>
      <button id="pl-run-finder" class="btn btn-primary full" style="margin-top:8px" ${rates.length ? '' : 'disabled'}>Run candidate search</button>`;
  }
  const results = runIsFor(finderRun, subj.crew) ? runCtxBanner(finderRun) + renderFinderResults(finderRun) : '';
  return scenarioSectionHtml() + inputsSectionHtml() + `<div class="section">${run}<div id="pl-finder-results">${results}</div></div>`;
}

function runFinder() {
  const subj = plannerSubject();
  if (!subj) return;
  const spec = buildPlannerSpec();
  if (!spec.ok) { renderPlannerPanel(); return; }
  const { rates, truncated } = rateGrid(plannerRateGrid);
  if (!rates.length) return;
  cancelPlannerJob();
  const h = subj.crew;
  const real = plannerRealCrews();
  const sites = nearestSites(candidateSites(real), h.lat, h.lng, plannerMaxCandidates);
  const items = [];
  for (const site of sites) for (const rate of rates) items.push({ site, rate });
  const bySite = new Map(sites.map(s => [s.key, []]));
  const snapshot = {
    subjectId: h.id, subjectKey: subjectKey(h), ctx: runCtx(spec),
    grid: { ...plannerRateGrid, rates: rates.slice(), truncated },
    band: plannerBand, threshold: plannerThreshold, radius: plannerRadius,
    spec, anchor: { lat: h.lat, lng: h.lng, ddl: h.ddl }, t0: performance.now(),
  };
  finderSelectedKey = null;
  showProgress('Candidate search…');
  plannerJob = runChunked(items, ({ site, rate }) => {
    bySite.get(site.key).push(evalPlacement(h, site.lat, site.lng, rate, spec, snapshot.radius));   // snapshot, not the live input
  }, {
    chunk: 1,
    onProgress: (d, t) => setProgress(`Candidate search… ${Math.round(d / t * 100)}%`),
    onDone: () => {
      plannerJob = null; hideProgress();
      snapshot.results = sites.map(site => {
        const rows = bySite.get(site.key).sort((a, b) => a.rate - b.rate);
        return {
          site, rows,
          head: headroomFromRows(rows, snapshot.band, snapshot.threshold),
          lowShare: rows[0].share[snapshot.band],
          desert: premiumViability(site.lat, site.lng, real, snapshot.spec.plKey),
        };
      });
      snapshot.elapsed = performance.now() - snapshot.t0;
      finderRun = snapshot;
      renderPlannerPanel();
    },
  });
}

/* Categorical read (deliverable D) from two ALREADY-DISPLAYED components — the
   rate-headroom position on the grid and the low-rate band share. Transparent
   cutoffs, not a blended score. */
function candidateCategory(x, grid) {
  if (x.head.headroom == null) return { key: 'none', ...CAT.none };
  // Position on the rates actually TESTED — on a truncated grid the nominal max was never
  // reached, which made "Premium" impossible even for a site that held the band throughout.
  const top = grid.rates && grid.rates.length ? grid.rates[grid.rates.length - 1] : grid.max;
  const span = Math.max(grid.step, top - grid.min);
  const h = (x.head.headroom - grid.min) / span; // 0..1 how far up the grid it still holds the band
  const v = x.lowShare / 100;                     // band share at the cheapest grid rate
  if (h >= 0.66) return { key: 'premium', ...CAT.premium };
  if (h < 0.33 && v >= 0.66) return { key: 'volume', ...CAT.volume };
  return { key: 'balanced', ...CAT.balanced };
}

function renderFinderResults(r) {
  const bandLabel = PLANNER_BANDS.find(([k]) => k === r.band)[1];
  const withCat = r.results.map(x => ({ x, cat: candidateCategory(x, r.grid) }));
  const sorted = withCat.slice().sort((a, b) => {
    if (finderSort === 'volume') return b.x.lowShare - a.x.lowShare;
    if (finderSort === 'desert') return (b.x.desert ? b.x.desert.avg : -1) - (a.x.desert ? a.x.desert.avg : -1);
    return (b.x.head.headroom ?? -1) - (a.x.head.headroom ?? -1);
  });
  const sortBtn = (key, label, title) =>
    `<button class="btn btn-sm finder-sort${finderSort === key ? ' active' : ''}" data-fsort="${key}" title="${title}">${label}</button>`;
  const rows = sorted.map(({ x, cat }) => {
    const sel = finderSelectedKey === x.site.key;
    return `<tr class="clickable${sel ? ' me' : ''}" data-fkey="${esc(x.site.key)}">
      <td><span style="display:inline-block;width:8px;height:8px;border-radius:2px;background:${cat.color};margin-right:5px" title="${cat.label}"></span>${esc(x.site.label)}<span class="hint" title="${x.site.crews.length} real crew${x.site.crews.length === 1 ? '' : 's'} based at this site"> ·${x.site.crews.length}⌂</span>
        <span class="hint finder-ddl" title="${esc(x.site.ddl)}">${esc(x.site.ddl)}</span></td>
      <td class="num">${Math.round(x.site.dist)}</td>
      <td class="num">${x.head.headroom != null ? fmtRate(x.head.headroom) : '—'}</td>
      <td class="num">${x.lowShare.toFixed(0)}%</td>
      <td class="num"${x.desert ? ` title="${esc(x.desert.klass)}${x.desert.basis === 'point' ? ' · no overlay cell here; scored at the site itself' : ''}"` : ''}>${x.desert ? fmtRate(x.desert.avg) : '—'}</td>
      <td>${x.head.nonMonotonic ? '<span title="Non-monotonic; qualifying rates ' + x.head.qualifyingRates.map(q => '$' + q).join(', ') + '">⚠</span>' : ''}</td>
    </tr>`;
  }).join('');
  const legend = ['premium', 'volume', 'balanced', 'none'].map(k =>
    `<span style="margin-right:9px"><span style="display:inline-block;width:8px;height:8px;border-radius:2px;background:${CAT[k].color};margin-right:3px"></span>${CAT[k].label}</span>`).join('');
  return `
    <div class="hint" style="margin-top:9px">Dots ${legend}— <b>Premium</b>: still holds ${bandLabel} high up the grid (headroom in the top third).
      <b>Volume</b>: only strong when cheap. <b>Balanced</b>: in between. Map dots share these colors; click a row or dot to link them.</div>
    <div class="hint" style="margin-top:4px">Headroom = highest rate on grid $${r.grid.min}–$${r.grid.max}/$${r.grid.step} (${r.grid.rates.length} rates${r.grid.truncated ? ', truncated' : ''}) with ${bandLabel} share ≥ ${r.threshold}%.
      Vol = ${bandLabel} share at $${r.grid.min}. Desert = the Rate Desert overlay’s value for the cell the site sits in (read-only). ${(r.elapsed / 1000).toFixed(1)}s.</div>
    <div class="btn-row" style="margin-top:6px">
      ${sortBtn('headroom', 'Premium', 'Sort by rate headroom')}
      ${sortBtn('volume', 'Volume', 'Sort by low-rate band share')}
      ${sortBtn('desert', 'Desert', 'Sort by Rate Desert avg')}
    </div>
    <table class="dtable" style="margin-top:6px"><thead><tr>
      <th>Site</th><th class="num">mi</th><th class="num">Headroom</th><th class="num">Vol</th><th class="num">Desert</th><th></th>
    </tr></thead><tbody>${rows}</tbody></table>`;
}

/* ---- Finder ↔ map linkage (deliverable D): candidate markers colored by
   category; clicking a marker or a row selects the site in both places. ---- */
function drawFinderSites() {
  const fsubj = plannerSubject();
  if (!plannerOpen || plannerTool !== 'finder' || !finderRun || !finderRun.results
      || !fsubj || !runIsFor(finderRun, fsubj.crew)) { MapView.clearPlannerSites(); return; }
  MapView.showPlannerSites(finderRun.results.map(x => {
    const cat = candidateCategory(x, finderRun.grid);
    return {
      lat: x.site.lat, lng: x.site.lng, color: cat.color, selected: finderSelectedKey === x.site.key,
      label: `${esc(x.site.label)} — ${esc(x.site.ddl)} · ${cat.label}${x.head.headroom != null ? ` · ≤${fmtRate(x.head.headroom)}` : ' · not competitive'}`,
      onClick: () => selectFinderSite(x.site.key),
    };
  }));
}
function selectFinderSite(key) {
  finderSelectedKey = key;
  const x = finderRun && finderRun.results.find(r => r.site.key === key);
  if (x) MapView.panTo(x.site.lat, x.site.lng);
  renderPlannerPanel();
}

/* ============ Redundancy — subject vs company, OR whole-company audit. ============ */
function redundBodyHtml(subj) {
  const scope = plannerScopeCrews();
  const modeSeg = `
    <div class="seg" id="pl-redund-mode" style="margin-top:2px">
      <button class="seg-btn${redundMode === 'placement' ? ' active' : ''}" data-rmode="placement" title="Placement vs company: how much of this crew's ground the company's other crews already hold">This crew vs its company</button>
      <button class="seg-btn${redundMode === 'audit' ? ' active' : ''}" data-rmode="audit" title="Company audit: the same question for every crew in the Coverage selection — no crew needs to be picked">Every crew in the company</button>
    </div>`;

  if (redundMode === 'audit') {
    let run;
    if (scope.length < 2) run = `<div class="hint">Company audit needs a company scope of at least 2 crews.
      <a href="#" id="pl-open-cov">Open Coverage…</a> to select some.</div>`;
    else {
      run = `<div class="hint">Audit the ${scope.length} selected company crews: each crew's footprint vs the rest, so you can see
        which existing crews overlap. Field = the company selection exempt (add-style) at ${esc(plStampText())}.</div>${plannerDuoNote()}
        <button id="pl-run-audit" class="btn btn-primary full" style="margin-top:8px">Run company audit</button>`;
    }
    // The audit belongs to one year + one company selection; drop it when either changed.
    const scopeSig = scope.map(c => c.id).sort().join(',');
    const results = auditRun && auditRun.ctx && auditRun.ctx.year === STATE.year && auditRun.scopeSig === scopeSig
      ? runCtxBanner(auditRun) + renderAuditResults(auditRun) : '';
    return `<div class="section">${modeSeg}</div><div class="section">${run}<div id="pl-audit-results">${results}</div></div>`;
  }

  // placement mode
  if (!subj) return `<div class="section">${modeSeg}</div><div class="section"><div class="hint">Choose a subject above, or switch to Company audit.</div></div>`;
  if (hypoScenario === 'probe') return `<div class="section">${modeSeg}</div>` + scenarioSectionHtml() + `<div class="section">
    <div class="hint">Redundancy is a company-portfolio question — there is no existing company footprint in <b>probe</b> mode.
    Switch the scenario to <b>Add</b> or <b>Replace</b> to compare against a company.</div></div>`;
  const spec = buildPlannerSpec();
  let run;
  if (!spec.ok) run = plannerBlockedHtml(spec);
  else {
    const mates = spec.mates.filter(c => c.id !== subj.crew.id);
    const nCells = Math.round(Math.PI * (MOAT_CONFIG.coverageRadius / 69 / MOAT_CONFIG.cellDegrees) ** 2);
    run = `${plannerContextHtml(spec, ` · footprints at ${MOAT_CONFIG.coverageRadius} mi (coverage lattice)`)}
      <div class="hint" style="margin-top:5px">Compare <b>${esc(subj.crew.id)}</b> against ${mates.length} company crew${mates.length === 1 ? '' : 's'}
        (excluding the subject itself) · ${1 + mates.length} footprints × ~${nCells.toLocaleString()} land cells × ${spec.field.length} crews — exact engine, chunked.</div>
      <button id="pl-run-redund" class="btn btn-primary full" style="margin-top:8px" ${mates.length ? '' : 'disabled'}>Run redundancy check</button>
      ${mates.length ? '' : '<div class="hint" style="margin-top:5px">No company crews to compare against (scope has only the subject).</div>'}`;
  }
  const results = runIsFor(redundRun, subj.crew) ? runCtxBanner(redundRun) + renderRedundResults(redundRun) : '';
  return `<div class="section">${modeSeg}</div>` + scenarioSectionHtml() + `<div class="section">${run}<div id="pl-redund-results">${results}</div></div>`;
}

function runRedundancy() {
  const subj = plannerSubject();
  if (!subj || hypoScenario === 'probe') return;
  const spec = buildPlannerSpec();
  if (!spec.ok) { renderPlannerPanel(); return; }
  const mates = spec.mates.filter(c => c.id !== subj.crew.id);
  if (!mates.length) return;
  cancelPlannerJob();
  const h = subj.crew;
  const work = [h, ...mates];
  const cellsByCrew = new Map();
  const snapshot = { subjectId: h.id, subjectLabel: h.id, subjectKey: subjectKey(h), ctx: runCtx(spec), spec, mates, at: { lat: h.lat, lng: h.lng, ddl: h.ddl }, t0: performance.now() };
  showProgress('Redundancy…');
  plannerJob = runChunked(work, (crew) => {
    cellsByCrew.set(crew.id, crewCompetitiveCells(crew, spec.field));
  }, {
    chunk: 1,
    onProgress: (d, t) => setProgress(`Redundancy… ${d}/${t} footprints`),
    onDone: () => {
      plannerJob = null; hideProgress();
      snapshot.fold = redundancyFold(cellsByCrew.get(h.id), mates.map(c => cellsByCrew.get(c.id)));
      snapshot.elapsed = performance.now() - snapshot.t0;
      redundRun = snapshot;
      renderPlannerPanel();
    },
  });
}

/* Company audit (deliverable B/3, company-as-subject): every selected company
   crew's footprint vs the rest, reusing the exact same coverage cell math +
   redundancyFold. Footprints computed once, then folded N ways. */
function runCompanyAudit() {
  const scope = plannerScopeCrews();
  if (scope.length < 2) return;
  cancelPlannerJob();
  const spec = composeScenarioField({
    scenario: 'add', realCrews: plannerRealCrews(), scopeCrews: scope, replaceIds: new Set(), plKey: STATE.plKey,
  });
  const cellsByCrew = new Map();
  const snapshot = { spec, scope, scopeSig: scope.map(c => c.id).sort().join(','), ctx: runCtx(spec, 'audit'), plKey: STATE.plKey, t0: performance.now() };
  showProgress('Company audit…');
  plannerJob = runChunked(scope, (crew) => {
    cellsByCrew.set(crew.id, crewCompetitiveCells(crew, spec.field));
  }, {
    chunk: 1,
    onProgress: (d, t) => setProgress(`Company audit… ${d}/${t} footprints`),
    onDone: () => {
      plannerJob = null; hideProgress();
      snapshot.rows = scope.map(crew => ({
        crew,
        fold: redundancyFold(cellsByCrew.get(crew.id), scope.filter(o => o.id !== crew.id).map(o => cellsByCrew.get(o.id))),
      })).sort((a, b) => (a.fold.pctNew == null) - (b.fold.pctNew == null)   // crews with no footprint go last: nothing to overlap
        || (a.fold.pctNew ?? 0) - (b.fold.pctNew ?? 0));                    // then most redundant (least unique) first
      snapshot.elapsed = performance.now() - snapshot.t0;
      auditRun = snapshot;
      renderPlannerPanel();
    },
  });
}

/* Horizontal new-reach vs overlap bar — one strong visual encoding. */
function reachBar(newReach, overlap) {
  const tot = (newReach + overlap) || 1;
  return `<div style="display:flex;height:12px;border-radius:6px;overflow:hidden;margin-top:7px;border:1px solid var(--border)">
      <div style="width:${newReach / tot * 100}%;background:#10b981" title="New reach: ${newReach}"></div>
      <div style="width:${overlap / tot * 100}%;background:#f59e0b" title="Overlap: ${overlap}"></div>
    </div>`;
}

function renderRedundResults(r) {
  const f = r.fold;
  const label = f.pctNew == null ? `no competitive footprint — ${esc(r.subjectLabel)} is not top-${f.band} anywhere on the lattice at this setting, so overlap cannot be measured`
    : f.pctNew >= 60 ? 'mostly new reach'
    : f.pctNew >= 25 ? 'mixed — some reinforcement, some overlap'
    : 'high overlap / cannibalization risk';
  return `
    ${reachBar(f.newReach, f.overlap)}
    <div class="hint" style="margin-top:3px;display:flex;justify-content:space-between">
      <span><span style="color:#10b981">■</span> New reach ${f.newReach}</span>
      <span>Overlap ${f.overlap} <span style="color:#f59e0b">■</span></span></div>
    <div class="result-grid" style="margin-top:9px">
      <div class="result-cell"><div class="rc-val">${f.hypoCompetitiveCells}</div><div class="rc-label">${esc(r.subjectLabel)} top-${f.band} cells</div></div>
      <div class="result-cell"><div class="rc-val">${f.pctNew == null ? '—' : f.pctNew.toFixed(0) + '%'}</div><div class="rc-label">% new reach</div></div>
      <div class="result-cell"><div class="rc-val">${f.improves}</div><div class="rc-label">Improves best rank</div></div>
      <div class="result-cell"><div class="rc-val">${f.companyCompetitiveCells}</div><div class="rc-label">Company cells (rest)</div></div>
    </div>
    <div class="hint" style="margin-top:6px"><b>${label}</b> — cutoffs: ≥60% new = mostly new reach; 25–60% = mixed; &lt;25% = high overlap.
      Cells are the coverage lattice (~${Math.round(MOAT_CONFIG.cellDegrees * 69)} mi), “competitive” = rank ≤ ${f.band}.
      Compared against the ${r.spec.scenario === 'replace' ? 'replacement-aware' : 'existing'} company selection
      (${r.mates.length} crew${r.mates.length === 1 ? '' : 's'}, excluding the subject${r.spec.removed.length ? `; replaced: ${r.spec.removed.map(c => esc(c.id)).join(', ')}` : ''}),
      ranked over the same scenario field at ${esc(plStampText(r.spec.plKey, r.ctx ? r.ctx.plSlider : 0, r.ctx ? r.ctx.thin || null : null))}. ${(r.elapsed / 1000).toFixed(1)}s.</div>`;
}

function renderAuditResults(r) {
  const rows = r.rows.map(({ crew, fold }) => `
    <tr class="clickable" data-flat="${crew.lat}" data-flng="${crew.lng}">
      <td><span class="tdot" style="background:var(--${crew.color})"></span>${esc(crew.id)}</td>
      <td class="num">${fmtRate(crew.rate)}</td>
      <td class="num">${fold.hypoCompetitiveCells}</td>
      <td class="num">${fold.newReach}</td>
      <td class="num">${fold.pctNew == null ? '—' : fold.pctNew.toFixed(0) + '%'}</td>
      <td style="min-width:70px">${fold.pctNew == null ? '<span class="hint">no top-20 cells</span>' : reachBar(fold.newReach, fold.overlap)}</td>
    </tr>`).join('');
  return `
    <div class="hint" style="margin-top:9px">Each row = one company crew's footprint vs the other ${r.scope.length - 1}.
      Lowest <b>% unique</b> first = the most redundant crews within this selection; crews with no top-${MOAT_CONFIG.bandOuter} cells at all are listed last (nothing to overlap). “Competitive” = rank ≤ ${MOAT_CONFIG.bandOuter},
      ranked over the company-exempt field at ${esc(plStampText(r.plKey, r.ctx ? r.ctx.plSlider : 0, r.ctx ? r.ctx.thin || null : null))}. ${(r.elapsed / 1000).toFixed(1)}s.</div>
    <table class="dtable" style="margin-top:6px"><thead><tr>
      <th>Crew</th><th class="num">Rate</th><th class="num">Cells</th><th class="num">Unique</th><th class="num">% uniq</th><th>reach</th>
    </tr></thead><tbody>${rows}</tbody></table>`;
}

/* ---- Central wiring for the whole workspace (re-run after each render). ---- */
/* ============ External-threat cushion (Phase 1, Step 2) ============
   How safely the subject holds each competitive cell: delivered-cost gap to
   the best NON-SIBLING competitor (sibling = same company, DEC-1b). All math
   in cushion.js; here = run driving + panel + map/legend teardown. */
/* Cushion and sweep cells are drawn into the SAME map layer (map.js overlayCells) and the
   same #legend as moat / desert / coverage, but they are not a STATE.activeOverlay. The
   ownership rule that keeps the two systems from wiping each other:
     • when an exclusive overlay starts, the planner layers are RELEASED first
       (releasePlannerLayers — called from toggleMoat/Desert/Coverage/Zones);
     • when a planner layer draws, any active overlay is cleared first;
     • a planner teardown only touches the cells/legend if no overlay owns them. */
const overlayOwnsCells = () => ['moat', 'desert', 'coverage'].includes(STATE.activeOverlay);
function releasePlannerLayers() {
  if (!cushionDrawn && !sweepDrawn) return;
  cushionDrawn = false; sweepDrawn = false;
  MapView.clearSweepHighlight();
  if (!overlayOwnsCells()) { MapView.clearOverlayCells(); $('legend').hidden = true; }
  syncMarkerNeutral();
}
function clearCushionLayer() {
  if (!cushionDrawn) return;
  cushionDrawn = false;
  if (!sweepDrawn && !overlayOwnsCells()) { MapView.clearOverlayCells(); $('legend').hidden = true; }
  syncMarkerNeutral();
}

/* Crews that count as the subject's siblings ON TOP of its own company (cushion.js): in
   Add / Replace the scenario's company mates — the company the subject is being evaluated
   as part of. Probe adds none (a new company has no siblings). */
function cushionSiblingIds(subj, spec) {
  return spec.scenario === 'probe' ? null
    : new Set(spec.mates.map(c => c.id).filter(id => id !== subj.crew.id));
}

function cushionBodyHtml(subj) {
  if (!subj) return '<div class="section"><div class="hint">Choose a subject above.</div></div>';
  const spec = buildPlannerSpec();
  let run;
  if (!spec.ok) run = plannerBlockedHtml(spec);
  else {
    const cells = cushionLattice(subj.crew).length;
    run = `${plannerContextHtml(spec, ` · ${cells} moat cells`)}
      <div class="ic-row ic-filters" style="margin-top:6px">
        <span class="ic-label" title="Cells with external-threat cushion under this read as thin/alarming">Thin &lt;</span>
        ${plannerNum('pl-cushion-thin', cushionThinPerDay, 25, 25, 5000, 72)}<span class="hint">$/day (persisted)</span></div>
      <div class="hint" style="margin-top:5px">Maps <b>${esc(subj.crew.id)}</b>'s held cells (rank ≤ ${MOAT_CONFIG.bandOuter})
        by the $/day gap to the best <b>external</b> (non-same-company) competitor — how safely each cell is held, not how much it is worth. It is above $0 only where this crew undercuts <b>every</b> other company, so for most crews most cells read “≤ $0”; the <b>Rate sweep</b> view is the more general one.${
        spec.scenario === 'probe' ? '' : ` In this scenario the ${spec.mates.filter(c => c.id !== subj.crew.id).length} company crew${spec.mates.filter(c => c.id !== subj.crew.id).length === 1 ? '' : 's'} in scope count as siblings, not threats.`}</div>
      <button id="pl-run-cushion" class="btn btn-primary full" style="margin-top:8px">Map external-threat cushion</button>`;
  }
  const results = runIsFor(cushionRun, subj.crew) ? runCtxBanner(cushionRun) + renderCushionResults(cushionRun) : '';
  return scenarioSectionHtml() + `<div class="section">${run}<div id="pl-cushion-results">${results}</div></div>`;
}

function runCushion() {
  const subj = plannerSubject();
  if (!subj) return;
  const spec = buildPlannerSpec();
  if (!spec.ok) { renderPlannerPanel(); return; }
  cancelPlannerJob();
  const crew = subj.crew;
  const lattice = cushionLattice(crew);
  const sibIds = cushionSiblingIds(subj, spec);
  const snapshot = {
    subjectId: crew.id, subjectKey: subjectKey(crew), ctx: runCtx(spec), spec, thinPerDay: cushionThinPerDay,
    subject: { id: crew.id, rate: crew.rate, lat: crew.lat, lng: crew.lng },
    scenarioSiblings: sibIds ? sibIds.size : 0,
    band: MOAT_CONFIG.bandOuter, cells: [], t0: performance.now(),
  };
  showProgress('External-threat cushion…');
  plannerJob = runChunked(lattice, ([lat, lng]) => {
    const cc = externalThreatCushionCell(crew, lat, lng, spec.field, spec.keep, sibIds);
    if (cc.rank <= snapshot.band) snapshot.cells.push({ lat, lng, ...cc });
  }, {
    chunk: 40,
    onProgress: (d, t) => setProgress(`External-threat cushion… ${d}/${t}`),
    onDone: () => {
      plannerJob = null; hideProgress();
      snapshot.summary = cushionSummary(snapshot.cells, snapshot.thinPerDay);
      snapshot.elapsed = performance.now() - snapshot.t0;
      cushionRun = snapshot;
      // Cushion replaces any active analytic overlay on the map (exclusive
      // overlay convention), then draws + legends as the planner's layer.
      if (STATE.activeOverlay) clearActiveOverlay();
      sweepDrawn = false; MapView.clearSweepHighlight();
      MapView.showCushionCells(crew, snapshot.cells, snapshot.thinPerDay);
      showCushionLegend(crew, snapshot.thinPerDay, snapshot.ctx);
      cushionDrawn = true;
      syncMarkerNeutral();
      renderPlannerPanel();
    },
  });
}

function renderCushionResults(r) {
  const s = r.summary;
  const perDay = (v) => (v == null ? '—' : (v < 0 ? '−' : '') + '$' + Math.abs(Math.round(v)).toLocaleString());
  const threatRows = s.threats.slice(0, 10).map((t) => `
    <tr class="clickable" data-dossier="${esc(t.id)}" title="Open competitor dossier">
      <td><b>${esc(t.id)}</b></td><td>${esc(t.company || '—')}</td>
      <td class="num">${fmtRate(t.rate)}</td>
      <td class="num">${t.cells}</td><td class="num">${t.pctOfHeld.toFixed(0)}%</td></tr>`).join('');
  return `
    <div class="result-grid" style="margin-top:9px">
      <div class="result-cell"><div class="rc-val">${perDay(s.medianPerDay)}</div><div class="rc-label">Median cushion (crew) $/day</div></div>
      <div class="result-cell"><div class="rc-val">${s.thinCells} · ${s.thinPct.toFixed(0)}%</div><div class="rc-label">Thin &lt;$${r.thinPerDay}/day (of ${s.withExternal})</div></div>
      <div class="result-cell"><div class="rc-val">${s.primaryThreat ? esc(s.primaryThreat.id) : '—'}</div><div class="rc-label">Primary external threat</div></div>
    </div>
    <div class="hint" style="margin-top:5px">Held cells (rank ≤ ${r.band}): <b>${s.heldCells}</b> · with an external competitor: <b>${s.withExternal}</b>
      · contested $0: <b>${s.contestedCells}</b> · external already cheaper: <b>${s.negativeCells}</b>
      · sibling holds adjacent position: <b>${s.siblingAdjacentCells}</b> · ${(r.elapsed / 1000).toFixed(1)}s
      <br>Siblings = ${r.spec.scenario === 'probe' ? 'same company as the subject' : `same company as the subject + the ${r.scenarioSiblings ?? 0} company crew${r.scenarioSiblings === 1 ? '' : 's'} in the ${SCENARIO_META[r.spec.scenario].label} scenario`}.</div>
    ${ASSUME_HTML}
    <div class="hint" style="margin-top:7px"><b>Top external threats</b> — by held cells where they sit as the best external (scope: crew).</div>
    <table class="dtable" style="margin-top:5px"><thead><tr>
      <th>Threat</th><th>Company</th><th class="num">Rate</th><th class="num">Cells 2nd</th><th class="num">% of held</th>
    </tr></thead><tbody>${threatRows}</tbody></table>`;
}

function showCushionLegend(crew, thinPerDay, ctx = null) {
  // The fill runs straight from one of these multiples of the thin threshold to the next and is
  // flat beyond both ends (map.js CUSHION_STOPS). The bar carries all five colours evenly spaced,
  // which makes it linear in dollars on each side of 2× — so the four ticks below read it exactly.
  const units = [0, 1, 2, 4, 6];
  const stops = units.map((u) => rgbCss(MapView.cushionRGB(u * thinPerDay, thinPerDay)));
  const at = (u) => 100 * units.indexOf(u) / (units.length - 1);
  const short = (v) => (v >= 10000 ? '$' + +(v / 1000).toFixed(1) + 'k' : fmtMoney(v));
  const tick = (u, label, left = null) => `<span data-v="${u * thinPerDay}"${left == null ? '' : ` style="left:${left}%"`}>${label}</span>`;
  $('legend').hidden = false;
  $('legend').innerHTML = `
    <div class="legend-title">External-threat cushion · ${esc(crew.id)} · $/day vs best external</div>
    <div class="legend-grad" style="background:linear-gradient(90deg,${stops.join(',')})"></div>
    <div class="legend-ticks">${tick(0, '≤$0')}${tick(1, `${short(thinPerDay)} thin`, at(1))}${tick(2, short(2 * thinPerDay), at(2))}${tick(6, `${short(6 * thinPerDay)}+`)}</div>
    <div class="hint" style="margin-top:5px">Color = <b>a dollar amount</b>: warm = thin/contested, <b>cool (sky) = thickest cushion — the safest cells</b>, unlike the moat where green is the top.</div>
    ${ctxStamp(...runCtxParts(ctx), '350 mi lattice · held cells only', 'availability: global thinning', 'markers: neutral')}`;
}

/* ============ Rate sweep — cliffs & sibling inheritance (Phase 1, Step 3) ============
   All math in sweep.js (engine costs/ranks only); here = run driving, the
   rate-response chart, cliff annotations, slider-driven R/A/G map diff, and
   the lose-rate (isochrone) surface. Copy rule: "competitive area at rate X",
   never "value"; no recommended rate is ever displayed. */
function clearSweepLayer() {
  MapView.clearSweepHighlight();   // a cliff-row hover highlight can outlive the cells
  if (!sweepDrawn) return;
  sweepDrawn = false;
  if (!cushionDrawn && !overlayOwnsCells()) { MapView.clearOverlayCells(); $('legend').hidden = true; }
  syncMarkerNeutral();
}

/* Sibling set for inheritance (DEC-1b): probe → the subject's own company
   in the field; add/replace → the scenario's company mates. */
function sweepSiblingIds(subj, spec) {
  if (spec.scenario !== 'probe') return new Set(spec.mates.map(c => c.id).filter(id => id !== subj.crew.id));
  if (subj.crew.company == null) return new Set();
  return new Set(spec.field.filter(c => c.company === subj.crew.company && c.id !== subj.crew.id).map(c => c.id));
}

function sweepBodyHtml(subj) {
  if (!subj) return '<div class="section"><div class="hint">Pick a crew above.</div></div>';
  const spec = buildPlannerSpec();
  const bandLabel = PLANNER_BANDS.find(([k]) => k === plannerBand)[1];
  let run;
  if (!spec.ok) run = plannerBlockedHtml(spec);
  else {
    const { rates, widened, stepUsed } = sweepGrid(subj.crew.rate, sweepGridCfg);
    const nCells = sweepLattice(subj.crew).length;
    const sibIds = sweepSiblingIds(subj, spec);
    const sibs = sibIds.size;
    // Only siblings that survive PL thinning can inherit a cell — count those too, so the
    // label does not promise 29 inheritors when 20 are in the field at this PL.
    const sibsAvail = effectiveFieldFor(subj.crew, spec.field, spec.keep).filter(c => sibIds.has(c.id)).length;
    const sibNote = sibsAvail === sibs ? '' : ` (${sibsAvail} available at this PL)`;
    if (!rates.length) return scenarioSectionHtml() + `<div class="section"><div class="note-flag">No rates to sweep for a ${fmtRate(subj.crew.rate)}/hr subject with this band — widen the band or raise the rate.</div></div>`;
    const avail = plannerFieldSize(spec);
    const fieldTxt = avail === spec.field.length ? `field ${avail} crews` : `field ${avail} of ${spec.field.length} crews available`;
    run = `<div class="hint">${esc(SCENARIO_META[spec.scenario].full)} · ${esc(plStampText())} · ${fieldTxt}${spec.mates.length ? ` (${spec.mates.length} company crews exempt)` : ''}
        · ${nCells} map cells within ${MOAT_CONFIG.maxRadius} mi · ${sibs} sibling${sibs === 1 ? '' : 's'}${sibNote}</div>
      <div class="hint" style="margin-top:5px">Sweeps <b>${esc(subj.crew.id)}</b>'s rate over ${rates.length} steps${widened ? ` <b>(step widened to $${stepUsed.toFixed(2)} so the whole band fits in ${rates.length} steps)</b>` : ''}
        ($${rates[0].toFixed(2)}–$${rates[rates.length - 1].toFixed(2)}/hr). Reports the <b>rate headroom</b> and maps each held cell's fate — retained / inherited by a sibling / lost.</div>
      <button id="pl-run-sweep" class="btn btn-primary full" style="margin-top:8px" ${rates.length ? '' : 'disabled'}>Run rate sweep</button>`;
  }
  // The test (band + share) and the swept band: one line, details behind "change".
  const inputs = `
    <details class="section pl-fold" data-fold="inputs"${plFold.inputs ? ' open' : ''}>
      <summary><span>Test: <b>${bandLabel}</b> in ≥ ${plannerThreshold}% of its map · rates ${sweepGridCfg.minPct}% … +${sweepGridCfg.maxPct}% of ${fmtRate(subj.crew.rate)} by $${sweepGridCfg.step}</span><span class="pl-change">change</span></summary>
      <div class="ic-row ic-filters" style="margin-top:8px">
        <span class="ic-label">Band</span>
        <div class="seg seg-sm" id="pl-band">${PLANNER_BANDS.map(([k, l]) => `<button class="seg-btn${plannerBand === k ? ' active' : ''}" data-band="${k}">${l}</button>`).join('')}</div>
        <span class="ic-op" title="Share of the map cells within ${MOAT_CONFIG.maxRadius} mi where the crew must rank in the band">≥</span>${plannerNum('pl-threshold', plannerThreshold, 5, 0, 100, 52)}<span class="hint">% of its map</span>
      </div>
      <div class="ic-row ic-filters"><span class="ic-label">Rates</span>
        ${plannerNum('pl-sweep-min', sweepGridCfg.minPct, 1, -50, 0, 52)}<span class="hint">%</span> …
        ${plannerNum('pl-sweep-max', sweepGridCfg.maxPct, 1, 0, 100, 52)}<span class="hint">% of current</span>
        step ${plannerNum('pl-sweep-step', sweepGridCfg.step, 0.05, 0.05, 5, 56)}<span class="hint">$/hr</span></div>
      <div class="ic-row ic-filters"><span class="ic-label" title="A consecutive-step drop bigger than this % of the current-rate score is flagged as a cliff">Cliff &gt;</span>
        ${plannerNum('pl-sweep-noise', sweepNoisePct, 0.5, 0, 25, 52)}<span class="hint">% of current area</span></div>
      <div class="hint" style="margin-top:5px">The distance is the moat's ${MOAT_CONFIG.maxRadius} mi, the same area the Moat overlay and the Margin view use.</div>
    </details>`;
  const results = runIsFor(sweepRun, subj.crew) ? runCtxBanner(sweepRun) + renderSweepResults(sweepRun) : '';
  return scenarioSectionHtml() + inputs + `<div class="section">${run}<div id="pl-sweep-results">${results}</div></div>`;
}

/* ---- Rate headroom, read off a finished sweep ----
   For every swept rate: the share of the crew's map cells (the 350-mi moat lattice) where it
   ranks top-5 / top-10 / top-20. Headroom = the highest swept rate whose share for the chosen
   band still meets the threshold — the Optimizer's rule, applied by the SAME function
   (planner.js headroomFromRows). Nothing is ranked again: these are counts of the ranks
   runSweep already produced. Band and threshold are the live settings, so changing either
   re-reads a finished run at once, with no re-run. */
function sweepShareRows(r) {
  if (r._rows) return r._rows;
  const n = r.cells.length;
  r._rows = r.steps.map((st) => {
    let t5 = 0, t10 = 0, t20 = 0, sum = 0;
    for (const k of st.ranks) { if (k <= 5) t5++; if (k <= 10) t10++; if (k <= 20) t20++; sum += k; }
    const pct = (c) => (n ? c / n * 100 : 0);
    return { rate: st.rate, n, share: { top5: pct(t5), top10: pct(t10), top20: pct(t20) }, avg_rank: n ? sum / n : null, score: st.score };
  });
  return r._rows;
}
function sweepHeadroom(r) { return headroomFromRows(sweepShareRows(r), plannerBand, plannerThreshold); }

function runSweepTool() {
  const subj = plannerSubject();
  if (!subj) return;
  const spec = buildPlannerSpec();
  if (!spec.ok) { renderPlannerPanel(); return; }
  const { rates, widened, stepUsed, baseInserted, baseRate } = sweepGrid(subj.crew.rate, sweepGridCfg);
  if (!rates.length) return;
  cancelPlannerJob();
  const crew = subj.crew;
  const effField = effectiveFieldFor(crew, spec.field, spec.keep);
  const sibIds = sweepSiblingIds(subj, spec);
  const lattice = sweepLattice(crew);
  const snapshot = {
    subjectId: crew.id, subjectKey: subjectKey(crew), ctx: runCtx(spec), subject: crew, spec,
    siblingIds: [...sibIds],
    grid: { ...sweepGridCfg, rates, truncated: false, widened, stepUsed, baseInserted, baseRate },
    band: MOAT_CONFIG.bandOuter, noisePct: sweepNoisePct,
    cells: [], t0: performance.now(),
  };
  showProgress('Rate sweep…');
  plannerJob = runChunked(lattice, ([lat, lng]) => {
    snapshot.cells.push(sweepCellRow(crew, lat, lng, effField, sibIds));
  }, {
    chunk: 30,
    onProgress: (d, t) => setProgress(`Rate sweep… cell ${d}/${t}`),
    onDone: () => {
      plannerJob = null; hideProgress();
      snapshot.steps = runSweep(crew, rates, snapshot.cells, { band: snapshot.band });
      snapshot.baseIdx = rates.indexOf(baseRate);
      const baseStep = snapshot.steps[snapshot.baseIdx];
      snapshot.cliffs = detectCliffs(snapshot.steps, snapshot.cells, crew, baseStep,
        { band: snapshot.band, noisePct: snapshot.noisePct, skipIdx: baseInserted ? snapshot.baseIdx : -1 });
      snapshot.surface = loseRateSurface(snapshot.steps, snapshot.cells, baseStep, crew, { band: snapshot.band });
      snapshot.elapsed = performance.now() - snapshot.t0;
      sweepRun = snapshot;
      sweepRateIdx = rates.length - 1; // default view: the top of the swept band
      if (STATE.activeOverlay) clearActiveOverlay();
      drawSweepMap();
      renderPlannerPanel();
    },
  });
}

/* Inline SVG rate-response chart: competitive area vs rate, crew line +
   company-net line, current rate marked, cliff intervals shaded. */
function sweepChartSvg(r) {
  const W = 300, H = 120, P = 8;
  const rates = r.grid.rates;
  const x = (rate) => P + (rate - rates[0]) / Math.max(1e-9, rates[rates.length - 1] - rates[0]) * (W - 2 * P);
  const yMax = Math.max(...r.steps.map(s => s.companyScore), 1e-9);
  const y = (v) => H - P - (v / yMax) * (H - 2 * P);
  const path = (sel) => r.steps.map((s, i) => `${i ? 'L' : 'M'}${x(s.rate).toFixed(1)},${y(sel(s)).toFixed(1)}`).join('');
  const cliffs = r.cliffs.map(c =>
    `<rect x="${x(c.fromRate).toFixed(1)}" y="${P}" width="${Math.max(1.5, x(c.toRate) - x(c.fromRate)).toFixed(1)}" height="${H - 2 * P}" fill="rgba(239,68,68,.18)"/>`).join('');
  const cur = x(r.grid.baseRate);
  const slider = sweepRateIdx != null ? x(rates[sweepRateIdx]) : null;
  const hd = sweepHeadroom(r).headroom, hx = hd != null ? x(hd) : null;
  return `<svg viewBox="0 0 ${W} ${H}" style="width:100%;margin-top:8px;background:rgba(148,163,184,.08);border-radius:6px">
    ${cliffs}
    <line x1="${cur}" y1="${P}" x2="${cur}" y2="${H - P}" stroke="#94a3b8" stroke-dasharray="3 3" stroke-width="1"/>
    ${slider != null ? `<line x1="${slider}" y1="${P}" x2="${slider}" y2="${H - P}" stroke="#a78bfa" stroke-width="1.5"/>` : ''}
    ${hx != null ? `<line x1="${hx}" y1="${P}" x2="${hx}" y2="${H - P}" stroke="#10b981" stroke-width="1.5" stroke-dasharray="5 2"/><text x="${hx < W / 2 ? hx + 3 : hx - 3}" y="${H - P - 3}" font-size="8" fill="#10b981" text-anchor="${hx < W / 2 ? 'start' : 'end'}">headroom</text>` : ''}
    <path d="${path(s => s.companyScore)}" fill="none" stroke="#8b5cf6" stroke-width="1.6" opacity=".85"/>
    <path d="${path(s => s.score)}" fill="none" stroke="#0ea5e9" stroke-width="2"/>
    <text x="${P}" y="${H - 2}" font-size="8" fill="#94a3b8">$${rates[0].toFixed(2)}</text>
    <text x="${W - P}" y="${H - 2}" font-size="8" fill="#94a3b8" text-anchor="end">$${rates[rates.length - 1].toFixed(2)}</text>
    <text x="${cur + 3}" y="${P + 8}" font-size="8" fill="#94a3b8">current</text>
  </svg>
  <div class="hint" style="margin-top:3px"><span style="color:#0ea5e9">━</span> competitive area (crew)
    · <span style="color:#8b5cf6">━</span> competitive area (company-net, ${MOAT_CONFIG.maxRadius}mi disc) · <span style="color:#10b981">┆</span> rate headroom · shaded = cliffs</div>`;
}

function renderSweepResults(r) {
  const rates = r.grid.rates;
  const idx = sweepRateIdx ?? rates.length - 1;
  const stepNow = r.steps[idx], base = r.steps[r.baseIdx];
  const pct = (v, b) => b ? ((v / b) * 100 - 100).toFixed(1) + '%' : '—';
  const sibSet = new Set(r.siblingIds || []);
  const refTxt = (c) => (c.refKind === 'peak' ? 'the peak competitive area in this band (crew) — it holds none at the current rate' : 'current competitive area (crew)');
  const cliffRows = r.cliffs.map((c, i) => {
    const top = c.crossed[0];
    const sibTag = top && sibSet.has(top.id) ? ' <span class="hint">(same company)</span>' : '';
    // A step entirely BELOW the current rate is not something the crew stands to lose — it is
    // what a rate CUT would win. Say it that way round.
    if (c.toRate <= r.grid.baseRate + 1e-9) {
      const n = c.lostKeys.length;
      return `<div class="hint clickable sweep-cliff" data-cliff="${i}" style="margin-top:6px;padding:6px 8px;border:1px solid rgba(139,92,246,.4);border-radius:6px">
        <b>Below the current rate</b> — cutting from $${c.toRate.toFixed(2)} to <b>$${c.fromRate.toFixed(2)}/hr</b> gets under <b>${top ? `<span class="dossier-link" data-dossier="${esc(top.id)}" title="Open competitor dossier">${esc(top.id)}</span>` : '—'}</b>${sibTag}${c.crossed.length > 1 ? ` <span class="hint">(+${c.crossed.length - 1} more)</span>` : ''};
        ${n ? `gains ${n} cell${n === 1 ? '' : 's'}` : `improves rank in ${(c.slipKeys || []).length} cell${(c.slipKeys || []).length === 1 ? '' : 's'}`}
        (+${c.dScorePct.toFixed(1)}% of ${refTxt(c)})${c.region ? ` · ${esc(c.region)}` : ''}</div>`;
    }
    const more = c.crossed.length > 1 ? ` <span class="hint">(+${c.crossed.length - 1} more)</span>` : '';
    const exact = top && top.exactRateMin != null
      ? ` · first exact crossing <b>$${top.exactRateMin.toFixed(2)}/hr</b>` : '';
    return `<div class="hint clickable sweep-cliff" data-cliff="${i}" style="margin-top:6px;padding:6px 8px;border:1px solid rgba(239,68,68,.35);border-radius:6px">
      <b>$${c.fromRate.toFixed(2)} → $${c.toRate.toFixed(2)}/hr</b>: cross <b>${top ? `<span class="dossier-link" data-dossier="${esc(top.id)}" title="Open competitor dossier">${esc(top.id)}</span>` : '—'}</b>${sibTag}${more};
      ${c.lostKeys.length ? `lose ${c.lostKeys.length} cell${c.lostKeys.length === 1 ? '' : 's'}`
        : `no cell leaves the top-${r.band} — rank slips in ${(c.slipKeys || []).length} cell${(c.slipKeys || []).length === 1 ? '' : 's'}`}
      (−${c.dScorePct.toFixed(1)}% of ${refTxt(c)})${c.region ? ` · ${esc(c.region)}` : ''}${exact}</div>`;
  }).join('') || '<div class="hint" style="margin-top:6px">No cliffs above the noise threshold in this band.</div>';
  // ---- rate headroom (was the separate Optimizer) ----
  const rows = sweepShareRows(r), head = sweepHeadroom(r);
  const bandLabel = PLANNER_BANDS.find(([k]) => k === plannerBand)[1];
  const shareOf = (row) => row.share[plannerBand];
  const lowRate = rates[0], topRate = rates[rates.length - 1], curRow = rows[r.baseIdx];
  const atTop = head.headroom != null && head.headroom >= topRate - 1e-9;
  const gap = head.headroom != null ? head.headroom - r.grid.baseRate : null;
  const gapTxt = gap == null ? '' : Math.abs(gap) < 0.005 ? 'exactly its current rate'
    : `${fmtRate(Math.abs(gap))} ${gap > 0 ? 'above' : 'below'} its current ${fmtRate(r.grid.baseRate)}`;
  const headNote = head.headroom == null
    ? `No swept rate passes: even at ${fmtRate(lowRate)} it is ${bandLabel} in ${shareOf(rows[0]).toFixed(0)}% of its map (needs ${plannerThreshold}%). <button id="pl-sweep-lower" class="btn btn-sm" type="button" title="Extend the swept band 15% further down and run again">Look at lower rates</button>`
    : atTop ? `It still passes at the top of the swept band, ${gapTxt}. Widen the band (change, above) to find where it stops.`
    : `<b>${fmtRate(head.headroom)}</b> is the highest swept rate that passes — ${gapTxt}${gap < -0.005 ? ', so it does <b>not</b> pass at its current rate' : ''}.`;
  const every = Math.max(1, Math.ceil(rows.length / 22));
  const hIdx = head.headroom != null ? rows.findIndex(x => x.rate === head.headroom) : -1;
  const tableRows = rows.map((row, i) => {
    if (i % every !== 0 && i !== r.baseIdx && i !== hIdx && i !== rows.length - 1) return '';
    const ok = shareOf(row) >= plannerThreshold, isCur = i === r.baseIdx, isHead = i === hIdx;
    return `<tr${isHead ? ' style="font-weight:700;background:rgba(16,185,129,.14)"' : isCur ? ' class="me"' : ''}>
      <td>${fmtRate(row.rate)}${isHead ? ' ◂ headroom' : ''}${isCur ? ' <span class="hint">current</span>' : ''}</td>
      <td class="num">${row.share.top5.toFixed(0)}%</td><td class="num">${row.share.top10.toFixed(0)}%</td><td class="num">${row.share.top20.toFixed(0)}%</td>
      <td class="num">${row.score.toFixed(1)}</td><td class="num">${ok ? '✓' : '—'}</td></tr>`;
  }).join('');
  return `
    <div class="result-grid" style="margin-top:9px" id="pl-sweep-head" data-headroom="${head.headroom == null ? '' : head.headroom}" data-share-now="${shareOf(curRow).toFixed(4)}">
      <div class="result-cell"><div class="rc-val">${head.headroom == null ? '—' : (atTop ? '≥ ' : '') + fmtRate(head.headroom)}</div><div class="rc-label">Rate headroom</div></div>
      <div class="result-cell"><div class="rc-val">${shareOf(curRow).toFixed(0)}%</div><div class="rc-label">${bandLabel} share @ current</div></div>
      <div class="result-cell"><div class="rc-val">${base.score.toFixed(1)}</div><div class="rc-label">Area @ current (crew)</div></div>
    </div>
    <div class="hint" style="margin-top:5px">${headNote}</div>
    <div class="hint" style="margin-top:3px">Headroom = the highest swept rate at which it ranks ${bandLabel} in ≥ ${plannerThreshold}% of the ${r.cells.length} map cells within ${MOAT_CONFIG.maxRadius} mi.${head.nonMonotonic ? ` ⚠ Not contiguous: it also fails at a lower swept rate (passing rates: ${head.qualifyingRates.slice(0, 6).map(x => '$' + x.toFixed(2)).join(', ')}${head.qualifyingRates.length > 6 ? '…' : ''}).` : ''}</div>
    <details class="pl-ratetable" style="margin-top:6px"><summary class="hint" style="cursor:pointer">Rate table — band shares at each swept rate</summary>
      <table class="dtable" style="margin-top:6px"><thead><tr>
        <th>Rate</th><th class="num">Top-5</th><th class="num">Top-10</th><th class="num">Top-20</th><th class="num">Area</th><th class="num">≥${plannerThreshold}%</th>
      </tr></thead><tbody>${tableRows}</tbody></table></details>
    <div class="section-title" style="margin-top:12px;display:block;margin-bottom:0">On the map ·<span id="pl-sweep-on">$${rates[idx].toFixed(2)}</span>/hr <span class="hint" style="text-transform:none;letter-spacing:0;font-weight:400">— pick another rate with the slider below</span></div>
    <div class="result-grid" style="margin-top:6px">
      <div class="result-cell"><div class="rc-val">${shareOf(rows[idx]).toFixed(0)}%</div><div class="rc-label">${bandLabel} share @ $${rates[idx].toFixed(2)}</div></div>
      <div class="result-cell"><div class="rc-val">${stepNow.score.toFixed(1)} · ${pct(stepNow.score, base.score)}</div><div class="rc-label">Area @ $${rates[idx].toFixed(2)} (crew)</div></div>
      <div class="result-cell"><div class="rc-val">${stepNow.companyScore.toFixed(1)} · ${pct(stepNow.companyScore, base.companyScore)}</div><div class="rc-label">Area @ $${rates[idx].toFixed(2)} (company-net)</div></div>
    </div>
    ${sweepChartSvg(r)}
    <div class="ic-row ic-filters" style="margin-top:8px"><span class="ic-label">Rate</span>
      <input id="pl-sweep-rate" class="range" type="range" aria-label="Swept rate to display" min="0" max="${rates.length - 1}" step="1" value="${idx}" style="flex:1">
      <span class="hint" id="pl-sweep-rate-out" style="min-width:64px;text-align:right"><b>$${rates[idx].toFixed(2)}</b></span></div>
    <div class="seg seg-sm" id="pl-sweep-view" style="margin-top:6px">
      <button class="seg-btn${sweepView === 'diff' ? ' active' : ''}" data-sview="diff">Diff vs current</button>
      <button class="seg-btn${sweepView === 'surface' ? ' active' : ''}" data-sview="surface">Lose-rate surface</button>
    </div>
    ${ASSUME_HTML}
    <div class="hint" style="margin-top:7px"><b>Cliffs</b> — steps where competitive area changes by &gt;${r.noisePct}% of the current-rate area (crew). Red = lost by raising the rate; violet = won by cutting it. Hover to flash the affected region.</div>
    ${cliffRows}
    <div class="hint" style="margin-top:6px">Grid ${rates.length} steps${r.grid.widened ? ` (step widened to $${r.grid.stepUsed.toFixed(2)} to cover the whole band)` : ''} · band top-${r.band}
      · siblings via ${r.spec.scenario === 'probe' ? 'company' : 'scenario mates'} · ${(r.elapsed / 1000).toFixed(1)}s</div>`;
}

function drawSweepMap() {
  const r = sweepRun;
  if (!r) return;
  // The sweep is about to paint the shared cell layer: tear down whatever overlay owns
  // it (button state included) instead of silently drawing over a "still active" moat.
  if (STATE.activeOverlay) clearActiveOverlay();
  cushionDrawn = false;
  const rates = r.grid.rates;
  const idx = sweepRateIdx ?? rates.length - 1;
  if (sweepView === 'diff') {
    const fates = classifyFates(r.steps[r.baseIdx], r.steps[idx], r.cells, r.subject, rates[idx], { band: r.band });
    MapView.showSweepFates(r.subject, fates, FATE_COLORS,
      `$${r.grid.baseRate.toFixed(2)} → $${rates[idx].toFixed(2)}/hr`);
    showSweepLegend('diff', null, null, r.ctx);
  } else {
    // Scale from the CURRENT rate: a held cell can only be lost above it, so anchoring the
    // colours at the bottom of the band (−10%) meant the red "fragile" end never appeared —
    // a cell lost by a 13¢ raise was drawn amber.
    MapView.showLoseRateSurface(r.subject, r.surface, r.grid.baseRate, rates[rates.length - 1]);
    showSweepLegend('surface', r.grid.baseRate, rates[rates.length - 1], r.ctx);
  }
  sweepDrawn = true;
  syncMarkerNeutral();
}

function showSweepLegend(mode, lo, hi, ctx = null) {
  $('legend').hidden = false;
  if (mode === 'diff') {
    const sw = (f, label) => `<span><span class="cov-legend-swatch" style="background:${rgbCss(FATE_COLORS[f])}"></span>${label}</span>`;
    $('legend').innerHTML = `
      <div class="legend-title">Rate-sweep diff vs current · cell fate</div>
      <div style="display:flex;gap:10px;flex-wrap:wrap;font-size:10px">
        ${sw(FATE.RETAINED, 'retained')}${sw(FATE.INHERITED, 'inherited (sibling)')}${sw(FATE.LOST, 'lost')}${sw(FATE.GAINED, 'gained')}</div>
      <div class="hint" style="margin-top:5px">Colors = <b>categorical fates</b> vs the current rate — not a strength gradient.</div>
      ${ctxStamp(...runCtxParts(ctx), '350 mi lattice', 'availability: global thinning', 'markers: neutral')}`;
  } else {
    $('legend').innerHTML = `
      <div class="legend-title">Lose-rate surface · rate at which each cell is ceded</div>
      <div class="legend-grad" style="background:linear-gradient(90deg,rgb(220,38,38),rgb(245,158,11),rgb(132,204,22),rgb(20,184,166),rgb(14,165,233))"></div>
      <div class="legend-grad-labels"><span>lost just above $${lo.toFixed(2)} (current) · fragile</span><span>held past $${hi.toFixed(2)}</span></div>
      <div class="hint" style="margin-top:5px">Color = <b>a rate</b> (equal colors = rate isochrones): warm = lost early, <b>sky = held through the whole swept grid — the most defensible cells</b>.</div>
      ${ctxStamp(...runCtxParts(ctx), '350 mi lattice', 'availability: global thinning', 'markers: neutral')}`;
  }
}

function wirePlannerWorkspace(panel) {
  el('[data-pc]', panel).addEventListener('click', () => closePlanner());
  const openCov = el('#pl-open-cov', panel);
  if (openCov) openCov.addEventListener('click', (e) => { e.preventDefault(); if (STATE.activeOverlay !== 'coverage') toggleCoverage(); });
  const newHypo = el('#pl-new-hypo', panel);
  if (newHypo) newHypo.addEventListener('click', () => {
    if (STATE.mode === 'hypo_placing') return cancelHypoPlacement();   // pressed again: cancel
    enterHypoPlacement({ show: false, origin: 'planner' });            // stay in the Planner
  });
  const blockedCov = el('#planner-open-cov', panel);
  if (blockedCov) blockedCov.addEventListener('click', () => { if (STATE.activeOverlay !== 'coverage') toggleCoverage(); });

  panel.querySelectorAll('#pl-subject .seg-btn').forEach(b =>
    b.addEventListener('click', () => { plannerSubjectKind = b.dataset.subj; renderPlannerPanel(); }));
  panel.querySelectorAll('#pl-tools [data-tool]').forEach(b =>
    b.addEventListener('click', () => { plannerTool = b.dataset.tool; renderPlannerPanel(); }));
  const qRate = el('#pl-tools [data-q="rate"]', panel);
  if (qRate) qRate.addEventListener('click', () => { plannerTool = lastRateTool; renderPlannerPanel(); });
  panel.querySelectorAll('#pl-scenario .seg-btn').forEach(b =>
    b.addEventListener('click', () => { hypoScenario = b.dataset.scn; renderPlannerPanel(); }));
  panel.querySelectorAll('details[data-fold]').forEach(dt =>
    dt.addEventListener('toggle', () => { plFold[dt.dataset.fold] = dt.open; }));
  // the hypothetical is edited in place
  const hRate = el('#pl-hypo-rate', panel);
  if (hRate) hRate.addEventListener('change', () => commitHypoRate(parseFloat(hRate.value)));
  const hPlace = el('#pl-hypo-place', panel);
  if (hPlace) hPlace.addEventListener('click', () => {
    if (STATE.mode === 'hypo_placing') return cancelHypoPlacement();
    enterHypoPlacement({ show: false, origin: 'planner' });
  });
  const hRemove = el('#pl-hypo-remove', panel);
  if (hRemove) hRemove.addEventListener('click', removeHypoCrew);
  panel.querySelectorAll('#pl-band .seg-btn').forEach(b =>
    b.addEventListener('click', () => { plannerBand = b.dataset.band; renderPlannerPanel(); }));
  panel.querySelectorAll('#pl-redund-mode .seg-btn').forEach(b =>
    b.addEventListener('click', () => { redundMode = b.dataset.rmode; renderPlannerPanel(); }));
  panel.querySelectorAll('input[data-replace]').forEach(cb =>
    cb.addEventListener('change', () => { if (cb.checked) hypoReplaceIds.add(cb.dataset.replace); else hypoReplaceIds.delete(cb.dataset.replace); renderPlannerPanel(); }));

  const numCommit = (id, fn) => {
    const inp = el('#' + id, panel);
    if (inp) inp.addEventListener('change', () => { const v = parseFloat(inp.value); if (!isNaN(v)) fn(v); renderPlannerPanelSoon(); });
  };
  numCommit('pl-threshold', v => { plannerThreshold = Math.max(0, Math.min(100, v)); });
  numCommit('pl-gmin', v => { if (v > 0) plannerRateGrid.min = v; });
  numCommit('pl-gmax', v => { if (v > 0) plannerRateGrid.max = v; });
  numCommit('pl-gstep', v => { if (v > 0) plannerRateGrid.step = Math.max(0.01, v); });   // rates are cents; below 1¢ the grid collapses into duplicates
  numCommit('pl-radius', v => { plannerRadius = Math.max(ZONE_SIM.minRadius, Math.min(ZONE_SIM.maxRadius, v)); });
  const maxInp = el('#pl-finder-max', panel);
  if (maxInp) maxInp.addEventListener('change', () => { const v = parseInt(maxInp.value, 10); if (!isNaN(v) && v > 0) plannerMaxCandidates = v; renderPlannerPanelSoon(); });

  const runBtn = (id, fn) => { const b = el('#' + id, panel); if (b) b.addEventListener('click', fn); };
  runBtn('pl-run-finder', runFinder);
  runBtn('pl-run-redund', runRedundancy);
  runBtn('pl-run-audit', runCompanyAudit);
  runBtn('pl-run-cushion', runCushion);
  // Thin threshold: user-configurable AND persisted (Step 2 acceptance criterion).
  numCommit('pl-cushion-thin', v => {
    if (v > 0) { cushionThinPerDay = Math.max(1, v); lsSet(CUSHION_THIN_LS, String(cushionThinPerDay)); }
  });

  /* ---- Rate sweep (Step 3) ---- */
  runBtn('pl-run-sweep', runSweepTool);
  runBtn('pl-sweep-lower', () => { sweepGridCfg.minPct = Math.max(-50, sweepGridCfg.minPct - 15); runSweepTool(); });
  numCommit('pl-sweep-min', v => { sweepGridCfg.minPct = Math.min(0, v); });
  numCommit('pl-sweep-max', v => { sweepGridCfg.maxPct = Math.max(0, v); });
  numCommit('pl-sweep-step', v => { if (v > 0) sweepGridCfg.step = Math.max(0.01, v); });   // rates are cents (same floor as the finder's rate grid)
  numCommit('pl-sweep-noise', v => { sweepNoisePct = Math.max(0, v); });
  panel.querySelectorAll('#pl-sweep-view .seg-btn').forEach(b =>
    b.addEventListener('click', () => { sweepView = b.dataset.sview; drawSweepMap(); renderPlannerPanel(); }));
  const rateSlider = el('#pl-sweep-rate', panel);
  if (rateSlider) rateSlider.addEventListener('input', () => {
    sweepRateIdx = parseInt(rateSlider.value, 10);
    const out = el('#pl-sweep-rate-out', panel);
    if (out && sweepRun) out.innerHTML = `<b>$${sweepRun.grid.rates[sweepRateIdx].toFixed(2)}</b>`;
    const on = el('#pl-sweep-on', panel);
    if (on && sweepRun) on.textContent = `$${sweepRun.grid.rates[sweepRateIdx].toFixed(2)}`;
    if (sweepView === 'diff') drawSweepMap(); // live R/A/G re-diff against current
  });
  // Slider released: refresh the panel numbers for the settled rate.
  if (rateSlider) rateSlider.addEventListener('change', () => renderPlannerPanel());
  panel.querySelectorAll('.sweep-cliff').forEach(row => {
    const cliff = () => sweepRun && sweepRun.cliffs[parseInt(row.dataset.cliff, 10)];
    row.addEventListener('mouseenter', () => {
      const c = cliff();
      if (!c) return;
      const set = new Set(c.lostKeys.length ? c.lostKeys : (c.slipKeys || []));
      MapView.highlightSweepCells(sweepRun.cells.filter(x => set.has(x.key)));
    });
    row.addEventListener('mouseleave', () => MapView.clearSweepHighlight());
  });

  panel.querySelectorAll('.finder-sort').forEach(b =>
    b.addEventListener('click', () => { finderSort = b.dataset.fsort; renderPlannerPanel(); }));
  panel.querySelectorAll('tr.clickable[data-fkey]').forEach(tr =>
    tr.addEventListener('click', () => selectFinderSite(tr.dataset.fkey)));
  panel.querySelectorAll('tr.clickable[data-flat]').forEach(tr =>
    tr.addEventListener('click', () => MapView.panTo(parseFloat(tr.dataset.flat), parseFloat(tr.dataset.flng))));

  // Competitor dossier openers (cushion threat rows, sweep cliff crossings)
  panel.querySelectorAll('[data-dossier]').forEach(n =>
    n.addEventListener('click', (e) => { e.stopPropagation(); openDossier(n.dataset.dossier); }));

  // Run-snapshot export (Wave 2 plumbing)
  const exp = el('#pl-export', panel);
  if (exp) exp.addEventListener('click', exportRuns);
}

/* ============================================================
   Run-snapshot export (Wave 2) — workflow plumbing, display-only.
   Serializes the in-memory run snapshots (with their context stamps) to a
   JSON download. Heavy engine internals (whole crew fields, typed arrays,
   Sets) are stripped or summarized — the export is an ANALYST RECORD of
   inputs + results, not a recompute file. window.__exportRuns() for console.
   ============================================================ */
function stripSpec(spec) {
  if (!spec) return null;
  return {
    ok: spec.ok, scenario: spec.scenario, plKey: spec.plKey, keep: spec.keep,
    fieldSize: spec.field ? spec.field.length : null,
    mates: spec.mates ? spec.mates.map((c) => c.id) : [],
    removed: spec.removed ? spec.removed.map((c) => c.id) : [],
  };
}
function exportRuns() {
  const out = {
    exported_at: new Date().toISOString(),
    app_context: { note: 'the app state when this file was EXPORTED — each run below carries the context it was computed under in its own ctx', year: STATE.year, plKey: STATE.plKey, plSlider: STATE.plSlider },
    note: 'Read-only run snapshots. Crew fields are summarized (ids/sizes); nothing here can be fed back into the engine.',
    zoneSim: lastZoneResult ? { ...lastZoneResult, points: undefined, threats: undefined,
      threat_list: lastZoneResult.threat_list.map((t) => ({ id: t.id, beat_pct: t.beat_pct })) } : null,
    finder: finderRun ? { ...finderRun, spec: stripSpec(finderRun.spec),
      results: (finderRun.results || []).map((x) => ({ site: { key: x.site.key, label: x.site.label, dist: x.site.dist },
        head: x.head, lowShare: x.lowShare, desert: x.desert })) } : null,
    redundancy: redundRun ? { ...redundRun, spec: stripSpec(redundRun.spec), mates: redundRun.mates.map((c) => c.id) } : null,
    companyAudit: auditRun ? { ...auditRun, spec: stripSpec(auditRun.spec), scope: auditRun.scope.map((c) => c.id),
      rows: (auditRun.rows || []).map((r) => ({ id: r.crew.id, rate: r.crew.rate, fold: r.fold })) } : null,
    cushion: cushionRun ? { subjectId: cushionRun.subjectId, subject: cushionRun.subject, subjectKey: cushionRun.subjectKey, ctx: cushionRun.ctx,
      spec: stripSpec(cushionRun.spec), scenarioSiblings: cushionRun.scenarioSiblings,
      thinPerDay: cushionRun.thinPerDay, band: cushionRun.band, summary: {
        ...cushionRun.summary, threats: cushionRun.summary.threats.map((t) => ({ id: t.id, cells: t.cells, pctOfHeld: t.pctOfHeld })),
        primaryThreat: cushionRun.summary.primaryThreat ? cushionRun.summary.primaryThreat.id : null } } : null,
    sweep: sweepRun ? { subjectId: sweepRun.subjectId, subjectKey: sweepRun.subjectKey, ctx: sweepRun.ctx,
      subject: { id: sweepRun.subject.id, rate: sweepRun.subject.rate, lat: sweepRun.subject.lat, lng: sweepRun.subject.lng },
      siblingIds: sweepRun.siblingIds, spec: stripSpec(sweepRun.spec),
      grid: sweepRun.grid, band: sweepRun.band, noisePct: sweepRun.noisePct,
      // rate headroom as read on screen (the Optimizer's figure, now part of the sweep)
      headroom: { ...sweepHeadroom(sweepRun), headroomRow: undefined, band: plannerBand, thresholdPct: plannerThreshold,
        basis: `share of the ${sweepRun.cells.length} map cells within ${MOAT_CONFIG.maxRadius} mi` },
      steps: sweepRun.steps.map((s) => ({ rate: s.rate, score: s.score, companyScore: s.companyScore, heldCount: s.heldCount })),
      cliffs: sweepRun.cliffs.map((c) => ({ fromRate: c.fromRate, toRate: c.toRate, dScorePct: c.dScorePct,
        dCells: c.dCells, region: c.region, crossed: c.crossed })) } : null,
    moatPin: moatPin ? { label: moatPin.label, meta: moatPin.meta, cells: moatPin.cells.length } : null,
  };
  const blob = new Blob([JSON.stringify(out, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `t2c-runs-${new Date().toISOString().slice(0, 10)}.json`;
  a.click();
  URL.revokeObjectURL(a.href);
}
window.__exportRuns = exportRuns;

/* ============================================================
   Competitor dossier (Wave 2) — READ-ONLY information join.
   One card per competitor id, assembled ONLY from run snapshots the tools
   already produced (radius-sim threat list, cushion best-external tally,
   sweep cliff crossings) plus static crew fields. The single computed line —
   the tie rate — calls the engine's existing breakevenRate(), the same
   function the detail panel already uses for the #1 threat. Nothing here
   feeds back into any analysis.
   ============================================================ */
function openDossier(compId) {
  const panel = $('dossier-panel');
  panel.innerHTML = renderDossierHtml(compId);
  panel.hidden = false; dockNote(panel.id);
  wireMinimize(panel);
  el('[data-pc]', panel).addEventListener('click', () => closePanel('dossier-panel'));
  const jump = el('#dossier-select', panel);
  if (jump) jump.addEventListener('click', () => { const c = DATA.byId[compId]; if (c) selectCrew(c, { fly: true }); });
}

function renderDossierHtml(compId) {
  const comp = DATA.byId[compId] || null;
  const subject = STATE.selectedCrew;
  const block = (title, body) => `<div class="dossier-block"><div class="db-title">${title}</div><div class="hint" style="color:var(--text-muted)">${body}</div></div>`;

  // Identity (static crew fields)
  let identity;
  if (comp) {
    const dist = subject && subject.id !== comp.id
      ? ` · ${Math.round(haversine(subject.lat, subject.lng, comp.lat, comp.lng))} mi from ${esc(subject.id)}` : '';
    identity = `<span class="tdot" style="background:var(--${comp.color})"></span><b>${fmtRate(comp.rate)}/hr</b> (${comp.color} tier, global #${comp.rank})
      · ${esc(comp.company)} · ${esc(comp.hucc)}${dist}`;
  } else {
    identity = `Not in the active ${YEARS[STATE.year].label} field (year switched or crew exited).`;
  }

  // Radius sim (lastZoneResult.threat_list — beat share ≥30% flagged)
  let sim = 'No radius simulation in memory — run one from a crew detail panel.';
  if (lastZoneResult) {
    // Read the simulation's full per-crew tally, not the on-screen threat table: that table
    // stops at the top 8, so a 9th crew that beat the subject at every point was described
    // here as "beats it in <30% of sampled points".
    const z = lastZoneResult, n = z.total_pts;
    const beat = (z.threats && z.threats[compId]) || 0;
    const share = n ? beat / n * 100 : 0;
    const ctx = z.ctx ? ` (${YEARS[z.ctx.year].label} · ${z.ctx.radius} mi disc · ${plStampText(z.ctx.plKey, z.ctx.plSlider, z.ctx.thin || null)}${z.ctx.testRate != null ? ` · at test rate ${fmtRate(z.ctx.testRate)}` : ''})` : '';
    sim = compId === z.crewId ? `This is the crew the last radius simulation was run for${ctx}.`
      : `Cheaper than <b>${esc(z.crewId)}</b> at <b>${share.toFixed(0)}%</b> of sampled points (${beat} of ${n})${ctx} — ${share >= ZONE_SIM.threatThreshold * 100 ? 'a threat (≥30%)' : 'below the 30% threat line'}.`;
  }

  // Cushion (cushionRun.summary.threats — best-external tally over held cells)
  let cush = 'No external-threat cushion run in memory — run one in the Planner.';
  if (cushionRun && cushionRun.summary) {
    const t = cushionRun.summary.threats.find((x) => x.id === compId);
    const cctx = ` (${runCtxParts(cushionRun.ctx).join(' · ')}${cushionRun.ctx && cushionRun.ctx.year !== STATE.year ? ' — a different contract year from the one on screen' : ''})`;
    cush = t
      ? `Best external threat in <b>${t.cells}</b> of ${cushionRun.summary.withExternal} held cells (<b>${t.pctOfHeld.toFixed(0)}%</b>) vs <b>${esc(cushionRun.subjectId)}</b>${cctx}.`
      : `Never the best external threat in <b>${esc(cushionRun.subjectId)}</b>'s held cells${cctx}.`;
  }

  // Sweep (sweepRun.cliffs[].crossed — competitors crossed per rate step)
  let sweep = 'No rate sweep in memory — run one in the Planner.';
  if (sweepRun && sweepRun.cliffs) {
    const hits = [];
    for (const c of sweepRun.cliffs) {
      const x = c.crossed.find((k) => k.id === compId);
      if (x) hits.push(`$${c.fromRate.toFixed(2)}→$${c.toRate.toFixed(2)} (${x.cells} cell${x.cells === 1 ? '' : 's'}${x.exactRateMin != null ? `, exact $${x.exactRateMin.toFixed(2)}${x.exactRateMax != null && x.exactRateMax !== x.exactRateMin ? `–$${x.exactRateMax.toFixed(2)}` : ''}` : ''})`);
    }
    // "Crossed" is decided from the sweep's own cells, not from the cliff list: the list only
    // records crossings at flagged steps, so a crew crossed in between was reported as
    // "not crossed" (461 of the 549 crews a typical sweep crosses).
    const rates = sweepRun.grid.rates, lo = rates[0], hi = rates[rates.length - 1];
    const sctx = ` (${runCtxParts(sweepRun.ctx).join(' · ')}, $${lo.toFixed(2)}–$${hi.toFixed(2)}/hr)`;
    const sameYear = !sweepRun.ctx || sweepRun.ctx.year === STATE.year;
    const inField = sweepRun.cells.length > 0 && sweepRun.cells[0].rows.some((x) => x.c.id === compId);
    let n = 0, mn = Infinity, mx = -Infinity;
    if (comp && sameYear && inField) {
      for (const cell of sweepRun.cells) {
        const br = breakevenRate(sweepRun.subject, comp, cell.lat, cell.lng);
        if (br != null && br > lo && br <= hi) { n++; if (br < mn) mn = br; if (br > mx) mx = br; }
      }
    }
    const span = n ? `its cost is crossed in <b>${n}</b> of ${sweepRun.cells.length} cells, between $${mn.toFixed(2)} and $${mx.toFixed(2)}/hr` : '';
    sweep = !sameYear ? `The rate sweep in memory was run for <b>${esc(sweepRun.subjectId)}</b> in another contract year${sctx} — re-run it for this year.`
      : !inField ? `Not in the field <b>${esc(sweepRun.subjectId)}</b>'s sweep ranked against${sctx} — thinned out at that setting, or removed by the scenario.`
      : hits.length ? `Crossed by <b>${esc(sweepRun.subjectId)}</b>'s swept rate at flagged cliffs: ${hits.join(' · ')}. Over the whole band ${span}${sctx}.`
      : n ? `Not at a flagged cliff, but ${span} of <b>${esc(sweepRun.subjectId)}</b>'s swept band${sctx}.`
      : `Not crossed anywhere in <b>${esc(sweepRun.subjectId)}</b>'s swept band${sctx}.`;
  }

  // Tie rate vs this competitor (existing engine function; same as the detail panel's #1-threat line)
  let tie = '';
  if (comp && subject && subject.id !== comp.id) {
    const beExact = breakevenRate(subject, comp, subject.lat, subject.lng);
    const be = beExact != null ? Math.floor(beExact * 100 + 1e-7) / 100 : null;   // floor: "≤" must hold
    if (be != null) tie = block('Tie rate (at subject DDP)',
      `<b>${esc(subject.id)}</b> ties <b>${esc(comp.id)}</b>'s delivered cost at its own DDP at ≤ <b>${fmtRate(be)}</b>/hr — a competitive tie-point, not an economic break-even.`);
  }

  return `
    <div class="panel-head">
      <div>
        <div class="panel-title"><span style="color:var(--teal-text)"><svg class="i i-sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/><path d="M8 13h8"/><path d="M8 17h5"/></svg></span> Competitor dossier</div>
        <div class="panel-sub">${esc(compId)}${comp ? ` · ${esc(comp.company)}` : ''} — joined from existing run snapshots</div>
      </div>
      <div class="panel-head-btns">
        <button class="panel-min" data-min title="Minimize">–</button>
        <button class="panel-close" data-pc="dossier-panel" title="Close">×</button>
      </div>
    </div>
    <div class="panel-body">
      <div class="dossier-block"><div class="db-title">Identity</div><div class="hint" style="color:var(--text-muted)">${identity}</div></div>
      ${block('Radius sim · beat share', sim)}
      ${block('Cushion · best-external tally', cush)}
      ${block('Rate sweep · crossings', sweep)}
      ${tie}
      ${comp ? '<div class="btn-row"><button id="dossier-select" class="btn btn-sm">Select this crew</button></div>' : ''}
      ${ctxStamp(...liveCtxParts(), 'read-only join — each block states its own run context')}
    </div>`;
}

/* ============================================================
   Moat / Desert overlays
   ============================================================ */
function updateOverlayButtons() {
  $('btn-zones').classList.toggle('active', STATE.activeOverlay === 'zones');
  $('btn-moat').classList.toggle('active', STATE.activeOverlay === 'moat');
  $('btn-coverage').classList.toggle('active', STATE.activeOverlay === 'coverage');
  $('btn-desert').classList.toggle('active', STATE.activeOverlay === 'desert');
  syncMarkerNeutral();
}

/* Marker de-confliction: while an analytic CELL overlay paints the map
   (moat / desert / coverage / cushion / sweep), crew dots drop their tier
   colors to a neutral gray via CSS, so exactly one red↔green system is
   visible at a time. Tier stays one click away (detail panel) and the
   overlay legends say "markers: neutral". Zone outlines keep tier dots —
   the dots ARE the data there. Pure CSS class toggle; no marker rebuild. */
function syncMarkerNeutral() {
  // The rate desert is the exception: its surface and the dots measure the SAME thing (an
  // hourly rate), so the dots keep their tier colours there — a green dot inside an orange
  // cell is the point of the view (a cheap crew the model treats as already committed).
  // Gray dots there read as "crews switched off". The legend can put them back to gray.
  const desert = STATE.activeOverlay === 'desert';
  const on = ['moat', 'coverage'].includes(STATE.activeOverlay) || cushionDrawn || sweepDrawn || (desert && desertDotsGray);
  $('app').classList.toggle('markers-neutral', on);
  $('app').classList.toggle('markers-on-rate', desert && !on);
}
let desertDotsGray = lsGet(DESERT_DOTS_LS) === 'gray';

/* Zones sits with the map layers in the toolbar (it is a boundary layer, like the fire and
   alert feeds), but it still shares the map's shape layer with the analysis overlays: its
   polygons and their cells would lie on top of each other and fight for clicks. So turning
   one on turns the other off — and this says so instead of letting it vanish silently. */
const OVERLAY_NAME = { zones: 'Zones', moat: 'Moat', coverage: 'Coverage', desert: 'Rate desert' };
function noteZonesSwap(next) {
  const was = STATE.activeOverlay;
  if (!was || was === next || (was !== 'zones' && next !== 'zones')) return;
  toast(`${OVERLAY_NAME[was]} was switched off to show ${OVERLAY_NAME[next]} — zone outlines and an analysis overlay cannot be on the map together.`, { key: `swap-${was}-${next}` });
}

function clearActiveOverlay() {
  const was = STATE.activeOverlay;
  if (was === 'zones') { MapView.hideZones(); $('zone-mode').hidden = true; }
  else { MapView.clearOverlayCells(); MapView.cancelOverlayJob(); }
  if (was === 'coverage') { clearTimeout(coverageTimer); MapView.clearCoverageHighlight(); closePanel('coverage-panel'); }
  hideProgress(); // a cancelled job's onDone never fires, so clear the chip here
  STATE.activeOverlay = null;
  $('legend').hidden = true;
  updateOverlayButtons();
  // IMSR-LIVE (removable): the PL legend is only valid while the GACC zones view is
  // on. toggleZones hides it when zones are toggled OFF directly, but switching to
  // another overlay (moat/desert/coverage) tears zones down HERE — refresh the
  // legend too or it lingers over the new overlay. No-op when IMSR is inert.
  updateImsrPlLegend();
  // Keep the detail panel's moat button in sync: switching AWAY from the moat to
  // another overlay (desert/zones/coverage) clears the moat here, so the button
  // must drop its "Hide moat map" active state — otherwise it lies about state and
  // a click would re-show the moat under the wrong label.
  refreshDetailButtons();
  // Coverage closed: restore normal crew-dot visibility (overlay is now null,
  // so applyFiltersAndRender no longer applies the "only analyzed" filter).
  if (was === 'coverage') applyFiltersAndRender();
}

function toggleMoat() {
  if (!STATE.selectedCrew) {
    toast('Moat needs a crew: click a dot on the map or a row in the crew list first, then press Moat (M).', { key: 'moat-needs-crew' });
    return;
  }
  if (STATE.activeOverlay === 'moat') { clearActiveOverlay(); refreshDetailButtons(); return; }
  noteZonesSwap('moat');
  if (STATE.activeOverlay) clearActiveOverlay();
  cancelPlannerJob();       // a cushion / sweep still computing would finish and wipe this overlay
  releasePlannerLayers();   // cushion/sweep cells share this layer — hand it over cleanly
  STATE.activeOverlay = 'moat';
  updateOverlayButtons();
  refreshDetailButtons();
  startMoat({ focus: true });
}
function startMoat({ focus = false } = {}) {
  moatDiffOn = false;
  // The legend (with its Pin / Diff buttons) describes the PREVIOUS run until this one
  // finishes; hide it meanwhile so a mid-compute click can't pin old cells under the new label.
  $('legend').hidden = true;
  showProgress('Computing moat…');
  MapView.showMoat(STATE.selectedCrew, DATA.crews, STATE.plKey, {
    focus,
    onProgress: (d, t) => setProgress(`Computing moat… ${t ? Math.round(d / t * 100) : 100}%`),
    onDone: () => { hideProgress(); showMoatLegend(); },
  });
}

/* ---- Pinned moat snapshot (Wave 2) — pure re-rendering of cached cells. ----
   Pin captures the CURRENT drawn moat run (cells + their engine ranks, already
   computed and cached by map.js). Diff joins pin vs the current run on cell key
   and colors by rank delta — no recomputation, no engine involvement. */
let moatPin = null;      // { label, meta:{year,plKey,plSlider,crewId}, cells }
let moatDiffOn = false;

function moatMetaLabel(m) { return `${m.crewId} · ${YEARS[m.year].label} · ${plStampText(m.plKey, m.plSlider, m.thin || null)}`; }

/* The drawn moat run matches the live crew / year / PL (same key map.js caches under). */
function moatRunIsLive(run) {
  return !!run && !!STATE.selectedCrew
    && run.cacheKey === `${STATE.year}|${STATE.selectedCrew.id}|${STATE.plKey}|${STATE.plSlider}`;
}
function pinCurrentMoat() {
  const run = MapView.getLastMoatRun();
  if (!moatRunIsLive(run) || !run.cells || !run.cells.length) return;
  const meta = { year: STATE.year, plKey: STATE.plKey, plSlider: STATE.plSlider, thin: sitrepStamp(), crewId: run.crewId };
  moatPin = { meta, label: moatMetaLabel(meta), cells: run.cells };
  showMoatLegend();
}
function unpinMoat() {
  moatPin = null;
  if (moatDiffOn) { moatDiffOn = false; startMoat(); } else showMoatLegend();
}
function showMoatPinDiff() {
  const run = MapView.getLastMoatRun();
  if (!moatPin || !moatRunIsLive(run)) return;
  const stats = MapView.showMoatDiff(moatPin.cells, run.cells,
    { pin: moatPin.label, cur: moatMetaLabel({ year: STATE.year, plKey: STATE.plKey, plSlider: STATE.plSlider, thin: sitrepStamp(), crewId: run.crewId }) });
  moatDiffOn = true;
  showMoatDiffLegend(run, stats);
}

/* Area-basis footprint score: Σ bandScore(rank) over the drawn cells — the
   valuation.js v0 accounting (demand uniform, competitors static), folded from
   ranks the moat already computed. An area quantity, never dollars. */
function moatAreaScore(cells) {
  let t = 0;
  for (const c of cells) if (c.rank != null) t += bandScore(c.rank);
  return t;
}

function moatPinControlsHtml() {
  if (!moatPin) return `<div class="legend-actions"><button id="moat-pin" class="btn btn-sm">Pin this run</button>
    <span class="hint">then change PL / year / crew and diff</span></div>`;
  return `<div class="legend-actions">
    <span class="hint">Pinned: <b>${esc(moatPin.label)}</b></span>
    <button id="moat-diff" class="btn btn-sm">Diff vs pin</button>
    <button id="moat-unpin" class="btn btn-sm">Unpin</button></div>`;
}
function wireMoatLegendActions() {
  const w = (id, fn) => { const b = document.getElementById(id); if (b) b.addEventListener('click', fn); };
  w('moat-pin', pinCurrentMoat); w('moat-diff', showMoatPinDiff);
  w('moat-unpin', unpinMoat); w('moat-live', () => { moatDiffOn = false; startMoat(); });
}

function showMoatLegend() {
  const run = MapView.getLastMoatRun();
  const score = run && run.cells ? moatAreaScore(run.cells) : null;
  $('legend').hidden = false;
  $('legend').innerHTML = `
    <div class="legend-title">Competitive reach · rank-band fade</div>
    <div class="legend-grad" style="background:linear-gradient(90deg,rgb(220,38,38),rgb(249,115,22),rgb(234,179,8),rgb(132,204,22),rgb(16,185,129))"></div>
    <div class="legend-grad-labels"><span>rank 40+</span><span>top-20 edge</span><span>top-10 ✓</span></div>
    <div class="hint" style="margin-top:5px">Color = <b>rank strength</b>, not price: full at top-10, marginal to top-20, fading to zero by rank 40. Hover any cell for exact rank &amp; cheapest competitor.</div>
    ${score != null ? `<div class="hint" style="margin-top:4px">Footprint score <b>${score.toFixed(1)}</b> · area-basis (Σ rank-strength over ${run.cells.length} cells) — not dollars.</div>` : ''}
    ${ctxStamp(...liveCtxParts(), '350 mi lattice · 0.4° cells', 'availability: global thinning', 'markers: neutral')}
    ${moatPinControlsHtml()}`;
  wireMoatLegendActions();
}

function showMoatDiffLegend(run, stats) {
  $('legend').hidden = false;
  $('legend').innerHTML = `
    <div class="legend-title">Moat diff · pinned vs current</div>
    <div class="legend-grad" style="background:linear-gradient(90deg,rgb(234,88,12),rgb(148,163,184),rgb(14,165,233))"></div>
    <div class="legend-grad-labels"><span>worse now</span><span>unchanged</span><span>better now</span></div>
    <div class="hint" style="margin-top:5px">Cell color = <b>rank change</b> vs the pin (blue/orange lane — deliberately not the moat palette). ${stats.shared} shared cells · ${stats.onlyPin + stats.onlyCur} outside the overlap.</div>
    <div class="hint" style="margin-top:3px">Pin: <b>${esc(moatPin.label)}</b><br>Now: <b>${esc(moatMetaLabel({ year: STATE.year, plKey: STATE.plKey, plSlider: STATE.plSlider, thin: sitrepStamp(), crewId: run.crewId }))}</b></div>
    <div class="legend-actions"><button id="moat-live" class="btn btn-sm">Back to live moat</button>
      <button id="moat-unpin" class="btn btn-sm">Unpin</button></div>`;
  wireMoatLegendActions();
}

function toggleDesert() {
  if (STATE.activeOverlay === 'desert') { clearActiveOverlay(); return; }
  noteZonesSwap('desert');
  if (STATE.activeOverlay) clearActiveOverlay();
  cancelPlannerJob();
  releasePlannerLayers();
  STATE.activeOverlay = 'desert';
  updateOverlayButtons();
  startDesert();
}
function startDesert() {
  if (effectiveKeepFraction(STATE.plKey) >= 1.0) {
    showToastLegend('Rate desert is most meaningful at PL3+ (or a heavier filter) when cheap crews are already deployed.');
  }
  showProgress('Computing rate desert…');
  MapView.showDesert(DATA.crews, STATE.plKey, {
    onProgress: (d, t) => setProgress(`Computing rate desert… ${t ? Math.round(d / t * 100) : 100}%`),
    onDone: () => { hideProgress(); showDesertLegend(); },
  });
}
function showDesertLegend() {
  $('legend').hidden = false;
  $('legend').innerHTML = `
    <div class="legend-title">Avg rate of cheapest ${DESERT_CONFIG.topN} available</div>
    <div class="legend-grad" style="background:linear-gradient(90deg,#14b8a6,#f59e0b,#ea580c)"></div>
    <div class="legend-grad-labels"><span>$${DESERT_CONFIG.lowRate} cheap field</span><span>$${DESERT_CONFIG.highRate}+ desert</span></div>
    <div class="hint" style="margin-top:5px">Color = <b>an amount</b> (the surviving market's price level), not a verdict — a "desert" is bad for buyers but an opening for premium entry. Hover for avg / low / high.</div>
    <div class="hint" style="margin-top:3px">Note: this view thins <b>point-locally</b> (cheapest AT each point taken) — a different availability lens than the moat/rankings, which thin globally.</div>
    <div class="legend-dots"><span>Crew dots</span>
      <div class="seg seg-sm" id="desert-dots" role="group" aria-label="Crew dot colours over the rate desert">
        <button class="seg-btn${desertDotsGray ? '' : ' active'}" data-dd="tier">Rate tier</button>
        <button class="seg-btn${desertDotsGray ? ' active' : ''}" data-dd="gray">Gray</button>
      </div></div>
    ${desertDotsGray
      ? '<div class="hint" style="margin-top:5px">Dots are gray: home bases only, no rate shown.</div>'
      : `<div class="legend-tierkey">${['green', 'yellow', 'orange', 'red'].map(t => `<span><span class="ldot ${t}"></span>${TIERS[t].range}</span>`).join('')}</div>
         <div class="hint" style="margin-top:4px">A dot is <b>one crew’s own rate</b>; the surface is the going rate around it once the cheapest crews are taken.</div>`}
    ${ctxStamp(...liveCtxParts(), 'CONUS · 1.0° cells × ' + DESERT_CONFIG.samplesPerCell + ' samples', 'availability: point-local thinning', desertDotsGray ? 'crew dots: gray' : 'crew dots: rate tier')}
    ${effectiveKeepFraction(STATE.plKey) >= 1.0 ? '<div class="hint" style="margin-top:5px">Raise PL to PL3+ (or push the filter heavier) to reveal structure.</div>' : ''}`;
  $('legend').querySelectorAll('#desert-dots .seg-btn').forEach(b => b.addEventListener('click', () => {
    desertDotsGray = b.dataset.dd === 'gray';
    lsSet(DESERT_DOTS_LS, desertDotsGray ? 'gray' : 'tier');
    syncMarkerNeutral();
    showDesertLegend();
  }));
}
function showToastLegend(msg) {
  $('legend').hidden = false;
  $('legend').innerHTML = `<div class="hint">${esc(msg)}</div>`;
}

/* ============================================================
   Company coverage overlay (multi-crew moat)
   An exclusive overlay (like moat/desert/zones) that maps the combined competitive
   footprint of one vendor company's crews. Selection is scoped to a single company;
   within it, crews are included by price tier (reusing tierForRank) and/or one-by-one.
   It does not require a selected crew. Compute lives in MapView.showCoverage; this
   block owns the panel UI, selection state, and debounced recompute.
   ============================================================ */
const COVERAGE_TIERS = ['green', 'yellow', 'orange', 'red'];

// Real vendor companies (excludes the hypothetical DDL), with crew counts, A→Z.
function companyList() {
  const m = new Map();
  for (const c of DATA.crews) { if (c.hypo) continue; m.set(c.company, (m.get(c.company) || 0) + 1); }
  return [...m.entries()].map(([name, count]) => ({ name, count }))
    .sort((a, b) => a.name.localeCompare(b.name));
}
// A company's crews, cheapest first (so the checklist reads green→red).
function companyCrews(company) {
  return DATA.crews.filter(c => c.company === company).sort((a, b) => a.rate - b.rate);
}

function toggleCoverage() {
  if (STATE.activeOverlay === 'coverage') { clearActiveOverlay(); return; }
  noteZonesSwap('coverage');
  if (STATE.activeOverlay) clearActiveOverlay();
  cancelPlannerJob();
  releasePlannerLayers();
  STATE.activeOverlay = 'coverage';
  updateOverlayButtons();
  renderCoveragePanel();
  refreshCoverageDots(); // apply "only analyzed" dot filter if it was left on
  // Restore the last analysis — same condition as startOrClearCoverage, so a hypo-only
  // analysis (no company picked, "Include hypothetical DDL" checked) comes back too.
  if (coverageCompanies().length || (coverageIncludeHypo && STATE.hypoCrew)) startCoverage({ fit: true });
}

function renderCoveragePanel() {
  const panel = $('coverage-panel');
  const companies = companyList();
  const A = coverageCompanyA, B = coverageCompanyB;
  const active = coverageCompanies();
  const duo = coverageIsDuo();
  const pool = coverageAllCompanyCrews();
  const tierCounts = { green: 0, yellow: 0, orange: 0, red: 0 };
  for (const c of pool) tierCounts[tierForRank(c.rate)]++;
  const selN = pool.filter(c => coverageSelectedIds.has(c.id)).length;
  const subtitle = active.length
    ? `${active.map(esc).join(' vs ')} · ${selN}/${pool.length} crews`
    : 'Pick a company to map its coverage';

  // <option>s for a slot, hiding the name already chosen in the OTHER slot so the
  // same company can't be picked twice.
  const optionsFor = (selected, exclude) => companies
    .filter(c => c.name !== exclude)
    .map(c => `<option value="${esc(c.name)}"${c.name === selected ? ' selected' : ''}>${esc(c.name)} (${c.count})</option>`)
    .join('');

  // One company's crew checklist, with a colored sub-header in two-company mode so
  // each list is attributable to its company / advantage color.
  const crewSection = (company, group) => {
    const swatch = group
      ? `<span class="cov-legend-swatch" style="background:${rgbCss(MOAT_CONFIG.duoColors[group])}"></span>`
      : '';
    const head = duo ? `<div class="cov-sub-head">${swatch}${esc(company)}</div>` : '';
    return `${head}<div class="cov-crewlist${duo ? ' cov-crewlist-duo' : ''}">
      ${companyCrews(company).map(coverageCrewRow).join('') || '<div class="hint">No crews for this company.</div>'}
    </div>`;
  };

  panel.innerHTML = `
    <div class="panel-head">
      <div>
        <div class="panel-title"><span class="accent">⧉</span> Company coverage</div>
        <div class="panel-sub">${subtitle}</div>
      </div>
      <div class="panel-head-btns">
        <button class="panel-min" data-min title="Minimize">–</button>
        <button class="panel-close" data-pc="coverage-panel" title="Close (Esc)">×</button>
      </div>
    </div>
    <div class="panel-body">
      <div class="section" style="border-top:none;padding-top:0">
        <div class="section-title"><span><span class="accent">▦</span> Companies</span></div>
        <select id="cov-company-a" class="input cov-select" aria-label="Company A">
          <option value="">— Company A —</option>
          ${optionsFor(A, B)}
        </select>
        <select id="cov-company-b" class="input cov-select" style="margin-top:6px" aria-label="Company B (optional)">
          <option value="">— Company B (optional) —</option>
          ${optionsFor(B, A)}
        </select>
        ${duo ? `<div class="cov-duo-key">
          <span><span class="cov-legend-swatch" style="background:${rgbCss(MOAT_CONFIG.duoColors.a)}"></span>${esc(A)} only</span>
          <span><span class="cov-legend-swatch" style="background:${rgbCss(MOAT_CONFIG.duoColors.b)}"></span>${esc(B)} only</span>
        </div>` : ''}
      </div>
      <div class="section">
        ${STATE.hypoCrew ? `
        <label class="cov-crew" style="cursor:pointer">
          <input type="checkbox" id="cov-hypo"${coverageIncludeHypo ? ' checked' : ''}>
          <span class="tdot" style="background:var(--violet)"></span>
          <span class="cov-crew-id" style="color:var(--violet)">Include hypothetical DDL</span>
          <span class="rate-badge ${STATE.hypoCrew.color}">${fmtRate(STATE.hypoCrew.rate)}</span>
        </label>
        ${duo && coverageIncludeHypo ? `
        <div class="cov-hypo-group">
          <span class="cov-mini-label">Counts as</span>
          <button class="btn btn-sm cov-hgrp${coverageHypoGroup === 'A' ? ' active' : ''}" data-hgrp="A">A · ${esc(A)}</button>
          <button class="btn btn-sm cov-hgrp${coverageHypoGroup === 'B' ? ' active' : ''}" data-hgrp="B">B · ${esc(B)}</button>
        </div>` : ''}
        <div class="btn-row" style="margin-top:6px">
          <button id="cov-hypo-edit" class="btn btn-sm" title="Open the Hypothetical DDL panel: change its rate, move or remove it">Edit hypothetical…</button>
          <button id="cov-hypo-planner" class="btn btn-sm" title="Open the Planner with the hypothetical as its subject">Price or place it in the Planner</button>
        </div>`
        : STATE.mode === 'hypo_placing' ? `
        <button id="cov-add-hypo" class="btn full active" data-toggle><span style="color:var(--violet)">⚲</span>&nbsp; Click the map to place it… (Esc cancels)</button>
        <div class="hint" style="margin-top:6px">It joins this coverage as soon as the pin lands. Default $${hypoDraftRate.toFixed(2)}/hr; change it afterwards with <b>Edit hypothetical…</b></div>`
        : `
        <button id="cov-add-hypo" class="btn full"><span style="color:var(--violet)">⚲</span>&nbsp; Add hypothetical crew</button>
        <div class="hint" style="margin-top:6px">Drops a what-if crew — your next map click places it, and you stay in this panel. Default $${hypoDraftRate.toFixed(2)}/hr.</div>`}
      </div>
      ${active.length ? `
      <div class="section">
        <div class="section-title"><span><span class="accent">$</span> Price tiers${duo ? ' · both companies' : ''}</span>
          <button id="cov-all" class="btn btn-sm">${pool.length && selN === pool.length ? 'Clear all' : 'Select all'}</button></div>
        <div class="cov-tiers">
          ${COVERAGE_TIERS.map(t => coverageTierChip(t, tierCounts[t], pool)).join('')}
        </div>
        ${duo ? '<div class="hint" style="margin-top:6px">Tiers select the matching price band from <b>both</b> companies.</div>' : ''}
      </div>
      <div class="section">
        <div class="section-title"><span>Crews</span><span class="filter-readout" id="cov-selected">${selN} selected</span></div>
        ${active.map((co, i) => crewSection(co, duo ? (i === 0 ? 'a' : 'b') : null)).join('')}
      </div>
      <div class="section">
        <div class="section-title"><span>Map dots</span></div>
        <div class="cov-vismode">
          <button class="btn btn-sm cov-vis${!coverageShowOnlyAnalyzed ? ' active' : ''}" data-vis="all">Show all crews</button>
          <button class="btn btn-sm cov-vis${coverageShowOnlyAnalyzed ? ' active' : ''}" data-vis="analyzed">Show only analyzed crews</button>
        </div>
      </div>
      <div class="section">
        <button id="cov-open-planner" class="btn full"${selN >= 2 ? '' : ' disabled'}><span class="accent"><svg class="i i-sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="6" cy="19" r="3"/><path d="M9 19h8.5a3.5 3.5 0 0 0 0-7h-11a3.5 3.5 0 0 1 0-7H15"/><circle cx="18" cy="5" r="3"/></svg></span>&nbsp; Company overlap audit in Planner</button>
        <div class="hint" style="margin-top:5px">${selN >= 2 ? 'Uses this selection as the company scope.' : 'Select at least 2 crews to run an overlap audit.'}</div>
      </div>` : '<div class="hint" style="margin-top:4px">Then include crews by price tier or individually. Add a Company B to color where only one company is competitive.</div>'}
    </div>`;
  panel.hidden = false; dockNote(panel.id);
  wireMinimize(panel);

  el('[data-pc]', panel).addEventListener('click', () => clearActiveOverlay());
  $('cov-company-a').addEventListener('change', e => onCoverageCompany('A', e.target.value));
  $('cov-company-b').addEventListener('change', e => onCoverageCompany('B', e.target.value));
  if ($('cov-open-planner')) $('cov-open-planner').addEventListener('click', () => { plannerTool = 'redund'; redundMode = 'audit'; openPlanner(); });
  if ($('cov-hypo')) $('cov-hypo').addEventListener('change', e => {
    coverageIncludeHypo = e.target.checked;
    renderCoveragePanel(); // show/hide the A/B group toggle
    refreshCoverageDots();
    scheduleCoverage();
  });
  // Pick which company the hypo counts for in two-company mode.
  panel.querySelectorAll('.cov-hgrp').forEach(b => b.addEventListener('click', () => {
    coverageHypoGroup = b.dataset.hgrp;
    renderCoveragePanel();
    scheduleCoverage();
  }));
  // Start a hypo crew without leaving coverage: arm map placement immediately and
  // pre-include it so it lands inside the analysis the moment the pin drops.
  if ($('cov-add-hypo')) $('cov-add-hypo').addEventListener('click', () => {
    if (STATE.mode === 'hypo_placing') return cancelHypoPlacement();   // pressed again: cancel
    coverageIncludeHypo = true;
    enterHypoPlacement({ show: false, origin: 'coverage' });   // stay in Coverage
  });
  if ($('cov-hypo-planner')) $('cov-hypo-planner').addEventListener('click', () => openPlanner('hypo'));
  // Open the hypo panel to edit rate / re-place — those controls live only there.
  if ($('cov-hypo-edit')) $('cov-hypo-edit').addEventListener('click', () => {
    $('btn-hypo').classList.add('active');
    renderHypotheticalDDLTool();
  });
  if (active.length) {
    $('cov-all').addEventListener('click', toggleCoverageAll);
    panel.querySelectorAll('.cov-vis').forEach(b =>
      b.addEventListener('click', () => setCoverageVisMode(b.dataset.vis === 'analyzed')));
    panel.querySelectorAll('.cov-tier').forEach(ch =>
      ch.addEventListener('click', () => toggleCoverageTier(ch.dataset.tier)));
    // Crew rows only — the hypo label also carries .cov-crew but has no data-id.
    panel.querySelectorAll('.cov-crew[data-id]').forEach(row => {
      const id = row.dataset.id;
      row.querySelector('input').addEventListener('change', (e) => {
        if (e.target.checked) coverageSelectedIds.add(id); else coverageSelectedIds.delete(id);
        refreshCoverageHeader();
        refreshCoverageDots();
        scheduleCoverage();
      });
      // Hover a row to light up just that crew's footprint (only if it's drawn).
      row.addEventListener('mouseenter', () => {
        if (STATE.activeOverlay === 'coverage' && coverageSelectedIds.has(id)) MapView.highlightCoverageCrew(id, STATE.plKey);
      });
      row.addEventListener('mouseleave', () => MapView.clearCoverageHighlight());
    });
  }
}

function coverageTierChip(tier, count, crews) {
  const inTier = crews.filter(c => tierForRank(c.rate) === tier);
  const allOn = inTier.length > 0 && inTier.every(c => coverageSelectedIds.has(c.id));
  const someOn = inTier.some(c => coverageSelectedIds.has(c.id));
  const state = allOn ? 'on' : someOn ? 'some' : 'off';
  return `<button class="cov-tier chip chip-${tier}" data-tier="${tier}" data-state="${state}"${count === 0 ? ' disabled' : ''}>
    <span class="chip-dot"></span>
    <span class="chip-body"><span class="chip-n">${count}</span><span class="chip-range">${TIERS[tier].range}</span></span>
  </button>`;
}

function coverageCrewRow(c) {
  return `<label class="cov-crew" data-id="${esc(c.id)}">
    <input type="checkbox"${coverageSelectedIds.has(c.id) ? ' checked' : ''}>
    <span class="tdot" style="background:var(--${c.color})"></span>
    <span class="cov-crew-id">${esc(c.id)}</span>
    <span class="rate-badge ${c.color}">${fmtRate(c.rate)}</span>
  </label>`;
}

/* Pick a company into slot 'A' or 'B'. Picking the name already in the other slot is
   ignored (deduped by the dropdowns). Newly added companies default to ALL crews
   selected; selections for a company that's still active are preserved. */
function onCoverageCompany(slot, name) {
  name = name || null;
  if (slot === 'A') {
    coverageCompanyA = name;
    if (coverageCompanyB === name) coverageCompanyB = null; // no self-vs-self
  } else {
    coverageCompanyB = name;
    if (coverageCompanyA === name) coverageCompanyA = null;
  }
  syncCoverageSelectionDefault();
  renderCoveragePanel();
  refreshCoverageDots();
  startOrClearCoverage();
}

/* Reconcile the selection set after the company slots change: drop crews whose
   company is no longer selected, and auto-select ALL crews of any newly added
   company (one with no current selection) so adding a company behaves like before. */
function syncCoverageSelectionDefault() {
  const active = new Set(coverageCompanies());
  coverageSelectedIds = new Set([...coverageSelectedIds].filter(id => {
    const c = DATA.byId[id];
    return c && active.has(c.company);
  }));
  for (const co of coverageCompanies()) {
    const crews = companyCrews(co);
    if (crews.length && !crews.some(c => coverageSelectedIds.has(c.id)))
      for (const c of crews) coverageSelectedIds.add(c.id);
  }
}

/* Recompute if anything is selected, otherwise tear the overlay down. */
function startOrClearCoverage() {
  if (coverageCompanies().length || (coverageIncludeHypo && STATE.hypoCrew)) startCoverage({ fit: true });
  // A cancelled job's onDone never fires, so hide the progress chip here too —
  // otherwise clearing the company mid-compute leaves "Computing coverage…" stuck.
  else { MapView.clearOverlayCells(); MapView.cancelOverlayJob(); hideProgress(); $('legend').hidden = true; }
}

/* Select-all / clear-all across BOTH selected companies. */
function toggleCoverageAll() {
  const crews = coverageAllCompanyCrews();
  const allOn = crews.length && crews.every(c => coverageSelectedIds.has(c.id));
  coverageSelectedIds = new Set(allOn ? [] : crews.map(c => c.id));
  renderCoveragePanel();
  refreshCoverageDots();
  scheduleCoverage();
}

/* "Select by price range" — a shared multi-tier toggle: clicking a tier toggles that
   price band's membership across BOTH selected companies at once (add the band's
   crews if any are missing, remove them if the whole band is already in). This is
   what aligns the selection across vendors — "compare the same pricing band across
   both." Built on the shared selectCoverageCrews() primitive (the tier→crews mapping
   we unit-test), applied per active company and unioned. */
function toggleCoverageTier(tier) {
  const tierIds = coverageCompanies()
    .flatMap(co => selectCoverageCrews(DATA.crews, { company: co, tiers: [tier] }))
    .map(c => c.id);
  if (!tierIds.length) return;
  const allOn = tierIds.every(id => coverageSelectedIds.has(id));
  if (allOn) tierIds.forEach(id => coverageSelectedIds.delete(id));
  else tierIds.forEach(id => coverageSelectedIds.add(id));
  renderCoveragePanel();
  refreshCoverageDots();
  scheduleCoverage();
}

/* Toggle which crew dots are visible on the map while coverage is active:
   all crews, or only the crews in the current company analysis. */
function setCoverageVisMode(onlyAnalyzed) {
  if (coverageShowOnlyAnalyzed === onlyAnalyzed) return;
  coverageShowOnlyAnalyzed = onlyAnalyzed;
  renderCoveragePanel();
  applyFiltersAndRender();
}

/* Light header update on per-crew toggles (avoids rebuilding the scrolled list).
   Counts span both selected companies (the shared crew pool). */
function refreshCoverageHeader() {
  const panel = $('coverage-panel');
  const active = coverageCompanies();
  if (!active.length) return;
  const pool = coverageAllCompanyCrews();
  const selN = pool.filter(c => coverageSelectedIds.has(c.id)).length;
  const sub = el('.panel-sub', panel);
  if (sub) sub.textContent = `${active.join(' vs ')} · ${selN}/${pool.length} crews`;
  if ($('cov-selected')) $('cov-selected').textContent = `${selN} selected`;
  if ($('cov-all')) $('cov-all').textContent = pool.length && selN === pool.length ? 'Clear all' : 'Select all';
  if ($('cov-open-planner')) $('cov-open-planner').disabled = selN < 2;
  panel.querySelectorAll('.cov-tier').forEach(ch => {
    const inTier = pool.filter(c => tierForRank(c.rate) === ch.dataset.tier);
    const allOn = inTier.length > 0 && inTier.every(c => coverageSelectedIds.has(c.id));
    const someOn = inTier.some(c => coverageSelectedIds.has(c.id));
    ch.dataset.state = allOn ? 'on' : someOn ? 'some' : 'off';
  });
}

function scheduleCoverage() {
  clearTimeout(coverageTimer);
  coverageTimer = setTimeout(startCoverage, 250);
}

function startCoverage({ fit = false } = {}) {
  refreshPlannerIfOpen();   // the planner's company scope is this selection — keep its count and notes in step
  const companies = coverageCompanies();
  const hypo = (coverageIncludeHypo && STATE.hypoCrew) ? STATE.hypoCrew : null;
  if (STATE.activeOverlay !== 'coverage') return;
  // Nothing left to analyze (e.g. the hypo — the only analyzed crew — was just
  // removed): clear any previously drawn footprint + legend instead of returning
  // over them, mirroring the empty-selection branch below.
  if (!companies.length && !hypo) { MapView.clearOverlayCells(); MapView.cancelOverlayJob(); hideProgress(); $('legend').hidden = true; return; }
  const crews = coverageAllCompanyCrews().filter(c => coverageSelectedIds.has(c.id));
  if (hypo) crews.push(hypo); // one more analyzed crew in the moat union
  if (!crews.length) { MapView.clearOverlayCells(); MapView.cancelOverlayJob(); hideProgress(); $('legend').hidden = true; return; }
  const duo = coverageIsDuo();
  showProgress('Computing coverage…');
  MapView.showCoverage(crews, DATA.crews, STATE.plKey, {
    onProgress: (d, t) => setProgress(`Computing coverage… ${t ? Math.round(d / t * 100) : 100}%`),
    onDone: () => { hideProgress(); showCoverageLegend(crews, duo); },
    fit,
    // Two-company coloring context — ignored by map.js when duo is false.
    groupOf: coverageGroupOf,
    duo,
    labels: { A: coverageCompanyA, B: coverageCompanyB },
  });
}

function showCoverageLegend(crewsOrCount, duo) {
  const crews = Array.isArray(crewsOrCount) ? crewsOrCount : null;
  const crewCount = crews ? crews.length : crewsOrCount;
  // Area-basis footprint score: Σ best rank-strength over the drawn union cells —
  // valuation.js's companyScore accounting folded from the coverage cache (no
  // recomputation). An area quantity, never dollars.
  const area = crews ? MapView.coverageAreaScore(crews, STATE.plKey) : null;
  const areaLine = area && area.cells
    ? `<div class="hint" style="margin-top:4px">Footprint score <b>${area.total.toFixed(1)}</b> · area-basis (Σ best rank-strength over ${area.cells.toLocaleString()} cells) — not dollars · demand: uniform · competitors: static.</div>`
    : '';
  const stamp = ctxStamp(...liveCtxParts(), '700 mi reach · 0.4° cells', 'availability: global thinning', 'markers: neutral');
  $('legend').hidden = false;
  // Two-company: the same red→emerald rank-band moat, with one-sided cells tinted
  // toward a company hue (strength-blended via the SAME top-20 → top-10 qualifier).
  if (duo) {
    const dc = MOAT_CONFIG.duoColors;
    // A soft→strong tint ramp for each company hue, mirroring the duoTint levels:
    // a faded (mostly-gradient) end → the full company hue.
    const ramp = (hue) => `linear-gradient(90deg,rgb(234,179,8),${rgbCss(hue)})`;
    $('legend').innerHTML = `
      <div class="legend-title">Two-company moat · ${crewCount} crew${crewCount === 1 ? '' : 's'}</div>
      <div class="legend-grad" style="background:linear-gradient(90deg,rgb(220,38,38),rgb(249,115,22),rgb(234,179,8),rgb(132,204,22),rgb(16,185,129))"></div>
      <div class="legend-grad-labels"><span>no advantage</span><span>top-20</span><span>top-10 ✓</span></div>
      <div class="hint" style="margin-top:5px">Both / neither competitive use the moat gradient above. One-sided cells tint it toward a company:</div>
      <div class="legend-row" style="margin-top:4px"><span class="cov-legend-swatch" style="background:${ramp(dc.a)}"></span>${esc(coverageCompanyA)} only · soft → strong</div>
      <div class="legend-row"><span class="cov-legend-swatch" style="background:${ramp(dc.b)}"></span>${esc(coverageCompanyB)} only · soft → strong</div>
      <div class="hint" style="margin-top:5px">Full hue only where one company is top-10 and the other has no top-20 presence; weaker edges soften toward the gradient. Hover a crew row to light up its own moat.</div>
      ${areaLine}${stamp}`;
    return;
  }
  // Single company: the same red→emerald gradient as the single-crew moat.
  $('legend').innerHTML = `
    <div class="legend-title">Company moat · best of ${crewCount} crew${crewCount === 1 ? '' : 's'}</div>
    <div class="legend-grad" style="background:linear-gradient(90deg,rgb(220,38,38),rgb(249,115,22),rgb(234,179,8),rgb(132,204,22),rgb(16,185,129))"></div>
    <div class="legend-grad-labels"><span>no advantage</span><span>top-20</span><span>top-10 ✓</span></div>
    <div class="hint" style="margin-top:5px">Each cell = the best-ranked selected crew there (the single-crew moat, unioned). Green corridors = at least one crew is competitive; red/empty = a gap. Color = <b>rank strength</b>, not price.</div>
    <div class="hint" style="margin-top:3px">Hover a crew row to light up its own moat.</div>
    ${areaLine}${stamp}`;
}

/* Merged wildfire layer — a standalone informational toggle showing both the
   USA_Wildfires current-incidents feed and the WFIGS last-24h feed together
   (one filter, one icon style). Deliberately NOT part of the exclusive
   moat/desert/zones set (no clearActiveOverlay), so it can sit alongside any. */
function toggleWildfire() {
  const want = !STATE.wildfireOn;
  if (MapView.toggleWildfire(want) === false) {   // plugin missing: never show "on" over nothing
    toast('The wildfire layer is unavailable — its map plugin (esri-leaflet) did not load. Check your connection and reload.', { kind: 'error', key: 'wf-plugin' });
    return;
  }
  STATE.wildfireOn = want;
  $('btn-wildfire').classList.toggle('active', want);
  $('fire-sub').hidden = !want;                 // the filters belong to the layer: shown with it
  if (!want) {
    $('btn-wildfire').classList.remove('is-loading', 'has-error');
    if (!$('fire-filters').hidden) setFireFiltersOpen(false);
    // An incident started by clicking a fire belongs to this layer. With the fires gone it
    // has no marker left on the map at all, only "30 crews somewhere" — so it goes too.
    if (STATE.incidentPin && STATE.incidentSource === 'fire') {
      const name = incidentFireMeta && incidentFireMeta.name ? ` (${incidentFireMeta.name})` : '';
      clearIncident();
      toast(`Wildfires off — the incident for the fire you clicked${name} was cleared with them, so every crew is on the map again.`, { kind: 'ok', ms: 7000 });
    }
  }
}

/* NWS watches & warnings — another standalone informational toggle (loaded on
   demand). Like the wildfire layer it sits outside the exclusive moat/desert/
   zones set, so it can overlay any of them and never touches crew analysis. */
function toggleWatches() {
  const want = !STATE.watchesOn;
  if (MapView.toggleWatches(want) === false) {
    toast('The weather-alert layer is unavailable — its map plugin (esri-leaflet) did not load. Check your connection and reload.', { kind: 'error', key: 'wa-plugin' });
    return;
  }
  STATE.watchesOn = want;
  $('btn-watches').classList.toggle('active', STATE.watchesOn);
  if (!want) $('btn-watches').classList.remove('is-loading', 'has-error');
  // Reveal the alert-type filter while alerts are on; the selected category is
  // kept in STATE.watchesCategory, so toggling off and back on preserves it.
  $('watch-filter').hidden = !STATE.watchesOn;
}

/* ---- Weather-alert type filter (Red Flag / Wind / …) ----
   A category maps to a server-side WHERE on the CAP `Event` field, pushed to the
   watches layer via MapView.setWatchesWhere(). Categories come from
   WATCHES_CONFIG.categories so new groups need no code here. */

// Build a WHERE that case-insensitively matches the category's event substrings.
function buildWatchWhere(catKey) {
  const cat = WATCHES_CONFIG.categories.find((c) => c.key === catKey);
  if (!cat || !cat.match || !cat.match.length) return '1=1';
  const q = (s) => s.replace(/'/g, "''");
  return '(' + cat.match.map((m) => `UPPER(Event) LIKE UPPER('%${q(m)}%')`).join(' OR ') + ')';
}

// Push the active category to the layer and reflect it on the segmented control.
function applyWatchFilter() {
  MapView.setWatchesWhere(buildWatchWhere(STATE.watchesCategory));
  document.querySelectorAll('#wa-cats .seg-btn').forEach((b) =>
    b.classList.toggle('active', b.dataset.cat === STATE.watchesCategory));
}

function wireWatchFilter() {
  const seg = $('wa-cats');
  seg.innerHTML = WATCHES_CONFIG.categories.map((c) =>
    `<button class="seg-btn${c.key === STATE.watchesCategory ? ' active' : ''}" data-cat="${esc(c.key)}">${esc(c.label)}</button>`).join('');
  seg.querySelectorAll('.seg-btn').forEach((b) =>
    b.addEventListener('click', () => { STATE.watchesCategory = b.dataset.cat; applyWatchFilter(); }));
  applyWatchFilter(); // seed the layer's WHERE before its first show
}

/* ============================================================
   Wildfire filter drawer
   Server-side ArcGIS filtering for the live wildfire layer. Every control writes
   to `fireFilters`, rebuilds a WHERE clause, and pushes it to the layer via
   MapView.setWildfireWhere() (esri-leaflet re-fetches only matching features).
   Independent of the wildfire on/off toggle: the WHERE is stored and applied
   whenever the layer is (re)built, and the "showing X of Y" readout queries the
   service directly so it works even while the layer is hidden.
   ============================================================ */
const FIRE_TYPES  = ['WF', 'RX', 'CX'];
const FIRE_CAUSES = ['Human', 'Lightning', 'Undetermined'];
// What each checkbox means in the feeds' FireCause field. Lightning-caused fires are
// published as "Natural" (the old filter asked for 'Lightning', which no fire carries, so
// "Lightning only" showed nothing and unticking Human hid every lightning fire too). A fire
// with no cause recorded yet is undetermined, and stays visible with that box ticked.
const FIRE_CAUSE_VALUES = { Human: ['Human'], Lightning: ['Natural', 'Lightning'], Undetermined: ['Undetermined', 'Unknown'] };
const FF_NONE = '(none selected)';   // State / GACC list with every box unticked → match nothing
const fireFilterDefaults = () => ({
  nameSearch:  '',
  minAcres:    20,
  types:       { WF: true, RX: false, CX: true },
  causes:      { Human: true, Lightning: true, Undetermined: true },
  containment: 'all',   // 'all' | 'active' | 'contained'
  newOnly:     true,
  states:      [],      // empty = all (no condition)
  gaccs:       [],      // empty = all (no condition)
});
let fireFilters    = fireFilterDefaults();
let fireTotalCount = null;             // total incidents (where=1=1), fetched once
let ffNameTimer    = null;             // debounce handle for the name search
let ffCountSeq     = 0;                // guards against out-of-order count responses

// SQL single-quote escaping for string literals (e.g. "O'Brien Fire").
const ffQuote = (v) => `'${String(v).replace(/'/g, "''")}'`;

// The two data sources differ only in a couple of fields, so the same filter
// state emits two WHERE dialects:
//   primary (USA_Wildfires): acreage = DailyAcres, has FireDiscoveryAge
//   last24  (WFIGS):         acreage = IncidentSize, no FireDiscoveryAge — the
//                            whole feed is <24h, so "new fires only" adds nothing.
function buildFireWhere(f, opts = {}) {
  const acresField = opts.acresField || 'DailyAcres';
  const hasAge = opts.hasAge !== false; // default true (primary source)
  const c = [];
  // 1. Acreage floor — keep NULL-acreage incidents visible.
  if (f.minAcres > 0) c.push(`(${acresField} >= ${f.minAcres} OR ${acresField} IS NULL)`);
  // 2. Incident type — omit when all on; none on → show nothing.
  const types = FIRE_TYPES.filter((t) => f.types[t]);
  if (types.length === 0) return '1=0';
  if (types.length < FIRE_TYPES.length) c.push(`IncidentTypeCategory IN (${types.map(ffQuote).join(', ')})`);
  // 3. New fires only (no-op on the last-24h source, which is entirely new).
  if (f.newOnly && hasAge) c.push('FireDiscoveryAge = 0');
  // 4. Containment status. "Active" keeps NULL-containment incidents visible
  //    (same principle as the acreage floor above): brand-new fires usually have
  //    no containment value yet, and they are exactly the active ones.
  if (f.containment === 'active')    c.push('(PercentContained < 100 OR PercentContained IS NULL)');
  if (f.containment === 'contained') c.push('PercentContained = 100');
  // 5/6. State / GACC multiselects.
  if (f.states.length) c.push(`POOState IN (${f.states.map(ffQuote).join(', ')})`);
  if (f.gaccs.length)  c.push(`GACC IN (${f.gaccs.map(ffQuote).join(', ')})`);
  // 7. Fire cause — omit when all on; none on → show nothing.
  const causes = FIRE_CAUSES.filter((x) => f.causes[x]);
  if (causes.length === 0) return '1=0';
  if (causes.length < FIRE_CAUSES.length) {
    const inList = `FireCause IN (${causes.flatMap((x) => FIRE_CAUSE_VALUES[x]).map(ffQuote).join(', ')})`;
    c.push(f.causes.Undetermined ? `(${inList} OR FireCause IS NULL)` : inList);
  }
  // 8. Name search (case-insensitive contains).
  if (f.nameSearch.trim()) c.push(`UPPER(IncidentName) LIKE UPPER('%${f.nameSearch.trim().replace(/'/g, "''")}%')`);
  return c.length ? c.join(' AND ') : '1=1';
}

// Count of filters differing from the default — drives the launcher badge.
function ffActiveCount(f) {
  const d = fireFilterDefaults();
  let n = 0;
  if (f.nameSearch.trim()) n++;
  if (f.minAcres !== d.minAcres) n++;
  if (FIRE_TYPES.some((t) => f.types[t] !== d.types[t])) n++;
  if (!FIRE_CAUSES.every((x) => f.causes[x])) n++;
  if (f.containment !== 'all') n++;
  if (f.newOnly !== d.newOnly) n++;
  if (f.states.length) n++;
  if (f.gaccs.length) n++;
  return n;
}

// Push the current filter state to both sources + refresh badge and count.
function applyFireFilters() {
  const wherePrimary = buildFireWhere(fireFilters, { acresField: 'DailyAcres', hasAge: true });
  const whereLast24  = buildFireWhere(fireFilters, { acresField: 'IncidentSize', hasAge: false });
  MapView.setWildfireWhere(wherePrimary, whereLast24);
  window.__fireWhere = wherePrimary;   // test hook (tests/ui-flows): the filter actually sent to the feed

  const n = ffActiveCount(fireFilters);
  const badge = $('ff-badge');
  badge.textContent = n;
  badge.hidden = n === 0;
  $('btn-fire-filters').classList.toggle('active', n > 0);
  $('ff-reset').hidden = n === 0;

  // Count queries are async and can resolve out of order under rapid changes;
  // tag each with a sequence number and ignore all but the most recent. The
  // readout shows the DEDUPED union across both feeds (matches what's on the
  // map after cross-source dedup), not the raw sum.
  const seq = ++ffCountSeq;
  $('ff-count').textContent = 'Counting…';
  Promise.all([
    MapView.queryWildfireIds(wherePrimary, 'primary'),
    MapView.queryWildfireIds(whereLast24, 'last24'),
  ]).then(([a, b]) => {
    if (seq !== ffCountSeq) return; // superseded by a newer filter change
    if (a == null && b == null) { $('ff-count').textContent = 'Count unavailable'; return; }
    const count = dedupedCount(a, b);
    $('ff-count').innerHTML = fireTotalCount == null
      ? `Showing <b>${count.toLocaleString()}</b> incidents`
      : `Showing <b>${count.toLocaleString()}</b> of ${fireTotalCount.toLocaleString()} incidents`;
  });
}

// Size of the union of two queryWildfireIds() results: distinct IrwinIDs plus
// any id-less features from each feed (those can't be deduped, so they count).
function dedupedCount(...results) {
  const set = new Set();
  let loose = 0;
  for (const r of results) {
    if (!r) continue;
    r.ids.forEach((id) => set.add(id));
    loose += r.loose;
  }
  return set.size + loose;
}

// Slider position (0–100) → acreage on a log scale (1 … 100,000), snapped to a
// readable 1/2/5 × 10ⁿ value. 0 means "show all".
function ffSliderToAcres(pos) {
  if (pos <= 0) return 0;
  const raw  = Math.pow(10, (pos / 100) * Math.log10(100000));
  const mag  = Math.pow(10, Math.floor(Math.log10(raw)));
  const norm = raw / mag;
  const snap = norm < 1.5 ? 1 : norm < 3.5 ? 2 : norm < 7.5 ? 5 : 10;
  return Math.round(snap * mag);
}
function ffUpdateAcresReadout() {
  const slider = $('ff-acres');
  if (!slider) return;
  const pos = parseInt(slider.value, 10);
  slider.style.setProperty('--fill', pos + '%');
  $('ff-acres-readout').textContent = pos <= 0 ? 'show all' : `≥ ${ffSliderToAcres(pos).toLocaleString()} acres`;
}

// Geographic Area Coordination Center codes → readable names (the layer only
// stores the short code in the GACC field).
const GACC_NAMES = {
  AICC: 'Alaska', EACC: 'Eastern', GBCC: 'Great Basin', NRCC: 'Northern Rockies',
  NWCC: 'Northwest', ONCC: 'N. California', OSCC: 'S. California',
  RMCC: 'Rocky Mountain', SACC: 'Southern', SWCC: 'Southwest',
};
// POOState is stored as "US-CA"; show the bare abbreviation but keep the full
// value for the WHERE clause (so POOState IN ('US-CA', …) matches).
const ffStateLabel = (v) => String(v).replace(/^US-/, '');
const ffGaccLabel  = (v) => (GACC_NAMES[v] ? `${GACC_NAMES[v]} (${v})` : v);

// Union distinct string values from both sources, deduped + sorted.
const ffMergeDistinct = (a, b) => [...new Set([...(a || []), ...(b || [])])].sort();

// Fetch distinct states/GACCs + total counts once (across BOTH sources), then
// build the two checklists so the one filter covers everything on the map.
async function populateFireFacets() {
  const [idP, idL, stP, stL, gaP, gaL] = await Promise.all([
    MapView.queryWildfireIds('1=1', 'primary'),
    MapView.queryWildfireIds('1=1', 'last24'),
    MapView.queryWildfireDistinct('POOState', 'primary'),
    MapView.queryWildfireDistinct('POOState', 'last24'),
    MapView.queryWildfireDistinct('GACC', 'primary'),
    MapView.queryWildfireDistinct('GACC', 'last24'),
  ]);
  // Deduped grand total (the "of Y" denominator) — union across both feeds.
  fireTotalCount = (idP || idL) ? dedupedCount(idP, idL) : null;
  renderFacetList('ff-states', ffMergeDistinct(stP, stL), 'state', ffStateLabel);
  renderFacetList('ff-gaccs', ffMergeDistinct(gaP, gaL), 'gacc', ffGaccLabel);
  applyFireFilters(); // seed the count readout now that the total is known
}

function renderFacetList(containerId, values, kind, labelFn) {
  const box = $(containerId);
  if (!values.length) { box.innerHTML = '<span class="ff-loading">none available</span>'; return; }
  box.innerHTML = values.map((v) =>
    `<label class="ff-check"><input type="checkbox" value="${esc(v)}" checked><span>${esc(labelFn ? labelFn(v) : v)}</span></label>`).join('');
  box.querySelectorAll('input').forEach((inp) => inp.addEventListener('change', () => onFacetChange(containerId, kind)));
}

function onFacetChange(containerId, kind) {
  const inputs  = [...$(containerId).querySelectorAll('input')];
  const checked = inputs.filter((i) => i.checked).map((i) => i.value);
  const key     = kind === 'state' ? 'states' : 'gaccs';
  // All checked → no condition ([]). Otherwise the checked subset drives an IN(...).
  // NONE checked must show nothing (like types / causes) — an empty list used to read as
  // "no condition" and brought every fire back with the label "all".
  fireFilters[key] = checked.length === inputs.length ? [] : checked.length ? checked : [FF_NONE];
  $(kind === 'state' ? 'ff-states-count' : 'ff-gaccs-count').textContent =
    checked.length === inputs.length ? 'all' : checked.length ? `${checked.length} selected` : 'none';
  applyFireFilters();
}

function setFireFiltersOpen(open) {
  $('fire-filters').hidden = !open;
  $('app').classList.toggle('filters-open', open);
}
/* F / the Filters button. Opening the filters turns the wildfire layer on first: editing
   filters for a layer that is not on the map showed nothing happening. */
function toggleFireFilters() {
  const open = $('fire-filters').hidden;
  if (open && !STATE.wildfireOn) { toggleWildfire(); if (!STATE.wildfireOn) return; }
  setFireFiltersOpen(open);
}

function resetFireFilters() {
  fireFilters = fireFilterDefaults();
  // name
  $('ff-name').value = ''; $('ff-name-clear').hidden = true;
  // new fires toggle
  $('ff-new').checked = fireFilters.newOnly;
  // acres slider — invert ffSliderToAcres: pos = 100 * log10(acres) / log10(100000)
  const acresPos = fireFilters.minAcres > 0
    ? Math.round(100 * Math.log10(fireFilters.minAcres) / Math.log10(100000)) : 0;
  $('ff-acres').value = acresPos; ffUpdateAcresReadout();
  // type + cause checkboxes — sync to defaults
  document.querySelectorAll('.ff-type').forEach((cb) => { cb.checked = !!fireFilters.types[cb.dataset.type]; });
  document.querySelectorAll('.ff-cause').forEach((cb) => { cb.checked = !!fireFilters.causes[cb.dataset.cause]; });
  // containment segmented
  document.querySelectorAll('#ff-containment .seg-btn').forEach((b) => b.classList.toggle('active', b.dataset.cont === 'all'));
  // facet checklists
  ['ff-states', 'ff-gaccs'].forEach((id) => $(id).querySelectorAll('input').forEach((i) => { i.checked = true; }));
  $('ff-states-count').textContent = 'all';
  $('ff-gaccs-count').textContent  = 'all';
  applyFireFilters();
}

function wireFireFilters() {
  $('btn-fire-filters').addEventListener('click', toggleFireFilters);
  $('ff-close').addEventListener('click', () => setFireFiltersOpen(false));
  $('ff-reset').addEventListener('click', resetFireFilters);

  // 1. Name search — debounced ~300ms so a request doesn't fire per keystroke.
  const name = $('ff-name');
  name.addEventListener('input', () => {
    $('ff-name-clear').hidden = !name.value;
    clearTimeout(ffNameTimer);
    ffNameTimer = setTimeout(() => { fireFilters.nameSearch = name.value; applyFireFilters(); }, 300);
  });
  $('ff-name-clear').addEventListener('click', () => {
    name.value = ''; $('ff-name-clear').hidden = true;
    clearTimeout(ffNameTimer);
    fireFilters.nameSearch = ''; applyFireFilters();
  });

  // 2/3. Incident type + fire cause checkboxes.
  document.querySelectorAll('.ff-type').forEach((cb) =>
    cb.addEventListener('change', () => { fireFilters.types[cb.dataset.type] = cb.checked; applyFireFilters(); }));
  document.querySelectorAll('.ff-cause').forEach((cb) =>
    cb.addEventListener('change', () => { fireFilters.causes[cb.dataset.cause] = cb.checked; applyFireFilters(); }));

  // 4. Containment segmented control.
  document.querySelectorAll('#ff-containment .seg-btn').forEach((b) =>
    b.addEventListener('click', () => {
      document.querySelectorAll('#ff-containment .seg-btn').forEach((x) => x.classList.remove('active'));
      b.classList.add('active');
      fireFilters.containment = b.dataset.cont;
      applyFireFilters();
    }));

  // 5. New fires toggle.
  $('ff-new').addEventListener('change', () => { fireFilters.newOnly = $('ff-new').checked; applyFireFilters(); });

  // 6. Acreage slider — live readout on drag (cheap), commit the query on release.
  const acres = $('ff-acres');
  acres.addEventListener('input', () => {
    ffUpdateAcresReadout();
    fireFilters.minAcres = ffSliderToAcres(parseInt(acres.value, 10));
  });
  acres.addEventListener('change', applyFireFilters);

  // Seed the layer's WHERE with the drawer's DEFAULT filters right away (a pure store —
  // no network). It used to be set only after the six facet queries came back, so pressing
  // W quickly (or a slow/hung ArcGIS facet call) showed EVERY incident while the drawer
  // claimed "≥ 20 acres · new fires only · no prescribed burns".
  MapView.setWildfireWhere(
    buildFireWhere(fireFilters, { acresField: 'DailyAcres', hasAge: true }),
    buildFireWhere(fireFilters, { acresField: 'IncidentSize', hasAge: false }));
}

function refreshDetailButtons() {
  if (STATE.selectedCrew && !$('detail-panel').hidden) {
    const b = $('detail-moat');
    if (b) {
      const on = STATE.activeOverlay === 'moat';
      b.classList.toggle('active', on);
      b.textContent = on ? 'Hide moat map' : 'Show competitive moat (350mi)';
    }
  }
}

/* progress chip */
function showProgress(label) { $('op-label').textContent = label; $('overlay-progress').hidden = false; }
function setProgress(label) { $('op-label').textContent = label; $('overlay-progress').hidden = false; }
function hideProgress() { $('overlay-progress').hidden = true; }

/* ============================================================
   Zone overlay
   ============================================================ */
async function toggleZones() {
  if (zonesGeojsonFailed) return;   // checked FIRST: a dead Zones key must not tear down the active overlay
  if (STATE.activeOverlay === 'zones') { clearActiveOverlay(); updateImsrPlLegend(); return; }  // IMSR-LIVE
  noteZonesSwap('zones');
  if (STATE.activeOverlay) clearActiveOverlay();
  cancelPlannerJob();
  releasePlannerLayers();
  if (!DATA.zones || !DATA.gaccZones) {
    showProgress('Loading dispatch zones…');
    try {
      // Dispatch zones drive the "Dispatch centers" view + crew membership; the
      // pre-dissolved GACC regions (slivers/seams removed offline) drive the clean
      // "GACC regions" outlines. Fetch both up front (GACC is the default view).
      const [zres, gres] = await Promise.all([
        DATA.zones     ? null : fetch('dispatch_zones.geojson'),
        DATA.gaccZones ? null : fetch('gacc_regions.geojson'),
      ]);
      if (zres) { if (!zres.ok) throw new Error('HTTP ' + zres.status); DATA.zones = await zres.json(); }
      if (gres) { if (!gres.ok) throw new Error('HTTP ' + gres.status); DATA.gaccZones = await gres.json(); }
    } catch (err) {
      hideProgress();
      zonesGeojsonFailed = true;
      $('btn-zones').disabled = true;
      $('btn-zones').title = 'Zone data unavailable';
      toast('Zone boundaries could not be loaded (dispatch_zones.geojson / gacc_regions.geojson). The Zones overlay is off for this session; everything else works.', { kind: 'error', ms: 9000 });
      return;
    }
    if (!plannerJob && !STATE.activeOverlay) hideProgress();   // don't hide another running job's chip
    // Another overlay (or zones itself, via a double-press) may have been
    // activated while the geojson fetch was awaited. Respect the newer action:
    // bail out and leave the fetched data cached for the next toggle.
    if (STATE.activeOverlay) return;
  }
  buildCrewGacc();
  STATE.activeOverlay = 'zones';
  updateOverlayButtons();
  syncZoneModeControl();
  $('zone-mode').hidden = false;
  renderZones();
}

// Assign every crew to its GACC by true point-in-polygon membership against the
// dispatch-zone geometry (the same geojson the map renders). A crew belongs to the
// first zone whose polygon contains its lat/lng; that zone's GACCAbbreviation wins.
// Border points are deterministic (see pointInGeometry). Built once and cached.
function buildCrewGacc() {
  if (crewGacc) return;
  crewGacc = {};
  // Per-feature bbox so we skip the (expensive) ring test for far-away zones.
  const feats = DATA.zones.features.map((f) => ({ f, bbox: geomBBox(f.geometry) }));
  for (const c of DATA.crews) {
    for (const { f, bbox } of feats) {
      if (c.lng < bbox[0] || c.lng > bbox[2] || c.lat < bbox[1] || c.lat > bbox[3]) continue;
      if (pointInGeometry(c.lng, c.lat, f.geometry)) {
        crewGacc[c.id] = f.properties.GACCAbbreviation || '';
        break;
      }
    }
  }
}
// [minLng, minLat, maxLng, maxLat] of a GeoJSON Polygon/MultiPolygon.
function geomBBox(geom) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  const parts = geom.type === 'Polygon' ? [geom.coordinates]
              : geom.type === 'MultiPolygon' ? geom.coordinates : [];
  for (const rings of parts) for (const [x, y] of rings[0]) {
    if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
  }
  return [x0, y0, x1, y1];
}

// (Re)draw the zone overlay for the current mode. Switching modes calls this
// after hiding the previous layer, so the map updates live.
function renderZones() {
  if (STATE.zoneMode === 'gacc') {
    // Pre-dissolved region features: one clean outline per GACC, no internal seams.
    MapView.showZones(DATA.gaccZones, {
      keyOf: (p) => p.GACCAbbreviation || '',
      statsFor: (gacc) => gaccStats(gacc, DATA.crews, crewGacc),
      // IMSR-LIVE (removable): tint regions by IMSR PL when loaded; null per-region → unchanged.
      styleOf: ImsrLive.isReady() ? (gacc) => ImsrLive.plFillStyle(gacc) : null,
    });
  } else {
    MapView.showZones(DATA.zones, {
      keyOf: (p) => p.DispUnitID,
      statsFor: (unitId) => zoneStats(unitId, DATA.crews),
      // Compare mode: tint each dispatch zone by its FY25→FY26 median-rate delta.
      styleOf: compareMode ? (unitId) => compareZoneFill(unitId) : null,
    });
  }
  updateImsrPlLegend();   // IMSR-LIVE (removable)
}

// IMSR-LIVE (removable): show the PL color legend only while GACC regions are on.
function updateImsrPlLegend() {
  let leg = $('imsr-pl-legend-box');
  const show = ImsrLive.isReady() && STATE.zoneMode === 'gacc' && STATE.activeOverlay === 'zones';
  if (!show) { if (leg) leg.hidden = true; return; }
  if (!leg) {
    leg = document.createElement('div');
    leg.id = 'imsr-pl-legend-box';
    leg.className = 'imsr-pl-legend-box';
    (el('.map-wrap') || document.body).appendChild(leg);
  }
  leg.innerHTML = ImsrLive.plLegendHtml();
  leg.hidden = false;
}

// Apply a new Zones view mode and redraw live. No-op if unchanged.
function setZoneMode(mode) {
  if (mode === STATE.zoneMode) return;
  STATE.zoneMode = mode;
  syncZoneModeControl();
  if (STATE.activeOverlay === 'zones') { MapView.hideZones(); renderZones(); }
}

// Reflect STATE.zoneMode in the segmented control's active button.
function syncZoneModeControl() {
  document.querySelectorAll('#zone-mode .seg-btn').forEach(b =>
    b.classList.toggle('active', b.dataset.zmode === STATE.zoneMode));
}

function handleZoneClick(props, stats, layer, key, latlng = null) {
  // Zone polygons cover the whole US, so with Zones on they intercepted EVERY map click:
  // "Drop Incident" and hypo placement silently filtered the list to a region instead.
  if (latlng && STATE.mode === 'incident') return dropIncident(latlng.lat, latlng.lng);
  if (latlng && STATE.mode === 'hypo_placing') return placeHypoCrew(latlng.lat, latlng.lng);
  MapView.setActiveZone(key);
  if (STATE.zoneMode === 'gacc') {
    // Clicking a GACC region auto-filters the crew list to that region; the popup's
    // action now CLEARS the filter ("Show all crews") instead of applying it.
    if (stats) filterToRegion(key);
    MapView.bindZonePopup(layer, gaccPopupHtml(key, stats), latlng);
    if (stats) setTimeout(() => {
      const btn = $(`zp-region-${cssId(key)}`);
      if (btn) btn.addEventListener('click', showAllCrews);
    }, 0);
  } else {
    // Dispatch-center selection is unchanged: opt-in "Filter list to zone" button.
    MapView.bindZonePopup(layer, dispatchPopupHtml(props, stats), latlng);
    if (stats) setTimeout(() => {
      const btn = $(`zp-filter-${props.DispUnitID}`);
      if (btn) btn.addEventListener('click', () => filterToZone(props.DispUnitID, props.DispName));
    }, 0);
  }
}

// Dispatch-center popup (unchanged behavior).
function dispatchPopupHtml(props, stats) {
  return stats ? `
    <div class="zone-popup">
      <div class="zp-title">${esc(props.DispName)}</div>
      <div class="zp-sub">${esc(props.DispLocation || '')} · ${esc(props.GACCAbbreviation || '')}</div>
      <div class="zp-stats">
        <b>${stats.crew_count}</b> crews · <b>${stats.company_count}</b> companies<br>
        Avg rate: <b>${fmtRate(stats.avg_rate)}</b> · Range: ${fmtRate(stats.min_rate)}–${fmtRate(stats.max_rate)}<br>
        Cheapest: <b>${esc(stats.cheapest.id)}</b> · ${fmtRate(stats.cheapest.rate)} · ${esc(stats.cheapest.company)}
      </div>
      <div class="zp-actions">
        <button class="btn btn-sm" id="zp-filter-${props.DispUnitID}">Filter list to zone</button>
      </div>
    </div>` : `
    <div class="zone-popup">
      <div class="zp-title">${esc(props.DispName)}</div>
      <div class="zp-sub">${esc(props.DispLocation || '')} · ${esc(props.GACCAbbreviation || '')}</div>
      <div class="zp-stats">No T2C crews based in this zone.</div>
    </div>`;
}

// GACC-level popup: aggregated across all dispatch zones in the region. Avoids
// dispatch-center wording.
function gaccPopupHtml(gacc, stats) {
  const title = esc(gacc || 'GACC');
  // IMSR-LIVE (removable): clearly-labeled review-only PL line; '' when no value.
  const pl = ImsrLive.isReady() ? ImsrLive.gaccPL(gacc) : null;
  const plLine = pl ? `<div class="zp-imsr">IMSR PL <b>${pl}</b> · ${esc(ImsrLive.reportDate() || '')}${ImsrLive.staleSuffix()} <span class="zp-imsr-tag">review</span></div>`
    : ImsrLive.isReady() ? `<div class="zp-imsr" style="color:var(--text-muted)">IMSR PL: no data in the ${esc(ImsrLive.reportDate() || '')} report <span class="zp-imsr-tag">review</span></div>` : '';
  return stats ? `
    <div class="zone-popup">
      <div class="zp-title">${title} region</div>
      <div class="zp-sub">Geographic Area Coordination Center</div>
      ${plLine}
      <div class="zp-stats">
        <b>${stats.crew_count}</b> crews · <b>${stats.company_count}</b> companies<br>
        Avg rate: <b>${fmtRate(stats.avg_rate)}</b> · Range: ${fmtRate(stats.min_rate)}–${fmtRate(stats.max_rate)}<br>
        Cheapest: <b>${esc(stats.cheapest.id)}</b> · ${fmtRate(stats.cheapest.rate)} · ${esc(stats.cheapest.company)}
      </div>
      <div class="zp-note">Crew list filtered to this region.</div>
      <div class="zp-actions">
        <button class="btn btn-sm" id="zp-region-${cssId(gacc)}">Show all crews</button>
      </div>
    </div>` : `
    <div class="zone-popup">
      <div class="zp-title">${title} region</div>
      <div class="zp-sub">Geographic Area Coordination Center</div>
      ${plLine}
      <div class="zp-stats">No T2C crews based in this region.</div>
    </div>`;
}

// Sanitize a key for use in an element id (GACC abbreviations are alnum already).
const cssId = (s) => String(s).replace(/[^a-zA-Z0-9_-]/g, '_');

/* Desktop: open the sidebar so the filtered list is visible. Phone: the sidebar is a
   drawer that would cover the map just clicked, so say what happened instead. */
function showFilteredList(what) {
  if (isNarrow()) toast(`Crew list filtered to ${what} — ${visibleCrews().length} crews. Open the crew drawer (top left) to see them.`);
  else if (!STATE.sidebarOpen) toggleSidebar();
}
function filterToZone(unitId, name) {
  STATE.gaccFilter = null;
  STATE.zoneFilter = unitId;
  renderActiveFilters(name);
  applyFiltersAndRender();
  showFilteredList(name || 'this dispatch zone');
}
function filterToRegion(gacc) {
  STATE.zoneFilter = null;
  STATE.gaccFilter = gacc;
  renderActiveFilters();
  applyFiltersAndRender();
  showFilteredList(`the ${gacc} region`);
}
// Clear any region/zone list filter and restore the full crew list. Wired to the
// GACC popup's "Show all crews" action (clicking a region now auto-applies the filter).
function showAllCrews() {
  STATE.gaccFilter = null;
  STATE.zoneFilter = null;
  renderActiveFilters();
  applyFiltersAndRender();
  if (!STATE.sidebarOpen && !isNarrow()) toggleSidebar();
}
function renderActiveFilters(zoneName) {
  const wrap = $('active-filters');
  if (!STATE.zoneFilter && !STATE.gaccFilter) { wrap.hidden = true; wrap.innerHTML = ''; return; }
  wrap.hidden = false;
  const label = STATE.gaccFilter
    ? `Region: ${esc(STATE.gaccFilter)}`
    : `Zone: ${esc(zoneName || STATE.zoneFilter)}`;
  wrap.innerHTML = `<span class="filter-chip">${label} <button id="clear-zone-filter" title="Clear this filter" aria-label="Clear ${label} filter">×</button></span>`;
  $('clear-zone-filter').addEventListener('click', () => {
    STATE.zoneFilter = null; STATE.gaccFilter = null; renderActiveFilters(); applyFiltersAndRender();
  });
}

/* ============================================================
   Incident mode
   ============================================================ */
/* Swap only the button's text node so the inline SVG icon survives label changes. */
function setIncidentBtnLabel(label) {
  const btn = $('btn-incident');
  for (const n of btn.childNodes) {
    if (n.nodeType === Node.TEXT_NODE) { n.textContent = label; return; }
  }
  btn.append(label);
}

/* ---- Incident placement states ----
   STATE.mode === 'incident' means ARMED: the next map / marker / zone click places (or
   moves) the pin. Once a pin lands the map goes back to normal clicking — a crew dot opens
   that crew — and "Move pin" (or dragging the pin) re-arms it. It used to stay armed
   forever with a normal cursor, so clicking a crew dot to inspect it silently moved the
   incident onto that crew's home base instead. syncIncidentBar() is the one place that
   turns the state into button labels, the hint line, the crosshair and the map key. */
function incidentArmed() { return STATE.mode === 'incident'; }

function syncIncidentBar() {
  const active = incidentArmed() || !!STATE.incidentPin;
  const armed = incidentArmed(), pin = STATE.incidentPin;
  $('incident-controls').hidden = !active;
  $('incident-controls').classList.toggle('placing', armed);
  $('app').classList.toggle('incident-active', active);
  $('btn-incident').classList.toggle('active', active);
  setIncidentBtnLabel(!active ? 'Drop Incident' : pin ? 'Clear incident' : 'Cancel');
  $('btn-incident').title = !active ? 'Drop an incident pin and rank every available crew by NICC cost to it (I)'
    : pin ? 'Clear the incident and show all crews again (I or Esc)' : 'Cancel placing the incident (I or Esc)';
  MapView.setCrosshair(armed || STATE.mode === 'hypo_placing');
  const coords = $('ic-coords');
  if (!pin) coords.textContent = 'no pin yet';
  else {
    const ll = `${pin.lat.toFixed(4)}, ${pin.lng.toFixed(4)}`;
    coords.textContent = STATE.incidentSource === 'fire' && incidentFireMeta && incidentFireMeta.name ? `${incidentFireMeta.name} · ${ll}` : ll;
  }
  const hint = $('ic-hint');
  hint.hidden = !armed;
  if (armed) hint.innerHTML = pin
    ? 'Click the map to <b>move</b> the pin. <kbd>Esc</kbd> keeps it where it is.'
    : 'Click the map to <b>place</b> the incident pin. <kbd>Esc</kbd> cancels.';
  const move = $('ic-move');
  move.hidden = !pin;
  move.classList.toggle('active', armed && !!pin);
  move.textContent = armed && pin ? 'Click the map…' : 'Move pin';
  $('ic-clear').textContent = pin ? 'Clear incident' : 'Cancel';
  updateMapKeyNote();
}

/* One line under the map key saying when the dots are NOT the whole field. */
function updateMapKeyNote() {
  const note = $('map-key-note');
  if (!note) return;
  // The note is its own box above whichever legend is showing (it used to live inside the map
  // key, which every overlay legend replaces). The incident case carries the way out with it.
  let msg = '', act = null;
  if (compareMode) msg = 'Compare view: dots show each crew ID’s FY2025 → FY2026 rate change (key in the compare panel), not rate tiers.';
  else if (STATE.incidentPin) {
    const fire = STATE.incidentSource === 'fire';
    const what = fire ? `the fire you clicked${incidentFireMeta && incidentFireMeta.name ? ` (${incidentFireMeta.name})` : ''}` : 'the incident pin';
    msg = `Incident active: only the ${INCIDENT_TOP_N} lowest-cost crews for ${what} are on the map. Clear the incident to see everyone.`;
    act = ['Clear incident', clearIncident];
  }
  $('view-note-text').textContent = msg;
  const btn = $('view-note-act');
  btn.hidden = !act;
  if (act) { btn.textContent = act[0]; btn.onclick = act[1]; }
  note.hidden = !msg;
}

function toggleIncidentMode() {
  if (STATE.mode === 'incident' || STATE.incidentPin) { clearIncident(); return; }
  const wasPlacingHypo = STATE.mode === 'hypo_placing';
  STATE.mode = 'incident';
  if (wasPlacingHypo) renderHypotheticalDDLTool();   // its button must stop saying "Click map to drop pin…"
  syncIncidentBar();
}

/* "Move pin": re-arm placement for an existing incident (press again to stop). */
function toggleIncidentMove() {
  if (!STATE.incidentPin) return;
  const wasPlacingHypo = STATE.mode === 'hypo_placing';
  STATE.mode = incidentArmed() ? 'browse' : 'incident';
  if (wasPlacingHypo) renderHypotheticalDDLTool();
  syncIncidentBar();
}

function dropIncident(lat, lng) {
  STATE.incidentPin = { lat, lng };
  STATE.incidentSource = 'manual';
  incidentFireMeta = null;
  if (STATE.mode === 'incident') STATE.mode = 'browse';   // placed: the map is back to normal clicking
  MapView.setIncidentPin(lat, lng);
  MapView.setIncidentRadius(lat, lng, STATE.incidentRadius);
  syncIncidentBar();
  renderIncident();
  revealPanel('incident-panel');
}

/* Open the incident ranking panel for a REAL fire's location. Mirrors
   dropIncident()'s state + panel flow, but marks the source as 'fire' and draws
   NO incident pin or radius circle — the only visible result is the panel. Stays
   in 'browse' mode so it doesn't arm map-click placement. */
function openIncidentFromFire(lat, lng, fireMeta = null) {
  // A fire incident has no pin/ring of its own — so a MANUAL incident's pin and radius
  // ring must not be left behind at the old spot while the panel ranks the fire.
  MapView.clearIncidentPin();
  // "Stays in browse": leave manual-incident mode (next map click must not replace the
  // fire incident) — but never cancel a hypo placement the user has armed.
  if (STATE.mode === 'incident') STATE.mode = 'browse';
  STATE.incidentPin = { lat, lng };
  STATE.incidentSource = 'fire';
  incidentFireMeta = fireMeta;
  // The ring slider is live for fire incidents too — honour the value it shows instead of
  // leaving "300 mi" on the slider with no ring on the map.
  MapView.setIncidentRadius(lat, lng, STATE.incidentRadius);
  syncIncidentBar();
  renderIncident();
  revealPanel('incident-panel');
  // A click on a fire quietly turned the whole map into "that fire's 30 cheapest crews", with
  // no pin to show for it. Say what just happened, once per fire.
  const name = fireMeta && fireMeta.name ? `the ${fireMeta.name} fire` : 'that fire';
  toast(`Ranked every available crew for ${name}. The map now shows only its ${INCIDENT_TOP_N} lowest-cost crews — Clear incident (or Esc) brings the rest back.`,
    { key: `fire-incident-${fireMeta && fireMeta.id != null ? fireMeta.id : `${lat},${lng}`}`, ms: 9000 });
}
window.__fireClick = (props, lat, lng) => handleFireClick(props, lat, lng);   // test hook (tests/ui-flows): a click on a fire icon

function renderIncident({ displayOnly = false } = {}) {
  if (!STATE.incidentPin) return;
  const { lat, lng } = STATE.incidentPin;
  // Pass the selected crew so the incident table uses the SAME Model-D field as the
  // moat overlay (subject always available). Without this, a crew that is locally
  // cheapest near its own DDP thins ITSELF out of the table even though the moat
  // shows it rank #1 there — the moat/incident contradiction this view must avoid.
  const rows = rankIncident(DATA.crews, lat, lng, STATE.plKey, STATE.timeFilter, STATE.selectedCrew);
  lastIncidentRows = rows;
  // Restrict the map to this incident's top-N crews (recomputed on every
  // re-render, so PL / time-filter changes keep the visible set in sync).
  incidentTopIds = new Set(rows.slice(0, INCIDENT_TOP_N).map(r => r.crew.id));
  MapView.applyFilter(currentMapIds([]));   // top-N, minus dots Coverage's "only analyzed" hides — same rule as every other render
  const panel = $('incident-panel');
  const shown = STATE.showAllIncident ? rows : rows.slice(0, 50);
  // IMSR-LIVE (removable): debug-only enrichment, ONLY for an EXACT-tier matched
  // fire on the current day; '' (nothing shown) for manual pins, weak/ambiguous,
  // or unmatched. Never alters the ranking above.
  const imsrDebug = (STATE.incidentSource === 'fire' && incidentFireMeta && incidentFireMeta.props)
    ? ImsrLive.incidentDebugHtml(incidentFireMeta.props) : '';

  // The table is rebuilt on every render: remember where the user had scrolled to, or
  // clicking row 41 snapped the list back to the top and hid the row just selected.
  const prevWrap = el('.incident-table-wrap', panel);
  const prevTableScroll = prevWrap ? prevWrap.scrollTop : 0;
  panel.innerHTML = `
    <div class="panel-head">
      <div>
        <div class="panel-title" style="color:var(--gold-text)">◎ Incident ranking</div>
        <div class="panel-sub">${STATE.incidentSource === 'fire' && incidentFireMeta && incidentFireMeta.name ? `<b class="fire-name">${esc(incidentFireMeta.name)}</b> · ` : ''}${YEARS[STATE.year].label} · ${rows.length} crews available · ${esc(availabilityText())}${STATE.timeFilter ? ` · ≤${STATE.timeFilter}h mob (hides rows, never re-ranks)` : ''}</div>
      </div>
      <div class="panel-head-btns">
        <button class="panel-min" data-min title="Minimize">–</button>
        <button class="panel-close" data-pc="incident-panel" title="Clear (Esc)">×</button>
      </div>
    </div>
    <div class="panel-body" style="padding-top:8px">
      ${imsrDebug}
      <div class="btn-row" style="justify-content:space-between;align-items:center">
        <span class="hint">${STATE.showAllIncident ? `All ${rows.length}` : `Top ${Math.min(50, rows.length)}`} by NICC cost${STATE.timeFilter ? ' · # = full-field rank (unreachable hidden)' : ''}</span>
        <button id="toggle-all-incident" class="btn btn-sm">${STATE.showAllIncident ? 'Show top 50' : 'Show all crews'}</button>
      </div>
      <div class="panel-note">Ranked by delivered NICC cost (labor + round-trip travel). The map is narrowed to the ${Math.min(INCIDENT_TOP_N, rows.length)} lowest-cost crews; click a row or a dot to open a crew.${STATE.selectedCrew ? ` <b>${esc(STATE.selectedCrew.id)}</b> is highlighted.` : ''}</div>
      <div class="incident-table-wrap">
      <table class="dtable">
        <thead><tr><th>#</th><th>Crew</th><th class="num">Dist</th><th>Company</th><th class="num">NICC</th></tr></thead>
        <tbody>
          ${shown.map(r => `
            <tr class="clickable ${STATE.selectedCrew && STATE.selectedCrew.id === r.crew.id ? 'me' : ''}" data-id="${r.crew.id}">
              <td>${r.rank}</td>
              <td><span class="tdot" style="background:var(--${r.crew.color})"></span>${esc(r.crew.id)}</td>
              <td class="num">${fmtMiles(r.dist)}<br><span class="hint">${fmtHours(r.mobHours)}</span></td>
              <td class="t-company" title="${esc(r.crew.company)}">${esc(r.crew.company)}</td>
              <td class="num">${fmtMoney(r.cost)}</td>
            </tr>`).join('')}
        </tbody>
      </table>
      </div>
    </div>`;
  panel.hidden = false; dockNote(panel.id);
  wireMinimize(panel);

  const newWrap = el('.incident-table-wrap', panel);
  if (newWrap && prevTableScroll) newWrap.scrollTop = prevTableScroll;
  el('[data-pc]', panel).addEventListener('click', clearIncident);
  $('toggle-all-incident').addEventListener('click', () => { STATE.showAllIncident = !STATE.showAllIncident; renderIncident({ displayOnly: true }); });
  panel.querySelectorAll('tr.clickable').forEach(tr =>
    tr.addEventListener('click', () => selectCrew(DATA.byId[tr.dataset.id], { fly: true })));

  // refresh detail badge if a crew is open
  // "Show all / top 50" changes nothing the detail panel shows — don't rebuild it (that
  // wiped its rate-sensitivity results and scroll position for no reason).
  if (!displayOnly && STATE.selectedCrew && !$('detail-panel').hidden) renderDetail(STATE.selectedCrew);
}

function clearIncident() {
  STATE.incidentPin = null;
  STATE.incidentSource = null;
  incidentFireMeta = null;
  if (STATE.mode !== 'hypo_placing') STATE.mode = 'browse';   // clearing an incident must not silently disarm hypo placement
  lastIncidentRows = [];
  incidentTopIds = null;          // lift the top-N restriction
  applyFiltersAndRender();        // restore the full set of map dots
  MapView.clearIncidentPin();     // pin + ring (fire-click incidents have a ring only)
  syncIncidentBar();
  closePanel('incident-panel');
  if (STATE.selectedCrew && !$('detail-panel').hidden) renderDetail(STATE.selectedCrew);
}

/* ============================================================
   Map click router + marker / DDP handling
   ============================================================ */
function handleMapClick(lat, lng) {
  if (STATE.mode === 'incident') return dropIncident(lat, lng);
  if (STATE.mode === 'hypo_placing') return placeHypoCrew(lat, lng);
}

function handleMarkerClick(group, key) {
  if (STATE.mode === 'incident') return dropIncident(group[0].lat, group[0].lng);
  if (STATE.mode === 'hypo_placing') return placeHypoCrew(group[0].lat, group[0].lng);
  if (group.length === 1) return selectCrew(group[0]);
  renderDdpPanel(group);
}

/* Clicking a REAL wildfire feature ranks crews against that fire's location with
   no incident pin/radius. Routed here from map.js's onFireClick. */
function handleFireClick(props, lat, lng) {
  // While placing the hypothetical DDL a click on a fire icon is a placement, same as
  // a click on a crew marker (handleMarkerClick).
  if (STATE.mode === 'hypo_placing') return placeHypoCrew(lat, lng);
  const p = props || {};
  const name = p.IncidentName || p.FireName || null;
  const id = p.IrwinID || p.OBJECTID || null;
  // IMSR-LIVE (removable): keep the raw feature so renderIncident can look up an
  // EXACT IMSR match by UniqueFireIdentifier (debug-only enrichment).
  openIncidentFromFire(lat, lng, { name, id, props: p });
}

function renderDdpPanel(group) {
  const panel = $('ddp-panel');
  panel.innerHTML = `
    <div class="panel-head">
      <div>
        <div class="panel-title">${group.length} crews · ${new Set(group.map(c => `${c.lat.toFixed(4)},${c.lng.toFixed(4)}`)).size > 1 ? 'neighbouring home bases' : 'shared DDP'}</div>
        <div class="panel-sub">${new Set(group.map(c => `${c.lat.toFixed(4)},${c.lng.toFixed(4)}`)).size > 1
          ? 'These home bases are a few yards apart, so their dots overlap on the map.' : esc(group[0].ddl)}</div>
      </div>
      <div class="panel-head-btns">
        <button class="panel-min" data-min title="Minimize">–</button>
        <button class="panel-close" data-pc="ddp-panel" title="Close">×</button>
      </div>
    </div>
    <div class="panel-body">
      <table class="dtable">
        <thead><tr><th>Crew</th><th class="num">Rate</th><th class="num">Rank</th><th></th></tr></thead>
        <tbody>
          ${group.map(c => `
            <tr>
              <td><span class="tdot" style="background:var(--${c.color})"></span>${esc(c.id)}<br><span class="hint">${esc(c.company)}</span></td>
              <td class="num">${fmtRate(c.rate)}</td>
              <td class="num">#${c.rank}</td>
              <td><button class="btn btn-sm" data-id="${c.id}">View</button></td>
            </tr>`).join('')}
        </tbody>
      </table>
    </div>`;
  panel.hidden = false; dockNote(panel.id);
  wireMinimize(panel);
  el('[data-pc]', panel).addEventListener('click', () => closePanel('ddp-panel'));
  panel.querySelectorAll('button[data-id]').forEach(b =>
    b.addEventListener('click', () => { closePanel('ddp-panel'); selectCrew(DATA.byId[b.dataset.id], { fly: true }); }));
}

/* ============================================================
   Panel minimize (dock CSS handles stacking; no overlap possible)
   ============================================================ */
// Minimize/expand a floating panel (collapses to just its header).
function wireMinimize(panel) {
  const closeBtn = panel.querySelector('[data-pc]');
  if (closeBtn && !closeBtn.getAttribute('aria-label')) closeBtn.setAttribute('aria-label', 'Close panel');
  const btn = panel.querySelector('[data-min]');
  if (!btn) return;
  const sync = () => {
    const min = panel.classList.contains('minimized');
    btn.textContent = min ? '▢' : '–';
    btn.title = min ? 'Expand' : 'Minimize';
    btn.setAttribute('aria-label', min ? 'Expand panel' : 'Minimize panel');
    btn.setAttribute('aria-expanded', String(!min));
  };
  // A re-rendered panel keeps its `minimized` class but gets a fresh button with
  // the default "–" label; sync so the label always matches the actual state.
  sync();
  btn.addEventListener('click', () => { panel.classList.toggle('minimized'); sync(); });
}

function closePanel(id) { const p = $(id); if (!p) return; p.hidden = true; p.classList.remove('minimized'); dockSync(); }

/* ============================================================
   Keyboard
   ============================================================ */
function wireKeyboard() {
  document.addEventListener('keydown', (e) => {
    const tag = (e.target.tagName || '').toLowerCase();
    // 'select' counts as typing: letter keys there are the native type-ahead
    // (jump to an option), not hotkeys — without this, typing "d" in the
    // coverage company picker tears the overlay down and starts the Desert.
    // Sliders / checkboxes / radios are not text entry: letter keys there must still be
    // hotkeys (focus stays on a slider after dragging it, which used to kill every shortcut).
    const nonText = ['range', 'checkbox', 'radio', 'button'].includes((e.target.type || '').toLowerCase());
    const typing = (tag === 'input' && !nonText) || tag === 'textarea' || tag === 'select' || e.target.isContentEditable;
    if (e.key === 'Escape') {
      // Esc inside a field just leaves the field; a second Esc closes things.
      if (typing) return e.target.blur();
      if (!$('glossary').hidden) return closeModal('glossary');
      if (!$('fire-filters').hidden) return setFireFiltersOpen(false);
      if (STATE.mode === 'hypo_placing') return cancelHypoPlacement();
      if (incidentArmed() && STATE.incidentPin) { STATE.mode = 'browse'; syncIncidentBar(); return; }   // cancel "Move pin", keep the incident
      if (STATE.mode === 'incident' && !STATE.incidentPin) return clearIncident();   // cancel placing
      // Esc closes what is in front: the workspace panel on show; the one used before it
      // then comes back, and the next Esc closes that.
      if (dockActive && $(dockActive) && !$(dockActive).hidden) return dockClose(dockActive);
      if (STATE.incidentPin) return clearIncident();
      if (compareMode && !$('compare-panel').hidden) return exitCompareMode();
      if (STATE.activeOverlay === 'coverage') return clearActiveOverlay();
      return;
    }
    if (typing) {
      if (e.key === 'Enter' && tag === 'input' && e.target.id === 'search') e.target.blur();
      return;
    }
    // Never hijack browser/OS shortcuts: Cmd/Ctrl+C (copy) used to toggle Coverage and
    // tear down the active overlay, Cmd/Ctrl+P opened the Planner and blocked Print,
    // Cmd/Ctrl+F opened the fire filters. Held keys (auto-repeat) are ignored too.
    if (e.ctrlKey || e.metaKey || e.altKey || e.repeat) return;
    if (!$('glossary').hidden) return;          // no hotkeys underneath the open help modal
    if (!e.key) return;                         // synthetic keydown without a key (autofill extensions)
    switch (e.key.toLowerCase()) {
      case 'i': e.preventDefault(); toggleIncidentMode(); break;
      case 'h': e.preventDefault(); toggleHypoTool(); break;
      case 'p': e.preventDefault(); togglePlanner(); break;
      case '/': e.preventDefault(); if (!STATE.sidebarOpen) toggleSidebar(); $('search').focus(); break;   // never type into an off-screen box
      case '?': e.preventDefault(); openModal('glossary'); break;   // advertised on the Help button, was unhandled
      case 'z': toggleZones(); break;
      case 'm': toggleMoat(); break;   // explains itself when no crew is selected
      case 'c': toggleCoverage(); break;
      case 'd': toggleDesert(); break;
      case 'y': e.preventDefault(); toggleYear(); break;
      case 'x': e.preventDefault(); toggleCompare(); break;
      case 'w': toggleWildfire(); break;
      case 'a': toggleWatches(); break;
      case 'f': toggleFireFilters(); break;
      case 't': toggleTheme(); break;
    }
  });
}

/* ============================================================
   Modal / glossary
   ============================================================ */
/* A real dialog: focus moves in, Tab stays inside, and focus returns to whatever opened it. */
let _modalReturnFocus = null;
function openModal(id) {
  const m = $(id);
  if (!m.hidden) return;
  _modalReturnFocus = document.activeElement;
  m.hidden = false;
  const card = el('.modal-card', m);
  if (card) card.focus({ preventScroll: true });
  m.addEventListener('keydown', trapModalTab);
}
function closeModal(id) {
  const m = $(id);
  m.hidden = true;
  m.removeEventListener('keydown', trapModalTab);
  if (_modalReturnFocus && document.contains(_modalReturnFocus)) _modalReturnFocus.focus({ preventScroll: true });
  _modalReturnFocus = null;
}
function trapModalTab(e) {
  if (e.key !== 'Tab') return;
  const f = [...e.currentTarget.querySelectorAll('button, a[href], input, select, [tabindex]:not([tabindex="-1"])')].filter(n => n.offsetParent !== null);
  if (!f.length) return;
  const first = f[0], last = f[f.length - 1];
  if (e.shiftKey && (document.activeElement === first || !e.currentTarget.contains(document.activeElement) || document.activeElement.classList.contains('modal-card'))) { e.preventDefault(); last.focus(); }
  else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
}

function buildGlossary() {
  // Small builders so the long content below stays readable. Descriptions are
  // injected as HTML (the existing pattern), so inline <code>/<b> are intentional.
  const term    = (t, d) => `<div class="gloss-term"><h3>${t}</h3><p>${d}</p></div>`;
  const sub     = (s)    => `<div class="gloss-sub">${s}</div>`;
  const section = (t, n) => `<div class="gloss-section"><h2>${t}</h2>${n ? `<p>${n}</p>` : ''}</div>`;

  const html = [
    `<p class="gloss-intro">This map ranks every Type&nbsp;2 (T2C) hand crew on the IROC contract for the selected contract year (<b>FY2025: 802 crews · FY2026: 880 crews</b>, switched in the <b>Contract year</b> strip at the top of the sidebar) by NICC dispatch cost, and lets you stress-test where each crew, company, or hypothetical placement is competitive. Everything keys off two facts per crew: its hourly <b>rate</b> and its home location (<b>DDP</b>). Colors and rankings describe <b>price competitiveness, not crew quality</b>. The <b>Glossary</b> defines every term and control; the <b>Methodology</b> explains how the numbers are produced and how to read them.</p>`,

    /* ===================== QUICK START ===================== */
    section('Quick start', 'The five things most sessions use.'),
    `<ol class="gloss-quick">
      <li><b>Read the map.</b> Every dot is a crew home base, colored by hourly rate (green = cheapest tier → red = $63+). The sidebar lists the same crews; its rate chart and tier chips are the color key and a one-click filter. The <b>Contract year</b> strip above the search box picks the field; the <b>Field</b> card (top-left of the map) sets how much of the cheap field is assumed committed elsewhere (PL) and shows how many crews that leaves.</li>
      <li><b>Find a crew.</b> Type in the search box (<kbd>/</kbd>) — crew ID, company or zone — or click a dot. The crew panel shows its rate rank and runs the competitive-radius simulation, rate what-ifs and the <b>Moat</b> overlay (<kbd>M</kbd>).</li>
      <li><b>Rank crews for a fire.</b> <b>Drop Incident</b> (<kbd>I</kbd>), then click the map — or turn on <b>Wildfires</b> (<kbd>W</kbd>) and click a real fire. You get every available crew ordered by delivered NICC cost. Drag the pin or use <b>Move pin</b> to try another spot; <kbd>Esc</kbd> clears.</li>
      <li><b>Look at a whole company or the whole market.</b> <b>Coverage</b> (<kbd>C</kbd>) unions a company’s crews; <b>Desert</b> (<kbd>D</kbd>) shows where only expensive crews remain; <b>Compare</b> (<kbd>X</kbd>) shows what changed FY2025 → FY2026. One analysis overlay is on at a time, and its legend appears bottom-right. The <b>Layers</b> group under them holds the reference layers — <b>Zones</b> (<kbd>Z</kbd>), <b>Wildfires</b> (<kbd>W</kbd>) and <b>Alerts</b> (<kbd>A</kbd>); each shows its own options row while it is on.</li>
      <li><b>Test a what-if.</b> <b>Hypo DDL</b> (<kbd>H</kbd>) drops a hypothetical crew anywhere; the <b>Planner</b> (<kbd>P</kbd>) finds rate headroom, candidate sites, overlap, cushion and rate cliffs for a real crew or the hypothetical.</li>
    </ol>`,

    /* ===================== GLOSSARY ===================== */
    section('Glossary'),

    sub('Crews, cost &amp; pricing'),
    term('NICC dispatch cost', 'The ranking metric. <code>base_cost + (rate × 20 ÷ 50) × distance × 2</code>. <code>base_cost</code> is the fixed labor cost; the second term is round-trip travel for a 20-person crew at 50&nbsp;mph over the straight-line (great-circle) air-mile distance. Lower cost = more competitive at that point. A pricier-but-closer crew can beat a cheaper-but-distant one.'),
    term('Base cost', '<code>rate × 20 people × 14 days × 8 hrs</code> — the fixed labor cost of a dispatch, before travel. Stored per crew; depends only on rate.'),
    term('Rate &amp; rate tier', 'A crew’s hourly rate ($/hr) sets its color by <b>fixed dollar breakpoints</b> (not by rank, count, or quality): <b>green</b> under $59.50, <b>yellow</b> $59.50–$61, <b>orange</b> $61–$63, <b>red</b> $63+. The sidebar stat chips count crews per tier; clicking a chip filters the list to that tier’s rate window.'),
    term('Global rank', 'Each crew’s fixed position <b>1–N within its contract year</b> (N&nbsp;=&nbsp;802 in FY2025, 880 in FY2026) when that year’s field is sorted by rate ascending (rank&nbsp;1 = cheapest). Shown as “Global rank” in the detail panel and as <code>#N</code> in the crew list. Distinct from a crew’s <i>situational</i> rank at a specific point (see Moat / Incident).'),
    term('DDP / DDL', 'Designated Dispatch Point — the crew’s home lat/lng, the origin for every distance calculation. DDL is the human-readable dispatch location/address text shown in the detail panel.'),
    term('Shared DDP', 'Multiple crews based at the same coordinates. The map shows one marker (colored by the cheapest crew there); click it to open a list and pick a specific crew.'),
    term('Home company', 'The company the map is run for (Torres Contracting to start with). Its crews carry a violet ring on the map and a violet mark in the crew list and the rate chart; the card under the search box opens its company panel. A crew panel’s company name opens that company’s panel, and any company panel offers <b>Set as home</b>. The choice is remembered in this browser and never affects a ranking.'),
    term('Company panel', 'A read-only summary of one company in the active contract year: crew count, rate range and median against the field, crews per rate tier, and its crews lowest rate first. Buttons filter the list and map to it or open <b>Coverage</b> with its crews selected.'),
    term('Rate chart', 'The bars above the hourly-rate slider count crews per $1 of rate, stacked in the tier colors; bars outside the selected range fade and the dashed line is the field median. A violet foot marks the dollars where the home company has crews.'),
    term('Workspace tabs', 'Crew, company, incident, hypothetical, coverage, planner and dossier panels share one workspace next to the crew list and show <b>one at a time</b>. When two or more are open a row of tabs switches between them; <kbd>Esc</kbd> closes the one in front and brings back the one used before it. While the Planner is in front, picking another crew changes the Planner’s subject and keeps the Planner there.'),

    sub('Availability model'),
    term('Preparedness Level (PL)', 'A national readiness setting that simulates competing fires drawing the cheapest crews away. Higher PL keeps a smaller fraction of the field available: <b>None</b>&nbsp;=&nbsp;100%, <b>PL2</b>≈90%, <b>PL3</b>≈70%, <b>PL4</b>≈43%, <b>PL5</b>≈18%. Thinning removes the <b>lowest-rate</b> crews first (“the cheapest are already committed”), which opens the competitive field for higher-rate crews near a fire.'),
    term('Filter intensity', 'A slider beneath the PL presets. The preset sets the nominal kept fraction; the slider only <b>adds</b> filtering on top — left edge is nominal (no change), and dragging right keeps less of the field (down to 40% of the preset’s fraction at the far right). It feeds the same thinning every analysis uses; the readout shows the effective “% kept · nominal/heavier.”'),
    term('Competitive field (Model D)', 'The single shared answer to “who is available to fight a fire at this point,” used by the moat, the incident table, and the competitive-radius sim so they can never disagree. Competitors are thinned globally by rate; the <b>selected crew</b> (the hypothesis) is always kept available. With no crew selected, the whole field is thinned literally.'),

    sub('Selected-crew analyses (detail panel)'),
    term('Competitive radius', 'Simulates ~100 incidents on an even (sunflower) grid inside a radius (50–800&nbsp;mi, default 200) around the selected crew’s DDP. Points that fall in the ocean, Canada or Mexico are not counted — the result says how many were left out — so the shares describe the US land inside the circle. Reports <b>top-10%</b> and <b>top-20%</b> (share of points where the crew lands in that band), average and median rank, and an exclusive rank-band breakdown (1–5 / 6–10 / 11–20 / 21+). #1 win rate and top-5 are diagnostics — the goal is to hold the top-10/top-20 band, not to be cheapest everywhere.'),
    term('Threats', 'Crews that out-rank the selected crew in ≥30% of the sampled points (up to 8 shown) — its real local competitors. Click one to analyze it.'),
    term('Rate sensitivity', 'Substitutes a hypothetical rate for the selected crew, re-runs the radius sim, and shows the change in top-10%, average rank, rate rank (ties share a rank), and Δ base cost. While a test rate is in the box, “Run simulation” runs <b>at that test rate</b> and labels its results as a what-if; press ↺ to go back to the contract rate.'),
    term('Tie rate vs #1 threat', 'The rate at which the selected crew ties its #1 threat at the radius center (solved exactly, since NICC cost is linear in rate, then shown rounded <b>down</b> to the cent so that charging the displayed rate really does tie or win). This is a competitive tie-point against one specific competitor — NOT an economic break-even (no company cost data is involved).'),

    sub('Incident'),
    term('Incident ranking', 'Drop a pin anywhere (or click a wildfire) and every available crew is ranked by NICC cost to that point — the <b>same</b> ranking the moat shows. The “Max mob time” filter (6/12/24h) only <b>hides</b> crews whose mobilization (travel + a flat 3h buffer) exceeds the limit; it never changes anyone’s rank, so visible rows keep their true full-field cost rank (numbers may skip). While active, the map narrows to the incident’s top 30 crews. After the pin lands the map is back to normal clicking — a crew dot opens that crew; drag the pin or press <b>Move pin</b> to relocate it.'),

    sub('Analysis overlays (one at a time) and Zones'),
    term('Moat overlay', 'A land-masked grid (~27&nbsp;mi cells, 350&nbsp;mi reach) around the selected crew. Each cell is colored by the crew’s rank in the competitive field there on a five-stop fade: <b>emerald</b> = comfortably top-10, <b>lime</b> = top-10, <b>amber</b> = top-20 edge, <b>orange</b> = just outside, <b>red</b> = rank&nbsp;40+ (outside the useful band). Hover any cell for exact rank, band, and the cheapest competitor.'),
    term('Company coverage', 'A company-wide moat: the single-crew moat is run for each selected crew (ranked against the full field, 700&nbsp;mi reach, clipped to US land) and unioned. Pick <b>Company&nbsp;A</b>; a price-tier chip isolates a band, or check crews individually. Each cell is colored by the <b>best-ranked</b> selected crew there using the same red→emerald gradient, so green corridors mark where at least one crew is competitive. Add a <b>Company&nbsp;B</b> for two-company mode: cells where only one company is competitive tint toward that company’s hue (A = sky blue, B = magenta), strongest where that company is top-10 and the other has no top-20 presence; cells where both or neither compete keep the plain gradient. Options: include the hypothetical DDL (assign it to A or B), and show all dots vs only analyzed crews. Hover a crew row to light up its own footprint.'),
    term('Rate desert', 'A CONUS grid (~70&nbsp;mi cells) showing the average rate of the cheapest <b>15</b> crews still available after PL thinning at each location. <b>Teal</b> = cheap field; <b>orange</b> = “desert” where only expensive crews remain. Most meaningful at PL3+ (or a heavier filter); at PL&nbsp;None there is nothing to thin. Hover a cell for avg / lowest / highest surviving rate. Crew dots keep their rate-tier colors here (smaller, with a dark edge): a dot is one crew’s own rate, the surface the going rate around it — the legend can switch them to gray. Under the moat, coverage, cushion and sweep the dots are gray, because those surfaces color by rank, not rate. (Uses point-local thinning — see Methodology.)'),
    term('Zones', 'A boundary layer, in the <b>Layers</b> group with Wildfires and Alerts. It still cannot share the map with Moat, Coverage or Rate desert (their shapes would lie on top of each other), so turning one on turns the other off and a message says so. Outlines crew markets, with two views (segmented control, top-right). <b>GACC regions</b> (default) draws one clean outline per Geographic Area Coordination Center (10 regions); clicking a region <b>auto-filters</b> the crew list to it (popup “Show all crews” clears it). <b>Dispatch centers</b> draws all 133 NIFC dispatch boundaries; clicking one shows its stats with an opt-in “Filter list to zone.” Both popups show crew count, company count, avg/min/max rate, and the cheapest crew.'),

    sub('Informational layers (independent toggles · never affect ranking)'),
    term('Wildfires', 'Live fire points loaded on demand via the Wildfires toggle, merging two ArcGIS feeds into one styled, filterable layer: NIFC <code>USA_Wildfires</code> current incidents (icon sized by acreage) plus WFIGS incidents reported in the last 24h (shown with the “new start” icon, deduped against the current feed by IrwinID). Click a point for name, size, containment, and cause; clicking a fire also opens an Incident ranking at that location — <b>the map then shows only that fire’s 30 lowest-cost crews</b>, a message and the note above the legend say so, and <b>Clear incident</b> (or <kbd>Esc</kbd>) brings every crew back. Turning Wildfires off clears an incident that was started from a fire.'),
    term('Fire filters', 'A drawer that narrows <b>both</b> fire feeds server-side at once: name, incident type (Wildfire / Prescribed / Complex), cause, containment, “new fires only,” minimum size (log slider), and state / GACC checklists. The footer shows the deduped “showing&nbsp;X of&nbsp;Y.” The <b>Filters</b> button appears under the toolbar while Wildfires is on; opening the filters (<kbd>F</kbd>) with the layer off turns the layer on.'),
    term('Alerts', 'NWS active watches / warnings / advisories polygons, colored by CAP severity (Extreme→deep red, Severe→orange, Moderate→amber, Minor→sky, Unknown→slate). An alert-type filter (All / Red&nbsp;Flag / Wind) appears while it is on. Purely informational.'),
    term('Transportation overlay', 'A fixed, subtle interstate-roads reference (Esri Transportation), always on, drawn above the basemap and beneath the analytics/markers. Not toggleable; opacity fixed at 0.25.'),
    term('Basemap / theme', 'Light (default) uses an Esri World&nbsp;Topo raster basemap; dark uses an Esri “World Navigation (Dark)” vector basemap. Toggle with the sun/moon button or <code>T</code>.'),

    sub('Hypothetical placement'),
    term('Hypothetical DDL', 'A standalone what-if crew. Open Hypo&nbsp;DDL, set a rate (default $60 ≈ field median), and drop it anywhere. It becomes a real crew object — exact NICC cost, a global rate rank, its own tier color — and is fully included in incident, competitive-radius, moat, coverage, and rate-desert analysis. Select it to analyze it like any real crew; <b>Remove</b> restores the real field. Re-rating or re-placing recomputes everything instantly.'),

    sub('Compare &amp; Planner'),
    term('Compare years', 'A read-only FY2025 → FY2026 comparison. <b>Companies are compared by rate ladder, not by crew ID</b>: each company’s rates are sorted in each year and set side by side — the average of its cheapest third, its median and the average of its priciest third — plus how many of its crews sit in the field’s cheapest quarter. Click a company for its ladder chart. A crew ID is a contract slot a company re-uses: of the 721 IDs in both years only 273 are still at the same home base (448 moved, 325 of them more than 100 miles), so the <b>Crew IDs</b> tab lists those first and marks the rest as re-used. Entered / exited IDs and a zone roll-up (each zone’s median rate) complete it. While it is on, the map dots are replaced by a delta layer (green = cheaper, red = pricier — only for IDs at the same company and base; small gray = re-used ID, ring = entered, gray ghost = exited) and the dispatch-center Zones view is tinted by each zone’s median-rate change. It never feeds any ranking.'),
    term('Rate ladder', 'A group’s hourly rates in ascending order. Two ladders are compared by position — cheapest with cheapest, priciest with priciest — so it does not matter which crew ID carries which rate. “IDs re-issued” marks a company whose crew IDs changed, on average, at least twice as much as its ladder did (and at least $1): the company handed its IDs different rates, and a by-ID reading would overstate the change.'),
    term('Planning workspace', 'The Planner (<kbd>P</kbd>) is organised by three questions, one on screen at a time. <b>What should it charge?</b> is the <b>Rate sweep</b> — rate headroom plus the map as the rate moves — with <b>Margin</b> (the external-threat cushion) as a second view. <b>Where could it be based?</b> is the candidate finder. <b>Does it add new ground?</b> is redundancy, for one crew or for every crew in a company. All four tools run through the same ranking engine. Under the crew’s name the panel says in how many map cells it is top-20 right now; when that is zero, the map views are empty at its current rate and it says so. Who the crew competes as, and the test settings, are one line each with a <b>change</b> link. A hypothetical crew is priced, moved and removed in the panel itself. The <b>subject</b> is the selected real crew or the hypothetical DDL. The <b>scenario</b> sets who else is in the field: <b>New co.</b> scores the subject against the unmodified market; <b>Add</b> treats the crews ticked in the Coverage panel as its company (exempt from thinning); <b>Replace</b> also removes the crews you mark as replaced.'),
    term('Candidate finder', 'Tests the nearest real DDP sites: for each one, a rate grid is run on ~100 sample points within the radius you set (350&nbsp;mi to start with, the rate sweep’s distance) and the highest grid rate that still makes the band is its headroom (never invented points), and labels each <b>Premium</b> (holds the band high up the rate grid), <b>Volume</b> (only strong when cheap) or <b>Balanced</b>. Rows and map dots are linked.'),
    term('Redundancy', 'How much of the subject’s competitive footprint (top-20 cells) is <b>new reach</b> versus <b>overlap</b> with the company selection — or, in Company audit mode, the same question for every crew in the selection, most redundant first.'),
    term('External-threat cushion', 'For each cell the subject holds (rank ≤ 20): the $/day gap to the best competitor from a <b>different company</b>. Warm = thin or contested, sky = safest. It measures how safely a cell is held, not what it is worth. In an Add or Replace scenario the company crews in scope also count as the subject’s own side, not as threats.'),
    term('Rate sweep', 'The one rate tool (the separate Rate optimizer was folded into it on 2026-11-29). It raises and lowers the subject’s rate across a band and, at every step, ranks it in each cell of its map — the 350&nbsp;mi moat lattice. It reports the <b>rate headroom</b>: the highest swept rate at which the crew still lands in the chosen band (top-5 / 10 / 20) in at least your share of those cells, and how far that is above or below its current rate; a rate table gives the band shares at each step. It also maps each held cell’s fate — <b>retained</b>, <b>inherited</b> by a same-company crew, <b>lost</b> or <b>gained</b> — and flags <b>cliffs</b> (a step that drops more than the noise threshold of competitive area) and the competitor crossed. Changing the band or the share re-reads a finished sweep at once. The old optimizer sampled 200&nbsp;mi around the base, where the same test read about $1.50 higher; headroom figures from before the merge are not comparable.'),
    term('Run context chips', 'Every result and legend carries small chips — year, PL (or sit-rep), domain — recording what it was computed under. If you change the year or PL afterwards the result stays on screen with an orange “settings changed since this run” note until you re-run.'),

    sub('Experimental / review-only (IMSR live data)'),
    term('IMSR live data', 'An optional, clearly-labeled integration of the daily NIFC Incident Management Situation Report (IMSR), behind a master switch (currently <b>enabled for review</b>). It is <b>unverified review data</b> and <b>never</b> changes ranking, NICC math, or crew membership. It supplies three additive surfaces below, each of which fails safe to “nothing shown.”'),
    term('IMSR PL tint', 'In the GACC-regions zone view, each region is shaded by its IMSR preparedness level (PL1 blue … PL5 red) with a small legend; regions the report gives no level for are gray (“no data”), and an “Nd old” flag appears on the legend and popups if the report is stale (older than 1 day). GACC popups add a review-tagged “IMSR PL” line.'),
    term('Sit-rep thinning (experimental)', 'A “Thinning” toggle (<b>PL</b> | <b>Sit-rep</b>) on the PL bar. Sit-rep derives the keep-fraction from IMSR national crew totals instead of the PL preset. It is an <b>untuned heuristic</b>, review-only. It is only selectable when today’s report carries national crew totals; with stale or missing data the option is disabled (with the reason shown) and the PL preset stays in force. While it is on, the PL preset and intensity slider are locked and every label reads “sit-rep”.'),
    term('IMSR incident debug', 'When you click a wildfire that <b>exactly</b> matches an IMSR incident for the current day, the incident panel shows a small review-only block (IMSR crews / engines / personnel), labeled “not app truth.” It never affects the ranking.'),

    sub('Reference'),
    term('Keyboard', '<code>I</code> incident · <code>H</code> hypo DDL · <code>P</code> planner · <code>/</code> search · <code>Z</code> zones · <code>M</code> moat · <code>C</code> coverage · <code>D</code> desert · <code>X</code> compare · <code>Y</code> contract year · <code>W</code> wildfires · <code>A</code> alerts · <code>F</code> fire filters · <code>T</code> theme · <code>?</code> this help · <code>Esc</code> cancel/close. In the crew list: <code>↑</code> <code>↓</code> move, <code>Enter</code> opens the crew.'),

    /* ===================== METHODOLOGY ===================== */
    section('Methodology', 'How the numbers are produced, and how to read the map.'),

    term('What the map answers', 'For a given fire location and national readiness level: which crews are the cheapest to dispatch there, and where does each crew or company hold a durable cost advantage. Two crew facts drive everything — the hourly <b>rate</b> (which fixes the labor cost and the rate ranking) and the home <b>DDP</b> (which fixes travel distance).'),
    term('The cost model', 'A crew’s cost at a point is its fixed <code>base_cost</code> (rate × 20 × 14 × 8) plus round-trip travel <code>(rate × 20 ÷ 50) × distance × 2</code>, where distance is straight-line haversine air miles. So cost rises with both rate and distance: a crew’s standing is local. <b>Global rank</b> is the pure rate ordering within the active contract year (1–802 in FY2025, 1–880 in FY2026); a crew’s <b>situational rank</b> at a point is the NICC-cost ordering of the available field there.'),
    term('Availability — two thinning models', 'PL thinning has two forms. <b>Global</b> thinning (by each crew’s own rate) drops the cheapest (1−keep) of the field regardless of location and powers <b>every ranking view</b>; because the survivors are point-independent, ranking them by cost-to-point is not circular. <b>Point-local</b> thinning (by cost to the specific point) is used <b>only</b> by the rate desert, as a per-location market-structure lens. Point-local thinning is deliberately <b>not</b> used for ranking — it would delete exactly the crews that beat a subject there and false-rank an expensive crew #1. One function computes the effective keep-fraction (preset × intensity slider), so all views thin identically.'),
    term('Model D — one shared field', 'The selected crew is treated as the hypothesis (“if I dispatch THIS crew here”) and is exempt from thinning; competitors are thinned around it. The moat, the dropped-incident table, and the competitive-radius sim all consume this one field, so a crew’s <b>moat rank at a point equals its incident rank there</b>. Without it, a locally-cheap crew would thin itself out of a table ranked around a different subject — the “moat says #1, incident says gone” contradiction this design avoids. With no crew selected, the whole field is thinned literally.'),
    term('Reading the moat &amp; coverage', 'A rank→strength curve anchors rank&nbsp;1 = 1.0, rank&nbsp;10 = 0.70, rank&nbsp;20 = 0.35, fading to 0 by rank&nbsp;40; the five-stop color and the hover wording both track these cutoffs. “Competitive” means top-20 (the useful band); “strong” means top-10. The single-crew moat reaches 350&nbsp;mi and is land-masked. Coverage reuses the identical per-crew math, reaches 700&nbsp;mi, clips to US land, and unions by best (max) strength. Two-company coloring only re-tints one-sided cells; both/neither cells stay on the plain gradient, so coverage reads as the moat first.'),
    term('Reading the rate desert', `Per cell, ${DESERT_CONFIG.samplesPerCell} sub-points (a 2×2 grid) are sampled, the field is thinned point-locally at each, the cheapest 15 survivors’ rates are averaged, and those are averaged across the sub-points. Color runs teal→orange across roughly $58–$64 (contrast around the ~$61 median). Higher PL removes more cheap crews, so deserts widen.`),
    term('Scenario tools', 'Competitive radius samples ~100 points on a sunflower grid (US-land points only), buckets ranks into exclusive bands, flags threats (beat you ≥30% of points), and solves the tie rate vs the #1 threat exactly. Rate sensitivity re-runs the radius sim at a test rate; its “new global rank” excludes the subject’s own current self so a raise isn’t counted against the new rate. The hypothetical DDL is injected as a real crew so it competes everywhere — its rank/color fields are display-only; all math keys off its rate and location.'),
    term('Interpreting colors &amp; ranks', 'Colors and ranks are about price competitiveness, not quality, contract status, or guaranteed availability. Being #1 is a diagnostic; the operational goal is the top-10/top-20 band. Skipped numbers in the incident table are expected (unreachable crews are hidden, not renumbered). Sweep PL up and down to see how a more committed field reshapes each crew’s advantage.'),
    term('Layers of logic — what’s trusted vs not', '<b>Production (drives ranking):</b> NICC cost, global/situational rank, PL thinning, the Model-D field, and the moat / coverage / desert / zones / incident / competitive-radius / rate-sensitivity / hypothetical-DDL tools. <b>Informational only (never affects ranking):</b> wildfires, weather alerts, the transportation overlay, and the basemap. <b>Review-only / experimental / additive (IMSR):</b> the PL tint, sit-rep thinning, and incident debug block — unverified, removable, and fail-safe; the master switch is currently on for review. <b>Debug-only:</b> the console helper <code>__moatAudit(lat,lng)</code> cross-checks moat vs incident rank, and on-map sample dots appear only with <code>?debugDots</code> in the URL.'),
    term('Limitations &amp; caveats', 'Distances are straight-line air miles, not road miles or drive time; travel cost and mobilization time are a 50&nbsp;mph approximation plus a flat 3h buffer. PL keep-fractions are modeling assumptions, not live availability, and the intensity slider is a what-if (the only data-driven option, sit-rep, is unverified). The US land mask is a simplified outline (the Great Lakes count as land), so desert/coverage cells can clip slightly. Tier colors are fixed dollar bands and encode none of quality, contract status, or real availability. GACC membership is computed by point-in-polygon against the dispatch-zone geometry (more accurate than the raw <code>disp_unit_id</code>, which misfiled ~17% of edge crews). IMSR surfaces reflect the report’s source date; if older than a day they are flagged stale, and every IMSR accessor fails safe to “nothing shown.”'),
  ];

  $('glossary-body').innerHTML = html.join('');
}

function capitalize(s) { return s.charAt(0).toUpperCase() + s.slice(1); }

/* ============================================================
   Home company + company panel (2026-11-15, from the UI v2 preview)
   The company the map is run for (Torres Contracting by default; any company panel offers
   "Set as home"). Matched across contract years by a normalised key, because FY2025 says
   "Torres Contracting" and FY2026 "Torres Contracting, Inc.". Display only: it marks crews
   (violet), opens a summary panel and pre-fills Coverage. It never feeds a ranking.
   ============================================================ */
const HOME_DEFAULT = 'torres contracting';
const ICON_HOME = '<svg class="i" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 10.5 12 3l9 7.5"/><path d="M5 9.5V21h14V9.5"/><path d="M10 21v-6h4v6"/></svg>';
const ICON_CHEV_R = '<svg class="i" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9 18 6-6-6-6"/></svg>';
let homeKey = lsGet(HOME_LS) || HOME_DEFAULT;
let companyOpenName = null;     // company shown in the company panel, or null

function companyKey(name) {
  return String(name || '').toLowerCase().replace(/[.,]/g, ' ')
    .replace(/\b(inc|llc|l l c|co|corp|corporation|ltd|company)\b/g, ' ').replace(/\s+/g, ' ').trim();
}
function homeCompanyName() {
  for (const c of DATA.crews) if (!c.hypo && companyKey(c.company) === homeKey) return c.company;
  return null;
}
function isHomeCrew(c) { return !!c && !c.hypo && companyKey(c.company) === homeKey; }
/* "Torres Contracting, Inc." → "Torres Contracting" (legal suffix dropped, nothing else). */
function plainCompany(name) { return String(name || '').replace(/,?\s*\b(inc|llc|l\.l\.c|corp|ltd)\b\.?\s*$/i, '').trim() || name; }
function medianOf(vals) {
  const v = vals.slice().sort((a, b) => a - b), n = v.length;
  return !n ? null : n % 2 ? v[(n - 1) / 2] : (v[n / 2 - 1] + v[n / 2]) / 2;
}
function companyFacts(name) {
  const crews = DATA.crews.filter(c => !c.hypo && c.company === name).sort((a, b) => a.rate - b.rate || a.rank - b.rank);
  if (!crews.length) return null;
  const tiers = { green: 0, yellow: 0, orange: 0, red: 0 };
  for (const c of crews) tiers[c.color]++;
  return {
    name, crews, best: crews[0], tiers,
    zones: new Set(crews.map(c => c.hucc_code || c.hucc)).size,
    min: crews[0].rate, max: crews[crews.length - 1].rate,
    median: medianOf(crews.map(c => c.rate)),
    fieldMedian: medianOf(DATA.crews.filter(c => !c.hypo).map(c => c.rate)),
    agreement: (crews.find(c => c.agreement) || {}).agreement || null,
  };
}

function renderHomeCard() {
  const card = $('home-card');
  if (!card) return;
  const name = homeCompanyName();
  const keyLine = $('map-key-home');
  if (keyLine) {
    keyLine.hidden = !name;
    if (name) keyLine.innerHTML = `<span class="ldot ring"></span><span>Ringed dot = <b>${esc(plainCompany(name))}</b> (home company)</span>`;
  }
  if (!name) { card.hidden = true; return; }
  const f = companyFacts(name);
  card.innerHTML = `<span class="hc-ic">${ICON_HOME}</span>
    <span class="hc-main"><span class="hc-eyebrow">Home company</span><span class="hc-name">${esc(plainCompany(name))}</span>
      <span class="hc-meta">${f.crews.length} crew${f.crews.length === 1 ? '' : 's'} · ${fmtRate(f.min)}${f.max !== f.min ? '–' + fmtRate(f.max) : ''}/hr</span></span>
    <span class="hc-go">${ICON_CHEV_R}</span>`;
  card.title = `Open ${name}: its crews, rates and company tools`;
  card.setAttribute('aria-label', `Home company: ${name}, ${f.crews.length} crews, rates from ${fmtRate(f.min)}. Open its panel.`);
  card.hidden = false;
}
function setHomeCompany(name) {
  homeKey = companyKey(name);
  lsSet(HOME_LS, homeKey);
  renderHomeCard();
  applyFiltersAndRender();          // list accents + map rings (icons are rebuilt by the filter pass)
  renderRateHist();
  if (companyOpenName) renderCompanyPanel();
  toast(`${name} is now the home company — its crews are marked in violet on the map and in the list.`, { kind: 'ok' });
}

function openCompany(name) {
  if (!name) return;
  companyOpenName = name;
  renderCompanyPanel();
  revealPanel('company-panel');
}
function closeCompany() { companyOpenName = null; closePanel('company-panel'); }
/* Open the Coverage overlay on a company (optionally against a second one), all crews ticked. */
function openCoverageFor(a, b) {
  coverageCompanyA = a; coverageCompanyB = b || null;
  syncCoverageSelectionDefault();
  if (STATE.activeOverlay !== 'coverage') toggleCoverage();
  else { renderCoveragePanel(); refreshCoverageDots(); startOrClearCoverage(); }
  revealPanel('coverage-panel');
}
function companyListFiltered(name) { return STATE.searchQuery.trim().toLowerCase() === String(name).toLowerCase(); }
function renderCompanyPanel() {
  const panel = $('company-panel');
  const f = companyOpenName && companyFacts(companyOpenName);
  if (!f) { closeCompany(); return; }
  const home = companyKey(f.name) === homeKey;
  const hname = homeCompanyName();
  const filtered = companyListFiltered(f.name);
  const ts = ['green', 'yellow', 'orange', 'red'];
  const selId = STATE.selectedCrew ? STATE.selectedCrew.id : null;
  const dMed = f.median - f.fieldMedian;
  panel.classList.toggle('is-home', home);
  panel.innerHTML = `
    <div class="panel-head">
      <div>
        <div class="co-eyebrow">${home ? 'Home company' : 'Company'} · ${YEARS[STATE.year].label}</div>
        <div class="panel-title">${esc(f.name)}</div>
        <div class="panel-sub">${f.crews.length} crew${f.crews.length === 1 ? '' : 's'} · ${f.zones} dispatch zone${f.zones === 1 ? '' : 's'}${f.agreement ? ` · agreement ${esc(f.agreement)}` : ''}</div>
      </div>
      <div class="panel-head-btns">
        <button class="panel-min" data-min title="Minimize">–</button>
        <button class="panel-close" data-pc="company-panel" title="Close (Esc)">×</button>
      </div>
    </div>
    <div class="panel-body">
      <div class="kv-grid">
        <div class="kv"><span class="kv-label">Lowest rate</span><span class="kv-val big">${fmtRate(f.min)}</span><span class="hint">${esc(f.best.id)} · rate rank #${f.best.rank}</span></div>
        <div class="kv"><span class="kv-label">Highest rate</span><span class="kv-val big">${fmtRate(f.max)}</span><span class="hint">${f.max === f.min ? 'all crews at one rate' : `spread ${fmtRate(f.max - f.min)}`}</span></div>
        <div class="kv"><span class="kv-label">Median rate</span><span class="kv-val">${fmtRate(f.median)}</span><span class="hint">${Math.abs(dMed) < 0.005 ? 'at' : fmtRate(Math.abs(dMed)) + (dMed > 0 ? ' above' : ' below')} the field median (${fmtRate(f.fieldMedian)})</span></div>
        <div class="kv"><span class="kv-label">Crews by rate tier</span>
          <div class="tierbar" style="margin-top:6px">${ts.filter(t => f.tiers[t]).map(t => `<i style="flex:${f.tiers[t]};background:var(--${t})"></i>`).join('')}</div>
          <div class="tierkey">${ts.map(t => `<span title="${esc(TIERS[t].label)}"><span class="tdot" style="background:var(--${t})"></span>${f.tiers[t]}</span>`).join('')}</div></div>
      </div>
      <div class="btn-row">
        <button class="btn btn-sm${filtered ? ' active' : ''}" data-co="list" data-toggle title="Filter the crew list and the map to this company (uses the search box)">${filtered ? 'Showing only these crews' : 'Show only these crews'}</button>
        <button class="btn btn-sm" data-co="coverage" title="Open the Coverage overlay with this company's crews selected">Coverage map</button>
        ${!home && hname ? `<button class="btn btn-sm" data-co="vs" title="Coverage with ${esc(hname)} as company A and this company as company B">Coverage vs ${esc(plainCompany(hname))}</button>` : ''}
        ${!home ? `<button class="btn btn-sm" data-co="sethome" title="Mark this company's crews on the map and in the list, and open it from the Home card">Set as home</button>` : ''}
      </div>
      <div class="section">
        <div class="section-title"><span>Crews · lowest rate first</span><span class="filter-readout">${f.crews.length}</span></div>
        <table class="dtable co-crews">
          <thead><tr><th>Crew</th><th>Dispatch zone</th><th class="num">Rate</th><th class="num">Rank</th></tr></thead>
          <tbody>${f.crews.map(c => `<tr class="clickable${c.id === selId ? ' me' : ''}" data-id="${esc(c.id)}" tabindex="0">
            <td><span class="tdot" style="background:var(--${c.color})"></span>${esc(c.id)}</td>
            <td class="t-company">${esc(c.hucc_name || c.hucc)}</td>
            <td class="num">${fmtRate(c.rate)}</td><td class="num">#${c.rank}</td></tr>`).join('')}</tbody>
        </table>
        <div class="hint" style="margin-top:6px">Rank is the rate rank in ${YEARS[STATE.year].label} (1 = lowest rate). Click a crew to open it.</div>
      </div>
    </div>`;
  panel.hidden = false; dockNote(panel.id);
  wireMinimize(panel);
  el('[data-pc]', panel).addEventListener('click', () => closeCompany());
  panel.querySelectorAll('[data-co]').forEach(b => b.addEventListener('click', () => companyTool(b.dataset.co, f)));
  const open = (tr) => { const c = tr && DATA.byId[tr.dataset.id]; if (c) selectCrew(c, { fly: true }); };
  const tb = el('.co-crews tbody', panel);
  tb.addEventListener('click', (e) => open(e.target.closest('tr[data-id]')));
  tb.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(e.target.closest('tr[data-id]')); } });
}
function companyTool(tool, f) {
  if (tool === 'list') {
    const on = companyListFiltered(f.name);
    const s = $('search');
    s.value = on ? '' : f.name; STATE.searchQuery = s.value; $('search-clear').hidden = !s.value;
    applyFiltersAndRender();
    if (!on) MapView.fitToCrews(f.crews);
    renderCompanyPanel();
  } else if (tool === 'coverage') openCoverageFor(f.name, null);
  else if (tool === 'vs') openCoverageFor(homeCompanyName() || f.name, homeCompanyName() ? f.name : null);
  else if (tool === 'sethome') setHomeCompany(f.name);
}

/* ============================================================
   Rate histogram (sidebar) — from the UI v2 preview, simplified
   One column per $1 of hourly rate, as tall as the number of crews in it (linear scale,
   so heights can be compared), stacked in the tier colours. Columns outside the selected
   range fade. It sits exactly above the slider, so a handle points at the bar it cuts.
   A violet foot marks the dollars where the home company has crews. Display only.
   ============================================================ */
function renderRateHist() {
  const box = $('rate-hist');
  if (!box || !DATA.crews || !DATA.crews.length) return;
  const field = DATA.crews.filter(c => !c.hypo);
  const lo = RATE_BOUNDS.min, hi = RATE_BOUNDS.max;
  const nb = Math.max(1, Math.round(hi - lo));
  const ts = ['green', 'yellow', 'orange', 'red'];
  const bins = Array.from({ length: nb }, () => ({ n: 0, home: 0, green: 0, yellow: 0, orange: 0, red: 0 }));
  for (const c of field) {
    const b = bins[Math.min(nb - 1, Math.max(0, Math.floor(c.rate - lo)))];
    b.n++; b[c.color]++; if (isHomeCrew(c)) b.home++;
  }
  // One height scale for both years as well as one axis: the tallest $1 bar of EITHER year
  // is full height, so the two years' charts can be compared bar for bar.
  let max = 1;
  for (const y in DATA.crewsByYear) {
    const n = new Array(nb).fill(0);
    for (const c of DATA.crewsByYear[y]) n[Math.min(nb - 1, Math.max(0, Math.floor(c.rate - lo)))]++;
    max = Math.max(max, ...n);
  }
  const H = 44;
  const fmin = STATE.rateFilter.min, fmax = STATE.rateFilter.max;
  const hname = homeCompanyName();
  const cols = bins.map((b, i) => {
    const a = lo + i, out = a + 1 <= fmin || a > fmax;
    const h = b.n ? Math.max(2, b.n / max * H) : 0;
    const segs = ts.filter(t => b[t]).map(t => `<i style="height:${(h * b[t] / b.n).toFixed(1)}px;background:var(--${t})"></i>`).join('');
    const tip = `$${a}–$${a + 1}/hr · ${b.n} crew${b.n === 1 ? '' : 's'}${b.home && hname ? ` · ${b.home} of ${plainCompany(hname)}` : ''}`;
    return `<div class="rh-bin${out ? ' out' : ''}${b.home ? ' home' : ''}" title="${esc(tip)}">${segs}</div>`;
  }).join('');
  const med = medianOf(field.map(c => c.rate));
  const pos = (v) => ((v - lo) / (hi - lo || 1) * 100).toFixed(2);
  // Tier strip under the bars: the four rate tiers at their true dollar positions, so the
  // colours of the bars, the chips below and the map dots are read off one scale.
  let from = lo;
  const strip = ts.map(t => {
    const to = Math.min(hi, Math.max(from, TIERS[t].max)), w = (to - from) / (hi - lo || 1) * 100;
    const seg = w > 0 ? `<i style="width:${w.toFixed(3)}%;background:var(--${t})" title="${esc(TIERS[t].label)}"></i>` : '';
    from = to;
    return seg;
  }).join('');
  box.innerHTML = cols + `<div class="rh-tiers">${strip}</div>` + (med != null ? `<div class="rh-med" style="left:${pos(med)}%"></div>` : '');
  if ($('rf-median')) $('rf-median').textContent = med != null ? `median ${fmtRate(med)}` : '';
  const axis = $('rf-axis');
  if (axis) {
    const step = hi - lo > 24 ? 10 : 5;
    let html = '';
    for (let v = Math.ceil(lo / step) * step; v <= hi; v += step) html += `<span style="left:${pos(v)}%">$${v}</span>`;
    axis.innerHTML = html;
  }
}

/* ============================================================
   Field card: what the PL setting does to the field, in crews
   ============================================================ */
function fillPlShares() {
  document.querySelectorAll('[data-pl-pct]').forEach(n => {
    const cfg = PL_CONFIG[n.dataset.plPct];
    if (cfg) n.textContent = Math.round(cfg.keepFraction * 100) + '%';
  });
}
/* Same arithmetic as the engine's global thinning (thinFieldGlobal drops the cheapest
   floor(n × (1 − keep)) crews). With a crew selected that crew is always kept and the
   others are thinned around it, so a ranking can differ by one — the title says so. */
function updatePlField(previewSlider = STATE.plSlider) {
  const out = $('pl-field-n');
  if (!out || !DATA.crews) return;
  const n = DATA.crews.length;
  const keep = effectiveKeepFraction(STATE.plKey, previewSlider);
  const left = keep >= 1 ? n : n - Math.floor(n * (1 - keep));
  out.textContent = left.toLocaleString();
  $('pl-field-total').textContent = n.toLocaleString();
  $('pl-meter-fill').style.width = (n ? left / n * 100 : 100) + '%';
  $('pl-field-out').textContent = left < n ? `${(n - left).toLocaleString()} lowest-cost set aside` : 'nobody set aside';
  $('pl-field').title = `${left} of ${n} crews are treated as available${left < n ? `; the ${n - left} lowest-cost crews are assumed committed elsewhere` : ''}. A crew you select is always kept, and the others are thinned around it.`;
}

/* ============================================================
   Help tips (2026-11-15) — a short methodology note on a few controls
   Shown on hover (after a pause) and on keyboard focus; the underlined terms also open
   on click / tap. One small box, placed next to its control, never interactive, gone on
   Esc, on leaving, or when the control is used. Text is condensed from the glossary.
   ============================================================ */
const TIPS = {
  year:      { h: 'Contract year', k: 'Y', t: 'Each contract year is its own field of crews with its own rates and ranks (FY2025: 802 crews · FY2026: 880). Switching re-ranks everything on the new field; an incident pin is kept.' },
  rate:      { h: 'Hourly rate', t: 'Bars count crews per $1 of hourly rate. Colours are fixed dollar tiers: green under $59.50, yellow to $61, orange to $63, red $63 and up. Drag the handles to list and map only that rate range. Colour is price, not quality.' },
  pl:        { h: 'Preparedness level', t: 'Simulates other fires drawing crews away. A higher PL keeps less of the field: None 100% · PL2 ≈90% · PL3 ≈70% · PL4 ≈43% · PL5 ≈18%. The lowest-rate crews go first, which opens the field for pricier crews near a fire. Every ranking and overlay uses it.' },
  intensity: { h: 'Filter intensity', t: 'Adds filtering on top of the PL preset. Left is the preset as it is; dragging right keeps less of the field, down to 40% of the preset’s share. A what-if, not data.' },
  thinning:  { h: 'Thinning source', t: 'PL uses the preset above. Sit-rep (experimental) takes the share of crews still available from today’s IMSR national totals instead; it can only be chosen when today’s report carries them.' },
  planner:   { h: 'Planner', k: 'P', t: 'Three questions about a selected crew or a hypothetical one: what should it charge, where could it be based, and does it add new ground for its company. One question shows at a time; nothing is computed until you press its button.' },
  hypo:      { h: 'Hypothetical DDL', k: 'H', t: 'Place a what-if crew at any point and rate. It joins the field as a real competitor in every ranking and overlay until you remove it.' },
  zones:     { h: 'Zones', k: 'Z', t: 'Outlines the 10 GACC regions or the 133 dispatch-center boundaries. Click one for its crew count and rates; a GACC click also filters the crew list to it. Cannot be shown together with Moat, Coverage or Rate desert.' },
  moat:      { h: 'Moat', k: 'M', t: 'Where the selected crew ranks top-10 or top-20 against the available field, cell by cell, within 350 mi. Green = comfortably top-10, red = rank 40 or worse. Select a crew first.' },
  coverage:  { h: 'Company coverage', k: 'C', t: 'The moat of a whole company: each selected crew’s footprint (700 mi reach) combined, coloured by the best-ranked crew in each cell. Add a second company to see who holds which ground.' },
  desert:    { h: 'Rate desert', k: 'D', t: 'The average rate of the 15 cheapest crews still available at each place after PL thinning. Teal = cheap field, orange = only expensive crews remain. Most useful at PL3 or higher.' },
  compare:   { h: 'Compare years', k: 'X', t: 'Read-only FY2025 → FY2026 comparison. Companies are compared by rate ladder — cheapest third, median, priciest third — not by crew ID, because a company re-uses its IDs across bases and rates. It never feeds a ranking.' },
};
function wireTips() {
  const tip = document.createElement('div');
  tip.id = 'app-tip'; tip.className = 'app-tip'; tip.setAttribute('role', 'tooltip'); tip.hidden = true;
  document.body.append(tip);
  let timer = null, shown = null, hovered = null, byKeyboard = false;
  const hide = () => {
    clearTimeout(timer); timer = null;
    if (shown) shown.removeAttribute('aria-describedby');
    shown = null; byKeyboard = false; tip.hidden = true;
  };
  const show = (node, viaKeyboard = false) => {
    const d = TIPS[node.dataset.tip];
    if (!d || !document.contains(node)) return;
    clearTimeout(timer); timer = null;
    if (shown && shown !== node) shown.removeAttribute('aria-describedby');
    shown = node; byKeyboard = viaKeyboard;
    tip.innerHTML = `<div class="tip-h"><span>${d.h}</span>${d.k ? `<kbd>${d.k}</kbd>` : ''}</div><div class="tip-t">${d.t}</div>`;
    tip.hidden = false;
    node.setAttribute('aria-describedby', 'app-tip');
    // below the control, kept on screen; above it when there is no room below
    const r = node.getBoundingClientRect(), w = tip.offsetWidth, h = tip.offsetHeight, vw = window.innerWidth, vh = window.innerHeight;
    const left = Math.max(8, Math.min(vw - w - 8, r.left + r.width / 2 - w / 2));
    const top = r.bottom + 8 + h <= vh - 8 ? r.bottom + 8 : Math.max(8, r.top - 8 - h);
    tip.style.left = Math.round(left) + 'px'; tip.style.top = Math.round(top) + 'px';
  };
  document.addEventListener('pointerover', (e) => {
    if (e.pointerType === 'touch') return;
    const n = e.target.closest ? e.target.closest('[data-tip]') : null;
    if (n === hovered) return;
    hovered = n;
    if (shown && shown !== n && !byKeyboard) hide();
    clearTimeout(timer); timer = null;
    if (n && n !== shown) timer = setTimeout(() => { if (hovered === n) show(n); }, 480);
  });
  document.documentElement.addEventListener('pointerleave', () => { hovered = null; if (!byKeyboard) hide(); });
  document.addEventListener('focusin', (e) => {
    const n = e.target.closest ? e.target.closest('[data-tip]') : null;
    if (n && n.matches(':focus-visible')) show(n, true);
  });
  document.addEventListener('focusout', (e) => { if (shown && e.target === shown) hide(); });
  // an underlined term has no other job: a click / tap opens (or closes) its note.
  // Any other control is being USED — get the note out of the way.
  document.addEventListener('click', (e) => {
    const n = e.target.closest ? e.target.closest('[data-tip]') : null;
    if (n && n.classList.contains('tip-term')) { if (shown === n) hide(); else show(n, true); return; }
    if (shown) hide();
  }, true);
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || !shown) return;
    if (byKeyboard) { e.stopPropagation(); e.preventDefault(); }   // dismiss the note only; a hover note never eats the key
    hide();
  }, true);
  window.addEventListener('scroll', hide, true);
  window.addEventListener('resize', hide);
}

/* ============================================================
   Boot — last statement in the module on purpose (see note above init()).
   ============================================================ */
init().catch((err) => {
  console.error('[boot] failed:', err);
  showError('App failed to start', `${err && err.message ? err.message : err}. Reload to retry.`);
});
