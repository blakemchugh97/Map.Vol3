/* ============================================================
   ui.js — entry point. Sidebar, panels, filters, modes,
   glossary, theme. Wires DOM <-> map.js <-> dispatch.js.
   ============================================================ */

import {
  STATE, DATA, YEARS, PL_CONFIG, PL_SLIDER, HYPO_CONFIG, RATE_BOUNDS, ZONE_SIM,
  MOAT_CONFIG, DESERT_CONFIG, TIERS, WATCHES_CONFIG, effectiveKeepFraction, tierForRank,
  setKeepFractionOverride, keepLabel, NICC, TIER_ORDER,
} from './config.js';
import {
  rankIncident, runZoneSimulation, rateSensitivity, breakevenRate,
  makeRateVariant, baseCostFor, zoneStats, gaccStats, selectCoverageCrews,
  auditMoatPoint, pointInGeometry, runChunked, bandScore, haversine,
  fieldAvailability, thinFieldGlobal, isUSLand,
} from './dispatch.js';
import {
  composeScenarioField, evalPlacement,
  premiumViability, candidateSites, nearestSites, crewCompetitiveCells,
  redundancyFold, rankLimitsAt, shareAtRate, limitRate, localLeaders,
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
const lsDel = (k) => { try { localStorage.removeItem(k); } catch (e) { /* nothing stored; fine */ } };
const THEME_LS = 't2c_theme';                 // 'light' | 'dark'
const PL_COLLAPSED_LS = 't2c_pl_collapsed';   // '1' | '0'
const HOME_LS = 't2c_home_company';           // no longer written: the home company is chosen on each visit (old value is cleared)
const GUIDE_SEEN_LS = 't2c_guide_seen';        // '1' once the Guide was opened or its pointer dismissed
const DESERT_DOTS_LS = 't2c_desert_dots';     // 'tier' | 'gray' (display preference)

/* ---------- screen-size helpers ----------
   Narrow = phone layout (crew drawer, bottom-sheet panels). Compact = tablet / small
   laptop (legend joins the dock). Mirrors the two @media blocks at the end of app.css. */
const mqNarrow  = window.matchMedia('(max-width: 760px)');
const mqCompact = window.matchMedia('(max-width: 1100px)');
const isNarrow = () => mqNarrow.matches;
const mqTablet  = window.matchMedia('(max-width: 900px)');   // tablet portrait: the map needs the width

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
  'hypo-panel':     { label: () => 'Test crew',    color: 'var(--violet)' },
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
  hideStart();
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
  // A workspace or tool panel is opening: fold the Field card to its one-line summary so the
  // panel gets the height (317 px at 1440). Not saved: the user's own choice stays as it was.
  if (!$('pl-bar').classList.contains('collapsed')) setPlCollapsed(true, false);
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
  const bar = $('dock-bar');
  if (bar) bar.hidden = open.filter(id => id !== 'start-panel').length === 0;
  $('app').classList.toggle('dock-has-panel', open.length > 0);   // third pass: phone hides the Local rates bar under a sheet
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
/* Panel size presets (third pass): three widths that snap, chosen from a radio group at the
   top of the workspace. Expanded only where the map keeps room for the toolbar (≥ 1280 px);
   on phones the same three choices set the sheet's height. Saved per browser. */
const DOCK_SIZE_LS = 't2c_dock_size';
const DOCK_SIZES = ['compact', 'standard', 'expanded'];
let dockSize = 'standard';
function dockSizeAllowed(size) {
  return size !== 'expanded' || window.innerWidth >= 1280 || window.innerWidth <= 760;
}
function applyDockSize(size, { save = false } = {}) {
  if (!DOCK_SIZES.includes(size)) size = 'standard';
  if (save) dockSize = size;
  const eff = dockSizeAllowed(size) ? size : 'standard';
  const app = el('.app');
  for (const s of DOCK_SIZES) app.classList.toggle('dock-' + s, s === eff);
  document.querySelectorAll('#dock-size [data-size]').forEach(b => {
    const ok = dockSizeAllowed(b.dataset.size);
    b.setAttribute('aria-checked', String(b.dataset.size === eff));
    b.tabIndex = b.dataset.size === eff ? 0 : -1;
    b.setAttribute('aria-label', { compact: 'Compact', standard: 'Standard', expanded: 'Expanded' }[b.dataset.size] + ' panel size');
    b.disabled = !ok;
    b.title = { compact: 'Compact panel', standard: 'Standard panel', expanded: ok ? 'Expanded panel' : 'Expanded panel (needs a window at least 1280 px wide)' }[b.dataset.size];
  });
  if (save) lsSet(DOCK_SIZE_LS, size);
  setTimeout(() => MapView.getMap() && MapView.getMap().invalidateSize(), 220);
}
function wireDockSize() {
  const g = $('dock-size');
  if (!g) return;
  dockSize = lsGet(DOCK_SIZE_LS) || 'standard';
  applyDockSize(dockSize);
  g.addEventListener('click', (e) => { const b = e.target.closest('[data-size]'); if (b && !b.disabled) applyDockSize(b.dataset.size, { save: true }); });
  g.addEventListener('keydown', (e) => {
    if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key)) return;
    e.preventDefault();
    const allowed = DOCK_SIZES.filter(dockSizeAllowed);
    const cur = allowed.indexOf(DOCK_SIZES.find(s => el('.app').classList.contains('dock-' + s)));
    const j = Math.max(0, Math.min(allowed.length - 1, cur + (e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : -1)));
    applyDockSize(allowed[j], { save: true });
    const b = g.querySelector(`[data-size="${allowed[j]}"]`); if (b) b.focus();
  });
  let t = null;
  window.addEventListener('resize', () => { clearTimeout(t); t = setTimeout(() => applyDockSize(dockSize), 150); });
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
let compareOvOpen = true;          // third pass: the visual overview above the tabs (open by default)
let compareFlashId = null;         // a top mover clicked in the overview: its row is flashed in Crew IDs
let compareTab = 'companies';      // companies (rate ladder, the primary view) | crews (by id) | flux | zones
let compareCoSort = 'count_to', compareCoDir = -1;   // companies table sort
let compareCoOpen = null;          // company whose ladder chart is open, or null
let compareCoView = 'chart';       // companies tab: 'chart' (average rate per crew, both years) | 'table' (the ladder table)
let compareDbSort = 'change';      // chart order: 'change' (largest rise first) | 'rate' (cheapest now first) | 'crews' (most crews first)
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
    // 2026-11-30: each year is loaded and checked on its own. The active year must load; the
    // other one only feeds the year switch and Compare, so if it fails the app still opens
    // without those and says why (it used to stop on a missing FY2025 file).
    const loaded = await Promise.all(Object.entries(YEARS).map(async ([y, cfg]) => {
      try { return [Number(y), await fetchCrewFile(cfg.file), null]; }
      catch (e) { return [Number(y), null, e.message]; }
    }));
    const active = loaded.find(([y]) => y === STATE.year);
    if (!active || !active[1]) {
      const why = active ? active[2] : 'no file is configured for it';
      return showError('Failed to load crew data', `The ${YEARS[STATE.year].label} crew file ${why}. Nothing was changed. ${/could not be reached/.test(why) ? 'Serve the folder over HTTP (for example python3 -m http.server) and retry.' : 'Check or restore that file, then retry.'}`);
    }
    for (const [y, crews, err] of loaded) {
      if (crews) loadYear(y, crews);
      else missingYears.set(y, err);
    }
    selectYear(STATE.year, { resetFilter: true });   // activate FY2026 (default)
  } catch (err) {
    return showError('Failed to load crew data', `Crew data could not be loaded (${err.message}). Serve over HTTP (e.g. python3 -m http.server) and retry.`);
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
  wireDockSize();
  wireTips();
  hydrateTierLabels();
  fillPlShares();
  $('home-card').addEventListener('click', () => { const n = homeCompanyName(); if (n) openCompany(n); });
  $('home-select').addEventListener('change', (e) => { if (e.target.value) setHomeCompany(e.target.value); });
  $('btn-start').addEventListener('click', toggleStart);
  $('btn-guide').addEventListener('click', toggleStart);
  $('guide-hint-open').addEventListener('click', showStart);
  $('guide-hint-x').addEventListener('click', () => hideGuideHint(true));
  $('op-cancel').addEventListener('click', cancelProgress);
  document.querySelectorAll('.skip-link').forEach(a => a.addEventListener('click', (e) => {
    e.preventDefault();
    hideStart();
    const id = a.getAttribute('href').slice(1);
    if (id === 'search' && !STATE.sidebarOpen) toggleSidebar();
    const t = $(id);
    if (t && t.offsetParent !== null) t.focus();
    else { const first = document.querySelector('#tool-groups button:not([hidden])'); if (first) first.focus(); }
  }));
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
  noteMissingYears();
  // 2026-12-18: the Guide (the old Start panel) no longer opens by itself. A first-time visitor
  // gets one small pointer to it instead, gone for good once it is used or dismissed.
  if (lsGet(GUIDE_SEEN_LS) !== '1' && !new URLSearchParams(location.search).has('nostart')) showGuideHint();
  window.__t2cBooted = true;
  MapView.invalidate();
}

/* ============================================================
   Start panel (2026-11-30, second pass). The first screen was a map of dots and a toolbar
   grouped by mechanism; a new user had no way to tell what the product answers or where to
   begin. Each question opens the tool that answers it, already pointed at the home company once one
   is chosen (until then the first entry asks for it).
   It sits in the workspace column, gives way to any panel that opens, and comes back from the
   brand title. Purely navigation: it computes nothing.
   ============================================================ */
function startQuestions() {
  const home = homeCompanyName();
  const homeShort = home ? plainCompany(home) : null;
  const homeCrews = home ? DATA.crews.filter(isHomeCrew).sort((a, b) => a.rate - b.rate || a.id.localeCompare(b.id)) : [];
  const first = homeCrews[0] || null;
  const q = [];
  if (!home) q.push({ key: 'home', icon: '⌂', t: 'Choose your home company', d: 'Pick the company you want the map pointed at. Its crews are marked on the map and the company questions appear here.' });
  if (home) q.push({ key: 'company', icon: '◧', t: `How does ${esc(homeShort)} stand?`, d: `Its ${homeCrews.length} crews, their rates against the field, and which of them are competitive anywhere.` });
  q.push({ key: 'fire', icon: '◎', t: 'Who is cheapest at a fire?', d: 'Drop a pin (or click a live fire) to rank every available crew by cost to that point.' });
  q.push({ key: 'crew', icon: '⌕', t: 'Look up a crew or a company', d: 'Search by crew ID, company or dispatch zone; open any crew to see where it is competitive.' });
  if (home) q.push({ key: 'coverage', icon: '▦', t: `Where does ${esc(homeShort)} hold ground?`, d: 'The map area where its crews rank top-20; add a second company to see who holds what.' });
  if (first) q.push({ key: 'rate', icon: '$', t: 'What if a crew changed its rate?', d: `How standing responds to a rate you choose, starting with ${esc(first.id)} (${fmtRate(first.rate)}/hr). Not a price recommendation.` });
  if (first) q.push({ key: 'overlap', icon: '⧉', t: `Do ${esc(homeShort)}'s crews overlap?`, d: 'Which crews reach ground no sister crew reaches, and which share it.' });
  if (compareAvailable()) q.push({ key: 'compare', icon: '⇄', t: 'What changed since FY2025?', d: 'Company rate ladders, crews that entered or left, and zone rate changes.' });
  return { q, home, first };
}
function renderStart() {
  const p = $('start-panel');
  const { q } = startQuestions();
  const n = DATA.crews.filter(c => !c.hypo).length;
  const keep = effectiveKeepFraction(STATE.plKey);
  const av = fieldAvailability(DATA.crews, keep);
  p.innerHTML = `
    <div class="panel-head">
      <div>
        <h2 id="start-title" class="panel-title">Guide: what do you want to know?</h2>
      </div>
      <div class="panel-head-btns"><button class="panel-close" data-start-close title="Close (Esc)" aria-label="Close the guide">×</button></div>
    </div>
    <div class="panel-body">
      <p class="start-lede">Every crew on the rate sheet is ranked by the agreement’s cost formula: its hourly rate plus round-trip travel from its home base. A rank is a position on that cost list, <b>not a prediction of who gets an order</b>.</p>
      <div class="start-grid">
        ${q.map(x => `<button type="button" class="start-q" data-start="${x.key}"><span class="start-ic" aria-hidden="true">${x.icon}</span><span><b>${x.t}</b><span>${x.d}</span></span></button>`).join('')}
      </div>
      <div class="start-facts">
        <div><span class="sf-k">Data</span><span>${YEARS[STATE.year].label} rate sheet, ${n} crews · locations geocoded from home-base addresses</span></div>
        <div><span class="sf-k">Calculated</span><span>Ranking cost = rate × 20 × 14 × 8 + travel at 50 mph, straight-line miles (formula as quoted in the project brief)</span></div>
        <div><span class="sf-k">Assumed</span><span>${keep >= 1 ? 'Every crew available (the default). Availability scenarios on the Field card are stress tests, not forecasts.' : `${av.setAside} crews under ${fmtRate(av.cutoffRate)}/hr treated as busy elsewhere (a stress test set on the Field card)`}</span></div>
      </div>
      <div class="start-foot">
        <button type="button" class="link-btn" data-start="sources">Data sources and limits</button>
      </div>
    </div>`;
  el('[data-start-close]', p).addEventListener('click', hideStart);
  p.querySelectorAll('[data-start]').forEach(b => b.addEventListener('click', () => startGo(b.dataset.start)));
}
function syncGuideButtons(open) {
  for (const id of ['btn-start', 'btn-guide']) { const b = $(id); if (b) b.setAttribute('aria-expanded', String(open)); }
  const g = $('btn-guide'); if (g) g.classList.toggle('active', open);
}
function showStart() {
  if (!DATA.crews) return;
  hideGuideHint(true);
  renderStart();
  $('start-panel').hidden = false;
  // the open workspace panels step back (their tabs stay, so the user can return)
  for (const id of DOCK_PANELS) { const p = $(id); if (p && !p.hidden) p.classList.add('dock-off'); }
  syncGuideButtons(true);
}
function hideStart() {
  const p = $('start-panel');
  if (!p || p.hidden) return;
  p.hidden = true;
  syncGuideButtons(false);
  dockSync();
}
function toggleStart() { $('start-panel').hidden ? showStart() : hideStart(); }
/* The one-time pointer to the Guide. `seen` also remembers it, so it never comes back. */
function showGuideHint() { const h = $('guide-hint'); if (h) h.hidden = false; }
function hideGuideHint(seen = false) {
  const h = $('guide-hint');
  if (h) h.hidden = true;
  if (seen) lsSet(GUIDE_SEEN_LS, '1');
}
function startGo(key) {
  const { home, first } = startQuestions();
  hideStart();
  if (key === 'home') {
    if (!STATE.sidebarOpen) toggleSidebar();
    return $('home-select').focus();
  }
  if (key === 'company' && home) { openCompany(home); return runCompanyPosition(home); }
  if (key === 'fire') { if (STATE.mode !== 'incident') toggleIncidentMode(); return; }
  if (key === 'crew') {
    if (!STATE.sidebarOpen) toggleSidebar();
    return $('search').focus();
  }
  if (key === 'coverage') {
    if (STATE.activeOverlay !== 'coverage') toggleCoverage();
    if (!coverageCompanies().length && home) onCoverageCompany('A', home);
    return;
  }
  if ((key === 'rate' || key === 'overlap') && first) {
    selectCrew(first, { fly: true });
    if (key === 'rate') { plannerTool = 'optimizer'; lastRateTool = 'optimizer'; }
    else { plannerTool = 'redund'; plannerFocus = 'company'; plannerCoTool = 'audit'; }
    return openPlanner(key === 'overlap' ? null : 'real');
  }
  if (key === 'compare') { if (!compareMode) toggleCompare(); return; }
  if (key === 'sources') {
    openModal('glossary');
    const h = [...document.querySelectorAll('#glossary-body h2')].find(x => /Data sources/.test(x.textContent));
    if (h) h.scrollIntoView({ block: 'start' });
  }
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
/* Fetch one year's crew file and check it is usable, with a reason a person can act on. */
const missingYears = new Map();   // year -> why it could not be loaded
async function fetchCrewFile(file) {
  let res;
  try { res = await fetch(file); }
  catch { throw new Error(`(${file}) could not be reached`); }
  if (!res.ok) throw new Error(`(${file}) ${res.status === 404 ? 'is missing' : `returned HTTP ${res.status}`}`);
  let data;
  try { data = JSON.parse(await res.text()); }
  catch { throw new Error(`(${file}) is not valid JSON; it may be damaged or partly written`); }
  if (!Array.isArray(data) || !data.length) throw new Error(`(${file}) contains no crews`);
  const bad = data.findIndex(c => !c || typeof c.id !== 'string' || !Number.isFinite(c.rate) || !Number.isFinite(c.lat) || !Number.isFinite(c.lng));
  if (bad >= 0) throw new Error(`(${file}) has a row without an id, rate or location (row ${bad + 1})`);
  return data;
}
/* After boot: switch off what needs a year that did not load, and say so once. */
function noteMissingYears() {
  if (!missingYears.size) return;
  for (const [y, why] of missingYears) {
    const b = document.querySelector(`#year-bar .yr-btn[data-year="${y}"]`);
    if (b) { b.disabled = true; b.title = `${YEARS[y].label} is not available: the file ${why}`; }
    toast(`${YEARS[y].label} could not be loaded: the file ${why}. The map works with ${YEARS[STATE.year].label}; the year switch and Compare are off.`, { kind: 'warn', ms: 12000, key: `missing-${y}` });
  }
  const cmp = $('btn-compare');
  if (cmp) { cmp.disabled = true; cmp.title = 'Compare needs both years; one could not be loaded'; }
}
const compareAvailable = () => !missingYears.size;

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
  if ($('rate-lo') && $('rate-hi')) writeRateReadout(STATE.rateFilter.min, STATE.rateFilter.max);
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
  if (STATE.hypoCrew) cleared.push('test crew');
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

function toggleCompare() { if (!compareMode && !compareAvailable()) return; compareMode ? exitCompareMode() : enterCompareMode(); }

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

/* Third pass: Compare overview. Both years' rate distributions on one axis, the head counts
   (each a way into its list), how the like-for-like slots moved, and the biggest movers. All
   from buildCompare's own rows: held[].rate_from/rate_to + exited[].rate = the FY2025 field
   (802), held[].rate_to + entered[].rate = FY2026 (880). Nothing new is computed about crews. */
function compareOverviewHtml(c) {
  const r25 = c.held.map(h => h.rate_from).concat(c.exited.map(x => x.rate));
  const r26 = c.held.map(h => h.rate_to).concat(c.entered.map(x => x.rate));
  const all = r25.concat(r26).sort((a, b) => a - b);
  const lo = Math.floor(all[0]);
  const hi = Math.max(lo + 6, Math.ceil(all[Math.floor(all.length * 0.98)]));   // top 2% go in an end bin
  const nb = hi - lo + 1;
  const bin = (v) => Math.min(nb - 1, Math.max(0, Math.floor(v) - lo));
  const h25 = new Array(nb).fill(0), h26 = new Array(nb).fill(0);
  r25.forEach(v => h25[bin(v)]++); r26.forEach(v => h26[bin(v)]++);
  const max = Math.max(...h25, ...h26);
  const W = 360, H = 70, bw = W / nb;
  const bars = h26.map((n, i) => {
    const label = i === nb - 1 ? `$${lo + i}+` : `$${lo + i}–${lo + i}.99`;
    const y26 = H - n / max * H, y25 = H - h25[i] / max * H;
    return `<g class="cmp-hbin"><title>${label}: FY2025 ${h25[i]} · FY2026 ${n} crews</title>
      <rect x="${(i * bw + 1).toFixed(1)}" y="${y26.toFixed(1)}" width="${(bw - 2).toFixed(1)}" height="${(H - y26).toFixed(1)}" class="h26"/>
      <rect x="${(i * bw + 1).toFixed(1)}" y="${y25.toFixed(1)}" width="${(bw - 2).toFixed(1)}" height="${(H - y25).toFixed(1)}" class="h25" vector-effect="non-scaling-stroke"/>
      <rect x="${(i * bw).toFixed(1)}" y="0" width="${bw.toFixed(1)}" height="${H}" fill="transparent"/></g>`;
  }).join('');
  const mid = Math.round((lo + hi) / 2);
  const ticks = [lo, mid, hi].map((v, k) =>
    `<text x="${k === 0 ? 0 : k === 1 ? ((mid - lo + 0.5) * bw).toFixed(1) : W}" y="${H + 12}" text-anchor="${k === 0 ? 'start' : k === 1 ? 'middle' : 'end'}">$${v}${k === 2 ? '+' : ''}</text>`).join('');
  const med = (a) => { const s = a.slice().sort((x, y) => x - y); return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2; };
  const m25 = med(r25), m26 = med(r26);
  // 2026-12-18 (review): crew IDs interchange, so the headline change is per COMPANY: the average
  // rate of every crew it fields, FY2025 against FY2026. The by-ID lists stay as tabs.
  const both = c.companyRollup.filter(r => r.d_mean != null);
  const up = both.filter(r => r.d_mean > 0.004), down = both.filter(r => r.d_mean < -0.004), flat = both.length - up.length - down.length;
  const pct = (n) => both.length ? (n / both.length * 100) : 0;
  const movers = (list, sign) => list.slice().sort((x, y) => sign * (y.d_mean - x.d_mean)).slice(0, 3).map(r =>
    `<button type="button" class="cmp-mover ${sign > 0 ? 'up' : 'down'}" data-cmpco="${esc(r.company)}" title="${esc(r.company)} · ${r.count_from} → ${r.count_to} crews · average rate per crew $${r.mean_from.toFixed(2)} → $${r.mean_to.toFixed(2)} · opens its rate ladder"><b>${esc(plainCompany(r.company))}</b> ${sign > 0 ? '+' : '−'}$${Math.abs(r.d_mean).toFixed(2)}</button>`).join('');
  const chip = (go, n, label, title) => `<button type="button" class="cmp-ovchip" data-cmpchip="${go}" title="${title}"><b>${n}</b> ${label}</button>`;
  return `<details class="cmp-ov"${compareOvOpen ? ' open' : ''}>
    <summary>Overview <span class="hint">· median ${fmtRate(m25)} → ${fmtRate(m26)} · field ${c.counts.from} → ${c.counts.to}</span></summary>
    <div class="cmp-ov-body">
      <div class="cmp-ov-chips">
        ${chip('stayed', c.counts.stayed, 'same slot', 'Crew IDs with the same company at the same home base in both years: the only like-for-like rate changes. Opens Crew IDs.')}
        ${chip('reassigned', c.counts.reassigned, 're-used IDs', 'Crew IDs now with another company or based elsewhere. Opens Crew IDs.')}
        ${chip('flux', c.counts.entered, 'entered', 'FY2026 only. Opens Entered / Exited.')}
        ${chip('flux', c.counts.exited, 'exited', 'FY2025 only. Opens Entered / Exited.')}
      </div>
      <div class="cmp-ov-hist">
        <div class="cmp-ov-lbl">Rates, both years <span class="cmp-key k25"></span>FY2025 <span class="cmp-key k26"></span>FY2026</div>
        <svg viewBox="0 -2 ${W} ${H + 16}" role="img" aria-label="Rate distribution, FY2025 ${r25.length} crews (median ${fmtRate(m25)}) and FY2026 ${r26.length} crews (median ${fmtRate(m26)}), $1 bins from $${lo} to $${hi} and up">${bars}${ticks}</svg>
      </div>
      <div class="cmp-ov-slot">
        <div class="cmp-ov-lbl" title="Each company's average hourly rate over every crew it fields in a year, whichever ID each crew carries. ${both.length} companies appear in both years.">Companies in both years (${both.length}): average rate per crew</div>
        <div class="cmp-ov-bar" role="img" aria-label="${up.length} pricier, ${flat} unchanged, ${down.length} cheaper">
          <i class="up" style="width:${pct(up.length).toFixed(1)}%"></i><i class="flat" style="width:${pct(flat).toFixed(1)}%"></i><i class="down" style="width:${pct(down.length).toFixed(1)}%"></i>
        </div>
        <div class="cmp-ov-legend"><span><span class="cmp-sw sw-red"></span>${up.length} pricier</span><span>${flat} unchanged</span><span><span class="cmp-sw sw-green"></span>${down.length} cheaper</span></div>
      </div>
      ${up.length || down.length ? `<div class="cmp-ov-movers"><span class="cmp-ov-lbl" title="Change in a company's average rate per crew, all of its crews counted">Largest company moves</span> ${movers(up, 1)} ${movers(down, -1)}</div>` : ''}
    </div>
  </details>`;
}

function renderComparePanel() {
  const c = getCompare();
  const body = compareTab === 'flux' ? cmpFluxHtml(c)
    : compareTab === 'companies' ? cmpCompaniesHtml(c)
    : compareTab === 'zones' ? cmpZonesHtml(c)
    : cmpCrewsHtml(c);
  const tab = (id, label) => `<button class="cmp-tab${compareTab === id ? ' active' : ''}" data-ctab="${id}">${label}</button>`;
  const panel = $('compare-panel');
  // The companies tab scrolls as one page (chart or table under the whole-field strip); keep
  // the reader's place when a click redraws the panel.
  const prevBody = el('.cmp-body', panel);
  const keepScroll = prevBody && panel.dataset.ctab === `${compareTab}/${compareCoView}` ? prevBody.scrollTop : 0;
  panel.dataset.ctab = `${compareTab}/${compareCoView}`;
  panel.innerHTML = `
    <div class="panel-head">
      <div>
        <div class="panel-title">⇄ FY2025 → FY2026 compare</div>
        <div class="panel-sub">Read-only · companies compared by rate ladder, not crew ID · field ${c.counts.from} → ${c.counts.to} · <span title="FY2026 comes from the 2026 rate sheet. FY2025 is an earlier build whose source file is not in this copy; see Help, Data sources.">FY2025 data: earlier build, source not in this copy</span></div>
      </div>
      <div class="panel-head-btns">
        <button class="panel-min" data-min title="Minimize">–</button>
        <button class="panel-close" data-pc="compare-panel" title="Close (Esc)">×</button>
      </div>
    </div>
    ${compareOverviewHtml(c)}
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
      <label class="cmp-moves" title="Dashed gold lines from each moved crew's FY2025 home base to its FY2026 home base"><input type="checkbox" id="cmp-moves-cb"${compareShowMoves ? ' checked' : ''}> Show home-base moves · ${c.held.filter(h => h.ddp_moved).length}</label></div>
    <div class="panel-body cmp-body${compareTab === 'companies' ? ' cmp-scroll' : ''}">${body}</div>`;
  if (keepScroll) el('.cmp-body', panel).scrollTop = keepScroll;
  panel.querySelectorAll('.cmp-tab').forEach(b => b.addEventListener('click', () => setCompareTab(b.dataset.ctab)));
  const ov = el('details.cmp-ov', panel);
  if (ov) ov.addEventListener('toggle', () => { compareOvOpen = ov.open; });
  panel.querySelectorAll('[data-cmpchip]').forEach(b => b.addEventListener('click', () => {
    const k = b.dataset.cmpchip;
    if (k === 'flux') compareTab = 'flux'; else { compareTab = 'crews'; compareIdFilter = k; }
    renderComparePanel();
  }));
  panel.querySelectorAll('[data-cmpgo]').forEach(b => b.addEventListener('click', () => {
    const h = getCompare().held.find(x => x.id === b.dataset.cmpgo);
    if (!h) return;
    MapView.panTo(h.lat, h.lng);
    compareTab = 'crews'; compareIdFilter = 'stayed'; compareFlashId = h.id;
    renderComparePanel();
    const tr = el(`tr[data-cid="${CSS.escape(h.id)}"]`, panel);
    if (tr) tr.scrollIntoView({ block: 'center' });
    compareFlashId = null;                          // flash once, not on every later redraw
  }));
  panel.querySelectorAll('[data-cmpco]').forEach(b => b.addEventListener('click', () => {
    compareTab = 'companies'; compareCoOpen = b.dataset.cmpco;
    renderComparePanel();
    const row = [...panel.querySelectorAll('[data-co]')].find(x => x.dataset.co === compareCoOpen);
    if (row) row.scrollIntoView({ block: 'center' });
  }));
  panel.querySelectorAll('[data-coview]').forEach(b => b.addEventListener('click', () => { compareCoView = b.dataset.coview; renderComparePanel(); }));
  panel.querySelectorAll('[data-dbsort]').forEach(b => b.addEventListener('click', () => { compareDbSort = b.dataset.dbsort; renderComparePanel(); }));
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
  panel.querySelectorAll('tr[data-co], .cmp-db-row[data-co]').forEach(tr => {
    if (tr.tagName === 'BUTTON') return void tr.addEventListener('click', () => openCo(tr));
    tr.addEventListener('click', () => openCo(tr));
    tr.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openCo(tr); } });
  });
  panel.querySelectorAll('[data-idf]').forEach(b => b.addEventListener('click', () => { compareIdFilter = b.dataset.idf; renderComparePanel(); }));
  // a re-render rebuilds the table: keep the opened company in view
  const openRow = compareCoOpen && [...panel.querySelectorAll('[data-co]')].find(tr => tr.dataset.co === compareCoOpen);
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
    return `<tr class="${r.stayed ? '' : 'cmp-reused'}${compareFlashId === r.id ? ' cmp-flash' : ''}" data-cid="${esc(r.id)}">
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
          <th>Tier</th><th>Zone</th>${sh('miles_moved', 'Base moved')}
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
function cmpCompanyDetail(r, asRow = true) {
  const lf = r.ladder_from, lt = r.ladder_to;
  const share = (n, of) => (of ? `${n} of ${of} (${Math.round(n / of * 100)}%)` : '—');
  const renamed = r.names_from.filter(n => n !== r.company);
  const idLine = r.id_held
    ? `The <b>${r.id_held}</b> crew ID${r.id_held === 1 ? '' : 's'} this company kept changed by <b>$${r.id_mean_abs.toFixed(2)}</b> on average; its ladder moved <b>$${(r.ladder_gap ?? 0).toFixed(2)}</b> per position.${r.reshuffled ? ' <span class="cmp-flag">IDs re-issued</span> The per-ID changes overstate what happened: the company gave its IDs different rates.' : ''}`
    : 'No crew ID is held by this company in both years.';
  return `${asRow ? '<tr class="cmp-ladder-row"><td colspan="7">' : '<div class="cmp-ladder-box">'}
    <div class="cmp-ladder">
      <div class="cmp-ladder-chart">${ladderSvg(lf ? lf.rates : [], lt ? lt.rates : [])}
        <div class="cmp-ladder-key"><span><i class="k-from"></i>FY2025 · ${lf ? lf.n : 0} crews</span><span><i class="k-to"></i>FY2026 · ${lt ? lt.n : 0} crews</span></div></div>
      <div class="cmp-ladder-text">
        ${lf && lt ? `<div>Average rate per crew <b>$${cmpMoney(r.mean_from)}</b> → <b>$${cmpMoney(r.mean_to)}</b> ${dNum(r.d_mean)} · every crew counted</div>` : ''}
        ${lf && lt ? `<div>Range <b>$${cmpMoney(lf.min)}–$${cmpMoney(lf.max)}</b> → <b>$${cmpMoney(lt.min)}–$${cmpMoney(lt.max)}</b> · spread $${cmpMoney(lf.spread)} → $${cmpMoney(lt.spread)}</div>` : `<div>${lt ? 'New in FY2026' : 'Not in FY2026'} — nothing to compare.</div>`}
        <div>In the field's cheapest quarter: <b>${share(r.cheap_from, r.count_from)}</b> → <b>${share(r.cheap_to, r.count_to)}</b></div>
        <div>In the field's priciest quarter: <b>${share(r.pricey_from, r.count_from)}</b> → <b>${share(r.pricey_to, r.count_to)}</b></div>
        <div class="hint">${idLine}</div>
        ${renamed.length ? `<div class="hint">FY2025 name: ${renamed.map(esc).join(' · ')}</div>` : ''}
      </div>
    </div>${asRow ? '</td></tr>' : '</div>'}`;
}
function cmpCompaniesHtml(c) {
  const val = (r) => (compareCoSort === 'company' ? r.company : r[compareCoSort]);
  const hk = homeKey, isHome = (r) => hk && companyKey(r.company) === hk;
  const rows = [...c.companyRollup].sort((a, b) => {
    if (isHome(a) !== isHome(b)) return isHome(a) ? -1 : 1;   // the home company stays on top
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
    return `<tr class="clickable${open ? ' me' : ''}${isHome(r) ? ' home' : ''}" data-co="${esc(r.company)}" tabindex="0" aria-expanded="${open}">
      <td class="t-company" title="${esc(r.company)}">${isHome(r) ? '<span class="home-dot" aria-hidden="true"></span>' : ''}${esc(r.company)}${state}</td>
      <td class="num">${r.count_from} → ${r.count_to}</td>
      <td class="num">${ladderCell(lf, lt, 'low', r.d_low)}</td>
      <td class="num">${ladderCell(lf, lt, 'median', r.d_median)}</td>
      <td class="num">${ladderCell(lf, lt, 'high', r.d_high)}</td>
      <td class="num">${r.cheap_from} → ${r.cheap_to}</td>
      <td>${check}</td>
    </tr>${open ? cmpCompanyDetail(r) : ''}`;
  }).join('');
  const hr = rows.find(isHome);
  const homeLine = !hr ? '' : !hr.ladder_from
    ? `<div class="incident-home"><span class="home-dot" aria-hidden="true"></span><span><b>${esc(plainCompany(hr.company))}</b> is new in FY2026 (${hr.count_to} crews); there is no FY2025 ladder to compare.</span></div>`
    : !hr.ladder_to
    ? `<div class="incident-home"><span class="home-dot" aria-hidden="true"></span><span><b>${esc(plainCompany(hr.company))}</b> had ${hr.count_from} crews in FY2025 and none in FY2026.</span></div>`
    : `<div class="incident-home"><span class="home-dot" aria-hidden="true"></span><span><b>${esc(plainCompany(hr.company))}</b>: ${hr.count_from} → ${hr.count_to} crews; average rate per crew $${hr.mean_from.toFixed(2)} → $${hr.mean_to.toFixed(2)} (${dNum(hr.d_mean)}); median $${hr.ladder_from.median.toFixed(2)} → $${hr.ladder_to.median.toFixed(2)} (${dNum(hr.d_median)}); crews in the field’s cheapest quarter ${hr.cheap_from} → ${hr.cheap_to}.</span></div>`;
  // Whole field, read at five positions of the rate ladder: one dumbbell per position
  // (2026-12-18 review: "a more visual representation of this would be nice").
  const fpts = c.fieldLadder.filter(f => f.p > 0 && f.p < 1);
  const fLo = Math.min(...fpts.map(f => Math.min(f.from, f.to))), fHi = Math.max(...fpts.map(f => Math.max(f.from, f.to)));
  const fPad = (fHi - fLo) * 0.06 || 1, fx = (v) => ((v - (fLo - fPad)) / (fHi - fLo + 2 * fPad) * 100).toFixed(2);
  const dbMarks = (x, from, to, d) => `${from != null && to != null ? `<i class="seg ${d > 0.004 ? 'up' : d < -0.004 ? 'down' : 'flat'}" style="left:${Math.min(x(from), x(to))}%;width:${Math.abs(x(to) - x(from)).toFixed(2)}%"></i>` : ''}${from != null ? `<i class="d25" style="left:${x(from)}%"></i>` : ''}${to != null ? `<i class="d26 ${d == null ? 'solo' : d > 0.004 ? 'up' : d < -0.004 ? 'down' : 'flat'}" style="left:${x(to)}%"></i>` : ''}`;
  const field = `<div class="cmp-db cmp-db-field" role="img" aria-label="${esc(fpts.map(f => `${f.label} $${f.from.toFixed(2)} to $${f.to.toFixed(2)}`).join('; '))}">
      ${fpts.map(f => `<div class="cmp-db-line"><span class="cmp-db-name">${f.label}</span><span class="cmp-db-track">${dbMarks(fx, f.from, f.to, f.delta)}</span><span class="cmp-db-val">$${f.from.toFixed(2)} → $${f.to.toFixed(2)} <b class="cmp-d">${dNum(f.delta)}</b></span></div>`).join('')}
    </div>`;
  const viewSeg = `<div class="cmp-co-bar">
      <div class="seg seg-sm" role="group" aria-label="Show companies as a chart or a table">
        <button type="button" class="seg-btn${compareCoView === 'chart' ? ' active' : ''}" data-coview="chart">Chart</button>
        <button type="button" class="seg-btn${compareCoView === 'table' ? ' active' : ''}" data-coview="table">Table</button>
      </div>
      ${compareCoView === 'chart' ? `<span class="cmp-co-sortl">Order</span><div class="seg seg-sm" role="group" aria-label="Order of the companies">
        <button type="button" class="seg-btn${compareDbSort === 'change' ? ' active' : ''}" data-dbsort="change" title="Largest rise in average rate at the top, largest cut at the bottom">Change</button>
        <button type="button" class="seg-btn${compareDbSort === 'rate' ? ' active' : ''}" data-dbsort="rate" title="Lowest FY2026 average rate first">Rate now</button>
        <button type="button" class="seg-btn${compareDbSort === 'crews' ? ' active' : ''}" data-dbsort="crews" title="Most FY2026 crews first">Crews</button>
      </div>` : ''}
      ${compareCoView === 'chart' ? infoDot('Companies chart', 'Each line is one company: its <b>average hourly rate per crew</b> in FY2025 (open dot) and FY2026 (filled dot), with every crew it fields counted. Which ID carries which rate plays no part. The dashed line is the FY2026 field median. The axis covers the middle of the field; a company beyond it is pinned to the edge with a faded marker, and the figures on the right are exact. Click a company for its full rate ladder.') : ''}
      <span class="cmp-db-key"><i class="d25"></i>FY2025 <i class="d26 down"></i>FY2026 lower <i class="d26 up"></i>FY2026 higher</span>
    </div>`;
  const head = `
    ${homeLine}
    <div class="cmp-field" title="The whole field's rate ladder in each year, read at the same positions"><span class="cmp-field-h">Whole field</span>${field}</div>
    ${viewSeg}`;
  if (compareCoView === 'chart') return head + cmpCompaniesChart(c, isHome);
  return `
    <div class="cmp-note"><b>Compared by rate ladder, not by crew ID.</b> Each company's rates are sorted in each year and set side by side: the average of its <b>cheapest third</b>, its <b>median</b> and the average of its <b>priciest third</b>. Which ID carries which rate plays no part. Green = lower rate. Click a company for its ladder.</div>
    ${head}
    <div class="cmp-table-wrap">
      <table class="dtable cmp-table cmp-co-table">
        <thead><tr>
          ${sh('company', 'Company (FY2026 name)', 'Companies are bridged across years by the majority of their crew IDs, which also catches renames', '')}
          ${sh('count_to', "Crews '25→'26", 'Number of crews in each year')}
          ${sh('d_low', 'Cheapest third', 'Average rate of the cheapest third of the company’s crews, each year')}
          ${sh('d_median', 'Median', 'The company’s median crew rate, each year')}
          ${sh('d_high', 'Priciest third', 'Average rate of the priciest third of the company’s crews, each year')}
          ${sh('cheap_to', 'In field’s cheapest ¼', 'How many of the company’s crews are at or below the field’s 25th-percentile rate, each year')}
          <th title="How the by-crew-ID reading compares with the ladder">By crew ID</th>
        </tr></thead>
        <tbody>${body}</tbody>
      </table>
    </div>`;
}

/* Companies as a dumbbell chart (2026-12-18): one line per company, its average rate per crew
   in FY2025 (grey dot) and FY2026 (coloured dot) on one dollar axis. EVERY crew the company
   fields counts, whichever ID it carries. Click a line for the company's full rate ladder. */
function cmpCompaniesChart(c, isHome) {
  const all = c.companyRollup;
  const vals = all.flatMap(r => [r.mean_from, r.mean_to]).filter(v => v != null);
  // The axis covers the middle 92% of the values (a $48 and an $89 company would squeeze every
  // other line into a few pixels). A value beyond it is pinned to the edge and drawn as an
  // open marker; the figures on the right are always exact.
  const sv = vals.slice().sort((a, b) => a - b), qv = (p) => sv[Math.min(sv.length - 1, Math.max(0, Math.round(p * (sv.length - 1))))];
  const lo = Math.floor(qv(0.04)) - 1, hi = Math.ceil(qv(0.96)) + 1;
  const x = (v) => (Math.min(1, Math.max(0, (v - lo) / (hi - lo))) * 100).toFixed(2);
  const off = (v) => (v < lo || v > hi ? ' off' : '');
  const key = (r) => compareDbSort === 'rate' ? (r.mean_to ?? Infinity) : compareDbSort === 'crews' ? -r.count_to : -(r.d_mean ?? -Infinity);
  const both = all.filter(r => r.d_mean != null).sort((a, b) => (isHome(b) - isHome(a)) || key(a) - key(b) || a.company.localeCompare(b.company));
  const oneYear = all.filter(r => r.d_mean == null).sort((a, b) => (a.mean_to == null) - (b.mean_to == null) || (b.count_to + b.count_from) - (a.count_to + a.count_from) || a.company.localeCompare(b.company));
  const step = (hi - lo) > 24 ? 10 : (hi - lo) > 12 ? 5 : 2;
  const ticks = []; for (let v = Math.ceil(lo / step) * step; v <= hi; v += step) ticks.push(v);
  const med = c.fieldLadder.find(f => f.p === 0.5);
  const grid = ticks.map(v => `<i class="tick" style="left:${x(v)}%"></i>`).join('') + (med ? `<i class="med" style="left:${x(med.to)}%" title="Field median, FY2026: $${med.to.toFixed(2)}"></i>` : '');
  const marks = (r) => `${r.mean_from != null && r.mean_to != null ? `<i class="seg ${r.d_mean > 0.004 ? 'up' : r.d_mean < -0.004 ? 'down' : 'flat'}" style="left:${Math.min(x(r.mean_from), x(r.mean_to))}%;width:${Math.abs(x(r.mean_to) - x(r.mean_from)).toFixed(2)}%"></i>` : ''}${r.mean_from != null ? `<i class="d25${off(r.mean_from)}" style="left:${x(r.mean_from)}%"></i>` : ''}${r.mean_to != null ? `<i class="d26 ${r.d_mean == null ? 'solo' : r.d_mean > 0.004 ? 'up' : r.d_mean < -0.004 ? 'down' : 'flat'}${off(r.mean_to)}" style="left:${x(r.mean_to)}%"></i>` : ''}`;
  const line = (r) => {
    const open = compareCoOpen === r.company;
    const state = r.mean_from == null ? ' <span class="cmp-enter">new</span>' : r.mean_to == null ? ' <span class="cmp-exit">left</span>' : '';
    const val = r.d_mean != null ? `$${r.mean_from.toFixed(2)} → $${r.mean_to.toFixed(2)} <b class="cmp-d">${dNum(r.d_mean)}</b>`
      : r.mean_to != null ? `$${r.mean_to.toFixed(2)}` : `$${r.mean_from.toFixed(2)} <span class="hint">in FY2025</span>`;
    return `<button type="button" class="cmp-db-line cmp-db-row${open ? ' me' : ''}${isHome(r) ? ' home' : ''}" data-co="${esc(r.company)}" aria-expanded="${open}" title="${esc(r.company)} · ${r.count_from} → ${r.count_to} crews · click for its rate ladder">
        <span class="cmp-db-name">${isHome(r) ? '<span class="home-dot" aria-hidden="true"></span>' : ''}<span class="nm">${esc(plainCompany(r.company))}</span>${state}<span class="n">${r.count_from}→${r.count_to}</span></span>
        <span class="cmp-db-track">${grid}${marks(r)}</span>
        <span class="cmp-db-val">${val}</span>
      </button>${open ? cmpCompanyDetail(r, false) : ''}`;
  };
  const up = both.filter(r => r.d_mean > 0.004).length, down = both.filter(r => r.d_mean < -0.004).length;
  return `
    <div class="cmp-db cmp-db-co">
      <div class="cmp-db-line cmp-db-axis" aria-hidden="true"><span class="cmp-db-name">Company · crews ’25→’26</span><span class="cmp-db-track">${ticks.map(v => `<span class="tl" style="left:${x(v)}%">$${v}</span>`).join('')}</span><span class="cmp-db-val">Average rate per crew</span></div>
      ${both.map(line).join('')}
      ${oneYear.length ? `<div class="cmp-db-sep">In one year only · ${oneYear.length}</div>${oneYear.map(line).join('')}` : ''}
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
    <div class="cmp-note">Grouped by dispatch zone code. “Δ median” is the change in each zone’s median crew rate (FY2026 − FY2025).</div>
    <div class="cmp-table-wrap">
      <table class="dtable cmp-table">
        <thead><tr><th>Dispatch zone</th><th class="num">Crews '25→'26</th><th class="num">Δ</th><th class="num">Median rate '25→'26</th><th class="num">Δ median</th></tr></thead>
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
  // Third pass: the switch is on screen whenever a company is picked, so the map follows it
  // exactly then (even with every crew unticked: the panel says so). With no company picked the
  // switch is gone and every dot shows. The crew you have open always keeps its dot.
  if (STATE.activeOverlay === 'coverage' && coverageShowOnlyAnalyzed && coverageCompanies().length) {
    const analyzed = coverageAnalyzedIds();
    mapIds = new Set([...mapIds].filter(id => analyzed.has(id)));
    if (STATE.selectedCrew && !STATE.selectedCrew.hypo && !incidentTopIds) mapIds.add(STATE.selectedCrew.id);
  }
  return mapIds;
}

function applyFiltersAndRender() {
  const vis = visibleCrews();
  MapView.applyFilter(currentMapIds(vis));
  // the test crew's pin follows "Only analyzed crews" like every other dot
  MapView.setHypoPinHidden(STATE.activeOverlay === 'coverage' && coverageShowOnlyAnalyzed && coverageCompanies().length > 0 && !coverageIncludeHypo
    && !(STATE.selectedCrew && STATE.selectedCrew.hypo));
  renderList(vis);
  renderStatChips(vis);
  updatePlField();          // the field size changes with the year and with a hypothetical
}

/* Refresh map dots after a coverage selection change — only needed when the
   "Show only analyzed crews" mode is active (otherwise dot visibility is fixed). */
function refreshCoverageDots() {
  if ($('cov-vis-note')) $('cov-vis-note').innerHTML = coverageVisNote();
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

/* The crews the availability assumption sets aside (the selected crew never is: it is
   always kept as the subject). Shared by the list render and selection changes. */
let listVis = [];
function listAsideTest() {
  const av = fieldAvailability(DATA.crews, effectiveKeepFraction(STATE.plKey));
  const f = c => av.cutoffRate != null && !c.hypo && c.rate < av.cutoffRate && c !== STATE.selectedCrew;
  f.cutoffRate = av.cutoffRate;
  return f;
}
function writeCrewCount() {
  const total = DATA.crews.length, vis = listVis;
  const isAside = listAsideTest();
  const asideN = isAside.cutoffRate != null ? vis.filter(isAside).length : 0;
  $('crew-count').textContent = (vis.length === total
    ? `${total.toLocaleString()} crew${total === 1 ? '' : 's'}`
    : `${vis.length.toLocaleString()} of ${total.toLocaleString()} crews`) + (asideN ? ` · ${asideN} set aside` : '');
  $('crew-count').title = asideN ? `${asideN} of the listed crews are priced under ${fmtRate(isAside.cutoffRate)}/hr and are treated as busy elsewhere by the availability assumption (dimmed). They are left out of rankings as competitors; a crew you select, and crews picked in Coverage or the Planner's company, are always kept.` : '';
}

function renderList(vis) {
  const listEl = $('crew-list');
  const total = DATA.crews.length;
  const filters = activeListFilters();
  // Crews the availability assumption sets aside stay listed (they are real crews) but are
  // dimmed and counted, so the list agrees with the rankings (2026-11-30).
  listVis = vis;
  const isAside = listAsideTest();
  writeCrewCount();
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
    // 2026-12-18: the "⌂6" pill (crews sharing this home base) is gone from the rows. It
    // repeated one number down every crew at a base; the crew panel and the map dot say it.
    const sel = selId === c.id;
    const home = isHomeCrew(c);
    const aside = isAside(c);
    return `<div class="crew-item${sel ? ' selected' : ''}${home ? ' home' : ''}${aside ? ' aside' : ''}" role="option" aria-selected="${sel}" tabindex="${i === focusIdx ? 0 : -1}" data-id="${esc(c.id)}"${aside ? ` title="${asideTitle(isAside.cutoffRate)}"` : ''}>
      <span class="crew-rank" title="${esc(rateRankTitle(c))}">${rateRankText(c)}</span>
      <span class="crew-dot" style="background:var(--${c.color})" title="${esc(TIERS[c.color].label)}"></span>
      <span class="crew-main">
        <span class="crew-line1"><span class="crew-id">${esc(c.id)}</span><span class="crew-zone" title="Dispatch zone ${esc(c.hucc)}">${esc(c.hucc_name || c.hucc)}</span></span>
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
    const t = TIERS[ch.dataset.tier];
    ch.title = `${t.name} tier: ${t.label}/hr · ${counts[ch.dataset.tier]} crews listed · click to show only this tier`;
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
  // Keyboard (2026-11-30): ↓ moves from the search box into the results; Enter opens the
  // first result, so "/ T2C232 Enter" works without a mouse.
  search.addEventListener('keydown', (e) => {
    const first = $('crew-list').querySelector('.crew-item');
    if (!first) return;
    if (e.key === 'ArrowDown') { e.preventDefault(); first.focus(); }
    else if (e.key === 'Enter') { e.preventDefault(); first.click(); }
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
    writeRateReadout(lo, hi);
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
  // the rate table under the Planner's rate chart: remember whether it was opened (toggle does not bubble)
  document.addEventListener('toggle', (e) => { if (e.target && e.target.matches && e.target.matches('details.opt-table')) optTableOpen = e.target.open; }, true);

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
  writeRateReadout(STATE.rateFilter.min, STATE.rateFilter.max);
  updateRateFill();
}
/* The readout under "Hourly rate". The slider spans both contract years (one axis, so the
   years read on one scale); a thumb at its end means "no limit on that side", and the readout
   then shows the active year's REAL lowest / highest rate, not the axis end ($47–$89 in a year
   whose crews run $51.00–$67.15). Third pass, 2026-11-30. */
function yearRateSpan() {
  let lo = Infinity, hi = -Infinity;
  for (const c of DATA.crews || []) if (!c.hypo) { if (c.rate < lo) lo = c.rate; if (c.rate > hi) hi = c.rate; }
  return lo <= hi ? { lo, hi } : null;
}
function writeRateReadout(lo, hi) {
  const span = yearRateSpan();
  const openLo = lo <= RATE_BOUNDS.min, openHi = hi >= RATE_BOUNDS.max;
  $('rate-lo').textContent = openLo && span ? fmtRate(span.lo) : fmtRateShort(lo);
  $('rate-hi').textContent = openHi && span ? fmtRate(span.hi) : fmtRateShort(hi);
  $('rate-lo').title = openLo ? 'No lower limit: the lowest rate this year' : 'Lower limit you set';
  $('rate-hi').title = openHi ? 'No upper limit: the highest rate this year' : 'Upper limit you set';
  const rr = el('.rf-range');
  if (rr) rr.classList.toggle('rf-all', openLo && openHi);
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
  if (sitrepActive()) { d.textContent = 'Sit-rep thinning is on — the scenario buttons and extra tightening are not used'; return; }
  const keep = effectiveKeepFraction(STATE.plKey);
  const av = DATA.crews ? fieldAvailability(DATA.crews, keep) : null;
  // 2026-11-30: say plainly what this does and what it rests on. The agreement ranks crews by
  // the cost formula and calls down the list until an available crew accepts; it has no
  // preparedness-level rule. The PL shares are planning assumptions with no calibration.
  d.innerHTML = keep >= 1 || !av || !av.setAside
    ? 'All competitors included: every crew is treated as available. Ranks are positions on the cost list, not a prediction of who gets an order.'
    : `${keepLabel(keep)}. <b>Assumption, not contract:</b> the ${av.setAside} crews priced under ${fmtRate(av.cutoffRate)}/hr are treated as busy on other fires
       (${STATE.plKey === 'none' ? 'extra tightening' : STATE.plKey + '-like scenario'}${STATE.plSlider > 0 && STATE.plKey !== 'none' ? ' + extra tightening' : ''}). The shares are not calibrated:
       2026 orders often went to crews well down the cost list. Use it to stress-test a position, not to forecast.`;
}

/* One-line summary on the settings card header — still readable when the card is
   collapsed (default on small screens): "FY2026 · PL3 +20 · 62% kept". */
function updatePlSummary() {
  const out = $('pl-summary-text');
  if (!out) return;
  const keep = effectiveKeepFraction(STATE.plKey);
  const av = DATA.crews ? fieldAvailability(DATA.crews, keep) : null;
  // 2026-12-18: the pill says availability only. It used to repeat the contract year and the
  // field total ("880 / 880 crews · no PL · FY2026") an inch from the year switch that already
  // shows both. The year comes back here only while the sidebar (and its year switch) is hidden.
  const scen = sitrepActive() ? 'sit-rep' : plStampText();
  const main = !av ? `${Math.round(keep * 100)}%`
    : keep >= 1 ? 'All crews'
    : `${av.kept.toLocaleString()} of ${av.total.toLocaleString()} crews · ${scen}`;
  const txt = `${main}${selectedKeptByExemption() ? ' + selected' : ''}`;
  const yr = YEARS[STATE.year].label;
  out.innerHTML = `${esc(txt)}<span class="pl-summary-year"> · ${esc(yr)}</span>`;
  $('pl-toggle').setAttribute('aria-label', `Available crews: ${txt}, ${yr}. Show or hide the availability settings.`);
  updatePlField();
  updatePlDesc();     // the sentence under the buttons quotes counts and a rate: they change with the year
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
  // rather than let it finish and present itself as current. The Planner works its
  // answers out again for the new setting (plannerAutoRun).
  cancelPlannerJob();
  renderList(visibleCrews());   // dims / counts the crews the availability assumption sets aside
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
  if (!ImsrLive.isReady()) {
    // Say so on the Field card (it used to be a console warning only, so a missing or broken
    // file looked the same as a feature that does not exist).
    const host = $('pl-body') || $('pl-bar');
    if (host && !$('imsr-load-note')) {
      const n = document.createElement('div');
      n.id = 'imsr-load-note'; n.className = 'hint imsr-load-note';
      n.textContent = `Daily situation report (IMSR): not loaded — ${ImsrLive.loadError()}. Region PL colors and sit-rep thinning are off; rankings never use it.`;
      host.appendChild(n);
    }
    return;
  }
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
      <button class="seg-btn" data-tmode="sitrep" title="Experimental: take the share of crews still available from today's national situation report (IMSR) totals">Today's sit-rep (test)</button>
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
  // Collapsed to its one-line summary by default (2026-11-30): open, the card took ~300 px of
  // the left column at 1440×900 and pushed the Planner's run button below the fold. The
  // summary still states the assumption in force; a user's own choice is remembered.
  setPlCollapsed(saved != null ? saved === '1' : true, false);
  if ((isNarrow() || mqTablet.matches) && STATE.sidebarOpen) toggleSidebar();   // 761-900: list folded at start (2026-11-30)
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
    if (status === 'error') toast('Basemap tiles could not be loaded (offline, or the tile service is blocked). Crew dots, rankings and overlays still work; region outlines stand in for the background map.', { kind: 'warn', key: 'basemap', ms: 9000 });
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
  const isAside = listAsideTest();
  document.querySelectorAll('.crew-item').forEach(n => {
    const on = n.dataset.id === id;
    n.classList.toggle('selected', on);
    n.setAttribute('aria-selected', String(on));
    // The selected crew is always kept, so it is never dimmed; the one it replaced may be.
    const c = DATA.byId[n.dataset.id];
    const aside = !!c && isAside(c);
    n.classList.toggle('aside', aside);
    if (aside) n.title = asideTitle(isAside.cutoffRate); else n.removeAttribute('title');
  });
  writeCrewCount();
  updatePlSummary();   // "+ selected" when the selected crew is kept only because it is selected
}
/* True when the selected real crew is priced under the availability threshold: it is in the
   rankings only because the crew being analyzed is always kept. */
function selectedKeptByExemption() {
  const c = STATE.selectedCrew;
  if (!c || c.hypo) return false;
  const av = fieldAvailability(DATA.crews, effectiveKeepFraction(STATE.plKey));
  return av.cutoffRate != null && c.rate < av.cutoffRate;
}
function asideTitle(cut) { return `Set aside by the availability assumption (priced under ${fmtRate(cut)}/hr): left out of rankings unless selected`; }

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

  // 2026-11-30: say when a location is a city centre rather than an address, and when the
  // rate rank is one of several crews at the same rate (the file numbers those by crew ID).
  const approxLoc = !crew.hypo && /(^|:)place$/.test(crew.geo_quality || '');
  const sameRate = crew.hypo ? 0 : DATA.crews.filter(c => !c.hypo && c !== crew && c.rate === crew.rate).length;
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
        <div class="kv"><span class="kv-label" title="${esc(rateRankTitle(crew))}">Rate rank · ${YEARS[STATE.year].label}</span><span class="kv-val big">${rateRankText(crew)}</span>${sameRate > 0 ? `<span class="hint" style="display:block">shared with ${sameRate} other crew${sameRate === 1 ? '' : 's'} at this rate</span>` : ''}</div>
        <div class="kv"><span class="kv-label">Rate tier</span><span class="kv-val"><span class="tdot" style="background:var(--${crew.color})"></span>${capitalize(crew.color)}</span></div>
        <div class="kv"><span class="kv-label" title="Calculated: rate × 20 people × 14 × 8 (the ranking formula's fixed part, before travel). A ranking device, not what the crew is paid.">Base cost (calculated)</span><span class="kv-val">${fmtMoney(crew.base_cost)}</span></div>
        <div class="kv"><span class="kv-label">Dispatch zone</span><span class="kv-val" style="font-size:var(--text-base)">${esc(crew.hucc)}</span></div>
      </div>
      <div class="kv"><span class="kv-label" title="Designated dispatch location (DDL) from the rate sheet; distances are measured from here">Home base</span><span class="kv-val" style="font-size:var(--text-sm);font-weight:500">${esc(crew.ddl)}</span></div>
      ${approxLoc ? `<div class="hint geo-approx">Approximate location: this address could only be placed at a city centre, so distances from it can be off by several miles.</div>` : ''}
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
        <div class="section-title"><span><span class="accent">▦</span> Crew coverage map</span></div>
        <button id="detail-moat" data-toggle class="btn full ${STATE.activeOverlay === 'moat' ? 'active' : ''}">${STATE.activeOverlay === 'moat' ? 'Hide crew coverage' : 'Show crew coverage (350 mi)'}</button>
      </div>

      <!-- Planning workspace -->
      <div class="section">
        <div class="section-title"><span><span class="accent"><svg class="i i-sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="6" cy="19" r="3"/><path d="M9 19h8.5a3.5 3.5 0 0 0 0-7h-11a3.5 3.5 0 0 1 0-7H15"/><circle cx="18" cy="5" r="3"/></svg></span> Planning workspace</span></div>
        <button id="detail-planner" class="btn full">Analyze this crew in Planner</button>
        <div class="hint" style="margin-top:5px">How its rate affects its standing, possible bases, and overlap with its own company.</div>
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
    ? `<div class="section-title" style="margin-top:11px"><span>Main competitors (cheaper at ≥30% of points)</span></div>
       <table class="dtable"><thead><tr><th>Crew</th><th>Company</th><th class="num">Rate</th><th class="num">Beat%</th><th></th></tr></thead>
       <tbody>${r.threat_list.map(t => `
         <tr class="clickable" data-id="${t.id}">
           <td><span class="tdot" style="background:var(--${t.crew.color})"></span>${esc(t.id)}</td>
           <td class="t-company" title="${esc(t.crew.company)}">${esc(t.crew.company)}</td>
           <td class="num">${fmtRate(t.crew.rate)}</td>
           <td class="num">${t.beat_pct}%</td>
           <td><button class="btn btn-sm dossier-btn icon-btn" data-dossier="${esc(t.id)}" title="Competitor dossier — join every run's read on this crew" aria-label="Open competitor dossier for ${esc(t.id)}"><svg class="i i-sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/><path d="M8 13h8"/><path d="M8 17h5"/></svg></button></td>
         </tr>`).join('')}</tbody></table>`
    : `<div class="hint" style="margin-top:9px">No single crew is cheaper at 30% or more of the sampled points.</div>`;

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
    ${ctxStamp(...(r.ctx ? [YEARS[r.ctx.year].label, plStampText(r.ctx.plKey, r.ctx.plSlider, r.ctx.thin || null), r.ctx.testRate != null ? `test rate ${fmtRate(r.ctx.testRate)}` : null, `${r.ctx.radius} mi disc · ${r.total_pts} pts`] : []))}
    <div style="margin-top:8px;display:flex;gap:4px;flex-wrap:wrap">
      <span style="display:inline-block;padding:2px 7px;border-radius:999px;font-size:12px;font-weight:600;background:rgba(16,185,129,.18);border:1px solid rgba(16,185,129,.5)">1–5: ${r.band1_5}</span>
      <span style="display:inline-block;padding:2px 7px;border-radius:999px;font-size:12px;font-weight:600;background:rgba(132,204,22,.18);border:1px solid rgba(132,204,22,.5)">6–10: ${r.band6_10}</span>
      <span style="display:inline-block;padding:2px 7px;border-radius:999px;font-size:12px;font-weight:600;background:rgba(234,179,8,.18);border:1px solid rgba(234,179,8,.5)">11–20: ${r.band11_20}</span>
      <span style="display:inline-block;padding:2px 7px;border-radius:999px;font-size:12px;font-weight:600;background:rgba(249,115,22,.18);border:1px solid rgba(249,115,22,.5)">21+: ${r.band21plus}</span>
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
      <div class="result-cell"><div class="rc-val">${be ? fmtRate(be) : '—'}</div><div class="rc-label">Tie rate vs main competitor</div></div>
    </div>
    ${be ? `<div class="hint" style="margin-top:7px">Tie rate vs main competitor <b>${esc(topThreat.id)}</b> (${fmtRate(topThreat.rate)}) at zone center: charge ≤ <b>${fmtRate(be)}</b> to tie its delivered cost. A competitive tie-point, not an economic break-even.</div>` : ''}`;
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
/* Rate rank by the one tie rule: 1 + real crews with a strictly lower rate; `tied` = other real
   crews at exactly this rate. Cached per field (DATA.crews is rebuilt on a year switch and when
   a test crew is added or removed). */
const _rateRankCache = new WeakMap();
function rateRankInfo(c) {
  let m = _rateRankCache.get(DATA.crews);
  if (!m) {
    const rates = DATA.crews.filter(x => !x.hypo).map(x => x.rate).sort((a, b) => a - b);
    const below = (r) => { let lo = 0, hi = rates.length; while (lo < hi) { const mid = (lo + hi) >> 1; if (rates[mid] < r) lo = mid + 1; else hi = mid; } return lo; };
    const atOrBelow = (r) => { let lo = 0, hi = rates.length; while (lo < hi) { const mid = (lo + hi) >> 1; if (rates[mid] <= r) lo = mid + 1; else hi = mid; } return lo; };
    m = { below, atOrBelow }; _rateRankCache.set(DATA.crews, m);
  }
  const b = m.below(c.rate), same = m.atOrBelow(c.rate) - b;
  return { rank: b + 1, tied: Math.max(0, same - (c.hypo ? 0 : 1)) };
}
/* 2026-12-18 (the review circled "#132=" twice: once as "?", once as a possible logic error): a shared
   rank is said in words. `tieTag` is the one marker for it, in rate ranks and incident ranks. */
const tieTag = '<span class="tie-tag">tied</span>';
function rateRankText(c) { const r = rateRankInfo(c); return `#${r.rank}${r.tied ? ' ' + tieTag : ''}`; }
/* "132nd lowest of 880 rates, tied with 9 others" — the rate rank spelled out. */
function ordinal(n) { const v = n % 100, k = n % 10; return n + (v >= 11 && v <= 13 ? 'th' : k === 1 ? 'st' : k === 2 ? 'nd' : k === 3 ? 'rd' : 'th'); }
function rateRankWords(c) {
  const r = rateRankInfo(c), n = DATA.crews.filter(x => !x.hypo).length;
  const pos = r.rank === 1 ? 'the lowest' : `${ordinal(r.rank)} lowest`;
  return `${pos} of ${n} rates${r.tied ? `, tied with ${r.tied} other${r.tied === 1 ? '' : 's'}` : ''}`;
}
function rateRankTitle(c) {
  const r = rateRankInfo(c);
  return `Rate rank in ${YEARS[STATE.year].label}: 1 + the number of crews with a lower hourly rate${r.tied ? `. ${r.tied} other crew${r.tied === 1 ? '' : 's'} charge exactly the same rate and share this rank (tied)` : ''}. It counts price only, across the whole field. Ranks at a fire add travel and differ by place.`;
}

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
    company: 'Test crew (what-if)',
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
/* Where a rate stands in the active year's real field (third pass): rank among the real crews
   (ties share the best place, as everywhere else), how many share it, its tier and the distance
   to the next tier, its percentile and its distance from the median. Works for the draft rate
   before the pin is placed, so the user can judge a rate before committing to it. */
function rateStanding(rate) {
  const real = DATA.crews.filter(c => !c.hypo);
  const below = real.filter(c => c.rate < rate - 1e-9).length;
  const same = real.filter(c => Math.abs(c.rate - rate) < 1e-9).length;
  const tier = tierForRank(rate);
  const i = TIER_ORDER.indexOf(tier);
  const nextUp = i < TIER_ORDER.length - 1 ? TIER_ORDER[i + 1] : null;
  const toNext = nextUp ? TIERS[tier].max - rate : null;
  const med = medianOf(real.map(c => c.rate));
  const cheaper = real.length ? Math.round((real.length - below - same) / real.length * 100) : 0;
  return { rank: below + 1, of: real.length + 1, same, tier, nextUp, toNext, med, cheaper };
}
function rateStandingHtml(rate, prev) {
  const st = rateStanding(rate);
  const t = TIERS[st.tier];
  const was = prev && prev.rank !== st.rank ? ` <span class="hr-was">was #${prev.rank}</span>` : '';
  const medGap = st.med != null ? rate - st.med : null;
  return `<div class="hr-chips">
      <span class="hr-chip" title="Rate rank among ${st.of} crews (the real ${YEARS[STATE.year].label} field plus this test crew); equal rates share a rank"><b>#${st.rank}</b> of ${st.of}${st.same ? ` <span class="hint">(tied with ${st.same})</span>` : ''}${was}</span>
      <span class="hr-chip" title="${esc(t.name)} tier: ${esc(t.label)}"><span class="tdot" style="background:var(--${st.tier})"></span>${t.name}${st.nextUp ? ` <span class="hint">· ${fmtRate(st.toNext)} under ${TIERS[st.nextUp].name}</span>` : ''}</span>
      <span class="hr-chip" title="Calculated: rate × 20 × 14 × 8, before travel"><b>${fmtMoney(baseCostFor(rate))}</b> <span class="hint">base cost</span></span>
    </div>
    <div class="hint hr-where">Cheaper than ${st.cheaper}% of ${YEARS[STATE.year].label} crews${medGap != null ? `; ${Math.abs(medGap) < 0.005 ? 'at' : `${fmtRate(Math.abs(medGap))} ${medGap < 0 ? 'under' : 'over'}`} the median (${fmtRate(st.med)})` : ''}.</div>`;
}
/* One rate control, used by the Test crew panel: − / + steps of $0.25 (Shift: $1), a typed
   value, and a slider over the real span of both contract years with the median marked. */
let hypoPrevStanding = null, hypoPrevAt = 0, hypoClampNote = '';
function hypoRateControlHtml(rate) {
  const b = allYearsRateBounds();
  const lo = Math.floor(b.min), hi = Math.ceil(b.max);
  const real = DATA.crews.filter(c => !c.hypo);
  const med = medianOf(real.map(c => c.rate));
  const pos = (v) => ((Math.min(hi, Math.max(lo, v)) - lo) / (hi - lo) * 100).toFixed(2);
  let from = lo;
  const strip = TIER_ORDER.map(t => { const to = Math.min(hi, Math.max(from, TIERS[t].max)); const w = (to - from) / (hi - lo) * 100; from = to; return w > 0 ? `<i style="width:${w.toFixed(2)}%;background:var(--${t})"></i>` : ''; }).join('');
  return `<div class="hr-rate">
      <button type="button" class="btn hr-step" data-hnudge="-0.25" aria-label="Lower the rate by 25 cents (Shift: by $1)">−</button>
      <label class="hr-val"><span class="sr-only">Test crew hourly rate</span><span class="hr-cur">$</span><input id="hypo-rate" class="input" type="number" step="0.25" min="${HYPO_RATE_MIN}" max="${HYPO_RATE_MAX}" value="${rate.toFixed(2)}" aria-label="Test crew hourly rate" /><span class="hr-unit">/hr</span></label>
      <button type="button" class="btn hr-step" data-hnudge="0.25" aria-label="Raise the rate by 25 cents (Shift: by $1)">+</button>
    </div>
    <div class="hr-slider">
      <div class="hr-strip" aria-hidden="true">${strip}${med != null ? `<b class="hr-med" style="left:${pos(med)}%" title="${YEARS[STATE.year].label} median ${fmtRate(med)}"></b>` : ''}</div>
      <input id="hypo-rate-slider" class="range" type="range" min="${lo}" max="${hi}" step="0.25" value="${Math.min(hi, Math.max(lo, rate))}" aria-label="Test crew hourly rate (slider)">
      <div class="hr-scale"><span>$${lo}</span><span>median ${med != null ? fmtRate(med) : '—'}</span><span>$${hi}</span></div>
    </div>
    ${hypoClampNote ? `<div class="note-flag hr-clamp" role="status">${hypoClampNote}</div>` : ''}`;
}
function renderHypotheticalDDLTool() {
  const panel = $('hypo-panel');
  const h = STATE.hypoCrew;
  const placing = STATE.mode === 'hypo_placing';
  const rate = h ? h.rate : hypoDraftRate;
  // keep keyboard focus on the control that was used (the panel is rebuilt on every change)
  const ae = document.activeElement;
  const focusSel = ae && panel.contains(ae) ? (ae.id ? '#' + ae.id : ae.dataset.hnudge ? `[data-hnudge="${ae.dataset.hnudge}"]` : null) : null;
  const prev = hypoPrevStanding && performance.now() - hypoPrevAt < 4000 ? hypoPrevStanding : null;
  const av = fieldAvailability(DATA.crews, effectiveKeepFraction(STATE.plKey));
  panel.innerHTML = `
    <div class="panel-head">
      <div>
        <div class="panel-title" style="color:var(--violet-text)">⚲ Test crew</div>
        <div class="panel-sub">${h ? esc(h.ddl) : placing ? 'Click the map where it should be based' : 'Not placed yet'}</div>
      </div>
      <div class="panel-head-btns">
        <button class="panel-min" data-min title="Minimize">–</button>
        <button class="panel-close" data-pc="hypo-panel" title="Close">×</button>
      </div>
    </div>
    <div class="panel-body">
      <div class="section hr-sec" style="border-top:none;padding-top:0">
        <div class="section-title"><span><span class="accent">$</span> Hourly rate</span>${infoDot('Test crew', `A what-if crew. Once placed it is ranked by the same cost formula as the real crews and counted in the incident table, competitive radius, crew coverage, company coverage and local rates. It never changes the real data or the availability threshold. Rates are kept between $${HYPO_RATE_MIN} and $${HYPO_RATE_MAX}: $10 beyond the lowest and highest rate in either contract year.`)}</div>
        ${hypoRateControlHtml(rate)}
        ${rateStandingHtml(rate, prev)}
        ${h && av.cutoffRate != null && h.rate < av.cutoffRate
          ? `<div class="hint geo-approx">Under the availability threshold (${fmtRate(av.cutoffRate)}/hr): like any crew that cheap it is treated as busy elsewhere, unless it is the crew being analyzed.</div>` : ''}
      </div>
      <div class="section">
        <div class="section-title"><span><span class="accent">⚑</span> Base</span>${h ? `<span class="filter-readout">${h.lat.toFixed(3)}, ${h.lng.toFixed(3)}</span>` : ''}</div>
        <button id="hypo-place" data-toggle class="btn full ${placing ? 'active' : ''}">${placing ? 'Click the map to drop the pin… (Esc cancels)' : h ? 'Move the pin' : 'Click the map to place it'}</button>
      </div>
      ${h ? `
      <div class="section btn-row hr-actions">
        <button id="hypo-open-planner" class="btn btn-primary">Study it in the Planner</button>
        <button id="hypo-remove" class="btn">Remove</button>
      </div>` : ''}
    </div>`;
  panel.hidden = false; dockNote(panel.id);
  wireMinimize(panel);
  if (focusSel) { const f = el(focusSel, panel); if (f) f.focus({ preventScroll: true }); }

  el('[data-pc]', panel).addEventListener('click', closeHypoTool);
  $('hypo-place').addEventListener('click', () => enterHypoPlacement());
  const rateInput = $('hypo-rate');
  rateInput.addEventListener('change', () => commitHypoRate(parseFloat(rateInput.value)));
  const slider = $('hypo-rate-slider');
  slider.addEventListener('input', () => { rateInput.value = parseFloat(slider.value).toFixed(2); });
  slider.addEventListener('change', () => commitHypoRate(parseFloat(slider.value)));
  panel.querySelectorAll('[data-hnudge]').forEach(b =>
    b.addEventListener('click', (e) => commitHypoRate((parseFloat(rateInput.value) || hypoDraftRate) + parseFloat(b.dataset.hnudge) * (e.shiftKey ? 4 : 1))));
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
  if (hypoPlaceOrigin === 'planner') { plannerSubjectKind = 'hypo'; plannerFocus = 'crew'; }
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
  if (isNaN(rate)) { refreshHypoToolIfOpen(); refreshPlannerIfOpen(); return; }   // put the box back
  // Third pass: held to $35–$100 ($10 beyond the real span of both contract years). A typed
  // $500 used to be accepted and $0.50 silently became $1.00; now the panel says what it did.
  const asked = Math.round(rate * 100) / 100;
  const kept = Math.min(HYPO_RATE_MAX, Math.max(HYPO_RATE_MIN, asked));
  hypoClampNote = kept !== asked ? `${fmtRate(asked)} is outside the range the test crew can take; it is set to ${fmtRate(kept)} (rates are kept between $${HYPO_RATE_MIN} and $${HYPO_RATE_MAX}).` : '';
  const before = rateStanding(STATE.hypoCrew ? STATE.hypoCrew.rate : hypoDraftRate);
  hypoPrevStanding = before; hypoPrevAt = performance.now();
  hypoDraftRate = kept;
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
   (rate optimizer, candidate DDL finder, redundancy). All ranking flows
   through the unmodified engine via planner.js composition helpers; this
   block owns only UI state, panel rendering, and chunked run driving.
   Nothing here executes unless the Planner is open, so existing outputs are
   untouched while it is closed.
   ============================================================ */

/* -- Shared planning state (module lets, mirroring the coverage-state pattern) -- */
let hypoScenario = 'probe';     // 'probe' | 'add' | 'replace' (approved scenario semantics)
let hypoReplaceIds = new Set(); // explicit replacement scope for 'replace'
let plannerBand = 'top10';      // competitiveness band: top5 | top10 | top20 (NO top-30)
let plannerThreshold = 50;      // X% — share of sampled points that must sit in the band
let plannerRadius = ZONE_SIM.defaultRadius;          // sample radius (same bounds as zone sim)
let plannerMaxCandidates = 40;  // bases question: the nearest K existing crew bases
let finderSort = 'limit';       // 'limit' | 'share' | 'going'
let plannerJob = null;          // active chunked run (cancel handle)
let optimizerRun = null;        // last optimizer result snapshot
let finderRun = null;           // last finder result snapshot
let redundRun = null;           // last redundancy result snapshot
let auditRun = null;            // last company-audit result snapshot
// Test-crew rate bounds (third pass): $10 either side of the lowest / highest rate in either
// contract year ($37.93–$99.00 today). A typed rate outside is pulled back and the panel says so.
const HYPO_RATE_MIN = 35, HYPO_RATE_MAX = 100;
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
let plannerTool = 'optimizer';  // 'optimizer' | 'finder' | 'redund'
let plannerSubjectKind = 'hypo';// preferred subject: 'real' | 'hypo' (resolver falls back)
let redundMode = 'placement';   // 'placement' (subject vs company) | 'audit' (company internal)
// Third pass: what the Planner is about. 'crew' = the real crew or test crew picked below;
// 'company' = a whole company (the company audit). plannerHypoCompany = the company a test
// crew joins when Coverage has not chosen one (default: the home company).
let plannerFocus = 'crew';
let realScenario = 'probe';      // a real crew: 'probe' (market as it is) | 'replace' (some sister crews removed)
let plannerHypoCompany = null;
let auditPinned = null;          // crew id whose cells stay outlined after a row click
let auditDrawnFor = null;        // the audit run whose cells are on the map
let finderSelectedKey = null;   // finder row/marker linkage

const PLANNER_BANDS = [['top5', 'Top-5'], ['top10', 'Top-10'], ['top20', 'Top-20']];
// Scenario metadata: label, full sentence, and a badge color (reused by the pill).
const SCENARIO_META = {
  probe:   { label: 'Stand-alone',    color: '#38bdf8', full: 'Stand-alone — ranked against every other crew as the market is' },
  add:     { label: 'Joins company',  color: '#10b981', full: 'Joins a company — that company\'s crews are on its side: never set aside by the availability assumption, and counted as sister crews, not rivals' },
  replace: { label: 'Replaces crews', color: '#f59e0b', full: 'Replaces crews — the ticked company crews leave the field; the rest of the company is on its side' },
};
// What each question's detail shows, for the info note at the top of it.
const TOOL_INFO = {
  optimizer: { name: 'Rate', q: 'For each rank band, the highest rate at which the crew still ranks in it at the chosen share of the sample points around its base. Worked out exactly from the ranking formula, to the cent, with every other crew at its published rate and base. It shows how the ranking responds to a rate. It is not a price recommendation: it knows nothing about costs, margins, or whether a crew is available or chosen.' },
  sweep:     { name: 'Rate on the map', q: 'As the rate moves up or down, where ground is kept, lost, gained or passed to a sister crew, and at which steps it changes sharply. “Ground” is the map cells where it ranks in the top 20.' },
  cushion:   { name: 'Other companies', q: 'Which companies have a crew in the top 20 around its base, and, in the map cells where this crew is itself top-20, how many dollars a day cheaper it is than the cheapest crew of another company.' },
  finder:    { name: 'Bases', q: 'The rate question asked again at the existing crew bases nearest to it: where would a crew at this rate hold its standing to a higher rate? The app does not know whether a site is available, what it costs, or whether the agreement allows it.' },
  redund:    { name: 'Its company', q: 'Does this crew reach ground its company’s other crews do not, or ground they already reach? Shared ground is not waste: it is backup when a crew is committed.' },
};
/* The Planner is organised by QUESTION (2026-11-29), and since 2026-12-18 each question is
   listed with its answer: the quick ones are worked out as soon as a crew is picked, the
   heavier ones in the background, so nothing waits behind a Run button. Opening a question
   shows the picture behind its answer and where to go next. */
const PLANNER_QUESTIONS = [
  // 2026-11-30: "What should it charge?" read as price advice. The tools show how the ranking
  // formula responds to a rate; the user sets the rate.
  { key: 'rate',    label: 'How does its rate affect its standing?', tools: ['optimizer', 'sweep'] },
  { key: 'rivals',  label: 'How does it compare with other companies?', tools: ['cushion'] },
  { key: 'site',    label: 'Where could it be based?', tools: ['finder'] },
  { key: 'overlap', label: 'What does it add to its company?',  tools: ['redund'] },
];
/* The words depend on the subject: a real crew already has a base and a company. */
function questionLabel(q, subj) {
  const real = subj && !subj.crew.hypo;
  if (q.key === 'site') return real ? 'Where else could it be based?' : 'Where could it be based?';
  if (q.key === 'overlap') return real ? 'What does it add to its company?' : 'What would it add to a company?';
  return q.label;
}
const RATE_VIEWS = {
  optimizer: ['Chart', 'Its standing around its base at every rate'],
  sweep:     ['Map', 'The map as the rate moves: ground kept, lost, gained or passed to a sister crew'],
};
/* A company as the subject has two questions of its own. */
const CO_QUESTIONS = [
  { key: 'corates', label: 'How do its crews stand on rate?' },
  { key: 'audit',   label: 'Which crews cover the same ground?' },
];
let plannerCoTool = 'corates';
let coRatesRun = null;          // last company rate table
let coRatesSort = 'room';       // 'room' | 'rate' | 'limit'
const questionOf = (tool) => PLANNER_QUESTIONS.find(q => q.tools.includes(tool)) || PLANNER_QUESTIONS[0];
let lastRateTool = 'optimizer';      // the rate view to come back to
const plFold = { target: false, scn: false, inputs: false, finder: false, cushion: false, sweep: false };   // which "change…" folds the user has opened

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
    · ranking cost = the agreement's formula as quoted in the project's research brief: 20 people × 14-hour shift × 8-day assignment, plus round-trip air miles at 50 mph (a ranking device, not pay)
    · exact cost ties share a rank (the agreement settles them by a drawing; the app shows the best place a tied crew could draw)
    · availability = an assumption: crews priced under the scenario's threshold are treated as committed elsewhere, all together, nationally. The PL shares are not calibrated; 2026 orders often went to crews well down the list
    · competitors are static (no re-pricing response)
    · the crew being analyzed is always treated as available
    · demand assumed uniform across US land area (ocean, Canada and Mexico are not sampled)
  </div></details>`;
const ASSUME_HTML = `<div class="hint" style="margin-top:4px;opacity:.75">every place counts the same · competitors keep their published rates</div>${ASSUMPTIONS_DETAILS}`;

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
/* The tool's own inputs: part of a result's key (plRunKey), so changing the radius, the
   number of bases or a rate-map setting works the answer out again. */
function toolInputsSig(tool) {
  // band and share are read off a result when it is shown; only what the result is worked out FROM belongs here
  if (tool === 'optimizer' || tool === 'leaders') return String(plannerRadius);
  if (tool === 'finder') return JSON.stringify([plannerRadius, plannerMaxCandidates]);
  if (tool === 'sweep') return JSON.stringify([sweepGridCfg, sweepNoisePct]);
  if (tool === 'cushion') return String(cushionThinPerDay);
  return null;
}
function runCtx(spec = null, kind = 'tool', tool = null) {
  return { inputs: tool ? { tool, sig: toolInputsSig(tool) } : null, year: STATE.year, plKey: STATE.plKey, plSlider: STATE.plSlider, thin: sitrepStamp(), scenario: spec && spec.scenario ? spec.scenario : hypoScenario,
    overlap: kind === 'overlap', kind: kind === 'overlap' ? 'tool' : kind, specSig: specSig(spec), mates: spec && spec.mates ? spec.mates.length : 0, removed: spec && spec.removed ? spec.removed.length : 0 };
}
function runCtxParts(ctx) { return ctx ? [YEARS[ctx.year].label, plStampText(ctx.plKey, ctx.plSlider, ctx.thin || null)] : liveCtxParts(); }
const PLANNER_NUM_LABELS = {
  'pl-threshold': 'Share of sampled points that must land in the band, percent',
  'pl-radius': 'Sample radius in miles', 'pl-cushion-thin': 'Thin-cushion threshold, dollars per day',
  'pl-sweep-min': 'Sweep band lower bound, percent of current rate', 'pl-sweep-max': 'Sweep band upper bound, percent of current rate',
  'pl-sweep-step': 'Sweep step, dollars per hour', 'pl-sweep-noise': 'Cliff threshold, percent of current area',
};
const plannerNum = (id, val, step, min, max, w = 62) =>
  `<input id="${id}" class="input" type="number" step="${step}" min="${min}" max="${max}" value="${val}" style="width:${w}px" aria-label="${PLANNER_NUM_LABELS[id] || id}">`;

function cancelPlannerJob({ byUser = false } = {}) {
  if (plannerJob) {
    plannerJob.cancel(); plannerJob = null;
    // Only a Cancel the user pressed keeps a run from starting again by itself.
    if (!byUser) plAutoTried.delete(plannerJobTool);
    if (!plannerJobBg) hideProgress();
    plannerJobTool = null; plannerJobBg = false;
  }
  // Every Planner run, overlay and year switch comes through here: the company check gives way
  // too, so only one job ever owns the progress chip (and its Cancel). Review finding 2026-11-30.
  if (coPosJob) cancelCompanyPosition();
}

/* Real crews only (no hypothetical) — the candidate-site pool. */
function plannerRealCrews() { return DATA.crews.filter(c => !c.hypo); }
/* The market a Planner subject competes in: every crew on the map, INCLUDING a placed
   hypothetical. It used to drop the hypothetical, so with one placed the crew panel, the
   moat and the incident table counted it as a competitor while the Planner did not
   (T2C593 with a cheaper hypothetical on its base: radius top-10 0% vs Headroom 48% at the
   same rate). When the hypothetical is itself the subject the engine skips it by id. */
function plannerMarketCrews() { return DATA.crews; }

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
  const picked = side ? all.filter(c => coverageGroupOf(c.id) === side) : all;
  // Nothing picked in Coverage (2026-11-30): a real crew's company is its own company, so use
  // it instead of sending the user to the Coverage panel first. Without a subject, the home
  // company. A hypothetical still needs a company chosen for it.
  if (subjCrew && !subjCrew.hypo && !picked.some(c => c.company === subjCrew.company)) {
    // 2026-11-30 (review): Coverage holding ANOTHER company used to make a real crew's
    // "vs its company" check run against that company's crews.
    return ownCompanyCrews(subjCrew.company);
  }
  if (!picked.length) {
    if (!subjCrew) { const home = homeCompanyName(); if (home) return ownCompanyCrews(home); }
    // A test crew joins the company chosen for it in the Planner (home company by default).
    else if (subjCrew.hypo) { const co = plannerHypoCompanyName(); if (co) return ownCompanyCrews(co); }
  }
  return picked;
}
function ownCompanyCrews(company) { return DATA.crews.filter(c => !c.hypo && c.company === company); }
/* Where the company scope came from, for the result text. */
function plannerScopeSource() {
  // Read from the scope actually used, so the words cannot drift from the crews compared.
  const sc = plannerScopeCrews();
  const fromCoverage = sc.length > 0 && sc.every(c => coverageSelectedIds.has(c.id));
  const subj = plannerSubject();
  if (fromCoverage) return 'the crews selected in Coverage';
  if (subj && subj.crew.hypo && sc.length) return `${plainCompany(sc[0].company)} (chosen in the Planner)`;
  return 'its own company' + (coverageSelectedIds.size ? ' (Coverage holds another company)' : ' (nothing selected in Coverage)');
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
/* Third pass: a REAL crew is ranked as the market is ('probe'), or with some of its sister
   crews removed ('replace'). "New company" and "joins a company" describe a crew that does
   not exist yet, so they apply to the test crew only. */
function scenarioFor(subj) {
  if (subj && !subj.crew.hypo) return realScenario;
  return hypoScenario;
}
function plannerHypoCompanyName() {
  const n = plannerHypoCompany || homeCompanyName();
  return n && DATA.crews.some(c => !c.hypo && c.company === n) ? n : null;
}
function buildPlannerSpec(scenario = scenarioFor(plannerSubject()), keepFraction = null) {
  // The subject cannot replace itself: ticked, it used to be listed as "replaced" while its
  // own numbers were computed exactly as in Add (removed, then put back as the subject).
  const subj = plannerSubject();
  const replaceIds = subj ? new Set([...hypoReplaceIds].filter(id => id !== subj.crew.id)) : hypoReplaceIds;
  return composeScenarioField({
    scenario,
    realCrews: plannerMarketCrews(),
    scopeCrews: plannerScopeCrews(),
    replaceIds,
    plKey: STATE.plKey,
    keepFraction,
  });
}

/* Crews left in the field after thinning (the engine's own thinning, not a re-derivation). */
function plannerFieldSize(spec) {
  return spec.keep >= 1 ? spec.field.length : thinFieldGlobal(spec.field, spec.keep).length;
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
/* What a scenario still needs, for the answer line of each question. */
function plBlockedWords() {
  const sp = buildPlannerSpec();
  return sp.ok ? '' : sp.reason === 'no-replace' ? 'Tick the crews it replaces first.' : 'Choose its company first.';
}
function plannerBlockedHtml(spec) {
  if (spec.reason === 'no-scope') return `
    <div class="hint">Pick the company it belongs to above (or in the <b>Coverage</b> panel).</div>`;
  if (spec.reason === 'no-replace') return `
    <div class="hint">Tick at least one crew in the list above to take out of the field, so no crew is silently left active.</div>`;
  return `<div class="hint">Scenario not ready.</div>`;
}

/* ============================================================
   Planning workspace — one dedicated panel (subject picker · scenario ·
   tool switcher · inputs · results · map linkage). Everything below is UI +
   run driving; every rank/cost/share comes from the unmodified engine via
   planner.js. Nothing runs unless the workspace is open; while it is, each question is
   worked out as soon as its subject and settings are known (2026-12-18: no Run buttons).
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
  if (preferKind && plannerSubjectOptions().some(o => o.kind === preferKind)) { plannerSubjectKind = preferKind; plannerFocus = 'crew'; }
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
  MapView.clearAuditCells(); auditDrawnFor = null; auditPinned = null;
  MapView.clearPlannerSites();
  clearCushionLayer();
  clearSweepLayer();
  plLayerKey = null;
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

/* ---- Run identity (2026-12-18): results follow the settings ----
   Every result carries the key of what it was worked out for: the tool, the subject (year,
   id, base, rate), the scenario and its company crews, the availability setting, the test
   crew on the map (it competes with every real crew), and the tool's own inputs. A result
   is shown only while its key matches the screen, and is worked out again when it does not.
   The panel no longer shows results under a "settings changed, re-run" flag, and a real
   crew's results can no longer survive a test crew being placed, moved or re-rated (before
   this they did, unflagged). */
const fieldSig = () => (STATE.hypoCrew ? subjectKey(STATE.hypoCrew) : '');
function plToolSpec(tool, subj) { return tool === 'redund' ? buildPlannerSpec(redundScenario(subj)) : buildPlannerSpec(); }
function plRunKey(tool, subj, spec = plToolSpec(tool, subj)) {
  if (!subj || !spec || spec.ok === false) return null;
  return [tool, subjectKey(subj.crew), specSig(spec), STATE.plKey, STATE.plSlider, sitrepStamp() || '', fieldSig(), toolInputsSig(tool) || '', tool === 'redund' ? plannerScopeSource() : ''].join('|');   // the overlap result names where its company crews came from
}
const plRuns = () => ({ optimizer: optimizerRun, finder: finderRun, redund: redundRun, cushion: cushionRun, sweep: sweepRun });
/* The tool's result for the subject and settings on screen, or null. */
function plReady(tool, subj) {
  const key = plRunKey(tool, subj), run = plRuns()[tool];
  return key && run && run.key === key ? run : null;
}
function coRunKey(tool) {
  const sc = companyFocusScope();
  if (!sc.name || !sc.crews.length) return null;
  return [tool, STATE.year, sc.crews.map(c => c.id).sort().join(','), STATE.plKey, STATE.plSlider, sitrepStamp() || '', fieldSig(), tool === 'corates' ? plannerRadius : ''].join('|');
}
function coReady(tool) {
  const key = coRunKey(tool), run = tool === 'audit' ? auditRun : coRatesRun;
  return key && run && run.key === key ? run : null;
}

/* ---- Answers without a Run button ----
   After each render: the question on screen is worked out first (with the progress chip and
   its Cancel), then the other questions quietly, one job at a time. A run the user stopped
   is not started again behind their back; the panel offers a button instead. */
const plAutoTried = new Map();   // tool -> key of the run already started for it
let plannerJobTool = null;       // which tool the running job belongs to
let plannerJobBg = false;        // a quiet background run (no progress chip)
function plStart(tool, opts) {
  if (tool === 'finder') runFinder(opts);
  else if (tool === 'redund') runRedundancy(opts);
  else if (tool === 'cushion') runCushion(opts);
  else if (tool === 'sweep') runSweepTool(opts);
  else if (tool === 'corates') runCompanyRates(opts);
  else if (tool === 'audit') runCompanyAudit(opts);
}
function plannerAutoRun() {
  if (!plannerOpen || $('planner-panel').hidden) return;
  const company = plannerFocus === 'company';
  const subj = company ? null : plannerSubject();
  if (!company && !subj) return;
  const front = company ? plannerCoTool : plannerTool;
  const order = (company ? [front, 'corates', 'audit'] : [front, 'cushion', 'finder', 'redund'])
    .filter((t, i, a) => t !== 'optimizer' && a.indexOf(t) === i);
  for (const tool of order) {
    const active = tool === front;
    if (tool === 'sweep' && !active) continue;                 // the rate map is a map view: only when asked for
    if (tool === 'redund' && redundScenario(subj) === 'probe') continue;
    const key = company ? coRunKey(tool) : plRunKey(tool, subj);
    if (!key) continue;
    const have = company ? (tool === 'audit' ? auditRun : coRatesRun) : plRuns()[tool];
    if (have && have.key === key) continue;
    if (plannerJob) {
      // a quiet run for another question gives way to the one on screen
      if (active && plannerJobBg && plannerJobTool !== tool) cancelPlannerJob();
      else return;
    }
    if (plAutoTried.get(tool) === key) continue;
    plAutoTried.set(tool, key);
    plStart(tool, { bg: !active });
    if (plannerJob) return;
  }
}
/* A run finished. The question on screen is redrawn; a background one only fills in its
   answer line, so nothing the user is reading or dragging is rebuilt under the pointer. */
function plannerRunDone(tool) {
  if (!plannerOpen || $('planner-panel').hidden) return;
  const front = plannerFocus === 'company' ? plannerCoTool : plannerTool;
  if (tool === front) renderPlannerPanelSoon();
  else { updateQuestionAnswers(); plannerAutoRun(); }
}
function updateQuestionAnswers() {
  const panel = $('planner-panel');
  if (plannerFocus === 'company') {
    panel.querySelectorAll('[data-qa]').forEach(n => { n.innerHTML = coAnswerHtml(n.dataset.qa); });
    return;
  }
  const subj = plannerSubject();
  if (!subj) return;
  panel.querySelectorAll('[data-qa]').forEach(n => { n.innerHTML = questionAnswerHtml(n.dataset.qa, subj); });
}
/* "Working…" for a result that is on its way, or a button when the run was stopped. */
function plPendingHtml(tool, key, text, btnId) {
  const running = plannerJob && plannerJobTool === tool;
  if (!running && plAutoTried.get(tool) === key) return `<div class="pl-pending"><span>Stopped before it finished.</span> <button type="button" id="${btnId}" class="btn btn-sm">Run it</button></div>`;
  return `<div class="pl-pending" role="status"><span class="pl-spin" aria-hidden="true"></span>${text}</div>`;
}
const plWait = (t) => `<span class="pl-q-wait">${t}</span>`;
function plAnswerPending(tool, key, text) {
  if (!key) return plWait(plBlockedWords() || 'Choose its company first.');
  const running = plannerJob && plannerJobTool === tool;
  return plWait(!running && plAutoTried.get(tool) === key ? 'Not worked out. Open to run it.' : text);
}

/* ---- The cost-gap and rate-map cells belong to the question on screen ----
   Drawn when their question is open and its result is current, taken off when another
   question is opened. Drawn once per result: if the user then turns on an overlay, the
   overlay keeps the map until the question is opened again or its result changes. */
let plLayerKey = null;
function syncPlannerMap() {
  const subj = plannerFocus === 'company' ? null : plannerSubject();
  const tool = subj && plannerOpen ? plannerTool : null;
  const run = tool === 'cushion' || tool === 'sweep' ? plReady(tool, subj) : null;
  const drawable = run && (tool === 'sweep' || (run.summary && run.summary.heldCells > 0));
  if (!drawable) {
    if (cushionDrawn || sweepDrawn) releasePlannerLayers();
    plLayerKey = null;
    return;
  }
  if (plLayerKey === run.key) return;
  plLayerKey = run.key;
  if (tool === 'sweep') { drawSweepMap(); return; }
  if (STATE.activeOverlay) clearActiveOverlay();
  sweepDrawn = false; MapView.clearSweepHighlight();
  MapView.showCushionCells(run.crew, run.cells, run.thinPerDay);
  showCushionLegend(run.crew, run.thinPerDay, run.ctx);
  cushionDrawn = true;
  syncMarkerNeutral();
}

function renderPlannerPanel() {
  const panel = $('planner-panel');
  const prevBody = el('.panel-body', panel);
  const prevScroll = prevBody ? prevBody.scrollTop : 0;   // rebuilt below — keep the user's place
  const ae = document.activeElement;                       // …and keyboard focus (arrow-keying the sweep slider)
  const focusId = ae && ae.id && panel.contains(ae) ? ae.id : null;
  const focusNudge = ae && panel.contains(ae) && ae.dataset && ae.dataset.pnudge ? ae.dataset.pnudge : null;
  const focusQ = ae && panel.contains(ae) && ae.dataset && ae.dataset.q ? ae.dataset.q : null;
  const subj = plannerSubject();
  if (plannerTool === 'redund' && redundMode === 'audit') { plannerFocus = 'company'; plannerCoTool = 'audit'; redundMode = 'placement'; }
  const company = plannerFocus === 'company';
  const activeQ = questionOf(plannerTool);
  if (RATE_VIEWS[plannerTool]) lastRateTool = plannerTool;
  const subLabel = company ? `${plainCompany(plannerCompanyFocusName() || 'no company')} · ${CO_QUESTIONS.find(q => q.key === plannerCoTool).label}`
    : subj ? `${subj.kind === 'hypo' ? 'test crew (hypothetical)' : subj.crew.id} · ${questionLabel(activeQ, subj)}` : 'no crew picked';
  panel.innerHTML = `
    <div class="panel-head">
      <div>
        <div class="panel-title"><span class="accent"><svg class="i i-sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="6" cy="19" r="3"/><path d="M9 19h8.5a3.5 3.5 0 0 0 0-7h-11a3.5 3.5 0 0 1 0-7H15"/><circle cx="18" cy="5" r="3"/></svg></span> Planner</div>
        <div class="panel-sub">${esc(subLabel)}</div>
      </div>
      <div class="panel-head-btns">
        <button class="panel-min icon-btn" id="pl-export" title="Export the results (JSON) — a record of each answer's inputs and figures" aria-label="Export the results as JSON"><svg class="i i-sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><path d="m7 10 5 5 5-5"/><path d="M12 15V3"/></svg></button>
        <button class="panel-min" data-min title="Minimize">–</button>
        <button class="panel-close" data-pc="planner-panel" title="Close (P / Esc)">×</button>
      </div>
    </div>
    <div class="panel-body">
      ${subjectSectionHtml(subj)}
      ${company ? companyBodyHtml() : !subj ? '' : `
      <div class="pl-qlist" id="pl-tools" role="group" aria-label="What do you want to know?">
        ${PLANNER_QUESTIONS.map(q => `<button type="button" class="pl-q${q === activeQ ? ' active' : ''}" data-q="${q.key}"${q.key === 'rate' ? '' : ` data-tool="${q.tools[0]}"`} aria-pressed="${q === activeQ}">
          <span class="pl-q-t">${questionLabel(q, subj)}</span><span class="pl-q-a" data-qa="${q.key}">${questionAnswerHtml(q.key, subj)}</span></button>`).join('')}
      </div>
      ${toolBodyHtml(subj)}`}
    </div>`;
  panel.hidden = false; dockNote(panel.id);
  const body = el('.panel-body', panel);
  if (body && prevScroll) body.scrollTop = prevScroll;
  if (focusId && $(focusId)) $(focusId).focus({ preventScroll: true });
  if (focusNudge) { const f = el(`[data-pnudge="${focusNudge}"]`, panel); if (f) f.focus({ preventScroll: true }); }
  if (focusQ) { const f = el(`.pl-q[data-q="${focusQ}"]`, panel); if (f) f.focus({ preventScroll: true }); }
  wireMinimize(panel);
  wirePlannerWorkspace(panel);
  drawFinderSites();
  syncAuditMap();
  syncPlannerMap();
  plannerAutoRun();
}

/* The top of an open question: its short name, the rate question's two views, and one note
   that holds the definition and the settings the answer was worked out under. */
function detailHeadHtml(tool, spec = null, extra = '') {
  const info = TOOL_INFO[tool];
  const views = RATE_VIEWS[tool]
    ? `<div class="seg seg-sm pl-views" role="group" aria-label="Ways to look at the rate question">${PLANNER_QUESTIONS[0].tools.map(k => `<button class="seg-btn${plannerTool === k ? ' active' : ''}" data-tool="${k}" title="${esc(RATE_VIEWS[k][1])}">${RATE_VIEWS[k][0]}</button>`).join('')}</div>` : '';
  const ctx = spec && spec.ok !== false ? `<br><br>${plannerContextHtml(spec, extra)}` : '';
  return `<div class="pl-dhead"><span class="pl-dhead-t">${info.name}</span>${views}${infoDot(info.name, `${info.q}${ctx}`)}</div>`;
}
const bandLabel = (k = plannerBand) => PLANNER_BANDS.find(([b]) => b === k)[1];
const bandN = (k = plannerBand) => ({ top5: 5, top10: 10, top20: 20 }[k]);
const pct0 = (v) => v.toFixed(0) + '%';
/* The company a subject belongs to, if any (a test crew set up as a new company has none). */
function subjectCompany(subj) {
  if (!subj) return null;
  if (!subj.crew.hypo) return subj.crew.company;
  if (hypoScenario === 'probe') return null;
  const sc = plannerScopeCrews();
  return sc.length ? sc[0].company : null;
}

/* ---- The answer line under each question ---- */
function questionAnswerHtml(key, subj) {
  const bl = bandLabel();
  if (key === 'rate') {
    const r = rateRun(subj);
    if (!r) return plWait(plBlockedWords() || 'Choose its company first.');
    if (!r.limits.n) return `No US land within ${r.radius} mi to rank it on.`;
    const a = rateAnswer(r);
    if (a.lim.unbounded) return `${bl} at any rate: fewer than ${bandN()} other crews are available.`;
    return `${bl} at <b>${pct0(a.shareNow)}</b> of nearby places · holds it up to <b>${fmtRate(a.lim.rate)}</b>`;
  }
  if (key === 'rivals') {
    const L = leadersFor(subj);
    if (!L) return plWait(plBlockedWords() || 'Choose its company first.');
    if (!L.n) return `No US land within ${L.radius} mi to rank it on.`;
    const mine = subjectCompany(subj);
    const other = L.companies.find(c => c.company !== mine);
    return `Top-${L.band} at <b>${pct0(L.subjectShare)}</b> of nearby places${other ? ` · ${esc(plainCompany(other.company).replace(/,?\s*(?:LLC|Inc\.?)?\s*dba\s.*$/i, ''))} leads at <b>${pct0(other.share)}</b>` : ''}`;
  }
  if (key === 'site') {
    const r = plReady('finder', subj);
    if (!r) return plAnswerPending('finder', plRunKey('finder', subj), 'Checking the nearest bases…');
    const s = finderSummary(r, subj);
    if (!s.cur || s.cur.limVal == null) return `${s.others} nearby bases checked.`;
    return s.better
      ? `<b>${s.better}</b> of ${s.others} nearby base towns hold ${bl.toLowerCase()} to a higher rate · best <b>${esc(s.best.town)} +${fmtRate(s.best.diff)}</b>`
      : `None of the ${s.others} nearest base towns holds ${bl.toLowerCase()} to a higher rate.`;
  }
  // overlap
  if (redundScenario(subj) === 'probe') return 'A new company has no sister crews to compare with.';
  const spec = plToolSpec('redund', subj);
  if (!spec.ok) return plWait(plBlockedWords() || 'Choose its company first.');
  const mates = spec.mates.filter(c => c.id !== subj.crew.id);
  const co = mates.length ? esc(plainCompany(mates[0].company)) : 'its company';
  if (!mates.length) return 'It is its company’s only crew.';
  const r = plReady('redund', subj);
  if (!r) return plAnswerPending('redund', plRunKey('redund', subj, spec), `Comparing with ${mates.length} ${co} crews…`);
  const f = r.fold;
  if (f.pctNew == null) return `Not in the top ${f.band} in any map cell, so there is no ground to compare.`;
  if (f.hypoCompetitiveCells === 1) return subj.crew.hypo
    ? `Its only top-${f.band} cell ${f.newReach ? 'would be new ground for' : 'is already reached by'} ${co}`
    : `Its only top-${f.band} cell has ${f.newReach ? 'no other' : 'another'} ${co} crew behind it`;
  return subj.crew.hypo
    ? `<b>${f.newReach}</b> of its ${f.hypoCompetitiveCells} top-${f.band} cells would be new ground for ${co}`
    : `<b>${f.newReach}</b> of its ${f.hypoCompetitiveCells} top-${f.band} cells have no other ${co} crew behind them`;
}

/* Third pass: the subject comes first, as three choices: the real crew that is open, its
   company (the company audit), or a test crew. What each choice CHANGES is stated under it. */
let plannerAuditCompany = null;   // set when Coverage's "Company overlap audit" opened the audit
function plannerCompanyFocusName() {
  if (plannerAuditCompany && ownCompanyCrews(plannerAuditCompany).length) return plannerAuditCompany;
  const real = STATE.selectedCrew && !STATE.selectedCrew.hypo ? STATE.selectedCrew : null;
  if (real) return real.company;
  return coverageCompanyA || homeCompanyName() || null;
}
/* The company audit's crews: the ones ticked in Coverage for that company (two or more), or
   else the whole company. Said on screen either way. */
function companyFocusScope() {
  const name = plannerCompanyFocusName();
  if (!name) return { name: null, crews: [], all: 0, fromCoverage: false };
  const own = ownCompanyCrews(name);
  const picked = own.filter(c => coverageSelectedIds.has(c.id));
  const fromCoverage = picked.length >= 2 && picked.length < own.length;
  return { name, crews: fromCoverage ? picked : own, all: own.length, fromCoverage };
}
function subjectSectionHtml(subj) {
  const placing = STATE.mode === 'hypo_placing';
  const real = STATE.selectedCrew && !STATE.selectedCrew.hypo ? STATE.selectedCrew : null;
  const coName = plannerCompanyFocusName();
  const kind = plannerFocus === 'company' ? 'company' : subj ? subj.kind : null;
  const btn = (k, label, value, extra = '') => `<button type="button" class="pl-subj${kind === k ? ' active' : ''}" data-subj="${k}" aria-pressed="${kind === k}"${extra}><span class="pls-k">${label}</span><span class="pls-v">${value}</span></button>`;
  const seg = `<div class="pl-subjects" id="pl-subject" role="group" aria-label="What to study">
      ${btn('real', 'Crew', real ? esc(real.id) : 'none open', real ? '' : ' disabled title="Open a crew from the list or the map first"')}
      ${btn('company', 'Company', coName ? esc(plainCompany(coName)) : 'none', coName ? '' : ' disabled')}
      ${STATE.hypoCrew ? btn('hypo', 'Test crew', `${fmtRate(STATE.hypoCrew.rate)}/hr`)
        : `<button type="button" id="pl-new-hypo" class="pl-subj${placing ? ' active' : ''}" data-toggle><span class="pls-k">Test crew</span><span class="pls-v">${placing ? 'Click the map to place it' : '+ place one'}</span></button>`}
    </div>`;
  let card = '';
  if (kind === 'company') {
    const sc = companyFocusScope();
    card = `<div class="pl-card"><b>${esc(plainCompany(sc.name))}</b> · ${sc.all} crew${sc.all === 1 ? '' : 's'} in ${YEARS[STATE.year].label}${sc.fromCoverage ? ` · ${sc.crews.length} ticked in Coverage` : ''}</div>`;
  } else if (!subj) {
    card = `<div class="hint" style="margin-top:6px">Open a crew from the list or the map, or place a test crew, to study it.</div>`;
  } else if (subj.kind === 'real') {
    const c = subj.crew;
    const repl = realScenario === 'replace';
    card = `<div class="pl-card"><b>${esc(c.id)}</b> · ${fmtRate(c.rate)}/hr · ${esc(c.hucc_name || c.hucc)} · ${esc(plainCompany(c.company))}
        <div class="hint" id="pl-raterank">${rateRankWords(c)}</div></div>
      <div class="pl-scn-row">
        <div class="seg seg-sm" id="pl-scenario" role="group" aria-label="Market to rank it in">
          <button class="seg-btn${repl ? '' : ' active'}" data-scn="probe">Market as it is</button>
          <button class="seg-btn${repl ? ' active' : ''}" data-scn="replace">Without some sister crews</button>
        </div>
        ${infoDot('Which market', `<b>Market as it is</b>: ranked against every other crew in ${YEARS[STATE.year].label}, its own company's crews included, with the availability assumption applied to everyone. <br><br><b>Without some sister crews</b>: the ${esc(plainCompany(c.company))} crews you tick leave the field (a consolidation what-if); the rest of the company is on its side and kept available.`)}
      </div>
      ${repl ? replaceChecklistHtml(subj) : ''}`;
  } else {
    card = hypoCardHtml(subj, placing);
  }
  return `<div class="section pl-subject-sec" style="border-top:none;padding-top:0">${seg}${card}</div>`;
}
/* The crews of the subject's company that a "replace" scenario takes out, as a checklist. */
function replaceChecklistHtml(subj) {
  const scope = plannerScopeCrews();
  const subjId = subj.crew.id;
  const nRepl = scope.filter(c => c.id !== subjId && hypoReplaceIds.has(c.id)).length;
  if (!scope.length) return '';
  return `<div class="cov-crewlist pl-repl" style="margin-top:6px;max-height:120px">
      ${scope.filter(c => c.id !== subjId).map(c => `<label class="cov-crew"><input type="checkbox" data-replace="${esc(c.id)}"${hypoReplaceIds.has(c.id) ? ' checked' : ''}>
        <span class="tdot" style="background:var(--${c.color})"></span><span class="cov-crew-id">${esc(c.id)}</span>
        <span class="hint">leaves</span><span class="rate-badge ${c.color}">${fmtRate(c.rate)}</span></label>`).join('')}
    </div>
    <div class="hint" style="margin-top:4px">${nRepl} ticked to leave the field.</div>`;
}
/* Test crew: rate + place, then "Who runs it?" as three choices on one line, with what the
   chosen one changes said under it (2026-12-18: three paragraphs were on screen at once). */
function hypoCardHtml(subj, placing) {
  const c = subj.crew;
  const N = plannerMarketCrews().filter(x => !x.hypo).length;
  const sp = buildPlannerSpec(hypoScenario);
  const coSc = plannerScopeCrews();
  const coName = coSc.length ? plainCompany(coSc[0].company) : null;
  const fromCov = coSc.length > 0 && coSc.every(x => coverageSelectedIds.has(x.id));
  const pl = esc(plStampText());
  const noPl = effectiveKeepFraction(STATE.plKey) >= 1 && !sitrepActive();
  const avail = sp.ok ? plannerFieldSize(sp) : null;
  const line = hypoScenario === 'probe' ? `Ranked against all ${N} real crews${noPl ? '' : ` (${avail} available at ${pl})`}. No crew is on its side.`
    : hypoScenario === 'add' ? (sp.ok ? `${sp.mates.length} ${esc(coName)} crews are on its side: kept available, and counted as sister crews, not rivals.${noPl ? '' : ` ${avail} of ${sp.field.length} crews available.`}` : 'Pick its company below.')
    : sp.ok ? `${sp.removed.length} ticked ${esc(coName)} crew${sp.removed.length === 1 ? '' : 's'} leave the field (${N} → ${N - sp.removed.length}); the other ${sp.mates.length} are on its side.`
      : sp.reason === 'no-replace' ? `Tick the ${coName ? esc(coName) + ' ' : ''}crews it replaces below.` : 'Pick its company below.';
  const opt = (k, title) => `<button type="button" class="seg-btn pl-aff${hypoScenario === k ? ' active' : ''}" data-scn="${k}" aria-pressed="${hypoScenario === k}">${title}</button>`;
  const companies = companyList();
  const picker = hypoScenario === 'probe' ? '' : fromCov
    ? `<div class="hint" style="margin-top:6px">Company: <b>${esc(coName)}</b>, from the Coverage panel. ${plannerDuoNote()}</div>`
    : `<label class="pl-aff-co"><span class="ic-label">Company</span>
        <select id="pl-aff-co" class="input" aria-label="Company the test crew belongs to">${coSc.length ? '' : '<option value="" selected disabled>Choose a company…</option>'}${companies.map(co => `<option value="${esc(co.name)}"${coSc.length && co.name === coSc[0].company ? ' selected' : ''}>${esc(co.name)} (${co.count})</option>`).join('')}</select></label>`;
  return `<div class="pl-card"><b>Test crew</b> · ${fmtRate(c.rate)}/hr · ${esc(c.hucc_name || 'placed point')}</div>
    <div class="ic-row ic-filters pl-hypo-ctl">
      <span class="ic-label">Rate</span>
      <button type="button" class="btn btn-sm hr-step" data-pnudge="-0.25" aria-label="Lower the rate by 25 cents (Shift: by $1)">−</button>
      <input id="pl-hypo-rate" class="input" type="number" step="0.25" min="${HYPO_RATE_MIN}" max="${HYPO_RATE_MAX}" value="${c.rate.toFixed(2)}" style="width:72px" aria-label="Test crew hourly rate">
      <button type="button" class="btn btn-sm hr-step" data-pnudge="0.25" aria-label="Raise the rate by 25 cents (Shift: by $1)">+</button>
      <button id="pl-hypo-place" class="btn btn-sm${placing ? ' active' : ''}" data-toggle title="Click, then click the map where it should be based">${placing ? 'Click the map…' : 'Move it'}</button>
      <button id="pl-hypo-remove" class="btn btn-sm" title="Take the test crew out of the field">Remove</button>
    </div>
    <div class="pl-scn-row">
      <span class="ic-label">Run by</span>
      <div class="seg seg-sm pl-affs" id="pl-scenario" role="group" aria-label="Who runs the test crew">
        ${opt('probe', 'New company')}${opt('add', 'Joins a company')}${opt('replace', 'Replaces crews')}
      </div>
      ${infoDot('Who runs it', `What the choice changes in the field the test crew is ranked in.<br><br><b>New company</b>: every real crew is a rival; the availability assumption applies to all of them.<br><b>Joins a company</b>: that company's crews are never set aside by the availability assumption and count as sister crews (not rivals) in the rate map, the cost gap and the company question. With no PL in force nobody is set aside, so its ranks match New company.<br><b>Replaces crews</b>: as Joins, and the crews you tick leave the field. The availability threshold is still worked out from the full market.`)}
    </div>
    <div class="hint pl-aff-d" id="pl-aff-d">${line}</div>
    ${picker}
    ${hypoScenario === 'replace' ? replaceChecklistHtml(subj) : ''}`;
}

/* The test behind the rate answers, as one sentence with its two numbers editable in place. */
function targetLineHtml({ fold = true } = {}) {
  const row = `<div class="pl-target-row" id="pl-target">
      <span>In the band at</span><span class="nw">≥ ${plannerNum('pl-threshold', plannerThreshold, 5, 0, 100, 58)} %</span><span>of the places within</span><span class="nw">${plannerNum('pl-radius', plannerRadius, 25, ZONE_SIM.minRadius, ZONE_SIM.maxRadius, 66)} mi</span>
      ${infoDot('The test', `“Places” are up to ${ZONE_SIM.points} sample points spread evenly inside the radius around the base; points in the ocean, Canada or Mexico are not counted. A rate holds a band when the crew ranks in it at that share of them or more. A target for comparing rates and bases, not a forecast of orders.`)}
    </div>`;
  if (!fold) return row;
  return `<details class="pl-fold pl-target-fold" data-fold="target"${plFold.target ? ' open' : ''}>
      <summary><span>“Holds” = in the band at <b>${plannerThreshold}%</b> or more of the places within <b>${plannerRadius} mi</b></span><span class="pl-change">change</span></summary>
      ${row}
    </details>`;
}

/* Dispatch to the open question's body. */
function toolBodyHtml(subj) {
  if (plannerTool === 'optimizer') return optimizerBodyHtml(subj);
  if (plannerTool === 'finder') return finderBodyHtml(subj);
  if (plannerTool === 'cushion') return cushionBodyHtml(subj);
  if (plannerTool === 'sweep') return sweepBodyHtml(subj);
  return redundBodyHtml(subj);
}

/* ============ Rate — exact limits at the crew's own base (2026-12-18) ============
   Until now this question was answered by re-ranking the crew at a grid of test rates and
   reporting the highest one that passed ("$54.00, the next tested rate fails"). The ranking
   formula is linear in the crew's own rate, so the limit is known exactly (planner.js
   rankLimitsAt): "$54.12". It is worked out when the crew is picked, for all three bands and
   for every preparedness level, so the question is answered without a Run button. */
const PL_ROW_KEYS = ['none', 'PL2', 'PL3', 'PL4', 'PL5'];
const rateRunCache = new Map();
function rateRun(subj) {
  if (!subj) return null;
  const spec = buildPlannerSpec();
  if (!spec.ok) return null;
  const key = plRunKey('optimizer', subj, spec);
  let r = rateRunCache.get(key);
  if (!r) {
    const h = subj.crew, scn = scenarioFor(subj);
    const limits = rankLimitsAt(h, h.lat, h.lng, spec, plannerRadius);
    // One row per preparedness level, each judged under the same scenario. The level in force
    // reuses the limits above; with the intensity slider or sit-rep thinning on, the setting
    // in force is none of the presets and gets its own first row.
    const plain = STATE.plSlider === 0 && !sitrepActive();
    const byPl = PL_ROW_KEYS.map(k => {
      const live = plain && k === STATE.plKey;
      const sp = live ? spec : buildPlannerSpec(scn, PL_CONFIG[k].keepFraction);
      return { plKey: k, label: k === 'none' ? 'PL none' : k, keep: PL_CONFIG[k].keepFraction, live,
        limits: live ? limits : (sp.ok ? rankLimitsAt(h, h.lat, h.lng, sp, plannerRadius) : null) };
    });
    if (!plain) byPl.unshift({ plKey: null, label: plStampText(), keep: effectiveKeepFraction(STATE.plKey), live: true, limits });
    r = { key, tool: 'optimizer', crew: h, subjectId: h.id, subjectLabel: h.hypo ? 'the test crew' : h.id, subjectKey: subjectKey(h), ctx: runCtx(spec, 'tool', 'optimizer'),
      currentRate: h.rate, radius: plannerRadius, spec, at: { lat: h.lat, lng: h.lng, ddl: h.ddl }, limits, byPl, answers: new Map() };
    if (rateRunCache.size > 24) rateRunCache.clear();
    rateRunCache.set(key, r);
  }
  optimizerRun = r;
  return r;
}
/* The answer for one band and share: the limit rate (confirmed to the cent against the
   engine's own ranks), the share of places at the current rate, and the room between the two. */
function rateAnswer(r, band = plannerBand, X = plannerThreshold) {
  const k = band + '|' + X;
  let a = r.answers.get(k);
  if (!a) {
    const check = (rate) => evalPlacement(r.crew, r.at.lat, r.at.lng, rate, r.spec, r.radius).share[band];
    const lim = limitRate(r.limits, band, X, check);
    a = { band, X, lim, shareNow: shareAtRate(r.limits, band, r.currentRate),
      room: lim.rate == null ? null : Math.round((lim.rate - r.currentRate) * 100) / 100 };
    r.answers.set(k, a);
  }
  return a;
}
const shareWords = (X) => (X === 50 ? 'half of them or more' : X === 100 ? 'all of them' : `${X}% of them or more`);
function rateVerdictHtml(r, a) {
  const who = esc(r.subjectLabel), Who = who.charAt(0).toUpperCase() + who.slice(1);
  const blc = bandLabel(a.band).toLowerCase(), cur = fmtRate(r.currentRate);
  if (a.lim.unbounded) return `<div class="verdict" id="pl-verdict"><b>${Who} ranks ${blc} at any rate here.</b> Fewer than ${bandN(a.band)} other crews are available at this setting.</div>`;
  const now = `At ${cur}, ${who} ranks ${blc} at <b>${pct0(a.shareNow)}</b> of the places within ${r.radius} mi.`;
  const d = fmtRate(Math.abs(a.room));
  if (a.room >= 0) return `<div class="verdict" id="pl-verdict" data-room="${a.room}">${now} It would still rank ${blc} at ${shareWords(a.X)} up to <b>${fmtRate(a.lim.rate)}</b>${a.room >= 0.005 ? `, ${d} above its rate` : ', which is its rate'}.</div>`;
  return `<div class="verdict verdict-warn" id="pl-verdict" data-room="${a.room}">${now} It would rank ${blc} at ${shareWords(a.X)} at <b>${fmtRate(a.lim.rate)} or less</b>, ${d} below its rate.</div>`;
}
/* The rates worth drawing: from where the hardest band is nearly always held to where the
   easiest one is nearly never held, always with the current rate and the limit inside. */
function rateWindow(r, a) {
  const q = (key, p) => {
    const s = Array.from(r.limits.thr[key]).filter(Number.isFinite).sort((x, y) => x - y);
    return s.length ? s[Math.min(s.length - 1, Math.max(0, Math.round(p * (s.length - 1))))] : null;
  };
  const marks = [r.currentRate, a.lim.rate, q('top5', 0.04), q('top20', 0.96)].filter(v => v != null);
  let lo = Math.floor(Math.min(...marks) - 0.75), hi = Math.ceil(Math.max(...marks) + 0.75);
  if (hi - lo < 6) { const add = Math.ceil((6 - (hi - lo)) / 2); lo -= add; hi += add; }
  return { lo: Math.max(1, lo), hi };
}
/* The rate question as a picture: x = the crew's rate, y = the share of nearby places where
   it ranks in each band. Exact (read off the per-place limits), not a line through test
   rates. Heavy line = the band chosen; dashed = the share it has to reach; ring = the limit. */
function rateChartSvg(r, a, win) {
  const W = 360, H = 176, L = 34, R = 12, T = 16, B = 26;
  const { lo, hi } = win;
  const x = (v) => L + (v - lo) / (hi - lo) * (W - L - R), y = (p) => T + (100 - p) / 100 * (H - T - B);
  const step = hi - lo > 24 ? 0.1 : 0.05, n = Math.round((hi - lo) / step);
  const bands = [['top20', 'Top-20'], ['top10', 'Top-10'], ['top5', 'Top-5']];
  const path = (k) => {
    let d = '';
    for (let i = 0; i <= n; i++) { const v = lo + i * step; d += `${i ? 'L' : 'M'}${x(v).toFixed(1)},${y(shareAtRate(r.limits, k, v)).toFixed(1)}`; }
    return d;
  };
  const grid = [0, 50, 100].map(p => `<line class="oc-grid" x1="${L}" x2="${W - R}" y1="${y(p).toFixed(1)}" y2="${y(p).toFixed(1)}"/><text class="oc-tick" x="${L - 5}" y="${(y(p) + 3.5).toFixed(1)}" text-anchor="end">${p}%</text>`).join('');
  const every = Math.max(1, Math.ceil((hi - lo) / 6));
  let xticks = '';
  for (let v = lo; v <= hi; v += every) xticks += `<text class="oc-tick" x="${x(v).toFixed(1)}" y="${H - 8}" text-anchor="${v === lo ? 'start' : v + every > hi && v === hi ? 'end' : 'middle'}">$${v}</text>`;
  const th = `<line class="oc-th" x1="${L}" x2="${W - R}" y1="${y(a.X).toFixed(1)}" y2="${y(a.X).toFixed(1)}"/><text class="oc-thl" x="${W - R}" y="${(y(a.X) - 4).toFixed(1)}" text-anchor="end">target ${a.X}%</text>`;
  const cx = x(r.currentRate);
  const now = `<line class="oc-now" x1="${cx.toFixed(1)}" x2="${cx.toFixed(1)}" y1="${T - 2}" y2="${H - B}"/><text class="oc-nowl" x="${cx.toFixed(1)}" y="${T - 6}" text-anchor="${cx > W - 60 ? 'end' : cx < L + 40 ? 'start' : 'middle'}">now ${fmtRate(r.currentRate)}</text>
    <circle class="oc-dot ok" cx="${cx.toFixed(1)}" cy="${y(a.shareNow).toFixed(1)}" r="3.5"><title>Now, ${fmtRate(r.currentRate)}: ${bandLabel(a.band).toLowerCase()} at ${pct0(a.shareNow)} of places</title></circle>`;
  const lim = a.lim.rate == null ? '' : (() => {
    const lx = x(a.lim.rate), ly = y(shareAtRate(r.limits, a.band, a.lim.rate));
    const right = lx < W - 70;
    return `<circle class="oc-dot head" cx="${lx.toFixed(1)}" cy="${ly.toFixed(1)}" r="5"><title>${fmtRate(a.lim.rate)}: the highest rate that keeps ${bandLabel(a.band).toLowerCase()} at ${a.X}% of places or more</title></circle>
      <text class="oc-liml" x="${(lx + (right ? 8 : -8)).toFixed(1)}" y="${(ly - 7).toFixed(1)}" text-anchor="${right ? 'start' : 'end'}">${fmtRate(a.lim.rate)}</text>`;
  })();
  return `<figure class="opt-chart">
    <svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Share of nearby places where it ranks in each band, as its rate goes from $${lo} to $${hi}. ${bandLabel(a.band)} at ${a.X}% or more holds up to ${a.lim.rate == null ? 'any rate' : fmtRate(a.lim.rate)}; its rate now is ${fmtRate(r.currentRate)}.">
      ${grid}${xticks}${th}
      ${bands.map(([k]) => `<path class="oc-line oc-${k}${k === a.band ? ' sel' : ''}" d="${path(k)}"/>`).join('')}
      ${now}${lim}
    </svg>
    <figcaption class="oc-key">${bands.slice().reverse().map(([k, l]) => `<span class="${k === a.band ? 'sel' : ''}"><i class="oc-${k}"></i>${l}</span>`).join('')}<span><i class="oc-ring"></i>holds to</span></figcaption>
  </figure>`;
}
/* The same answer at every preparedness level: when does this crew start to rank? */
function ratePlRowsHtml(r, a) {
  const bl = bandLabel(a.band), market = plannerMarketCrews();
  const rows = r.byPl.map(p => {
    if (!p.limits) return '';
    const share = shareAtRate(p.limits, a.band, r.currentRate);
    const lim = p.live ? a.lim : limitRate(p.limits, a.band, a.X);
    const room = lim.rate == null ? null : Math.round((lim.rate - r.currentRate) * 100) / 100;
    const fa = fieldAvailability(market, p.keep);
    return `<tr class="${p.live ? 'me' : ''}" data-plrow="${p.plKey || 'live'}"${p.live ? ' aria-current="true"' : ''}>
      <td><b>${esc(p.label)}</b>${p.live ? ' <span class="tag-now">now</span>' : ''}<div class="hint">${fa.kept} of ${fa.total} crews</div></td>
      <td class="fd-share"><span class="fd-bar"><i style="width:${share.toFixed(0)}%"></i></span><span class="num">${pct0(share)}</span></td>
      <td class="num"><b>${lim.unbounded ? 'any rate' : lim.rate == null ? '—' : fmtRate(lim.rate)}</b>${room == null ? '' : `<span class="fd-vs ${room >= 0 ? 'pos' : 'neg'}">${room >= 0 ? '+' : '−'}${fmtRate(Math.abs(room))}</span>`}</td></tr>`;
  }).join('');
  return `<div class="pl-sub-h">As more crews are committed ${infoDot('By preparedness level', `The same answer under each availability setting. At a higher preparedness level the app treats the cheapest crews as already committed elsewhere, so a dearer crew ranks higher and holds its standing to a higher rate. The shares of crews kept at each level are planning assumptions, not measured. “now” marks the setting in force; change it in the Availability box on the map. The small figure is the room between that limit and its rate today.`)}</div>
    <table class="dtable pl-bypl" id="pl-bypl"><thead><tr><th>Available</th><th>${bl} at ${fmtRate(r.currentRate)}</th><th class="num">Holds ${bl.toLowerCase()} to</th></tr></thead><tbody>${rows}</tbody></table>`;
}
let optTableOpen = false;   // the rate table under the chart: closed until asked for, then remembered for the session
function rateTableHtml(r, a, win) {
  const set = new Set();
  for (let v = win.lo; v <= win.hi; v++) set.add(v);
  set.add(r.currentRate);
  if (a.lim.rate != null) set.add(a.lim.rate);
  const rates = [...set].sort((p, q) => p - q);
  const rows = rates.map(rate => {
    const s = { top5: shareAtRate(r.limits, 'top5', rate), top10: shareAtRate(r.limits, 'top10', rate), top20: shareAtRate(r.limits, 'top20', rate) };
    const isCur = Math.abs(rate - r.currentRate) < 1e-9, isLim = a.lim.rate != null && Math.abs(rate - a.lim.rate) < 1e-9;
    return `<tr${isLim ? ' class="row-head"' : ''}${isCur ? ' aria-current="true"' : ''}>
      <td>${fmtRate(rate)}${isCur ? ' <span class="tag-now">now</span>' : ''}${isLim ? ' <span class="tag-now tag-lim">holds to</span>' : ''}</td>
      <td class="num">${pct0(s.top5)}</td><td class="num">${pct0(s.top10)}</td><td class="num">${pct0(s.top20)}</td>
      <td class="num">${s[a.band] >= a.X - 1e-9 ? '✓' : '—'}</td></tr>`;
  }).join('');
  return `<details class="opt-table"${optTableOpen ? ' open' : ''}><summary>Show the table</summary>
    <table class="dtable" style="margin-top:7px"><thead><tr>
      <th>Rate</th><th class="num">Top-5</th><th class="num">Top-10</th><th class="num">Top-20</th><th class="num">≥${a.X}%</th>
    </tr></thead><tbody>${rows}</tbody></table></details>`;
}
function optimizerBodyHtml(subj) {
  const spec = buildPlannerSpec();
  if (!spec.ok) return detailHeadHtml('optimizer') + `<div class="section">${plannerBlockedHtml(spec)}</div>`;
  const r = rateRun(subj);
  const head = detailHeadHtml('optimizer', spec);
  if (!r.limits.n) return head + `<div class="section"><div class="empty-state">No US land lies within ${r.radius} mi of this point, so there is nowhere to rank it. Widen the radius.</div>${targetLineHtml()}</div>`;
  const a = rateAnswer(r);
  const rungs = PLANNER_BANDS.map(([k, l]) => {
    const x = rateAnswer(r, k);
    return `<button type="button" class="pl-rung${plannerBand === k ? ' active' : ''}" data-band="${k}" aria-pressed="${plannerBand === k}"><span class="plr-k">${l}</span><span class="plr-v">${x.lim.unbounded ? 'any rate' : fmtRate(x.lim.rate)}</span></button>`;
  }).join('');
  const win = rateWindow(r, a);
  return head + `<div class="section pl-rate" id="pl-opt-results">
      <div class="pl-sub-h pl-ladder-h">Highest rate that holds each band</div>
      <div class="pl-ladder" id="pl-band" role="group" aria-label="Rank band">${rungs}</div>
      ${targetLineHtml()}
      ${rateVerdictHtml(r, a)}
      ${rateChartSvg(r, a, win)}
      <div class="hint pl-caveat">How the ranking responds to a rate, not a price recommendation.</div>
      ${ratePlRowsHtml(r, a)}
      ${rateTableHtml(r, a, win)}
      <div class="pl-next"><span class="pl-next-l">Next</span>
        <button type="button" class="btn btn-sm" data-tool="sweep">See it on the map</button>
        <button type="button" class="btn btn-sm" data-tool="finder">Try other bases</button>
        <button type="button" class="btn btn-sm" data-tool="cushion">Who holds this ground</button>
      </div>
    </div>`;
}

/* ============ Bases — the same exact limit at the nearest existing crew bases ============ */
const siteTown = (site) => { const p = String(site.ddl || '').split(',').map(t => t.trim()).filter(Boolean); return p.length >= 3 ? p[p.length - 2] : site.label; };
function runFinder({ bg = false } = {}) {
  const subj = plannerSubject();
  if (!subj) return;
  const spec = buildPlannerSpec();
  if (!spec.ok) return;
  cancelPlannerJob();
  const h = subj.crew, real = plannerRealCrews();
  const hereKey = `${h.lat.toFixed(4)},${h.lng.toFixed(4)}`;
  let sites = nearestSites(candidateSites(real), h.lat, h.lng, plannerMaxCandidates);
  // A test crew placed between bases is not one of the sites: its own point goes first, so
  // there is always a "where it is now" row to compare the others with.
  if (!sites.some(s => s.key === hereKey)) sites = [{ key: hereKey, lat: h.lat, lng: h.lng, label: h.hucc_name || 'placed point', ddl: h.ddl || '', crews: [], dist: 0, free: true }, ...sites];
  const snapshot = {
    key: plRunKey('finder', subj, spec), tool: 'finder', crew: h, subjectId: h.id, subjectLabel: h.hypo ? 'the test crew' : h.id, subjectKey: subjectKey(h), ctx: runCtx(spec, 'tool', 'finder'),
    currentRate: h.rate, radius: plannerRadius, candidates: plannerMaxCandidates, spec,
    anchor: { lat: h.lat, lng: h.lng, ddl: h.ddl, key: hereKey }, results: [], t0: performance.now(),
  };
  finderSelectedKey = null;
  plannerJobTool = 'finder'; plannerJobBg = bg;
  if (!bg) showProgress('Checking bases…');
  plannerJob = runChunked(sites, (site) => {
    snapshot.results.push({ site, limits: rankLimitsAt(h, site.lat, site.lng, spec, snapshot.radius), desert: premiumViability(site.lat, site.lng, real, spec.plKey) });
  }, {
    chunk: 4,
    onProgress: (d, t) => { if (!bg) setProgress(`Checking bases… ${d}/${t}`); },
    onDone: () => {
      plannerJob = null; plannerJobTool = null; if (!bg) hideProgress();
      snapshot.elapsed = performance.now() - snapshot.t0;
      finderRun = snapshot;
      plannerRunDone('finder');
    },
  });
}
/* Site groups by comparison with where the crew is now (2026-12-18; they used to be thirds
   of a tested rate range). Descriptive only. */
const SITE_CAT = {
  cur:    { label: 'Where it is now',            color: '#8b5cf6' },
  higher: { label: 'Holds to a higher rate',     color: '#10b981' },
  same:   { label: 'Same as now',                color: '#64748b' },
  lower:  { label: 'Holds to a lower rate',      color: '#d97706' },
  none:   { label: 'No US land to rank it on',   color: '#94a3b8' },
};
/* The sites of a run read for the band and share on screen. */
function finderRows(r, subj, band = plannerBand, X = plannerThreshold) {
  const k = band + '|' + X;
  if (r._rowsKey === k) return r._rows;
  const rows = r.results.map(x => {
    const lim = limitRate(x.limits, band, X);
    return { ...x, lim, limVal: lim.unbounded ? Infinity : lim.rate, share: shareAtRate(x.limits, band, r.currentRate), isCur: x.site.key === r.anchor.key };
  });
  const cur = rows.find(x => x.isCur) || null;
  // The row for its own base is the Rate answer itself (same points, same field): use that
  // figure, engine-confirmed, so the two views cannot differ by a cent.
  const rr = cur && subj ? rateRun(subj) : null;
  if (rr && rr.radius === r.radius) { const a = rateAnswer(rr, band, X); cur.lim = a.lim; cur.limVal = a.lim.unbounded ? Infinity : a.lim.rate; }
  for (const x of rows) {
    x.diff = cur && x.limVal != null && cur.limVal != null && isFinite(x.limVal) && isFinite(cur.limVal) ? Math.round((x.limVal - cur.limVal) * 100) / 100 : null;
    x.cat = x.isCur ? 'cur' : x.limVal == null ? 'none'
      : !cur || cur.limVal == null ? 'same'
      : x.limVal > cur.limVal + 0.005 ? 'higher' : x.limVal < cur.limVal - 0.005 ? 'lower' : 'same';
  }
  r._rowsKey = k; r._rows = rows;
  return rows;
}
/* Several real bases often share a town and give answers a few cents apart, so the list has one
   row per town: the town's best base for the band on screen (the nearest one on a tie). The map
   still shows every base as its own ring. */
function finderTowns(rows) {
  const by = new Map();
  for (const x of rows) {
    if (x.isCur) continue;
    const t = siteTown(x.site);
    const g = by.get(t);
    if (!g) { by.set(t, { ...x, town: t, sites: [x] }); continue; }
    g.sites.push(x);
    const v = (y) => (y.limVal == null ? -Infinity : y.limVal);
    if (v(x) > v(g) || (v(x) === v(g) && x.site.dist < g.site.dist)) Object.assign(g, x, { town: t, sites: g.sites });
  }
  return [...by.values()];
}
const FINDER_FIRST = 8;
let finderShowAll = false;
function finderSummary(r, subj) {
  const rows = finderRows(r, subj);
  const cur = rows.find(x => x.isCur) || null;
  const towns = finderTowns(rows);
  const better = towns.filter(x => x.cat === 'higher');
  const best = better.slice().sort((p, q) => q.limVal - p.limVal)[0] || null;
  return { rows, cur, towns, bases: rows.length - (cur ? 1 : 0), others: towns.length, better: better.length, best };
}
function finderBodyHtml(subj) {
  const spec = buildPlannerSpec();
  if (!spec.ok) return detailHeadHtml('finder') + `<div class="section">${plannerBlockedHtml(spec)}</div>`;
  const key = plRunKey('finder', subj, spec);
  const r = plReady('finder', subj);
  const totalSites = candidateSites(plannerRealCrews()).length;
  const head = detailHeadHtml('finder', spec);
  const settings = `<details class="pl-fold" data-fold="finder"${plFold.finder ? ' open' : ''}>
      <summary><span>The <b>${Math.min(plannerMaxCandidates, totalSites)}</b> existing bases nearest to it, of ${totalSites}</span><span class="pl-change">change</span></summary>
      <div class="ic-row ic-filters" style="margin-top:8px"><span class="ic-label">Bases</span>
        <input id="pl-finder-max" class="input" type="number" step="5" min="5" max="${totalSites}" value="${plannerMaxCandidates}" style="width:62px" aria-label="Number of nearby bases to check">
        <span class="hint">nearest first</span></div>
      ${targetLineHtml({ fold: false })}
    </details>`;
  if (!r) return head + `<div class="section" id="pl-finder-results">${plPendingHtml('finder', key, 'Checking the nearest bases…', 'pl-run-finder')}${settings}</div>`;
  return head + `<div class="section" id="pl-finder-results">${renderFinderResults(r, subj)}${settings}</div>`;
}
function renderFinderResults(r, subj) {
  const bl = bandLabel(), blc = bl.toLowerCase();
  const s = finderSummary(r, subj), cur = s.cur;
  const val = (x) => (x.limVal == null ? -Infinity : x.limVal);
  const sorted = [...(cur ? [{ ...cur, town: siteTown(cur.site), sites: [cur] }] : []), ...s.towns].sort((a, b) => {
    if (a.isCur !== b.isCur) return a.isCur ? -1 : 1;
    if (finderSort === 'share') return b.share - a.share || val(b) - val(a);
    if (finderSort === 'going') return (b.desert ? b.desert.avg : -1) - (a.desert ? a.desert.avg : -1);
    return val(b) - val(a) || b.share - a.share;
  });
  const sortBtn = (key, label, title) =>
    `<button class="btn btn-sm finder-sort${finderSort === key ? ' active' : ''}" data-fsort="${key}" title="${title}">${label}</button>`;
  const limTxt = (x) => (x.lim.unbounded ? 'any rate' : x.limVal == null ? '—' : fmtRate(x.limVal));
  const who = esc(r.subjectLabel);
  const answer = !cur || cur.limVal == null
    ? `<p class="result-lead">${s.bases} bases in ${s.others} towns near ${who}, compared with each other.</p>`
    : `<p class="result-lead">Where it is now, ${who} holds ${blc} up to <b>${limTxt(cur)}</b>. ${s.better
        ? `<b>${s.better}</b> of the ${s.others} nearest base towns would hold it to a higher rate; the highest is <b>${esc(s.best.town)}</b>, ${limTxt(s.best)} (+${fmtRate(s.best.diff)}).${s.best.diff < 0.5 ? ' A small difference: where it is based changes little here.' : ''}`
        : `None of the ${s.others} nearest base towns would hold it to a higher rate.`}</p>`;
  const going = (dz) => !dz ? '<span class="hint">—</span>' : `<span class="fd-going" style="--g:${MapView.desertColor(dz.avg)}" title="${esc(dz.klass)}${dz.basis === 'point' ? ' · no overlay cell here; scored at the site itself' : ''}">${fmtRate(dz.avg)}</span>`;
  const selIdx = sorted.findIndex(x => x.sites.some(y => y.site.key === finderSelectedKey));
  const shown = finderShowAll || sorted.length <= FINDER_FIRST + 2 ? sorted : sorted.filter((x, i) => i <= FINDER_FIRST || i === selIdx);
  const rows = shown.map((x) => {
    const sel = x.sites.some(y => y.site.key === finderSelectedKey), cat = SITE_CAT[x.cat];
    const tw = x.isCur && x.site.free ? 'the placed point' : x.town, zone = x.sites.length > 1 ? `${x.sites.length} bases` : '';
    const vs = x.isCur || x.diff == null ? '' : Math.abs(x.diff) < 0.005 ? 'same' : `${x.diff > 0 ? '+' : '−'}${fmtRate(Math.abs(x.diff))}`;
    return `<tr class="clickable${sel ? ' me' : ''}${x.isCur ? ' cur-base' : ''}" data-fkey="${esc(x.site.key)}" data-cat="${x.cat}" tabindex="0">
      <td class="fd-site"><div class="fd-l1"><span class="fd-cat" style="color:${cat.color}" title="${cat.label}"></span><span class="fd-town" title="${esc(x.site.ddl)}${x.site.label ? ` · ${esc(x.site.label)}` : ''}${x.site.free ? '' : ` · ${x.site.crews.length} real crew${x.site.crews.length === 1 ? '' : 's'} based here`}">${x.isCur ? '<b>Now</b> · ' : ''}${esc(tw)}</span></div><div class="hint fd-l2">${x.isCur ? (x.site.free ? 'not an existing base' : 'its base') : `${Math.round(x.site.dist)} mi`}${zone ? ` · ${esc(zone)}` : ''}</div></td>
      <td class="num fd-head"><b>${limTxt(x)}</b>${vs ? `<span class="fd-vs ${x.diff > 0.005 ? 'pos' : x.diff < -0.005 ? 'neg' : ''}">${vs}</span>` : ''}</td>
      <td class="fd-share"><span class="fd-bar"><i style="width:${Math.max(0, Math.min(100, x.share)).toFixed(0)}%"></i></span><span class="num">${pct0(x.share)}</span></td>
      <td class="num">${going(x.desert)}</td>
    </tr>`;
  }).join('');
  const legend = ['cur', 'higher', 'same', 'lower'].map(k =>
    `<span class="fd-leg"><span class="fd-cat" style="color:${SITE_CAT[k].color}"></span>${SITE_CAT[k].label}</span>`).join('');
  const defs = {
    head: `The highest rate, to the cent, at which a crew based at the site would still rank ${blc} at ${plannerThreshold}% or more of the sample points within ${r.radius} mi of it. The small figure is the difference from where it is now.`,
    share: `The share of the sample points around the site where it would rank ${blc} at its current rate, ${fmtRate(r.currentRate)}.`,
    going: `The Local rates value for the area around the site: the average rate of the 15 cheapest crews still available there after the availability assumption, from the real market only (the test crew and the scenario are not in it). Colour as on the Local rates map: teal = cheap competition nearby, orange = only dearer crews nearby.`,
  };
  const pick = finderSelectedKey ? s.rows.find(x => x.site.key === finderSelectedKey) : null;
  const action = pick && !pick.isCur
    ? `<div class="pl-next"><span class="pl-next-l">${esc(siteTown(pick.site))}</span><button type="button" class="btn btn-sm" id="pl-site-hypo" title="Places the test crew at this base at ${fmtRate(r.currentRate)} and makes it the Planner's subject">Put a test crew here</button></div>`
    : `<div class="hint" style="margin-top:6px">Click a row or a map ring to go to a base and put a test crew on it.</div>`;
  return `
    ${answer}
    <div class="btn-row fd-sorts" style="margin-top:6px" role="group" aria-label="Sort the bases">
      <span class="hint">Sort</span>
      ${sortBtn('limit', 'Holds to', 'Highest limit first')}
      ${sortBtn('share', `At ${fmtRate(r.currentRate)}`, 'Highest share at its current rate first')}
      ${sortBtn('going', 'Going rate', 'The going rate around the site, dearest first')}
    </div>
    <div class="table-scroll"><table class="dtable finder-table fd-table" style="margin-top:6px"><thead><tr>
      <th>Base town</th><th class="num">Holds to</th><th>Now</th><th class="num">Going</th>
    </tr></thead><tbody>${rows}</tbody></table></div>
    ${shown.length < sorted.length || finderShowAll ? `<button type="button" class="btn btn-sm" id="pl-finder-more" style="margin-top:6px">${finderShowAll ? 'Show fewer' : `Show all ${sorted.length - (cur ? 1 : 0)} towns`}</button>` : ''}
    <div class="fd-legend">${legend}${infoDot('Reading the list', `<b>Holds to</b>: ${defs.head}<br><br><b>Now</b>: ${defs.share}<br><br><b>Going</b>: ${defs.going}<br><br>One row per town: where several real bases share a town, the row is the best of them and the map shows each as its own ring. Colours compare each base with where the crew is now. Map rings share them; click a row or a ring to link the two.<br><br>Bases are the existing bases of real crews only. The app does not know whether a site is available, what it costs, or whether it meets the agreement's location rules (a brief quotes a 100-air-mile limit from the dispatch center, unverified here).`)}</div>
    ${action}`;
}

function drawFinderSites() {
  const fsubj = plannerSubject();
  const r = plannerOpen && plannerFocus !== 'company' && plannerTool === 'finder' && fsubj ? plReady('finder', fsubj) : null;
  if (!r) { MapView.clearPlannerSites(); return; }
  MapView.showPlannerSites(finderRows(r, fsubj).map(x => {
    const cat = SITE_CAT[x.cat];
    return {
      lat: x.site.lat, lng: x.site.lng, color: cat.color, selected: finderSelectedKey === x.site.key,
      label: `${esc(x.site.label)} — ${esc(x.site.ddl)} · ${cat.label}${x.limVal != null && isFinite(x.limVal) ? ` · holds to ${fmtRate(x.limVal)}` : ''}`,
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
/* From a base in the list to a test crew standing on it, at the same rate. */
function putTestCrewAtSite() {
  const x = finderRun && finderRun.results.find(r => r.site.key === finderSelectedKey);
  if (!x) return;
  hypoDraftRate = Math.min(HYPO_RATE_MAX, Math.max(HYPO_RATE_MIN, finderRun.currentRate));
  hypoPlaceOrigin = 'planner';
  plannerTool = 'optimizer';
  placeHypoCrew(x.site.lat, x.site.lng);
  toast(`Test crew placed at ${siteTown(x.site)} at ${fmtRate(hypoDraftRate)}/hr.`, { key: 'site-hypo' });
}

/* ============ Redundancy — subject vs company, OR whole-company audit. ============ */
function redundBodyHtml(subj) {
  const scn = redundScenario(subj);
  if (scn === 'probe') return detailHeadHtml('redund') + `<div class="section">
    <div class="hint">This compares a crew with its company's other crews, and a test crew set up as a <b>new company</b> has none. Choose <b>Joins a company</b> above to compare it with one.</div></div>`;
  const spec = buildPlannerSpec(scn);
  if (!spec.ok) return detailHeadHtml('redund') + `<div class="section">${plannerBlockedHtml(spec)}</div>`;
  const mates = spec.mates.filter(c => c.id !== subj.crew.id);
  const nCells = Math.round(Math.PI * (MOAT_CONFIG.coverageRadius / 69 / MOAT_CONFIG.cellDegrees) ** 2);
  const co = mates.length ? plainCompany(mates[0].company) : 'its company';
  const head = detailHeadHtml('redund', spec, ` · ${1 + mates.length} footprints × ~${nCells.toLocaleString()} cells at ${MOAT_CONFIG.coverageRadius} mi`);
  if (!mates.length) return head + `<div class="section"><div class="hint">No sister crews to compare with: ${esc(co)} has only this crew.</div></div>`;
  const r = plReady('redund', subj);
  if (!r) return head + `<div class="section" id="pl-redund-results">${plPendingHtml('redund', plRunKey('redund', subj, spec), `Comparing with ${mates.length} ${esc(co)} crew${mates.length === 1 ? '' : 's'}…`, 'pl-run-redund')}</div>`;
  return head + `<div class="section" id="pl-redund-results">${renderRedundResults(r)}
      <div class="pl-next"><span class="pl-next-l">Next</span>
        <button type="button" class="btn btn-sm" id="pl-to-audit">Every ${esc(co)} crew</button>
      </div></div>`;
}

/* ---- Company subject: two questions, each with its answer ---- */
function coAnswerHtml(key) {
  const sc = companyFocusScope();
  const k = coRunKey(key);
  if (!k) return plWait('No company.');
  if (key === 'corates') {
    const r = coReady('corates');
    if (!r) return plAnswerPending('corates', k, `Working out ${sc.crews.length} crews…`);
    const s = coRatesSummary(r);
    return `<b>${s.under}</b> of ${s.n} hold ${bandLabel().toLowerCase()} at their rate · <b>${s.over}</b> are priced above the rate that would`;
  }
  if (sc.crews.length < 2) return 'Fewer than 2 crews: nothing to compare.';
  const r = coReady('audit');
  if (!r) return plAnswerPending('audit', k, `Comparing ${sc.crews.length} footprints…`);
  const withCells = r.rows.filter(x => x.fold.pctNew != null);
  const mostlyShared = withCells.filter(x => x.fold.hypoCompetitiveCells >= 10 && x.fold.pctNew < 25).length;
  const mostlyNew = withCells.filter(x => x.fold.hypoCompetitiveCells >= 10 && x.fold.pctNew >= 60).length;
  return `<b>${mostlyNew}</b> reach mostly ground no sister crew reaches · <b>${mostlyShared}</b> mostly share theirs`;
}
function companyBodyHtml() {
  const sc = companyFocusScope();
  if (!sc.name) return `<div class="section"><div class="hint">Set a home company, open a crew, or pick a company in Coverage.</div></div>`;
  const list = `<div class="pl-qlist" id="pl-tools" role="group" aria-label="What do you want to know?">
      ${CO_QUESTIONS.map(q => `<button type="button" class="pl-q${q.key === plannerCoTool ? ' active' : ''}" data-coq="${q.key}" aria-pressed="${q.key === plannerCoTool}">
        <span class="pl-q-t">${q.label}</span><span class="pl-q-a" data-qa="${q.key}">${coAnswerHtml(q.key)}</span></button>`).join('')}
    </div>`;
  return list + (plannerCoTool === 'audit' ? companyAuditHtml(sc) : companyRatesHtml(sc));
}

/* Company rate table (2026-12-18): the Rate answer for every crew of the company at once.
   Each crew is ranked in the market as it is, at its own base, exactly as its own Rate
   question does, so a row here and that crew's own answer are the same figures. */
function runCompanyRates({ bg = false } = {}) {
  const sc = companyFocusScope();
  if (!sc.crews.length) return;
  cancelPlannerJob();
  const spec = composeScenarioField({ scenario: 'probe', realCrews: plannerMarketCrews(), plKey: STATE.plKey });
  const snapshot = { key: coRunKey('corates'), tool: 'corates', company: sc.name, scope: sc.crews, spec, radius: plannerRadius, ctx: runCtx(spec, 'audit'), rows: [], t0: performance.now() };
  plannerJobTool = 'corates'; plannerJobBg = bg;
  if (!bg) showProgress('Company rates…');
  plannerJob = runChunked(sc.crews, (crew) => {
    snapshot.rows.push({ crew, limits: rankLimitsAt(crew, crew.lat, crew.lng, spec, snapshot.radius) });
  }, {
    chunk: 3,
    onProgress: (d, t) => { if (!bg) setProgress(`Company rates… ${d}/${t} crews`); },
    onDone: () => {
      plannerJob = null; plannerJobTool = null; if (!bg) hideProgress();
      snapshot.elapsed = performance.now() - snapshot.t0;
      coRatesRun = snapshot;
      plannerRunDone('corates');
    },
  });
}
function coRatesRows(r, band = plannerBand, X = plannerThreshold) {
  const k = band + '|' + X;
  if (r._rowsKey === k) return r._rows;
  r._rows = r.rows.map(x => {
    const lim = limitRate(x.limits, band, X);
    const limVal = lim.unbounded ? Infinity : lim.rate;
    return { crew: x.crew, lim, limVal, share: shareAtRate(x.limits, band, x.crew.rate),
      room: limVal == null ? null : isFinite(limVal) ? Math.round((limVal - x.crew.rate) * 100) / 100 : Infinity };
  });
  r._rowsKey = k;
  return r._rows;
}
function coRatesSummary(r) {
  const rows = coRatesRows(r).filter(x => x.room != null);
  return { n: rows.length, under: rows.filter(x => x.room >= 0).length, over: rows.filter(x => x.room < 0).length, rows };
}
function companyRatesHtml(sc) {
  const co = esc(plainCompany(sc.name)), bl = bandLabel(), blc = bl.toLowerCase();
  const head = `<div class="pl-dhead"><span class="pl-dhead-t">Rates</span>${infoDot('Company rates', `For each ${co} crew: its rate, the share of the places within ${plannerRadius} mi of its base where it ranks ${blc} at that rate, and the highest rate at which it would still rank ${blc} at ${plannerThreshold}% of them or more. “Room” is that limit minus its rate: above zero it holds the band with room to spare, below zero it is priced above the rate that would hold it. Each crew is ranked in the market as it is, its own company's crews included, at ${esc(plStampText())}. How the ranking responds to a rate, not a price recommendation.`)}</div>`;
  const r = coReady('corates');
  const bandSeg = `<div class="pl-target-row"><div class="seg seg-sm" id="pl-band" role="group" aria-label="Rank band">${PLANNER_BANDS.map(([k, l]) => `<button class="seg-btn${plannerBand === k ? ' active' : ''}" data-band="${k}" aria-pressed="${plannerBand === k}">${l}</button>`).join('')}</div></div>${targetLineHtml()}`;
  if (!r) return head + `<div class="section" id="pl-corates-results">${plPendingHtml('corates', coRunKey('corates'), `Working out ${sc.crews.length} ${co} crews…`, 'pl-run-corates')}</div>`;
  const s = coRatesSummary(r);
  const sorted = coRatesRows(r).slice().sort((a, b) => {
    if (coRatesSort === 'rate') return a.crew.rate - b.crew.rate || a.crew.id.localeCompare(b.crew.id);
    if (coRatesSort === 'limit') return (b.limVal ?? -Infinity) - (a.limVal ?? -Infinity) || a.crew.id.localeCompare(b.crew.id);
    return (b.room ?? -Infinity) - (a.room ?? -Infinity) || a.crew.id.localeCompare(b.crew.id);
  });
  const maxAbs = Math.max(1, ...sorted.map(x => (x.room != null && isFinite(x.room) ? Math.abs(x.room) : 0)));
  const sortBtn = (key, label) => `<button class="btn btn-sm${coRatesSort === key ? ' active' : ''}" data-crsort="${key}">${label}</button>`;
  const rows = sorted.map(x => {
    const c = x.crew, fin = x.room != null && isFinite(x.room);
    const w = fin ? Math.max(2, Math.abs(x.room) / maxAbs * 50) : 0;
    const bar = x.room == null ? '' : `<span class="co-room" aria-hidden="true"><i class="${x.room >= 0 ? 'pos' : 'neg'}" style="width:${fin ? w.toFixed(1) : 50}%;${x.room >= 0 ? 'left:50%' : `right:50%`}"></i></span>`;
    return `<tr class="clickable co-rate-row" data-corate="${esc(c.id)}" tabindex="0" title="${esc(c.id)}: ${blc} at ${pct0(x.share)} of the places around its base at ${fmtRate(c.rate)}. Click to open its own answers.">
      <td class="audit-crew"><span class="tdot" style="background:var(--${c.color})"></span>${esc(c.id)}<div class="hint fd-l2">${esc(c.hucc_name || '')}</div></td>
      <td class="num">${fmtRate(c.rate)}</td>
      <td class="num"><b>${x.lim.unbounded ? 'any rate' : x.limVal == null ? '—' : fmtRate(x.limVal)}</b></td>
      <td class="num co-room-td">${x.room == null ? '—' : `<span class="fd-vs ${x.room >= 0 ? 'pos' : 'neg'}">${x.room >= 0 ? '+' : '−'}${fin ? fmtRate(Math.abs(x.room)) : ''}</span>${bar}`}</td>
    </tr>`;
  }).join('');
  return head + `<div class="section" id="pl-corates-results">
      ${bandSeg}
      <p class="result-lead" id="pl-corates-lead"><b>${s.under}</b> of ${s.n} ${co} crews hold ${blc} at their current rate. <b>${s.over}</b> are priced above the rate that would.</p>
      <div class="btn-row fd-sorts" style="margin-top:6px" role="group" aria-label="Sort the crews"><span class="hint">Sort</span>${sortBtn('room', 'Room')}${sortBtn('rate', 'Rate')}${sortBtn('limit', 'Holds to')}</div>
      <div class="table-scroll"><table class="dtable co-rates" id="pl-corates" style="margin-top:6px"><thead><tr>
        <th>Crew</th><th class="num">Rate</th><th class="num">Holds to</th><th class="num">Room</th>
      </tr></thead><tbody>${rows}</tbody></table></div>
      <div class="hint" style="margin-top:6px">Click a crew to open its own answers.</div>
    </div>`;
}

function companyAuditHtml(sc = companyFocusScope()) {
  const co = esc(plainCompany(sc.name));
  const head = `<div class="pl-dhead"><span class="pl-dhead-t">Shared ground</span>${infoDot('Company audit', `Each ${co} crew's top-${MOAT_CONFIG.bandOuter} cells are compared with those of the other ${Math.max(0, sc.crews.length - 1)}, judged as if that crew were not there. Ranked with the company's own crews kept available (the availability assumption sets aside other companies' crews only), on the coverage lattice (~${Math.round(MOAT_CONFIG.cellDegrees * 69)} mi cells, ${MOAT_CONFIG.coverageRadius} mi reach), at ${esc(plStampText())}. ${sc.fromCoverage ? `Only the ${sc.crews.length} of ${sc.all} crews ticked in Coverage are compared: tick all there to widen it. ` : ''}Overlap is not waste: a cell two company crews both reach is backup when one is committed. The app has no demand, cost or capacity data to say which matters more, so the audit describes the split and nothing else.`)}</div>`;
  if (sc.crews.length < 2) return head + `<div class="section"><div class="hint">${co} has fewer than 2 crews in ${YEARS[STATE.year].label}: nothing to compare.</div></div>`;
  const r = coReady('audit');
  if (!r) return head + `<div class="section" id="pl-audit-results">${plPendingHtml('audit', coRunKey('audit'), `Comparing ${sc.crews.length} ${co} footprints…`, 'pl-run-audit')}</div>`;
  return head + `<div class="section" id="pl-audit-results">${renderAuditResults(r)}</div>`;
}
function auditShowing() {
  if (!plannerOpen || plannerFocus !== 'company' || plannerCoTool !== 'audit' || $('planner-panel').hidden) return false;
  return !!coReady('audit');
}
/* The audit's cells are on the map exactly while its results are on screen. */
function syncAuditMap() {
  if (auditShowing()) {
    if (auditDrawnFor !== auditRun) { MapView.showAuditCells(auditRun.cells || []); auditDrawnFor = auditRun; auditPinned = null; }
    if (auditPinned) { const row = auditRun.rows.find(x => x.crew.id === auditPinned); if (row) MapView.highlightAuditCrew(row.fold.newCells || [], row.fold.sharedCells || []); }
  } else if (auditDrawnFor) { MapView.clearAuditCells(); auditDrawnFor = null; auditPinned = null; }
}

/* A real crew always belongs to a company, so "does it add new ground?" compares it with
   its company even when the Planner's scenario is "new company" (2026-11-30: that used to be
   a dead end — every real crew got "switch the scenario"). A test crew keeps the scenario. */
function redundScenario(subj) {
  if (subj && !subj.crew.hypo) return realScenario === 'replace' ? 'replace' : 'add';
  return hypoScenario;
}

function runRedundancy({ bg = false } = {}) {
  const subj = plannerSubject();
  if (!subj || redundScenario(subj) === 'probe') return;
  const spec = buildPlannerSpec(redundScenario(subj));
  if (!spec.ok) return;
  const mates = spec.mates.filter(c => c.id !== subj.crew.id);
  if (!mates.length) return;
  cancelPlannerJob();
  const h = subj.crew;
  const work = [h, ...mates];
  const cellsByCrew = new Map();
  const snapshot = { key: plRunKey('redund', subj, spec), tool: 'redund', subjectId: h.id, rate: h.rate, subjectLabel: h.hypo ? 'the test crew' : h.id, subjectKey: subjectKey(h), ctx: runCtx(spec, 'overlap'), spec, mates, scopeSource: plannerScopeSource(), at: { lat: h.lat, lng: h.lng, ddl: h.ddl }, t0: performance.now() };
  plannerJobTool = 'redund'; plannerJobBg = bg;
  if (!bg) showProgress('Comparing footprints…');
  plannerJob = runChunked(work, (crew) => {
    cellsByCrew.set(crew.id, crewCompetitiveCells(crew, spec.field));
  }, {
    chunk: 1,
    onProgress: (d, t) => { if (!bg) setProgress(`Comparing footprints… ${d}/${t}`); },
    onDone: () => {
      plannerJob = null; plannerJobTool = null; if (!bg) hideProgress();
      // Judge the sister crews' ground WITHOUT the subject (it pushed them down where cheaper).
      const inField = spec.field.some(c => c.id === h.id);
      snapshot.fold = redundancyFold(cellsByCrew.get(h.id), mates.map(c => cellsByCrew.get(c.id)), { without: inField ? h : null });
      snapshot.elapsed = performance.now() - snapshot.t0;
      redundRun = snapshot;
      plannerRunDone('redund');
    },
  });
}

/* Company audit (deliverable B/3, company-as-subject): every selected company
   crew's footprint vs the rest, reusing the exact same coverage cell math +
   redundancyFold. Footprints computed once, then folded N ways. */
function runCompanyAudit({ bg = false } = {}) {
  const scope = companyFocusScope().crews;
  if (scope.length < 2) return;
  cancelPlannerJob();
  const spec = composeScenarioField({
    scenario: 'add', realCrews: plannerMarketCrews(), scopeCrews: scope, replaceIds: new Set(), plKey: STATE.plKey,
  });
  const cellsByCrew = new Map();
  const snapshot = { key: coRunKey('audit'), tool: 'audit', spec, scope, scopeSig: scope.map(c => c.id).sort().join(','), ctx: runCtx(spec, 'audit'), plKey: STATE.plKey, t0: performance.now() };
  plannerJobTool = 'audit'; plannerJobBg = bg;
  if (!bg) showProgress('Company audit…');
  plannerJob = runChunked(scope, (crew) => {
    cellsByCrew.set(crew.id, crewCompetitiveCells(crew, spec.field));
  }, {
    chunk: 1,
    onProgress: (d, t) => { if (!bg) setProgress(`Company audit… ${d}/${t} footprints`); },
    onDone: () => {
      plannerJob = null; plannerJobTool = null; if (!bg) hideProgress();
      // Map layer: in each cell, how many of the company's crews rank top-20 (all present).
      const tally = new Map();
      for (const crew of scope) for (const c of cellsByCrew.get(crew.id)) {
        if (c.rank > MOAT_CONFIG.bandOuter) continue;
        const t = tally.get(c.key);
        if (t) t.n++; else tally.set(c.key, { lat: c.lat, lng: c.lng, n: 1 });
      }
      snapshot.cells = [...tally.values()];
      snapshot.company = scope[0].company;
      snapshot.rows = scope.map(crew => ({
        crew,
        fold: redundancyFold(cellsByCrew.get(crew.id), scope.filter(o => o.id !== crew.id).map(o => cellsByCrew.get(o.id)), { without: crew, collect: true }),
      })).sort((a, b) => (a.fold.pctNew == null) - (b.fold.pctNew == null)   // crews with no footprint go last: nothing to overlap
        || (a.fold.pctNew ?? 0) - (b.fold.pctNew ?? 0));                    // then most redundant (least unique) first
      snapshot.elapsed = performance.now() - snapshot.t0;
      auditRun = snapshot;
      plannerRunDone('audit');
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
  // Overlap is not waste: a cell two company crews both reach is backup depth when one is
  // committed. The app has no demand, cost or capacity data to say which matters more, so the
  // label describes the split and nothing else (2026-11-30: was "cannibalization risk").
  const few = f.pctNew != null && f.hypoCompetitiveCells < 10;   // small base: counts, not a verdict
  const label = f.pctNew == null ? `no competitive ground — ${esc(r.subjectLabel)} is not top-${f.band} in any map cell at this setting, so overlap cannot be measured`
    : few ? `only ${f.hypoCompetitiveCells} top-${f.band} cell${f.hypoCompetitiveCells === 1 ? '' : 's'}: ${f.newReach} new, ${f.overlap} shared (too few to call a pattern)`
    : f.pctNew >= 60 ? 'mostly ground the company does not otherwise reach'
    : f.pctNew >= 25 ? 'part new ground, part shared with sister crews'
    : 'mostly ground sister crews already reach';
  const co = r.mates.length ? plainCompany(r.mates[0].company) : 'the company';
  const lead = f.pctNew == null ? '' : r.subjectLabel === 'HYPO' || /^HYPO/.test(r.subjectId || '')
    ? `<p class="result-lead">Added to ${esc(co)}, the test crew would rank top-${f.band} in <b>${f.newReach}</b> cell${f.newReach === 1 ? '' : 's'} no ${esc(co)} crew reaches now (of its ${f.hypoCompetitiveCells}).</p>`
    : `<p class="result-lead">If <b>${esc(r.subjectLabel)}</b> were removed, <b>${f.newReach}</b> of its ${f.hypoCompetitiveCells} top-${f.band} cell${f.hypoCompetitiveCells === 1 ? '' : 's'} would have no other ${esc(co)} crew in the top ${f.band}${f.overlap ? `; the other ${f.overlap} would still be held by a sister crew` : ''}.</p>`;
  if (f.pctNew == null) return `<div class="empty-state" id="pl-redund-none">${esc(r.subjectLabel.charAt(0).toUpperCase() + r.subjectLabel.slice(1))} is not in the top ${f.band} in any map cell at ${fmtRate(r.rate)}, so it has no ground to compare with ${esc(co)}'s ${f.companyCompetitiveCells.toLocaleString()} cells. The Rate question shows the rate at which it would be.</div>`;
  return `
    ${lead}
    ${reachBar(f.newReach, f.overlap)}
    <div class="hint" style="margin-top:3px;display:flex;justify-content:space-between">
      <span><span style="color:#10b981">■</span> New reach ${f.newReach}</span>
      <span>Overlap ${f.overlap} <span style="color:#f59e0b">■</span></span></div>
    <div class="result-grid" style="margin-top:9px">
      <div class="result-cell"><div class="rc-val">${f.hypoCompetitiveCells}</div><div class="rc-label">Its top-${f.band} cells</div></div>
      <div class="result-cell"><div class="rc-val">${f.pctNew == null ? '—' : few ? `${f.newReach} of ${f.hypoCompetitiveCells}` : f.pctNew.toFixed(0) + '%'}</div><div class="rc-label">${few ? 'New-ground cells' : '% new reach'}</div></div>
      <div class="result-cell"><div class="rc-val">${f.improves}</div><div class="rc-label">Improves best rank</div></div>
      <div class="result-cell"><div class="rc-val">${f.companyCompetitiveCells}</div><div class="rc-label">Company cells (rest)</div></div>
    </div>
    <div class="hint pl-runline"><b>${label}</b> ${infoDot('Reading this', `Bands: 60% or more new ground / 25–60% / under 25%. Shared ground is not the same as wasted ground: it is also backup when a crew is committed, and the app has no demand or cost data to weigh the two.<br><br>Sister crews are judged as if ${esc(r.subjectLabel)} were not there. Cells are the coverage lattice (~${Math.round(MOAT_CONFIG.cellDegrees * 69)} mi); “competitive” = rank ≤ ${f.band}. Compared against ${r.scopeSource ? esc(r.scopeSource) : 'the company selection'}${r.spec.scenario === 'replace' ? ' (after replacement)' : ''} (${r.mates.length} crew${r.mates.length === 1 ? '' : 's'}, excluding the subject${r.spec.removed.length ? `; replaced: ${r.spec.removed.map(c => esc(c.id)).join(', ')}` : ''}), ranked over the same scenario field at ${esc(plStampText(r.spec.plKey, r.ctx ? r.ctx.plSlider : 0, r.ctx ? r.ctx.thin || null : null))}.`)}</div>`;
}

function renderAuditResults(r) {
  const band = MOAT_CONFIG.bandOuter;
  const withCells = r.rows.filter(x => x.fold.pctNew != null);
  const mostlyNew = withCells.filter(x => x.fold.hypoCompetitiveCells >= 10 && x.fold.pctNew >= 60).length;
  const mostlyShared = withCells.filter(x => x.fold.hypoCompetitiveCells >= 10 && x.fold.pctNew < 25).length;
  const few = withCells.filter(x => x.fold.hypoCompetitiveCells < 10).length;
  const none = r.rows.length - withCells.length;
  const one = (r.cells || []).filter(c => c.n === 1).length, shared = (r.cells || []).filter(c => c.n >= 2).length;
  const rows = r.rows.map(({ crew, fold }) => {
    const small = fold.pctNew != null && fold.hypoCompetitiveCells < 10;
    return `
    <tr class="clickable audit-row${auditPinned === crew.id ? ' me' : ''}" tabindex="0" data-audit="${esc(crew.id)}" data-flat="${crew.lat}" data-flng="${crew.lng}" title="Hover or focus: outline its cells on the map · click: keep them outlined and go to its base">
      <td class="audit-crew"><span class="tdot" style="background:var(--${crew.color})"></span>${esc(crew.id)}</td>
      <td class="num">${fmtRate(crew.rate)}</td>
      <td class="num">${fold.hypoCompetitiveCells}</td>
      <td class="num">${fold.newReach}</td>
      <td class="num">${fold.overlap}</td>
      <td class="num audit-pct"${small ? ' title="Fewer than 10 cells: too few for a percentage to mean much"' : ''}>${fold.pctNew == null ? '<span class="hint">none</span>' : `${small ? '<span class="hint">few</span>' : fold.pctNew.toFixed(0) + '%'}${reachBar(fold.newReach, fold.overlap)}`}</td>
    </tr>`;
  }).join('');
  return `
    <p class="result-lead">${r.rows.length} ${esc(plainCompany(r.company || ''))} crews: <b>${mostlyNew}</b> reach mostly ground no sister crew reaches (≥ 60% unique), <b>${mostlyShared}</b> mostly share their ground (&lt; 25% unique)${few ? `, ${few} have under 10 top-${band} cells` : ''}${none ? `, ${none} rank top-${band} nowhere` : ''}.</p>
    <div class="audit-legend" aria-label="Map legend">
      <span><i style="background:${MapView.AUDIT_COLORS.unique}"></i>one crew only · ${one}</span>
      <span><i style="background:${MapView.AUDIT_COLORS.shared}"></i>shared by 2+ crews · ${shared}</span>
      <span><i class="ol-u"></i>row's unique</span><span><i class="ol-s"></i>row's shared</span>
      ${infoDot('Reading the audit', `The map shows every cell where at least one crew ranks top-${band} with all of the company present: green where only one crew does, amber where two or more do (deeper with more). Those counts are with every crew present; a row's Unique and Shared are counted as if that crew were absent, so the rows need not add up to the map's counts. Hover or focus a row to outline that crew's own cells: solid = cells no sister crew would hold without it (<b>Unique</b>), dashed = cells a sister crew also holds (<b>Shared</b>). Lowest % unique first; crews with no top-${band} cells last. Ranked over the company-exempt field at ${esc(plStampText(r.plKey, r.ctx ? r.ctx.plSlider : 0, r.ctx ? r.ctx.thin || null : null))}. ${(r.elapsed / 1000).toFixed(1)}s.`)}
    </div>
    <div class="table-scroll"><table class="dtable audit-table" style="margin-top:6px"><thead><tr>
      <th>Crew</th><th class="num">Rate</th><th class="num" title="Top-${band} cells">Cells</th><th class="num">Unique</th><th class="num">Shared</th><th class="num">% unique</th>
    </tr></thead><tbody>${rows}</tbody></table></div>`;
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

/* Who holds the ground around its base (2026-12-18). The cost gap below only has something
   to show where the crew is itself top-20, which at PL none is one crew in three; this
   answers the question for every crew: which companies have a crew in the top 20 at the
   places around its base, and how often. Worked out when the crew is picked (planner.js
   localLeaders: the same sample points and field as the Rate answer). */
const leadersCache = new Map();
function leadersFor(subj) {
  if (!subj) return null;
  const spec = buildPlannerSpec();
  if (!spec.ok) return null;
  const key = plRunKey('leaders', subj, spec);
  let r = leadersCache.get(key);
  if (!r) {
    r = { key, radius: plannerRadius, ...localLeaders(subj.crew, spec, plannerRadius) };
    if (leadersCache.size > 24) leadersCache.clear();
    leadersCache.set(key, r);
  }
  return r;
}
let leadersAll = false;   // the company list: the first eight, or all of them
function leadersHtml(subj, L) {
  const who = esc(subj.crew.hypo ? 'the test crew' : subj.crew.id), Who = who.charAt(0).toUpperCase() + who.slice(1);
  const mine = subjectCompany(subj);
  if (!L.n) return `<div class="empty-state">No US land lies within ${L.radius} mi of this point, so there is nowhere to rank it.</div>`;
  const shown = leadersAll ? L.companies : L.companies.slice(0, 8);
  const bar = (share) => `<span class="fd-bar"><i style="width:${share.toFixed(0)}%"></i></span><span class="num">${pct0(share)}</span>`;
  const rows = shown.map(c => `<tr class="clickable${c.company === mine ? ' home' : ''}" data-company="${esc(c.company)}" tabindex="0" title="Open ${esc(plainCompany(c.company))}">
      <td class="t-company">${esc(plainCompany(c.company))}${c.company === mine ? ' <span class="hint">its company</span>' : ''}</td>
      <td class="fd-share">${bar(c.share)}</td><td class="num">${c.crews}</td><td class="num">${fmtRate(c.minRate)}</td></tr>`).join('');
  const rankTxt = L.medianRank == null ? '' : ` Its typical rank there is <b>${ordinal(Math.round(L.medianRank))}</b> of ${L.competitors + 1} available crews.`;
  return `<p class="result-lead" id="pl-leaders-lead">${Who} ranks top-${L.band} at <b>${pct0(L.subjectShare)}</b> of the places within ${L.radius} mi of its base.${rankTxt}</p>
    <div class="pl-sub-h">Who is in the top ${L.band} there ${infoDot('Who holds the ground', `At each of the ${L.n} sample points within ${L.radius} mi of the base, the ${L.band} crews that rank first (this crew competing at its own rate). A company's share is the part of those points where it has at least one crew among them; “crews” is how many of its crews appear at any point, “from” its lowest rate among those. ${esc(plStampText())}.`)}</div>
    <table class="dtable pl-leaders" id="pl-leaders"><thead><tr><th>Company</th><th>Top-${L.band} at</th><th class="num">Crews</th><th class="num">From</th></tr></thead>
      <tbody><tr class="me"><td><b>${Who}</b></td><td class="fd-share">${bar(L.subjectShare)}</td><td class="num"></td><td class="num">${fmtRate(subj.crew.rate)}</td></tr>${rows}</tbody></table>
    ${L.companies.length > 8 ? `<button type="button" class="btn btn-sm" id="pl-leaders-more" style="margin-top:6px">${leadersAll ? 'Show the first 8' : `Show all ${L.companies.length} companies`}</button>` : ''}`;
}

function cushionBodyHtml(subj) {
  const spec = buildPlannerSpec();
  if (!spec.ok) return detailHeadHtml('cushion') + `<div class="section">${plannerBlockedHtml(spec)}</div>`;
  const L = leadersFor(subj);
  const key = plRunKey('cushion', subj, spec);
  const r = plReady('cushion', subj);
  const nSib = spec.scenario === 'probe' ? 0 : spec.mates.filter(c => c.id !== subj.crew.id).length;
  const head = detailHeadHtml('cushion', spec, ` · ${cushionLattice(subj.crew).length} map cells within ${MOAT_CONFIG.maxRadius} mi${nSib ? ` · ${nSib} company crews count as sister crews, not rivals` : ''}`);
  const gap = !r ? plPendingHtml('cushion', key, 'Measuring its lead where it is top-20…', 'pl-run-cushion') : renderCushionResults(r);
  return head + `<div class="section" id="pl-cushion-results">
      ${leadersHtml(subj, L)}
      <div class="pl-next"><span class="pl-next-l">Next</span>
        <button type="button" class="btn btn-sm" id="pl-rank-base" title="Ranks every crew for an incident at its base, in the Incident panel">Full ranking at its base</button>
        <button type="button" class="btn btn-sm" data-tool="optimizer">Rate that would change this</button>
      </div>
      <div class="pl-sub-h" style="margin-top:14px">Its lead where it is top-${MOAT_CONFIG.bandOuter} ${infoDot('Cost gap', `In each map cell where <b>${esc(subj.crew.id)}</b> ranks top-${MOAT_CONFIG.bandOuter}, the dollars a day between it and the cheapest crew of <b>another company</b>: how safely the cell is held, not what it is worth. It is above $0 only where this crew undercuts every other company, so for most crews most cells read “≤ $0”. Drawn on the map while this question is open.`)}</div>
      ${gap}
    </div>`;
}

function runCushion({ bg = false } = {}) {
  const subj = plannerSubject();
  if (!subj) return;
  const spec = buildPlannerSpec();
  if (!spec.ok) return;
  cancelPlannerJob();
  const crew = subj.crew;
  const lattice = cushionLattice(crew);
  const sibIds = cushionSiblingIds(subj, spec);
  const snapshot = {
    key: plRunKey('cushion', subj, spec), tool: 'cushion', crew,
    subjectId: crew.id, subjectKey: subjectKey(crew), ctx: runCtx(spec, 'tool', 'cushion'), spec, thinPerDay: cushionThinPerDay,
    subject: { id: crew.id, rate: crew.rate, lat: crew.lat, lng: crew.lng },
    scenarioSiblings: sibIds ? sibIds.size : 0,
    band: MOAT_CONFIG.bandOuter, cells: [], t0: performance.now(),
  };
  plannerJobTool = 'cushion'; plannerJobBg = bg;
  if (!bg) showProgress('Cost gap…');
  plannerJob = runChunked(lattice, ([lat, lng]) => {
    const cc = externalThreatCushionCell(crew, lat, lng, spec.field, spec.keep, sibIds);
    if (cc.rank <= snapshot.band) snapshot.cells.push({ lat, lng, ...cc });
  }, {
    chunk: 40,
    onProgress: (d, t) => { if (!bg) setProgress(`Cost gap… ${d}/${t}`); },
    onDone: () => {
      plannerJob = null; plannerJobTool = null; if (!bg) hideProgress();
      snapshot.summary = cushionSummary(snapshot.cells, snapshot.thinPerDay);
      snapshot.elapsed = performance.now() - snapshot.t0;
      cushionRun = snapshot;
      plannerRunDone('cushion');   // the cells are drawn by syncPlannerMap while the question is open
    },
  });
}

function renderCushionResults(r) {
  const s = r.summary;
  const perDay = (v) => (v == null ? '—' : (v < 0 ? '−' : '') + '$' + Math.abs(Math.round(v)).toLocaleString());
  const small = s.withExternal < 10;
  const threatRows = s.threats.slice(0, 10).map((t) => `
    <tr class="clickable" data-dossier="${esc(t.id)}" title="Open competitor dossier">
      <td><b>${esc(t.id)}</b></td><td class="t-company">${esc(plainCompany(t.company || '—'))}</td>
      <td class="num">${fmtRate(t.rate)}</td>
      <td class="num">${t.cells}</td><td class="num">${small ? '' : `${t.pctOfHeld.toFixed(0)}%`}</td></tr>`).join('');
  // Empty and small bases (2026-11-30): with no held cells the grid showed "—" and "0 · 0%" as if
  // that were a finding; with a handful, "Thin 100%" from one cell.
  if (!s.heldCells) return `<div class="hint" id="pl-gap-none" style="margin-top:6px"><b>${esc(r.subjectId)}</b> is top-${r.band} in no map cell within ${MOAT_CONFIG.maxRadius} mi at this setting, so it has no lead to measure. The Rate question shows the rate at which it would start to rank.</div>`;
  const thin = `<details class="pl-fold" data-fold="cushion"${plFold.cushion ? ' open' : ''}>
      <summary><span>A gap under <b>$${r.thinPerDay}/day</b> counts as thin</span><span class="pl-change">change</span></summary>
      <div class="ic-row ic-filters" style="margin-top:8px"><span class="ic-label">Thin &lt;</span>
        ${plannerNum('pl-cushion-thin', cushionThinPerDay, 25, 25, 5000, 72)}<span class="hint">$/day (remembered on this computer)</span></div>
    </details>`;
  return `
    ${small ? `<div class="note-flag" style="margin-top:9px">Only ${s.withExternal} held cell${s.withExternal === 1 ? ' has' : 's have'} another company's crew behind ${s.withExternal === 1 ? 'it' : 'them'}, so counts are shown, not percentages.</div>` : ''}
    <div class="result-grid" style="margin-top:9px">
      <div class="result-cell"><div class="rc-val">${perDay(s.medianPerDay)}</div><div class="rc-label">Median gap $/day</div></div>
      <div class="result-cell"><div class="rc-val">${s.thinCells}${small ? '' : ` · ${s.thinPct.toFixed(0)}%`}</div><div class="rc-label">Thin (of ${s.withExternal})</div></div>
      <div class="result-cell"><div class="rc-val">${s.primaryThreat ? esc(s.primaryThreat.id) : '—'}</div><div class="rc-label">Main other-company rival</div></div>
    </div>
    <div class="hint pl-runline">${s.heldCells} top-${r.band} cells ${infoDot('The cells behind this', `Held cells (rank ≤ ${r.band}): <b>${s.heldCells}</b> · with a crew of another company to compare with: <b>${s.withExternal}</b> · tied at $0: <b>${s.contestedCells}</b> · another company already cheaper: <b>${s.negativeCells}</b> · a sister crew is next behind it: <b>${s.siblingAdjacentCells}</b>.<br><br>Sister crews = ${r.spec.scenario === 'probe' ? 'the same company as the subject' : `the same company as the subject + the ${r.scenarioSiblings ?? 0} company crew${r.scenarioSiblings === 1 ? '' : 's'} in the ${SCENARIO_META[r.spec.scenario].label} scenario`}. Every place counts the same; competitors keep their published rates.`)}</div>
    ${thin}
    <div class="pl-sub-h" style="margin-top:10px">The crews closest behind it</div>
    <table class="dtable" style="margin-top:5px"><thead><tr>
      <th>Crew</th><th>Company</th><th class="num">Rate</th><th class="num" title="Cells where this is the cheapest crew from another company">Cells</th><th class="num">% of held</th>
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
    <div class="legend-title">Cost gap to other companies · ${esc(crew.id)} · $/day vs best external</div>
    <div class="legend-grad" style="background:linear-gradient(90deg,${stops.join(',')})"></div>
    <div class="legend-ticks">${tick(0, '≤$0')}${tick(1, `${short(thinPerDay)} thin`, at(1))}${tick(2, short(2 * thinPerDay), at(2))}${tick(6, `${short(6 * thinPerDay)}+`)}</div>
    <div class="hint" style="margin-top:5px">Color = <b>a dollar amount</b>: warm = thin/contested, <b>cool (sky) = thickest cushion — the safest cells</b>, unlike crew coverage, where green is the top.</div>
    ${ctxStamp(...runCtxParts(ctx), '350 mi lattice · held cells only', 'markers: neutral')}`;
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
  const spec = buildPlannerSpec();
  if (!spec.ok) return detailHeadHtml('sweep') + `<div class="section">${plannerBlockedHtml(spec)}</div>`;
  const { rates, widened, stepUsed } = sweepGrid(subj.crew.rate, sweepGridCfg);
  const nCells = sweepLattice(subj.crew).length;
  const sibIds = sweepSiblingIds(subj, spec);
  const sibs = sibIds.size;
  // Only siblings that survive PL thinning can inherit a cell — count those too, so the
  // label does not promise 29 inheritors when 20 are in the field at this PL.
  const sibsAvail = effectiveFieldFor(subj.crew, spec.field, spec.keep).filter(c => sibIds.has(c.id)).length;
  const sibNote = sibsAvail === sibs ? '' : ` (${sibsAvail} available at this PL)`;
  const head = detailHeadHtml('sweep', spec, ` · ${nCells} map cells within ${MOAT_CONFIG.maxRadius} mi · ${sibs} sister crew${sibs === 1 ? '' : 's'}${sibNote}`);
  const settings = `<details class="pl-fold" data-fold="sweep"${plFold.sweep ? ' open' : ''}>
      <summary><span>Rates <b>$${rates.length ? rates[0].toFixed(2) : '—'}–$${rates.length ? rates[rates.length - 1].toFixed(2) : '—'}</b> in ${rates.length} steps${widened ? ` (step widened to $${stepUsed.toFixed(2)})` : ''}</span><span class="pl-change">change</span></summary>
      <div class="ic-row ic-filters" style="margin-top:8px"><span class="ic-label">Range</span>
        ${plannerNum('pl-sweep-min', sweepGridCfg.minPct, 1, -50, 0, 52)}<span class="hint">%</span> …
        ${plannerNum('pl-sweep-max', sweepGridCfg.maxPct, 1, 0, 100, 52)}<span class="hint">% of current</span>
        step ${plannerNum('pl-sweep-step', sweepGridCfg.step, 0.05, 0.05, 5, 56)}<span class="hint">$/hr</span></div>
      <div class="ic-row ic-filters"><span class="ic-label" title="A step that changes its area by more than this % of the area at the current rate is listed as a cliff">Cliff &gt;</span>
        ${plannerNum('pl-sweep-noise', sweepNoisePct, 0.5, 0, 25, 52)}<span class="hint">% of current area</span></div>
    </details>`;
  if (!rates.length) return head + `<div class="section"><div class="note-flag">No rates to show for a ${fmtRate(subj.crew.rate)}/hr crew with this range. Widen it below.</div>${settings}</div>`;
  const r = plReady('sweep', subj);
  if (!r) return head + `<div class="section" id="pl-sweep-results">${plPendingHtml('sweep', plRunKey('sweep', subj, spec), 'Ranking it across the map at each rate…', 'pl-run-sweep')}${settings}</div>`;
  return head + `<div class="section" id="pl-sweep-results">${renderSweepResults(r)}${settings}</div>`;
}

function runSweepTool({ bg = false } = {}) {
  const subj = plannerSubject();
  if (!subj) return;
  const spec = buildPlannerSpec();
  if (!spec.ok) return;
  const { rates, widened, stepUsed, baseInserted, baseRate } = sweepGrid(subj.crew.rate, sweepGridCfg);
  if (!rates.length) return;
  cancelPlannerJob();
  const crew = subj.crew;
  const effField = effectiveFieldFor(crew, spec.field, spec.keep);
  const sibIds = sweepSiblingIds(subj, spec);
  const lattice = sweepLattice(crew);
  const snapshot = {
    key: plRunKey('sweep', subj, spec), tool: 'sweep',
    subjectId: crew.id, subjectKey: subjectKey(crew), ctx: runCtx(spec, 'tool', 'sweep'), subject: crew, spec,
    siblingIds: [...sibIds],
    grid: { ...sweepGridCfg, rates, truncated: false, widened, stepUsed, baseInserted, baseRate },
    band: MOAT_CONFIG.bandOuter, noisePct: sweepNoisePct,
    cells: [], t0: performance.now(),
  };
  plannerJobTool = 'sweep'; plannerJobBg = bg;
  if (!bg) showProgress('Rate map…');
  plannerJob = runChunked(lattice, ([lat, lng]) => {
    snapshot.cells.push(sweepCellRow(crew, lat, lng, effField, sibIds));
  }, {
    chunk: 30,
    onProgress: (d, t) => { if (!bg) setProgress(`Rate map… cell ${d}/${t}`); },
    onDone: () => {
      plannerJob = null; plannerJobTool = null; if (!bg) hideProgress();
      snapshot.steps = runSweep(crew, rates, snapshot.cells, { band: snapshot.band });
      snapshot.baseIdx = rates.indexOf(baseRate);
      const baseStep = snapshot.steps[snapshot.baseIdx];
      snapshot.cliffs = detectCliffs(snapshot.steps, snapshot.cells, crew, baseStep,
        { band: snapshot.band, noisePct: snapshot.noisePct, skipIdx: baseInserted ? snapshot.baseIdx : -1 });
      snapshot.surface = loseRateSurface(snapshot.steps, snapshot.cells, baseStep, crew, { band: snapshot.band });
      snapshot.elapsed = performance.now() - snapshot.t0;
      sweepRun = snapshot;
      sweepCliffOpen = null; sweepCliffAll.raise = false; sweepCliffAll.cut = false;
      sweepRateIdx = snapshot.baseIdx; // opens on the current rate (was the top of the band); move the slider to compare
      plannerRunDone('sweep');   // the cells are drawn by syncPlannerMap while the map view is open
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
  return `<svg viewBox="0 0 ${W} ${H}" style="width:100%;margin-top:8px;background:rgba(148,163,184,.08);border-radius:6px">
    ${cliffs}
    <line x1="${cur}" y1="${P}" x2="${cur}" y2="${H - P}" stroke="#94a3b8" stroke-dasharray="3 3" stroke-width="1"/>
    ${slider != null ? `<line x1="${slider}" y1="${P}" x2="${slider}" y2="${H - P}" stroke="#a78bfa" stroke-width="1.5"/>` : ''}
    <path d="${path(s => s.companyScore)}" fill="none" stroke="#8b5cf6" stroke-width="1.6" opacity=".85"/>
    <path d="${path(s => s.score)}" fill="none" stroke="#0ea5e9" stroke-width="2"/>
    <text x="${P}" y="${H - 2}" font-size="8" fill="#94a3b8">$${rates[0].toFixed(2)}</text>
    <text x="${W - P}" y="${H - 2}" font-size="8" fill="#94a3b8" text-anchor="end">$${rates[rates.length - 1].toFixed(2)}</text>
    <text x="${cur + 3}" y="${P + 8}" font-size="8" fill="#94a3b8">current</text>
  </svg>
  <div class="hint" style="margin-top:3px"><span style="color:#0ea5e9">━</span> competitive area (crew)
    · <span style="color:#8b5cf6">━</span> competitive area (company-net, ${MOAT_CONFIG.maxRadius}mi disc) · shaded = cliffs</div>`;
}

/* Third pass: the cliff list as two short, ranked groups (raising: ground lost, losses first;
   cutting: ground won), one compact row each with a bar for its size, the top 5 shown and the
   rest one click away. A row opens to every crew crossed at that step, moves the rate slider to
   it and pans the map there; hover and keyboard focus both flash its cells. T2C232 at PL3 had
   37 cliffs in a 2,786 px list naming only the first crew crossed at each. */
let sweepCliffOpen = null;                 // index into sweepRun.cliffs whose detail is open
const sweepCliffAll = { raise: false, cut: false };
function sweepCliffsHtml(r, sibSet, refTxt) {
  if (!r.cliffs.length) return `<div class="sw-cliffs"><div class="sw-cl-head"><b>Cliffs</b>${infoDot('Cliffs', cliffDef(r))}</div><div class="hint">No cliffs above the ${r.noisePct}% threshold in this band.</div></div>`;
  const isCut = (c) => c.toRate <= r.grid.baseRate + 1e-9;
  const all = r.cliffs.map((c, i) => ({ c, i }));
  const raise = all.filter(x => !isCut(x.c)).sort((p, q) => (q.c.lostKeys.length > 0) - (p.c.lostKeys.length > 0) || q.c.dScorePct - p.c.dScorePct);
  const cut = all.filter(x => isCut(x.c)).sort((p, q) => q.c.dScorePct - p.c.dScorePct);
  const maxPct = Math.max(...r.cliffs.map(c => c.dScorePct));
  const biggest = all.slice().sort((p, q) => q.c.dScorePct - p.c.dScorePct)[0];
  const dir = (c) => isCut(c) ? `$${c.toRate.toFixed(2)}→$${c.fromRate.toFixed(2)}` : `$${c.fromRate.toFixed(2)}→$${c.toRate.toFixed(2)}`;
  const row = ({ c, i }, kind) => {
    const n = c.lostKeys.length, slip = (c.slipKeys || []).length;
    const top = c.crossed[0];
    const open = sweepCliffOpen === i;
    const cells = n ? `${n} cell${n === 1 ? '' : 's'}` : `rank in ${slip}`;
    return `<div class="sw-cl ${kind}${open ? ' open' : ''}" data-cliff="${i}" tabindex="0" role="button" aria-expanded="${open}"
        aria-label="${kind === 'raise' ? 'Raising' : 'Cutting'} $${c.fromRate.toFixed(2)} to $${c.toRate.toFixed(2)}: ${kind === 'raise' ? '−' : '+'}${c.dScorePct.toFixed(1)}%, ${cells}, ${c.crossed.length} crew${c.crossed.length === 1 ? '' : 's'} crossed">
      <span class="sw-cl-rate">$${(kind === 'cut' ? c.toRate : c.fromRate).toFixed(2)}→$${(kind === 'cut' ? c.fromRate : c.toRate).toFixed(2)}</span>
      <span class="sw-cl-bar"><i style="width:${Math.max(4, c.dScorePct / maxPct * 100).toFixed(0)}%"></i></span>
      <span class="sw-cl-pct">${kind === 'raise' ? '−' : '+'}${c.dScorePct.toFixed(1)}%</span>
      <span class="sw-cl-n">${cells}</span>
      <span class="sw-cl-who">${top ? esc(top.id) : '—'}${c.crossed.length > 1 ? ` <span class="hint">+${c.crossed.length - 1}</span>` : ''}</span>
    </div>${open ? cliffDetailHtml(c, kind, sibSet, refTxt, r) : ''}`;
  };
  const group = (list, kind, title, sub) => {
    if (!list.length) return '';
    const showAll = sweepCliffAll[kind] || list.some((x, k) => k >= 5 && x.i === sweepCliffOpen);
    const shown = showAll ? list : list.slice(0, 5);
    return `<div class="sw-cl-group ${kind}">
      <div class="sw-cl-gt"><b>${title}</b> <span class="hint">${list.length} · ${sub}</span></div>
      ${shown.map(x => row(x, kind)).join('')}
      ${list.length > 5 ? `<button type="button" class="btn btn-sm sw-cl-more" data-cmore="${kind}">${showAll ? 'Show the top 5' : `Show all ${list.length}`}</button>` : ''}
    </div>`;
  };
  return `<div class="sw-cliffs">
    <div class="sw-cl-head"><b>Cliffs</b>${infoDot('Cliffs', cliffDef(r))}</div>
    <div class="sw-cl-sum">${r.cliffs.length} step${r.cliffs.length === 1 ? '' : 's'} change its area by more than ${r.noisePct}%: <b>${raise.length}</b> when raising the rate${cut.length ? `, <b>${cut.length}</b> when cutting it` : ''}. ${biggest ? `Largest: <b>${dir(biggest.c)}</b> (${isCut(biggest.c) ? '+' : '−'}${biggest.c.dScorePct.toFixed(1)}%).` : ''}</div>
    ${group(raise, 'raise', 'Raising the rate', 'ground lost, cells lost first, then largest')}
    ${group(cut, 'cut', 'Cutting the rate', 'ground won, largest first')}
  </div>`;
}
const d0 = () => document.activeElement;
function cliffDef(r) {
  return `A cliff is one step of the sweep where the crew’s competitive area changes by more than ${r.noisePct}% of its area at the current rate (the threshold is under Settings). <b>Raising</b> rows are ground it loses by going up to that rate; <b>cutting</b> rows are ground it would win by coming down to it. The bar is the size of the change; "cells" are map cells that leave (or enter) the top ${r.band}; "rank in N" means no cell leaves but its rank slips in N cells. The name is the crew crossed in the most cells. Hover or focus a row to flash its cells; click or press Enter to list every crew crossed, move the slider to that rate and pan the map there.`;
}
function cliffDetailHtml(c, kind, sibSet, refTxt, r) {
  const rowsHtml = c.crossed.map(x => `<tr><td title="${esc(x.company)}"><span class="dossier-link" data-dossier="${esc(x.id)}" title="Open competitor dossier">${esc(x.id)}</span>${sibSet.has(x.id) ? ' <span class="hint">same co.</span>' : ''}</td><td>${esc(plainCompany(x.company))}</td><td class="num">${fmtRate(x.rate)}</td><td class="num">${x.cells}</td><td class="num">${x.exactRateMin != null ? fmtRate(x.exactRateMin) : '—'}</td></tr>`).join('');
  return `<div class="sw-cl-detail">
    <div class="hint">${kind === 'raise' ? `Going from $${c.fromRate.toFixed(2)} to $${c.toRate.toFixed(2)}` : `Coming down from $${c.toRate.toFixed(2)} to $${c.fromRate.toFixed(2)}`}: ${kind === 'raise' ? '−' : '+'}${c.dScorePct.toFixed(1)}% of ${refTxt(c)}${c.region ? ` · ${esc(c.region)}` : ''}. ${c.crossed.length} crew${c.crossed.length === 1 ? '' : 's'} crossed:</div>
    <div class="table-scroll sw-cl-tbl"><table class="dtable"><thead><tr><th>Crew</th><th>Company</th><th class="num">Rate</th><th class="num">Cells</th><th class="num" title="The exact rate at which the subject first costs more than this crew at one of those cells">Crosses at</th></tr></thead><tbody>${rowsHtml}</tbody></table></div>
  </div>`;
}

/* What the chosen rate does to the ground it holds, in cells (2026-12-18: this was three
   tiles of a relative "area index", which said little on its own). Counts come from the same
   classifyFates the map colours use, so the bar and the map always agree. */
function sweepReadoutHtml(r, idx) {
  const rates = r.grid.rates, base = r.steps[r.baseIdx], step = r.steps[idx];
  const who = r.subject && r.subject.hypo ? 'the test crew' : esc(r.subjectLabel || (r.subject && r.subject.id) || 'it');
  let held = 0; for (let i = 0; i < base.ranks.length; i++) if (base.ranks[i] <= r.band) held++;
  const idxTxt = `Area index ${base.score.toFixed(1)}${idx === r.baseIdx ? '' : ` → ${step.score.toFixed(1)}`}`;
  const idxDot = infoDot('Area index', `${idxTxt}; for its company ${base.companyScore.toFixed(1)}${idx === r.baseIdx ? '' : ` → ${step.companyScore.toFixed(1)}`}. A relative index: the sum over map cells of rank strength (1.0 at #1, 0.7 at #10, 0.35 at #20, 0 by #40). It weighs a cell held at #1 above a cell held at #20, which the counts here do not. Compare it across rates; it is not a cell count or dollars.`);
  if (idx === r.baseIdx) return `
    <p class="result-lead" id="pl-sweep-lead">At its rate, <b>$${r.grid.baseRate.toFixed(2)}</b>, ${who} ranks top-${r.band} in <b>${held.toLocaleString()}</b> of the ${r.cells.length.toLocaleString()} map cells within ${MOAT_CONFIG.maxRadius} mi. Move the slider to see what another rate would change. ${idxDot}</p>`;
  const n = { [FATE.RETAINED]: 0, [FATE.INHERITED]: 0, [FATE.LOST]: 0, [FATE.GAINED]: 0 };
  for (const f of classifyFates(base, step, r.cells, r.subject, rates[idx], { band: r.band })) n[f.fate]++;
  const kept = n[FATE.RETAINED], sis = n[FATE.INHERITED], lost = n[FATE.LOST], gained = n[FATE.GAINED];
  const total = Math.max(1, kept + sis + lost + gained);
  const seg = (f, v) => (v ? `<i style="width:${(v / total * 100).toFixed(2)}%;background:${rgbCss(FATE_COLORS[f])}"></i>` : '');
  const key = (f, v, label) => `<span class="sw-fk"><span class="cov-legend-swatch" style="background:${rgbCss(FATE_COLORS[f])}"></span><b>${v.toLocaleString()}</b> ${label}</span>`;
  const up = rates[idx] > r.grid.baseRate;
  return `
    <p class="result-lead" id="pl-sweep-lead">At <b>$${rates[idx].toFixed(2)}</b>, ${up ? `$${(rates[idx] - r.grid.baseRate).toFixed(2)} above` : `$${(r.grid.baseRate - rates[idx]).toFixed(2)} below`} its rate, ${who} would rank top-${r.band} in <b>${(kept + gained).toLocaleString()}</b> map cells, against ${held.toLocaleString()} now. ${idxDot}</p>
    <div class="sw-fates" role="img" aria-label="${kept} kept, ${sis} taken by a sister crew, ${lost} lost to another company, ${gained} gained">${seg(FATE.RETAINED, kept)}${seg(FATE.INHERITED, sis)}${seg(FATE.LOST, lost)}${seg(FATE.GAINED, gained)}</div>
    <div class="sw-fkeys">${key(FATE.RETAINED, kept, 'kept')}${key(FATE.INHERITED, sis, 'to a sister crew')}${key(FATE.LOST, lost, 'to another company')}${key(FATE.GAINED, gained, 'gained')}</div>`;
}
function renderSweepResults(r) {
  const rates = r.grid.rates;
  const idx = sweepRateIdx ?? r.baseIdx;
  const sibSet = new Set(r.siblingIds || []);
  const refTxt = (c) => (c.refKind === 'peak' ? 'the peak competitive area in this band (crew) — it holds none at the current rate' : 'current competitive area (crew)');
  const cliffRows = sweepCliffsHtml(r, sibSet, refTxt);
  return `
    <div id="pl-sweep-readout">${sweepReadoutHtml(r, idx)}</div>
    ${sweepChartSvg(r)}
    <div class="ic-row ic-filters" style="margin-top:8px"><span class="ic-label">Rate</span>
      <input id="pl-sweep-rate" class="range" type="range" aria-label="Swept rate to display" min="0" max="${rates.length - 1}" step="1" value="${idx}" style="flex:1">
      <span class="hint" id="pl-sweep-rate-out" style="min-width:64px;text-align:right"><b>$${rates[idx].toFixed(2)}</b></span></div>
    <div class="seg seg-sm" id="pl-sweep-view" style="margin-top:6px">
      <button class="seg-btn${sweepView === 'diff' ? ' active' : ''}" data-sview="diff">Diff vs current</button>
      <button class="seg-btn${sweepView === 'surface' ? ' active' : ''}" data-sview="surface" title="For each cell, the rate at which this crew would drop out of the top ${r.band} there">Rate it drops out</button>
    </div>
    ${ASSUME_HTML}
    ${cliffRows}
    <div class="hint" style="margin-top:6px">Grid ${rates.length} steps${r.grid.widened ? ` (step widened to $${r.grid.stepUsed.toFixed(2)} to cover the whole band)` : ''} · band top-${r.band}
      · same-company crews: ${r.spec.scenario === 'probe' ? 'its own company' : 'the scenario’s company crews'} · ${(r.elapsed / 1000).toFixed(1)}s</div>`;
}

function drawSweepMap() {
  const r = sweepRun;
  if (!r) return;
  // The sweep is about to paint the shared cell layer: tear down whatever overlay owns
  // it (button state included) instead of silently drawing over a "still active" moat.
  if (STATE.activeOverlay) clearActiveOverlay();
  cushionDrawn = false;
  const rates = r.grid.rates;
  const idx = sweepRateIdx ?? r.baseIdx;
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
      <div class="legend-title">Rate map: each cell at the chosen rate vs now</div>
      <div style="display:flex;gap:10px;flex-wrap:wrap;font-size:12px">
        ${sw(FATE.RETAINED, 'kept')}${sw(FATE.INHERITED, 'taken by a sister crew')}${sw(FATE.LOST, 'lost to another company')}${sw(FATE.GAINED, 'gained')}</div>
      <div class="hint" style="margin-top:5px">Colours are <b>outcomes</b> against the current rate, not a strength scale.</div>
      ${ctxStamp(...runCtxParts(ctx), `${MOAT_CONFIG.maxRadius} mi around the base`, 'crew dots: gray')}`;
  } else {
    $('legend').innerHTML = `
      <div class="legend-title">Rate map: the rate at which each cell drops out</div>
      <div class="legend-grad" style="background:linear-gradient(90deg,rgb(220,38,38),rgb(245,158,11),rgb(132,204,22),rgb(20,184,166),rgb(14,165,233))"></div>
      <div class="legend-grad-labels"><span>lost just above $${lo.toFixed(2)} (current) · fragile</span><span>held past $${hi.toFixed(2)}</span></div>
      <div class="hint" style="margin-top:5px">Colour is <b>a rate</b>: warm cells drop out of the top ${MOAT_CONFIG.bandOuter} soon above the current rate; sky-blue cells stay in across the whole range tested.</div>
      ${ctxStamp(...runCtxParts(ctx), `${MOAT_CONFIG.maxRadius} mi around the base`, 'crew dots: gray')}`;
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

  panel.querySelectorAll('#pl-subject [data-subj]').forEach(b =>
    b.addEventListener('click', () => {
      const before = plannerFocus === 'company' ? 'company' : plannerSubjectKind;
      if (b.dataset.subj === 'company') { plannerFocus = 'company'; plannerAuditCompany = null; }
      else { plannerFocus = 'crew'; plannerSubjectKind = b.dataset.subj; }
      if (before !== b.dataset.subj) {
        hypoReplaceIds = new Set();                 // ticks belong to the subject they were made for
        releasePlannerLayers();                     // rate map / cost gap cells
        MapView.clearPlannerSites();                // finder rings
      }
      renderPlannerPanel();
    }));
  const affCo = el('#pl-aff-co', panel);
  if (affCo) affCo.addEventListener('change', () => { plannerHypoCompany = affCo.value; hypoReplaceIds = new Set(); renderPlannerPanel(); });
  // company audit rows <-> map
  panel.querySelectorAll('tr.audit-row').forEach(tr => {
    const row = () => auditRun && auditRun.rows.find(x => x.crew.id === tr.dataset.audit);
    const show = () => { const x = row(); if (x) MapView.highlightAuditCrew(x.fold.newCells || [], x.fold.sharedCells || []); };
    const back = () => { const p = auditPinned && auditRun && auditRun.rows.find(x => x.crew.id === auditPinned); if (p) MapView.highlightAuditCrew(p.fold.newCells || [], p.fold.sharedCells || []); else MapView.clearAuditHighlight(); };
    tr.addEventListener('mouseenter', show); tr.addEventListener('focus', show);
    tr.addEventListener('mouseleave', back); tr.addEventListener('blur', back);
    tr.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); tr.click(); } });
    tr.addEventListener('click', () => {
      auditPinned = auditPinned === tr.dataset.audit ? null : tr.dataset.audit;
      panel.querySelectorAll('tr.audit-row').forEach(x => x.classList.toggle('me', x.dataset.audit === auditPinned));
      back();
    });
  });
  panel.querySelectorAll('[data-tool]').forEach(b =>
    b.addEventListener('click', () => { plannerTool = b.dataset.tool; renderPlannerPanel(); const body = el('.panel-body', panel); const q = el('.pl-q.active', panel); if (b.closest('.pl-next') && body && q) body.scrollTop = Math.max(0, q.offsetTop - 8); }));
  // company questions, the company rate table and the company list of the nearby ground
  panel.querySelectorAll('[data-coq]').forEach(b =>
    b.addEventListener('click', () => { plannerCoTool = b.dataset.coq; renderPlannerPanel(); }));
  panel.querySelectorAll('[data-crsort]').forEach(b =>
    b.addEventListener('click', () => { coRatesSort = b.dataset.crsort; renderPlannerPanel(); }));
  const onRow = (tr, fn) => { tr.addEventListener('click', fn); tr.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); fn(); } }); };
  panel.querySelectorAll('tr[data-corate]').forEach(tr => onRow(tr, () => {
    const c = DATA.byId[tr.dataset.corate];
    if (!c) return;
    plannerFocus = 'crew'; plannerSubjectKind = 'real'; plannerTool = 'optimizer';
    selectCrew(c, { fly: true, reveal: false });
    renderPlannerPanel();
  }));
  panel.querySelectorAll('tr[data-company]').forEach(tr => onRow(tr, () => openCompany(tr.dataset.company)));
  const fMore = el('#pl-finder-more', panel);
  if (fMore) fMore.addEventListener('click', () => { finderShowAll = !finderShowAll; renderPlannerPanel(); });
  const more = el('#pl-leaders-more', panel);
  if (more) more.addEventListener('click', () => { leadersAll = !leadersAll; renderPlannerPanel(); });
  const rankBase = el('#pl-rank-base', panel);
  if (rankBase) rankBase.addEventListener('click', () => { const sj = plannerSubject(); if (sj) dropIncident(sj.crew.lat, sj.crew.lng); });
  const siteHypo = el('#pl-site-hypo', panel);
  if (siteHypo) siteHypo.addEventListener('click', putTestCrewAtSite);
  const toAudit = el('#pl-to-audit', panel);
  if (toAudit) toAudit.addEventListener('click', () => { const sj = plannerSubject(); plannerAuditCompany = subjectCompany(sj); plannerFocus = 'company'; plannerCoTool = 'audit'; renderPlannerPanel(); });
  const qRate = el('#pl-tools [data-q="rate"]', panel);
  if (qRate) qRate.addEventListener('click', () => { plannerTool = lastRateTool; renderPlannerPanel(); });
  panel.querySelectorAll('#pl-scenario [data-scn]').forEach(b =>
    b.addEventListener('click', () => {
      const s = plannerSubject();
      if (s && !s.crew.hypo) realScenario = b.dataset.scn; else hypoScenario = b.dataset.scn;
      renderPlannerPanel();
    }));
  panel.querySelectorAll('details[data-fold]').forEach(dt =>
    dt.addEventListener('toggle', () => { plFold[dt.dataset.fold] = dt.open; }));
  // the hypothetical is edited in place
  const hRate = el('#pl-hypo-rate', panel);
  if (hRate) hRate.addEventListener('change', () => commitHypoRate(parseFloat(hRate.value)));
  panel.querySelectorAll('[data-pnudge]').forEach(b => b.addEventListener('click', (e) =>
    commitHypoRate((parseFloat(hRate.value) || hypoDraftRate) + parseFloat(b.dataset.pnudge) * (e.shiftKey ? 4 : 1))));
  const hPlace = el('#pl-hypo-place', panel);
  if (hPlace) hPlace.addEventListener('click', () => {
    if (STATE.mode === 'hypo_placing') return cancelHypoPlacement();
    enterHypoPlacement({ show: false, origin: 'planner' });
  });
  const hRemove = el('#pl-hypo-remove', panel);
  if (hRemove) hRemove.addEventListener('click', removeHypoCrew);
  panel.querySelectorAll('#pl-band [data-band]').forEach(b =>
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
  numCommit('pl-radius', v => { plannerRadius = Math.max(ZONE_SIM.minRadius, Math.min(ZONE_SIM.maxRadius, v)); });
  const maxInp = el('#pl-finder-max', panel);
  if (maxInp) maxInp.addEventListener('change', () => { const v = parseInt(maxInp.value, 10); if (!isNaN(v) && v > 0) plannerMaxCandidates = v; renderPlannerPanelSoon(); });

  // "Run it": only shown when a run was stopped before it finished
  const runBtn = (id, tool) => { const b = el('#' + id, panel); if (b) b.addEventListener('click', () => { plStart(tool, {}); renderPlannerPanel(); }); };
  runBtn('pl-run-finder', 'finder');
  runBtn('pl-run-redund', 'redund');
  runBtn('pl-run-audit', 'audit');
  runBtn('pl-run-corates', 'corates');
  runBtn('pl-run-cushion', 'cushion');
  // Thin threshold: user-configurable AND persisted (Step 2 acceptance criterion).
  numCommit('pl-cushion-thin', v => {
    if (v > 0) { cushionThinPerDay = Math.max(1, v); lsSet(CUSHION_THIN_LS, String(cushionThinPerDay)); }
  });

  /* ---- Rate sweep (Step 3) ---- */
  runBtn('pl-run-sweep', 'sweep');
  numCommit('pl-sweep-min', v => { sweepGridCfg.minPct = Math.min(0, v); });
  numCommit('pl-sweep-max', v => { sweepGridCfg.maxPct = Math.max(0, v); });
  numCommit('pl-sweep-step', v => { if (v > 0) sweepGridCfg.step = Math.max(0.01, v); });   // rates are cents (same floor as the optimizer grid)
  numCommit('pl-sweep-noise', v => { sweepNoisePct = Math.max(0, v); });
  panel.querySelectorAll('#pl-sweep-view .seg-btn').forEach(b =>
    b.addEventListener('click', () => { sweepView = b.dataset.sview; drawSweepMap(); renderPlannerPanel(); }));
  const rateSlider = el('#pl-sweep-rate', panel);
  if (rateSlider) rateSlider.addEventListener('input', () => {
    sweepRateIdx = parseInt(rateSlider.value, 10);
    const out = el('#pl-sweep-rate-out', panel);
    if (out && sweepRun) out.innerHTML = `<b>$${sweepRun.grid.rates[sweepRateIdx].toFixed(2)}</b>`;
    const ro = el('#pl-sweep-readout', panel);
    if (ro && sweepRun) ro.innerHTML = sweepReadoutHtml(sweepRun, sweepRateIdx);
    if (sweepView === 'diff') drawSweepMap(); // live R/A/G re-diff against current
  });
  // Slider released: refresh the panel numbers for the settled rate.
  if (rateSlider) rateSlider.addEventListener('change', () => renderPlannerPanel());
  panel.querySelectorAll('.sw-cl[data-cliff]').forEach(row => {
    const ix = parseInt(row.dataset.cliff, 10);
    const cliff = () => sweepRun && sweepRun.cliffs[ix];
    const cellsOf = (c) => { const set = new Set(c.lostKeys.length ? c.lostKeys : (c.slipKeys || [])); return sweepRun.cells.filter(x => set.has(x.key)); };
    const flash = () => { const c = cliff(); if (c) MapView.highlightSweepCells(cellsOf(c)); };
    row.addEventListener('mouseenter', flash);
    row.addEventListener('focus', flash);
    row.addEventListener('mouseleave', () => { if (d0() !== row) MapView.clearSweepHighlight(); });
    row.addEventListener('blur', () => MapView.clearSweepHighlight());
    const act = () => {
      const c = cliff(); if (!c) return;
      if (sweepCliffOpen === ix) { sweepCliffOpen = null; renderPlannerPanel(); return; }
      sweepCliffOpen = ix;
      const cut = c.toRate <= sweepRun.grid.baseRate + 1e-9;
      const target = cut ? c.fromRate : c.toRate;
      const k = sweepRun.grid.rates.findIndex(v => Math.abs(v - target) < 1e-9);
      if (k >= 0) sweepRateIdx = k;
      const cs = cellsOf(c);
      if (cs.length) MapView.panTo(cs.reduce((t, x) => t + x.lat, 0) / cs.length, cs.reduce((t, x) => t + x.lng, 0) / cs.length);
      renderPlannerPanel();
      if (sweepView === 'diff') drawSweepMap();
      const again = el(`.sw-cl[data-cliff="${ix}"]`, panel);
      if (again) again.focus({ preventScroll: true });
    };
    row.addEventListener('click', (e) => { if (e.target.closest('[data-dossier]')) return; act(); });
    row.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); act(); } });
  });
  panel.querySelectorAll('[data-cmore]').forEach(b => b.addEventListener('click', () => {
    sweepCliffAll[b.dataset.cmore] = !sweepCliffAll[b.dataset.cmore]; renderPlannerPanel();
    const nb = el(`[data-cmore="${b.dataset.cmore}"]`, panel); if (nb) nb.focus({ preventScroll: true });
  }));

  panel.querySelectorAll('.finder-sort').forEach(b =>
    b.addEventListener('click', () => { finderSort = b.dataset.fsort; renderPlannerPanel(); }));
  panel.querySelectorAll('tr.clickable[data-fkey]').forEach(tr => onRow(tr, () => selectFinderSite(tr.dataset.fkey)));
  panel.querySelectorAll('tr.clickable[data-flat]').forEach(tr =>
    tr.addEventListener('click', () => { if (!tr.classList.contains('audit-row') || auditPinned) MapView.panTo(parseFloat(tr.dataset.flat), parseFloat(tr.dataset.flng)); }));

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
    rate: optimizerRun ? { subjectId: optimizerRun.subjectId, subjectKey: optimizerRun.subjectKey, ctx: optimizerRun.ctx, currentRate: optimizerRun.currentRate,
      radius: optimizerRun.radius, at: optimizerRun.at, spec: stripSpec(optimizerRun.spec), samplePoints: optimizerRun.limits.n, sharePctNeeded: plannerThreshold,
      bands: PLANNER_BANDS.map(([k]) => { const a = rateAnswer(optimizerRun, k); return { band: k, holdsTo: a.lim.rate, anyRate: a.lim.unbounded, sharePctAtCurrentRate: a.shareNow }; }),
      byAvailability: optimizerRun.byPl.filter(p => p.limits).map(p => ({ setting: p.label, live: p.live,
        bands: PLANNER_BANDS.map(([k]) => { const l = limitRate(p.limits, k, plannerThreshold); return { band: k, holdsTo: l.rate, anyRate: l.unbounded, sharePctAtCurrentRate: shareAtRate(p.limits, k, optimizerRun.currentRate) }; }) })) } : null,
    bases: finderRun ? { subjectId: finderRun.subjectId, subjectKey: finderRun.subjectKey, ctx: finderRun.ctx, currentRate: finderRun.currentRate, radius: finderRun.radius,
      band: plannerBand, sharePctNeeded: plannerThreshold, spec: stripSpec(finderRun.spec),
      results: finderRows(finderRun, null).map((x) => ({ site: { key: x.site.key, label: x.site.label, dist: x.site.dist }, current: x.isCur,
        holdsTo: x.lim.rate, anyRate: x.lim.unbounded, sharePctAtCurrentRate: x.share, differenceFromCurrent: x.diff, desert: x.desert })) } : null,
    companyRates: coRatesRun ? { company: coRatesRun.company, ctx: coRatesRun.ctx, radius: coRatesRun.radius, band: plannerBand, sharePctNeeded: plannerThreshold,
      rows: coRatesRows(coRatesRun).map((x) => ({ id: x.crew.id, rate: x.crew.rate, holdsTo: x.lim.rate, anyRate: x.lim.unbounded, sharePctAtCurrentRate: x.share, room: isFinite(x.room ?? NaN) ? x.room : null })) } : null,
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
    identity = `<span class="tdot" style="background:var(--${comp.color})"></span><b>${fmtRate(comp.rate)}/hr</b> (${comp.color} tier, rate rank ${rateRankText(comp)})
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
  let cush = 'No cost gap worked out yet: open “How does it compare with other companies?” in the Planner.';
  if (cushionRun && cushionRun.summary) {
    const t = cushionRun.summary.threats.find((x) => x.id === compId);
    const cctx = ` (${runCtxParts(cushionRun.ctx).join(' · ')}${cushionRun.ctx && cushionRun.ctx.year !== STATE.year ? ' — a different contract year from the one on screen' : ''})`;
    cush = t
      ? `Cheapest other-company crew in <b>${t.cells}</b> of ${cushionRun.summary.withExternal} held cells (<b>${t.pctOfHeld.toFixed(0)}%</b>) vs <b>${esc(cushionRun.subjectId)}</b>${cctx}.`
      : `Never the cheapest other-company crew in <b>${esc(cushionRun.subjectId)}</b>'s held cells${cctx}.`;
  }

  // Sweep (sweepRun.cliffs[].crossed — competitors crossed per rate step)
  let sweep = 'No rate map worked out yet: open the Map view of the rate question in the Planner.';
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
      ${block('Cost gap · cheapest-rival tally', cush)}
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
const OVERLAY_NAME = { zones: 'Zones', moat: 'Crew coverage', coverage: 'Coverage', desert: 'Local rates' };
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
  if (was === 'desert') { MapView.clearDesertRange(); renderDesertBar(); }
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
    toast('Crew coverage needs a crew: click a dot on the map or a row in the crew list first, then press Crew coverage (M).', { key: 'moat-needs-crew' });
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
  if (coPosJob) cancelCompanyPosition();   // one job owns the progress chip
  showProgress('Computing crew coverage…');
  MapView.showMoat(STATE.selectedCrew, DATA.crews, STATE.plKey, {
    focus,
    onProgress: (d, t) => setProgress(`Computing crew coverage… ${t ? Math.round(d / t * 100) : 100}%`),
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
    <div class="legend-title">Crew coverage${run && run.crewId ? ` · ${esc(run.crewId)}` : ''}: where it ranks</div>
    ${run && run.cells && !run.cells.some(c => c.rank <= MOAT_CONFIG.bandOuter) ? `<div class="empty-state">${esc(run.crewId)} ranks in the top ${MOAT_CONFIG.bandOuter} nowhere within ${MOAT_CONFIG.maxRadius} mi under the current availability assumption, so the whole area shows as weak. The Rate question in the Planner shows the rate at which that changes.</div>` : ''}
    <div class="legend-grad" style="background:linear-gradient(90deg,rgb(220,38,38),rgb(249,115,22),rgb(234,179,8),rgb(132,204,22),rgb(16,185,129))"></div>
    <div class="legend-grad-labels"><span>rank 40+</span><span>top-20 edge</span><span>top-10 ✓</span></div>
    <div class="hint" style="margin-top:5px">Color = <b>rank strength</b>, not price: full at top-10, marginal to top-20, fading to zero by rank 40. Hover any cell for exact rank &amp; cheapest competitor.</div>
    ${score != null ? `<div class="hint" style="margin-top:4px" title="Sum over the ${run.cells.length} cells of rank strength (1.0 at #1, fading to 0 by #40). Use it to compare runs; it is not a count of cells or dollars.">Area index <b>${score.toFixed(1)}</b> (relative; for comparing runs)</div>` : ''}
    ${ctxStamp(...liveCtxParts(), `${MOAT_CONFIG.maxRadius} mi around the base · cells about 27 mi`, 'crew dots: gray')}
    ${moatPinControlsHtml()}`;
  wireMoatLegendActions();
}

function showMoatDiffLegend(run, stats) {
  $('legend').hidden = false;
  $('legend').innerHTML = `
    <div class="legend-title">Crew coverage · change vs pinned run</div>
    <div class="legend-grad" style="background:linear-gradient(90deg,rgb(234,88,12),rgb(148,163,184),rgb(14,165,233))"></div>
    <div class="legend-grad-labels"><span>worse now</span><span>unchanged</span><span>better now</span></div>
    <div class="hint" style="margin-top:5px">Cell color = <b>rank change</b> vs the pin (blue/orange lane — deliberately not the coverage palette). ${stats.shared} shared cells · ${stats.onlyPin + stats.onlyCur} outside the overlap.</div>
    <div class="hint" style="margin-top:3px">Pin: <b>${esc(moatPin.label)}</b><br>Now: <b>${esc(moatMetaLabel({ year: STATE.year, plKey: STATE.plKey, plSlider: STATE.plSlider, thin: sitrepStamp(), crewId: run.crewId }))}</b></div>
    <div class="legend-actions"><button id="moat-live" class="btn btn-sm">Back to current</button>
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
    showToastLegend('Local rates changes most under an availability scenario (PL3+), when the cheapest crews are assumed busy.');
  }
  if (coPosJob) cancelCompanyPosition();   // one job owns the progress chip
  showProgress('Computing local rates…');
  MapView.showDesert(DATA.crews, STATE.plKey, {
    onProgress: (d, t) => setProgress(`Computing local rates… ${t ? Math.round(d / t * 100) : 100}%`),
    onDone: () => { hideProgress(); showDesertLegend(); },
  });
}
function showDesertLegend() {
  // Third pass: the legend keeps its top section; everything else moved to the bar below.
  $('legend').hidden = false;
  $('legend').innerHTML = `
    <div class="legend-title">Avg rate of cheapest ${DESERT_CONFIG.topN} available</div>
    <div class="legend-grad" style="background:linear-gradient(90deg,#14b8a6,#f59e0b,#ea580c)"></div>
    <div class="legend-grad-labels"><span>$${DESERT_CONFIG.lowRate} cheap field</span><span>$${DESERT_CONFIG.highRate}+ expensive</span></div>`;
  renderDesertBar();
}
/* Local rates bar (third pass): the cells now on the map as a histogram, each bar in the map's
   own colour for its rate, the colour scale's ends marked, so the reader sees how much of the
   map sits at each rate (at PL none nearly every cell is below $58, i.e. the same teal). Hover
   or focus a bar to outline its cells on the map. The crew-dot switch and the notes that used
   to fill the legend are kept here in one line and behind an info dot. */
function placeDesertBar() {
  const bar = $('desert-bar');
  if (!bar || bar.hidden) return;
  if (!window.matchMedia('(max-width: 760px)').matches) { bar.style.bottom = ''; return; }
  const lg = $('legend');
  const top = lg && !lg.hidden ? lg.getBoundingClientRect().top : 0;
  const host = bar.offsetParent ? bar.offsetParent.getBoundingClientRect() : { bottom: window.innerHeight };
  bar.style.bottom = top > 0 ? `${Math.max(26, Math.round(host.bottom - top + 8))}px` : '';
}
window.addEventListener('resize', () => placeDesertBar());
function renderDesertBar() {
  const bar = $('desert-bar');
  const cells = MapView.desertCells();
  if (STATE.activeOverlay !== 'desert' || !cells || !cells.length) { bar.hidden = true; bar.innerHTML = ''; return; }
  const v = cells.map(c => c.avg).sort((a, b) => a - b);
  const q = (p) => v[Math.min(v.length - 1, Math.max(0, Math.floor(p * (v.length - 1))))];
  const step = 0.5;
  let lo = Math.floor(Math.min(q(0.01), DESERT_CONFIG.lowRate - 1) / step) * step;
  let hi = Math.ceil(Math.max(q(0.99), DESERT_CONFIG.highRate + 1) / step) * step;
  const nb = Math.round((hi - lo) / step);
  const counts = new Array(nb).fill(0);
  for (const x of v) counts[Math.min(nb - 1, Math.max(0, Math.floor((x - lo) / step)))]++;
  const max = Math.max(...counts);
  const med = q(0.5);
  const under = v.filter(x => x <= DESERT_CONFIG.lowRate).length, over = v.filter(x => x >= DESERT_CONFIG.highRate).length;
  const pct = (n) => Math.round(n / v.length * 100);
  const xOf = (r) => ((r - lo) / (hi - lo) * 100).toFixed(2);
  // axis labels: the colour scale's two ends always; the range ends only where they do not collide
  const axis = [[DESERT_CONFIG.lowRate, `$${DESERT_CONFIG.lowRate}`], [DESERT_CONFIG.highRate, `$${DESERT_CONFIG.highRate}`]];
  const far = (r) => axis.every(([x]) => Math.abs(x - r) / (hi - lo) > 0.18);
  if (far(lo)) axis.unshift([lo, `$${lo.toFixed(0)}`]);
  if (far(hi)) axis.push([hi, `$${hi.toFixed(0)}+`]);
  const bars = counts.map((n, i) => {
    const a = lo + i * step, z = a + step;
    const label = i === 0 ? `$${z.toFixed(2)} or less` : i === nb - 1 ? `$${a.toFixed(2)} or more` : `$${a.toFixed(2)}–$${(z - 0.01).toFixed(2)}`;
    return `<button type="button" class="db-bin" data-lo="${i === 0 ? -1e9 : a}" data-hi="${i === nb - 1 ? 1e9 : z}" style="height:${n ? Math.max(6, n / max * 100) : 0}%;background:${MapView.desertColor(a + step / 2)}" aria-label="${label}: ${n} cell${n === 1 ? '' : 's'}" title="${label}: ${n} cell${n === 1 ? '' : 's'}"></button>`;
  }).join('');
  const notes = `Colour is <b>an amount</b>: the average rate of the ${DESERT_CONFIG.topN} cheapest crews left available near each point (${DESERT_CONFIG.samplesPerCell} sample points per ~70 mi cell). It describes the field; it is not a recommendation. Hover a map cell for its average, low and high.<br><br>This view takes the cheapest crews out <b>at each point</b>; rankings elsewhere take them out across the whole field, so the two can differ.<br><br>The colour runs from $${DESERT_CONFIG.lowRate} (teal) to $${DESERT_CONFIG.highRate} (orange); cells outside that range share the end colour. The bars here show how many cells sit at each rate, so a map that looks all one colour can still be read.<br><br>${desertDotsGray ? 'Crew dots are gray: home bases only.' : 'A crew dot is <b>one crew’s own rate</b> (tier colours); the surface is the going rate around it once the cheapest crews are taken.'}<br><br>${ctxStamp(...liveCtxParts(), 'CONUS · 1.0° cells × ' + DESERT_CONFIG.samplesPerCell + ' samples', 'availability: point-local thinning', desertDotsGray ? 'crew dots: gray' : 'crew dots: rate tier')}`;
  bar.innerHTML = `
    <div class="db-head"><b>Local rates</b> <span class="hint">· ${v.length} cells · median ${fmtRate(med)}</span>${infoDot('Local rates', notes)}</div>
    <div class="db-plot" role="group" aria-label="Number of map cells at each local rate">
      <div class="db-bars">${bars}</div>
      <i class="db-mark" style="left:${xOf(DESERT_CONFIG.lowRate)}%" title="$${DESERT_CONFIG.lowRate}: the colour scale's teal end"></i>
      <i class="db-mark" style="left:${xOf(DESERT_CONFIG.highRate)}%" title="$${DESERT_CONFIG.highRate}: the colour scale's orange end"></i>
      <i class="db-med" style="left:${xOf(med)}%" title="Median ${fmtRate(med)}"></i>
    </div>
    <div class="db-axis">${axis.map(([r, t]) => `<span style="left:${xOf(r)}%">${t}</span>`).join('')}</div>
    <div class="db-sum">${pct(under)}% of cells at $${DESERT_CONFIG.lowRate} or less · ${pct(over)}% at $${DESERT_CONFIG.highRate} or more${effectiveKeepFraction(STATE.plKey) >= 1.0 ? ' · every crew counted available (no PL)' : ''}</div>
    <div class="db-foot"><span class="hint">Crew dots</span>
      <div class="seg seg-sm" id="desert-dots" role="group" aria-label="Crew dot colours over local rates">
        <button class="seg-btn${desertDotsGray ? '' : ' active'}" data-dd="tier">Rate tier</button>
        <button class="seg-btn${desertDotsGray ? ' active' : ''}" data-dd="gray">Gray</button>
      </div></div>`;
  bar.hidden = false;
  placeDesertBar();
  bar.querySelectorAll('.db-bin').forEach(b => {
    const on = () => MapView.highlightDesertRange(parseFloat(b.dataset.lo), parseFloat(b.dataset.hi));
    b.addEventListener('mouseenter', on); b.addEventListener('focus', on);
    b.addEventListener('mouseleave', () => { if (document.activeElement !== b) MapView.clearDesertRange(); });
    b.addEventListener('blur', () => MapView.clearDesertRange());
  });
  bar.querySelectorAll('#desert-dots .seg-btn').forEach(b => b.addEventListener('click', () => {
    desertDotsGray = b.dataset.dd === 'gray';
    lsSet(DESERT_DOTS_LS, desertDotsGray ? 'gray' : 'tier');
    syncMarkerNeutral();
    renderDesertBar();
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
  const prevBody = el('.panel-body', panel);
  const prevScroll = prevBody ? prevBody.scrollTop : 0;
  const prevLists = [...panel.querySelectorAll('.cov-crewlist')].map(n => n.scrollTop);
  const ae = document.activeElement;
  const focusSel = ae && panel.contains(ae) ? (ae.id ? '#' + ae.id : ae.dataset.vis ? `.cov-vis[data-vis="${ae.dataset.vis}"]` : ae.dataset.tier ? `.cov-tier[data-tier="${ae.dataset.tier}"]` : null) : null;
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
        ${!A && !B && homeCompanyName() ? `<button id="cov-home" class="btn btn-primary full" style="margin-top:8px">Map ${esc(plainCompany(homeCompanyName()))} (home company)</button>
        <div class="hint" style="margin-top:4px">Or pick any company above; add a second to compare who holds which ground.</div>` : ''}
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
          <span class="cov-crew-id" style="color:var(--violet)">Include the test crew</span>
          <span class="rate-badge ${STATE.hypoCrew.color}">${fmtRate(STATE.hypoCrew.rate)}</span>
        </label>
        ${duo && coverageIncludeHypo ? `
        <div class="cov-hypo-group">
          <span class="cov-mini-label">Counts as</span>
          <button class="btn btn-sm cov-hgrp${coverageHypoGroup === 'A' ? ' active' : ''}" data-hgrp="A">A · ${esc(A)}</button>
          <button class="btn btn-sm cov-hgrp${coverageHypoGroup === 'B' ? ' active' : ''}" data-hgrp="B">B · ${esc(B)}</button>
        </div>` : ''}
        <div class="btn-row" style="margin-top:6px">
          <button id="cov-hypo-edit" class="btn btn-sm" title="Open the Test crew panel: change its rate, move or remove it">Edit test crew…</button>
          <button id="cov-hypo-planner" class="btn btn-sm" title="Open the Planner with the test crew as its subject">Test it in the Planner</button>
        </div>`
        : STATE.mode === 'hypo_placing' ? `
        <button id="cov-add-hypo" class="btn full active" data-toggle><span style="color:var(--violet)">⚲</span>&nbsp; Click the map to place it… (Esc cancels)</button>
        <div class="hint" style="margin-top:6px">It joins this coverage as soon as the pin lands. Default $${hypoDraftRate.toFixed(2)}/hr; change it afterwards with <b>Edit test crew…</b></div>`
        : `
        <button id="cov-add-hypo" class="btn full"><span style="color:var(--violet)">⚲</span>&nbsp; Add a test crew</button>
        <div class="hint" style="margin-top:6px">Drops a what-if crew — your next map click places it, and you stay in this panel. Default $${hypoDraftRate.toFixed(2)}/hr.</div>`}
      </div>
      ${active.length ? `
      <div class="section">
        <div class="section-title"><span><span class="accent">$</span> Price tiers${duo ? ' · both companies' : ''} <span class="filter-hint">ticked / crews</span></span>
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
        <div class="cov-vismode" role="group" aria-label="Which crew dots the map shows">
          <button class="btn btn-sm cov-vis${!coverageShowOnlyAnalyzed ? ' active' : ''}" data-vis="all"${STATE.compareYear ? ' disabled' : ''}>All crews</button>
          <button class="btn btn-sm cov-vis${coverageShowOnlyAnalyzed ? ' active' : ''}" data-vis="analyzed"${STATE.compareYear ? ' disabled' : ''}>Only analyzed crews</button>
        </div>
        <div class="hint" id="cov-vis-note" style="margin-top:5px">${coverageVisNote()}</div>
      </div>
      <div class="section">
        <button id="cov-open-planner" class="btn full"${selN >= 2 ? '' : ' disabled'}><span class="accent"><svg class="i i-sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="6" cy="19" r="3"/><path d="M9 19h8.5a3.5 3.5 0 0 0 0-7h-11a3.5 3.5 0 0 1 0-7H15"/><circle cx="18" cy="5" r="3"/></svg></span>&nbsp; Company overlap audit in Planner</button>
        <div class="hint" style="margin-top:5px">${selN >= 2 ? 'Uses this selection as the company scope.' : 'Select at least 2 crews to run an overlap audit.'}</div>
      </div>` : '<div class="hint" style="margin-top:4px">Then include crews by price tier or individually. Add a Company B to color where only one company is competitive.</div>'}
    </div>`;
  panel.hidden = false; dockNote(panel.id);
  const body = el('.panel-body', panel);
  if (body && prevScroll) body.scrollTop = prevScroll;
  panel.querySelectorAll('.cov-crewlist').forEach((n, i) => { if (prevLists[i]) n.scrollTop = prevLists[i]; });
  if (focusSel) { const f = el(focusSel, panel); if (f) f.focus({ preventScroll: true }); }
  wireMinimize(panel);

  el('[data-pc]', panel).addEventListener('click', () => clearActiveOverlay());
  $('cov-company-a').addEventListener('change', e => onCoverageCompany('A', e.target.value));
  if ($('cov-home')) $('cov-home').addEventListener('click', () => onCoverageCompany('A', homeCompanyName()));
  $('cov-company-b').addEventListener('change', e => onCoverageCompany('B', e.target.value));
  if ($('cov-open-planner')) $('cov-open-planner').addEventListener('click', () => { plannerTool = 'redund'; plannerFocus = 'company'; plannerCoTool = 'audit'; plannerAuditCompany = coverageCompanyA || null; openPlanner(); });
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
  const on = inTier.filter(c => coverageSelectedIds.has(c.id)).length;
  const allOn = inTier.length > 0 && on === inTier.length;
  const state = allOn ? 'on' : on ? 'some' : 'off';
  // Third pass: the number is "ticked / in this tier", the state is drawn (filled / outlined /
  // half) and spoken (aria-pressed), and an empty tier looks different from an unticked one.
  const t = TIERS[tier];
  const title = count === 0 ? `${t.name} tier (${t.label}): no crews` : `${t.name} tier (${t.label}): ${on} of ${count} ticked · click to ${allOn ? 'untick' : 'tick'} all ${count}`;
  return `<button class="cov-tier chip chip-${tier}" data-tier="${tier}" data-state="${count === 0 ? 'empty' : state}" aria-pressed="${allOn ? 'true' : on ? 'mixed' : 'false'}" title="${esc(title)}"${count === 0 ? ' disabled' : ''}>
    <span class="chip-dot"></span>
    <span class="chip-body"><span class="chip-n">${count === 0 ? '0' : `${on}<span class="cov-tier-of">/${count}</span>`}</span><span class="chip-range">${t.range}</span></span>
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
  // Third pass: update the two buttons in place. Rebuilding the whole panel here reset its
  // scroll to the top, so the switch jumped out of view on every click and looked dead.
  const panel = $('coverage-panel');
  panel.querySelectorAll('.cov-vis').forEach(b => { const on = (b.dataset.vis === 'analyzed') === onlyAnalyzed; b.classList.toggle('active', on); b.setAttribute('aria-pressed', String(on)); });
  if ($('cov-vis-note')) $('cov-vis-note').innerHTML = coverageVisNote();
  applyFiltersAndRender();
}
function coverageVisNote() {
  if (STATE.compareYear) return 'Compare mode draws its own dots, so this switch has no effect until Compare is closed.';
  if (!coverageShowOnlyAnalyzed) return 'Every crew dot is on the map.';
  const n = coverageAnalyzedIds().size;
  if (!n) return 'No crews are ticked, so no company dots are shown. Tick crews above, or show all crews.';
  return `Only the ${n} crew${n === 1 ? '' : 's'} in this analysis${STATE.selectedCrew && !STATE.selectedCrew.hypo && !coverageAnalyzedIds().has(STATE.selectedCrew.id) ? ', plus the crew you have open' : ''}.`;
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
  const tiersBox = el('.cov-tiers', panel);
  if (tiersBox) {
    const tc = { green: 0, yellow: 0, orange: 0, red: 0 };
    for (const c of pool) tc[tierForRank(c.rate)]++;
    tiersBox.innerHTML = COVERAGE_TIERS.map(t => coverageTierChip(t, tc[t], pool)).join('');
    tiersBox.querySelectorAll('.cov-tier').forEach(ch => ch.addEventListener('click', () => toggleCoverageTier(ch.dataset.tier)));
  }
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
  if (coPosJob) cancelCompanyPosition();   // one job owns the progress chip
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
  // 2026-11-30: counts of map cells instead of a "footprint score" (a sum of rank strengths
  // with no unit a reader could check). Cells are equal-sized; nothing is demand-weighted.
  const tl = crews ? MapView.coverageCellTally(crews, STATE.plKey, duo ? coverageGroupOf : null) : null;
  const pct = (n) => tl.reach ? Math.round(n / tl.reach * 100) + '%' : '—';
  // 2026-12-18 (review: "interesting, but not useful in its current format ... assess visually"):
  // the paragraph of counts is now one share bar; the exact counts sit behind the i dot.
  const w = (n) => tl.reach ? (n / tl.reach * 100).toFixed(2) + '%' : '0%';
  const cellNote = 'Map cells are about 27 mi across. Every cell counts the same: there is no demand weighting.';
  const areaLine = !tl || !tl.reach ? ''
    : duo
      ? `<div class="cov-share">
           <div class="cov-share-head"><span>Share of ground within reach</span>${infoDot('Coverage counts', `Map cells where each company has a crew in the top 20, out of ${tl.reach.toLocaleString()} within reach: ${esc(plainCompany(coverageCompanyA))} only ${tl.a.toLocaleString()}, ${esc(plainCompany(coverageCompanyB))} only ${tl.b.toLocaleString()}, both ${tl.both.toLocaleString()}. ${cellNote}`)}</div>
           <div class="cov-share-bar" role="img" aria-label="${esc(plainCompany(coverageCompanyA))} only ${pct(tl.a)}, both ${pct(tl.both)}, ${esc(plainCompany(coverageCompanyB))} only ${pct(tl.b)} of the ground within reach"><i style="width:${w(tl.a)};background:${rgbCss(MOAT_CONFIG.duoColors.a)}"></i><i style="width:${w(tl.both)};background:rgb(16,185,129)"></i><i style="width:${w(tl.b)};background:${rgbCss(MOAT_CONFIG.duoColors.b)}"></i></div>
         </div>
         <div class="cov-tally"><div><b>${tl.a.toLocaleString()}</b><span>${esc(plainCompany(coverageCompanyA))} only · ${pct(tl.a)}</span></div><div><b>${tl.b.toLocaleString()}</b><span>${esc(plainCompany(coverageCompanyB))} only · ${pct(tl.b)}</span></div><div><b>${tl.both.toLocaleString()}</b><span>both · ${pct(tl.both)}</span></div></div>`
      : `<div class="cov-share">
           <div class="cov-share-head"><span>Share of ground within reach</span>${infoDot('Coverage counts', `Top 20 in <b>${tl.top20.toLocaleString()}</b> of ${tl.reach.toLocaleString()} map cells within reach (${pct(tl.top20)}); top 10 in <b>${tl.top10.toLocaleString()}</b> (${pct(tl.top10)}). ${cellNote}`)}</div>
           <div class="cov-share-bar" role="img" aria-label="Top 10 in ${pct(tl.top10)} and top 20 in ${pct(tl.top20)} of the map cells within reach"><i style="width:${w(tl.top10)};background:rgb(16,185,129)"></i><i style="width:${w(tl.top20 - tl.top10)};background:rgb(132,204,22)"></i></div>
           <div class="cov-share-key"><span><i style="background:rgb(16,185,129)"></i>Top 10 · <b>${pct(tl.top10)}</b></span><span><i style="background:rgb(132,204,22)"></i>Top 20 · <b>${pct(tl.top20)}</b></span><span><i class="none"></i>No top-20 crew · <b>${pct(tl.reach - tl.top20)}</b></span></div>
         </div>`;
  const stamp = ctxStamp(...liveCtxParts(), '700 mi reach', 'markers: neutral');
  $('legend').hidden = false;
  // Two-company: the same red→emerald rank-band moat, with one-sided cells tinted
  // toward a company hue (strength-blended via the SAME top-20 → top-10 qualifier).
  if (duo) {
    const dc = MOAT_CONFIG.duoColors;
    // A soft→strong tint ramp for each company hue, mirroring the duoTint levels:
    // a faded (mostly-gradient) end → the full company hue.
    const ramp = (hue) => `linear-gradient(90deg,rgb(234,179,8),${rgbCss(hue)})`;
    $('legend').innerHTML = `
      <div class="legend-title">Coverage: who holds what · ${crewCount} crew${crewCount === 1 ? '' : 's'}</div>
      <div class="legend-grad" style="background:linear-gradient(90deg,rgb(220,38,38),rgb(249,115,22),rgb(234,179,8),rgb(132,204,22),rgb(16,185,129))"></div>
      <div class="legend-grad-labels"><span>no advantage</span><span>top-20</span><span>top-10 ✓</span></div>
      <div class="hint" style="margin-top:5px">Where both companies or neither rank top-20, cells use the scale above. Where only one does, the cell takes that company’s colour:</div>
      <div class="legend-row" style="margin-top:4px"><span class="cov-legend-swatch" style="background:${ramp(dc.a)}"></span>${esc(coverageCompanyA)} only · soft → strong</div>
      <div class="legend-row"><span class="cov-legend-swatch" style="background:${ramp(dc.b)}"></span>${esc(coverageCompanyB)} only · soft → strong</div>
      <div class="hint" style="margin-top:5px">Full hue only where one company is top-10 and the other has no top-20 presence; weaker edges soften toward the scale. Hover a crew row to light up that crew’s own area.</div>
      ${areaLine}${stamp}`;
    return;
  }
  // Single company: the same red→emerald gradient as the single-crew moat.
  $('legend').innerHTML = `
    <div class="legend-title">Coverage: best rank of ${crewCount} crew${crewCount === 1 ? '' : 's'}</div>
    <div class="legend-grad" style="background:linear-gradient(90deg,rgb(220,38,38),rgb(249,115,22),rgb(234,179,8),rgb(132,204,22),rgb(16,185,129))"></div>
    <div class="legend-grad-labels"><span>no advantage</span><span>top-20</span><span>top-10 ✓</span></div>
    <div class="hint" style="margin-top:5px">Best rank any selected crew reaches in each cell. Colour is <b>rank</b>, not price. Hover a crew row to light up its own area.</div>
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
      b.textContent = on ? 'Hide crew coverage' : 'Show crew coverage (350 mi)';
    }
  }
}

/* progress chip */
function showProgress(label, { cancellable = true } = {}) { $('op-label').textContent = label; $('op-cancel').hidden = !cancellable; $('overlay-progress').hidden = false; }
function setProgress(label) { $('op-label').textContent = label; $('overlay-progress').hidden = false; }
function hideProgress() { $('overlay-progress').hidden = true; }
/* Cancel (2026-11-30): long runs (coverage 6-8 s, possible bases ~8 s) could not be stopped.
   Stops the job that owns the chip; nothing is half-drawn as a result. */
function cancelProgress() {
  if (plannerJob && !plannerJobBg) { cancelPlannerJob({ byUser: true }); renderPlannerPanel(); }
  else if (coPosJob) cancelCompanyPosition();
  else if (STATE.activeOverlay && STATE.activeOverlay !== 'zones') { clearActiveOverlay(); updateImsrPlLegend(); }
  hideProgress();
  toast('Stopped. Nothing was changed.', { key: 'op-cancel' });
}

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
    showProgress('Loading dispatch zones…', { cancellable: false });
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
  // 2026-12-18 (review): the card under the button only says how to place or move the pin. The
  // filters (mob time, ring) and the pin actions sit above the ranked list they act on, and
  // only once there is a list — see mountIncidentBox().
  $('incident-controls').hidden = !armed;
  $('incident-controls').classList.toggle('placing', armed);
  $('ic-box').hidden = !pin;
  if (!pin) parkIncidentBox();
  $('app').classList.toggle('incident-active', active);
  $('btn-incident').classList.toggle('active', active);
  setIncidentBtnLabel(!active ? 'Drop Incident' : pin ? 'Clear incident' : 'Cancel');
  $('btn-incident').title = !active ? 'Drop an incident pin and rank every available crew by its ranking cost to that point (I)'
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

/* The incident filter box (#ic-box) is ONE set of controls, wired once at start-up. The
   ranking panel rebuilds its HTML on every render, so the box is parked back in the incident
   card before a rebuild and mounted into the panel's slot after it. */
function parkIncidentBox() {
  const box = $('ic-box'), home = $('incident-controls');
  if (box && home && box.parentNode !== home) home.appendChild(box);
}
function mountIncidentBox(panel) {
  const box = $('ic-box'), slot = el('#ic-box-slot', panel);
  if (box && slot) { slot.appendChild(box); box.hidden = !STATE.incidentPin; }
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
  const homeLine = incidentHomeLine(rows, shown);
  // Keep the filter box (and the keyboard focus inside it) across the rebuild below.
  const boxFocus = document.activeElement && $('ic-box').contains(document.activeElement) ? document.activeElement : null;
  parkIncidentBox();
  const tieTitle = r => r.tied ? ` title="Exact cost tie with ${r.tied} other crew${r.tied === 1 ? '' : 's'}. The agreement settles ties by a drawing (per the research brief); # is the best place this crew could draw."` : '';
  panel.innerHTML = `
    <div class="panel-head">
      <div>
        <div class="panel-title" style="color:var(--gold-text)">◎ Incident ranking</div>
        <div class="panel-sub">${STATE.incidentSource === 'fire' && incidentFireMeta && incidentFireMeta.name ? `<b class="fire-name">${esc(incidentFireMeta.name)}</b> · ` : ''}${YEARS[STATE.year].label} · ${STATE.timeFilter ? `${rows.length} crews within ${STATE.timeFilter} h` : `${rows.length} crews`} ${selectedKeptByExemption() ? `listed (${esc(STATE.selectedCrew.id)} is kept because it is selected; the assumption would otherwise set it aside)` : 'ranked'} · ${esc(availabilityText())}${STATE.timeFilter ? ` · the time limit hides rows, never re-ranks` : ''}</div>
      </div>
      <div class="panel-head-btns">
        <button class="panel-min" data-min title="Minimize">–</button>
        <button class="panel-close" data-pc="incident-panel" title="Clear (Esc)">×</button>
      </div>
    </div>
    <div class="panel-body" style="padding-top:8px">
      ${imsrDebug}
      <div id="ic-box-slot" class="ic-box-slot"></div>
      <div class="btn-row" style="justify-content:space-between;align-items:center">
        <span class="hint">${STATE.showAllIncident ? `All ${rows.length}` : `Top ${Math.min(50, rows.length)}`} by ranking cost${STATE.timeFilter ? ' · # = full-field rank (unreachable hidden)' : ''}</span>
        <button id="toggle-all-incident" class="btn btn-sm">${STATE.showAllIncident ? 'Show top 50' : 'Show all crews'}</button>
      </div>
      ${isUSLand(lat, lng) ? '' : `<div class="note-flag">This point is outside the US land outline the app uses (over water, or across a border). The ranking is still computed from straight-line miles.</div>`}
      ${homeLine}
      ${rows.length ? '' : `<div class="empty-state">${STATE.timeFilter ? `No crew can mobilize within ${STATE.timeFilter} h of this point (travel at 50 mph plus a 3 h buffer). Choose a longer limit, or No limit, above.` : 'No crew is in the field for this point under the current availability assumption.'}</div>`}
      <details class="panel-note inc-explain"><summary>The order of the cost list, not a prediction of who gets the order.${STATE.selectedCrew ? ` <b>${esc(STATE.selectedCrew.id)}</b> is highlighted.` : ''}</summary>
        Ranked by the agreement’s ranking cost: labor plus round-trip travel at 50 mph over straight-line miles. Dispatch also depends on availability and acceptance, which the app does not know. Equal numbers (marked “tied”) are exact cost ties. <b>Dist</b> is straight-line miles; the time under it is the model’s mobilization time (miles ÷ 50 mph + a 3 h buffer), not a reported travel time. Location: ${lat.toFixed(3)}, ${lng.toFixed(3)}. The map is narrowed to the ${Math.min(INCIDENT_TOP_N, rows.length)} lowest-cost crews; click a row or a dot to open a crew.</details>
      <div class="incident-table-wrap">
      <table class="dtable">
        <thead><tr><th>#</th><th>Crew · company</th><th class="num" title="Straight-line miles; below it, the model's mobilization time (travel at 50 mph + 3 h buffer)">Dist</th><th class="num" title="Ranking cost: labor (rate × 20 × 14 × 8) plus round-trip travel">Cost</th></tr></thead>
        <tbody>
          ${shown.map(r => `
            <tr class="clickable ${STATE.selectedCrew && STATE.selectedCrew.id === r.crew.id ? 'me' : ''}${isHomeCrew(r.crew) ? ' home' : ''}" data-id="${r.crew.id}">
              <td${tieTitle(r)}>${r.rank}${r.tied ? ' ' + tieTag : ''}</td>
              <td class="inc-crew"><span class="tdot" style="background:var(--${r.crew.color})"></span>${esc(r.crew.id)}<span class="t-company" title="${esc(r.crew.company)}">${esc(r.crew.company)}</span></td>
              <td class="num">${fmtMiles(r.dist)}<br><span class="hint">${fmtHours(r.mobHours)}</span></td>
              <td class="num">${fmtMoney(r.cost)}</td>
            </tr>`).join('')}
        </tbody>
      </table>
      </div>
    </div>`;
  panel.hidden = false; dockNote(panel.id);
  wireMinimize(panel);
  mountIncidentBox(panel);
  if (boxFocus) boxFocus.focus({ preventScroll: true });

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

/* One line for the home company (2026-11-30): its best crew here, or why none is listed —
   set aside by the availability assumption, or beyond the mobilization-time limit. */
function incidentHomeLine(rows, shown = rows) {
  const home = homeCompanyName();
  if (!home) return '';
  const name = esc(plainCompany(home));
  const mine = rows.filter(r => isHomeCrew(r.crew));
  if (mine.length) {
    const b = mine[0], lead = rows[0];
    const gap = b.cost - lead.cost;
    const gapTxt = b.rank === 1 ? ' — the lowest cost here'
      : ` — ${fmtMoney(gap)} more than ${lead.rank === 1 ? '#1' : `the lowest listed (#${lead.rank})`}, ${esc(lead.crew.id)} (about ${fmtMoney(gap / NICC.hoursPerDay)} a day over the 8-day assignment)`;
    return `<div class="incident-home"><span class="home-dot" aria-hidden="true"></span><span><b>${name}</b>: best here is <b>${esc(b.crew.id)}</b> at <b>#${b.rank}</b>${b.tied ? ' (tied)' : ''}${shown.includes(b) ? '' : ' (below the rows shown; Show all crews lists it)'}${gapTxt}${mine.length > 1 ? `; ${mine.length} of its crews are listed` : ''}.</span></div>`;
  }
  const all = DATA.crews.filter(isHomeCrew);
  if (!all.length) return '';
  const av = fieldAvailability(DATA.crews, effectiveKeepFraction(STATE.plKey));
  const aside = all.filter(c => av.cutoffRate != null && c.rate < av.cutoffRate && c !== STATE.selectedCrew).length;
  const why = aside === all.length ? `all ${all.length} of its crews are priced under ${fmtRate(av.cutoffRate)}/hr, so the availability assumption treats them as busy elsewhere`
    : STATE.timeFilter ? `none is within the ${STATE.timeFilter}h mobilization limit${aside ? ` (${aside} more set aside by the availability assumption)` : ''}`
    : `none is in the field${aside ? ` (${aside} set aside by the availability assumption)` : ''}`;
  return `<div class="incident-home"><span class="home-dot" aria-hidden="true"></span><span><b>${name}</b>: no crew listed — ${why}.</span></div>`;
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
        <div class="panel-title">${group.length} crews · ${new Set(group.map(c => `${c.lat.toFixed(4)},${c.lng.toFixed(4)}`)).size > 1 ? 'neighbouring home bases' : 'one home base'}</div>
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
              <td class="num">${rateRankText(c)}</td>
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
      if (!$('start-panel').hidden) return hideStart();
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
      case 'g': e.preventDefault(); toggleStart(); break;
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
  const SEC_ID = { 'Quick start': 'gl-quick', 'Data sources': 'gl-sources', 'Glossary': 'gl-glossary', 'Methodology': 'gl-method' };
  const section = (t, n) => `<div class="gloss-section"><h2${SEC_ID[t] ? ` id="${SEC_ID[t]}"` : ''}>${t}</h2>${n ? `<p>${n}</p>` : ''}</div>`;

  const html = [
    `<p class="gloss-intro">This map ranks every Type&nbsp;2 hand crew on the national crew agreement for a contract year (<b>FY2025: 802 crews · FY2026: 880 crews</b>; switch years at the top of the sidebar). Each crew is ranked by the agreement’s <b>ranking cost</b> to a point: its hourly rate plus round-trip travel from its home base, using the formula quoted in the project’s research brief (the brief calls it the NICC cost, after the National Interagency Coordination Center; IROC, mentioned elsewhere, is the interagency ordering system). Everything rests on two facts per crew: its hourly <b>rate</b> and its <b>home base</b> (the designated dispatch point, DDP, also called the dispatch location, DDL). Colours and ranks describe <b>price position, not crew quality</b>, and a rank is <b>not a prediction of who gets an order</b>.</p>
    <nav class="gloss-toc" aria-label="Help contents"><b>Contents:</b> <a href="#gl-quick">Quick start</a> · <a href="#gl-sources">Data sources</a> · <a href="#gl-glossary">Glossary</a> · <a href="#gl-method">Methodology</a></nav>`,

    `<div class="gloss-limits">
      <div><h3>What this can tell you</h3><ul>
        <li>Where each crew ranks on the agreement’s cost formula (rate plus straight-line travel) at any point, in either contract year.</li>
        <li>Which crews and companies are cheaper nearby, and by how much per day.</li>
        <li>How a crew’s standing would move if its rate, base or the set of available crews changed.</li>
      </ul></div>
      <div><h3>What it cannot tell you</h3><ul>
        <li>Who will actually get an order: dispatch also depends on availability, acceptance and resource-order details the app does not have.</li>
        <li>What a crew should charge, or whether a site is available, affordable or allowed.</li>
        <li>How many crews are busy right now: the availability scenarios are assumptions, not data.</li>
        <li>Demand: every place counts the same.</li>
      </ul></div>
    </div>`,
    /* ===================== QUICK START ===================== */
    section('Quick start', 'The five things most sessions use.'),
    `<ol class="gloss-quick">
      <li><b>Read the map.</b> Every dot is a crew home base, colored by hourly rate (green = cheapest tier → red = $63+). The sidebar lists the same crews; its rate chart and tier chips are the color key and a one-click filter. The <b>Contract year</b> strip above the search box picks the field; the <b>Field</b> card (top-left of the map) shows the availability assumption in force — by default every crew is available — and lets you stress-test a scenario where the cheapest crews are busy elsewhere.</li>
      <li><b>Not sure where to start?</b> The <b>Guide</b> button (<kbd>G</kbd>) lists the questions the map answers; each one opens the tool for it.</li>
      <li><b>Find a crew.</b> Type in the search box (<kbd>/</kbd>) — crew ID, company or zone — or click a dot. The crew panel shows its rate rank and runs the competitive-radius simulation, rate what-ifs and its <b>Crew coverage</b> map (<kbd>M</kbd>).</li>
      <li><b>Rank crews for a fire.</b> <b>Drop Incident</b> (<kbd>I</kbd>), then click the map — or turn on <b>Wildfires</b> (<kbd>W</kbd>) and click a real fire. You get every available crew ordered by the ranking cost to that point (rate plus travel). Drag the pin or use <b>Move pin</b> to try another spot; <kbd>Esc</kbd> clears.</li>
      <li><b>Look at a whole company or the whole market.</b> <b>Coverage</b> (<kbd>C</kbd>) unions a company’s crews; <b>Local rates</b> (<kbd>D</kbd>) shows where only expensive crews remain; <b>Compare</b> (<kbd>X</kbd>) shows what changed FY2025 → FY2026. One analysis overlay is on at a time, and its legend appears bottom-right. The <b>Layers</b> group under them holds the reference layers — <b>Zones</b> (<kbd>Z</kbd>), <b>Wildfires</b> (<kbd>W</kbd>) and <b>Alerts</b> (<kbd>A</kbd>); each shows its own options row while it is on.</li>
      <li><b>Test a what-if.</b> <b>Test crew</b> (<kbd>H</kbd>) drops a hypothetical crew anywhere; the <b>Planner</b> (<kbd>P</kbd>) shows how a crew’s standing responds to its rate, which existing bases would suit it and how much it overlaps its company — for a real crew or the test crew.</li>
    </ol>`,

    section('Data sources', 'Everything is read from files in this folder; nothing is sent anywhere.'),
    `<ul class="gloss-sources">
      <li><b>FY2026 crews</b> (<code>crews_2026.json</code>, 880 crews): built from “2026 Type 2 Crew Rate Data.xlsx” (company, crew ID, dispatch zone, home address, rate per person-hour) by <code>tools/build_crews_from_xlsx.py</code>. Locations: geocoded addresses, or carried from FY2025 where the address matched.</li>
      <li><b>FY2025 crews</b> (<code>crews.json</code>, 802 crews): an earlier build; its source file is not in this copy.</li>
      <li><b>Approximate locations:</b> a few crews (FY2026: 9, FY2025: 2) could only be placed at a city centre. Their crew panel says so; distances for them can be off by several miles.</li>
      <li><b>Cost formula and tie rule:</b> as quoted in the project’s research brief, not checked against the contract text (which is not in this copy).</li>
      <li><b>Availability shares (PL2–PL5):</b> planning assumptions with no data source.</li>
      <li><b>Dispatch zones and GACC regions:</b> <code>dispatch_zones.geojson</code>, <code>gacc_regions.geojson</code>.</li>
      <li><b>IMSR (review only):</b> <code>imsr-live.json</code>, built from the NIFC daily situation report by <code>tools/imsr_build_live.py</code>. It never changes a ranking. The legend shows its report date and flags it when out of date.</li>
      <li><b>Wildfires, weather alerts, basemaps:</b> fetched live from their public services only when you turn them on.</li>
    </ul>`,

    /* ===================== GLOSSARY ===================== */
    section('Glossary'),

    sub('Crews, cost &amp; pricing'),
    term('NICC dispatch cost', 'The ranking metric. <code>base_cost + (rate × 20 ÷ 50) × distance × 2</code>. <code>base_cost</code> is the fixed labor cost; the second term is round-trip travel for a 20-person crew at 50&nbsp;mph over the straight-line (great-circle) air-mile distance. Lower cost = more competitive at that point. A pricier-but-closer crew can beat a cheaper-but-distant one.'),
    term('Base cost', '<code>rate × 20 people × 14 × 8</code> — the fixed part of the ranking cost, before travel. The project’s research brief reads 14 as the hours in a shift and 8 as the days in an assignment (the contract clause itself is not in this copy). It depends only on rate. It is a ranking device, not what a crew is paid.'),
    term('Rate &amp; rate tier', `A crew’s hourly rate ($/hr) sets its color by <b>fixed dollar breakpoints</b>, the same in both contract years (not by rank, count, or quality): ${TIER_ORDER.map(t => `<b>${TIERS[t].name.toLowerCase()}</b> ${TIERS[t].label}`).join(', ')}. The sidebar stat chips count crews per tier; clicking a chip filters the list to that tier’s rate window.`),
    term('Rate rank', 'Each crew’s position when its contract year’s crews are sorted by hourly rate (1 = lowest; 802 crews in FY2025, 880 in FY2026). It counts price only, across the whole field: crews that charge the same rate share one rank (marked “tied”) wherever they are based, and the next rate skips past them. The crew panel says how many share the rate. Distinct from a crew’s rank <i>at a point</i>, which adds travel (see Incident ranking and Crew coverage).'),
    term('DDP / DDL', 'Designated Dispatch Point — the crew’s home lat/lng, the origin for every distance calculation. DDL is the human-readable dispatch location/address text shown in the detail panel.'),
    term('Shared DDP', 'Multiple crews based at the same coordinates. The map shows one marker (colored by the cheapest crew there); click it to open a list and pick a specific crew.'),
    term('Home company', 'The company you point the map at. None is set when the map opens: choose one from the list under the search box. Its crews carry a violet ring on the map and a violet mark in the crew list and the rate chart; the card under the search box opens its company panel. A crew panel’s company name opens that company’s panel, and any company panel offers <b>Set as home</b>. The choice lasts for this visit only (it is not stored, so it is asked again the next time the map is opened) and never affects a ranking.'),
    term('Company panel', 'A read-only summary of one company in the active contract year: crew count, rate range and median against the field, crews per rate tier, and its crews lowest rate first. Buttons filter the list and map to it or open <b>Coverage</b> with its crews selected.'),
    term('Rate chart', 'The bars above the hourly-rate slider count crews per $1 of rate, stacked in the tier colors; bars outside the selected range fade and the dashed line is the field median. A violet foot marks the dollars where the home company has crews.'),
    term('Workspace tabs', 'Crew, company, incident, hypothetical, coverage, planner and dossier panels share one workspace next to the crew list and show <b>one at a time</b>. When two or more are open a row of tabs switches between them; <kbd>Esc</kbd> closes the one in front and brings back the one used before it. While the Planner is in front, picking another crew changes the Planner’s subject and keeps the Planner there.'),

    sub('Availability model'),
    term('Availability assumption (PL scenarios)', 'A <b>stress test</b>, not a contract rule or a forecast. The agreement ranks crews by the cost formula and works down the list until an available crew accepts; it contains no preparedness-level rule. The PL buttons let you ask “what if the cheapest crews were already busy on other fires?”: <b>None</b> keeps everyone; <b>PL2</b>–<b>PL5</b> keep about 90 / 70 / 43 / 18% of the field. Those shares are planning assumptions — no dispatch data calibrates them, and 2026 orders often went to companies whose crews sat well down the cost list. The app turns the share into a <b>rate threshold</b>: every crew priced under it is set aside, crews with the same rate are kept or set aside together, and the threshold is computed from the real field, so selecting a crew or adding a test crew never moves it. A crew you are analyzing is always kept. The Field card says how many crews are set aside and below what rate.'),
    term('Extra tightening (was “filter intensity”)', 'A slider under the scenario buttons. Left is the scenario as it is; dragging right sets aside more of the field, down to 40% of the scenario’s share at the far right. A what-if, not data. It feeds the same threshold every view uses.'),
    term('Competitive field', 'The one shared answer to “which crews are in the running at this point,” used by crew coverage, the incident table and the competitive-radius simulation so they cannot disagree: every crew at or above the availability threshold, plus the crew you are analyzing, which is always kept. With no crew selected, the threshold alone decides.'),

    sub('Selected-crew analyses (detail panel)'),
    term('Competitive radius', 'Simulates ~100 incidents on an even (sunflower) grid inside a radius (50–800&nbsp;mi, default 200) around the selected crew’s DDP. Points that fall in the ocean, Canada or Mexico are not counted — the result says how many were left out — so the shares describe the US land inside the circle. Reports <b>top-10%</b> and <b>top-20%</b> (share of points where the crew lands in that band), average and median rank, and an exclusive rank-band breakdown (1–5 / 6–10 / 11–20 / 21+). #1 win rate and top-5 are diagnostics — the goal is to hold the top-10/top-20 band, not to be cheapest everywhere.'),
    term('Main competitors', 'Crews that out-rank the selected crew in ≥30% of the sampled points (up to 8 shown) — its real local competitors. Click one to analyze it.'),
    term('Rate sensitivity', 'Substitutes a hypothetical rate for the selected crew, re-runs the radius sim, and shows the change in top-10%, average rank, rate rank (ties share a rank), and Δ base cost. While a test rate is in the box, “Run simulation” runs <b>at that test rate</b> and labels its results as a what-if; press ↺ to go back to the contract rate.'),
    term('Tie rate vs main competitor', 'The rate at which the selected crew ties its #1 threat at the radius center (solved exactly, since NICC cost is linear in rate, then shown rounded <b>down</b> to the cent so that charging the displayed rate really does tie or win). This is a competitive tie-point against one specific competitor — NOT an economic break-even (no company cost data is involved).'),

    sub('Incident'),
    term('Incident ranking', 'Drop a pin anywhere (or click a wildfire) and every available crew is ranked by NICC cost to that point — the <b>same</b> ranking crew coverage shows. The “Max mob time” filter (6/12/24h) only <b>hides</b> crews whose mobilization (travel + a flat 3h buffer) exceeds the limit; it never changes anyone’s rank, so visible rows keep their true full-field cost rank (numbers may skip). While active, the map narrows to the incident’s top 30 crews. After the pin lands the map is back to normal clicking — a crew dot opens that crew; drag the pin or press <b>Move pin</b> to relocate it. The mob-time filter, the reference ring, Move pin and Clear incident sit at the top of the ranking panel, above the list they act on.'),

    sub('Analysis overlays (one at a time) and Zones'),
    term('Crew coverage (was “Low-cost area”, “moat”)', 'ONE crew’s ground: a land-masked grid (~27&nbsp;mi cells, 350&nbsp;mi reach) around the selected crew. Company coverage asks the same question for every chosen crew of a company at once and reaches 700&nbsp;mi, so a company’s map can show cells a single crew’s map leaves out. Each cell is colored by the crew’s rank in the competitive field there on a five-stop fade: <b>emerald</b> = comfortably top-10, <b>lime</b> = top-10, <b>amber</b> = top-20 edge, <b>orange</b> = just outside, <b>red</b> = rank&nbsp;40+ (outside the useful band). Hover any cell for exact rank, band, and the cheapest competitor.'),
    term('Company coverage', 'Crew coverage for a whole company: the single-crew calculation is run for each selected crew (ranked against the full field, 700&nbsp;mi reach, clipped to US land) and unioned. Pick <b>Company&nbsp;A</b>; a price-tier chip isolates a band, or check crews individually. Each cell is colored by the <b>best-ranked</b> selected crew there using the same red→emerald gradient, so green corridors mark where at least one crew is competitive. Add a <b>Company&nbsp;B</b> for two-company mode: cells where only one company is competitive tint toward that company’s hue (A = sky blue, B = magenta), strongest where that company is top-10 and the other has no top-20 presence; cells where both or neither compete keep the plain gradient. Options: include the hypothetical DDL (assign it to A or B), and show all dots vs only analyzed crews. Hover a crew row to light up its own footprint.'),
    term('Local rates (was “rate desert”)', 'A CONUS grid (~70&nbsp;mi cells) showing the average rate of the cheapest <b>15</b> crews still available after PL thinning at each location. <b>Teal</b> = cheap field; <b>orange</b> = “desert” where only expensive crews remain. Most meaningful at PL3+ (or a heavier filter); at PL&nbsp;None there is nothing to thin. Hover a cell for avg / lowest / highest surviving rate. Crew dots keep their rate-tier colors here (smaller, with a dark edge): a dot is one crew’s own rate, the surface the going rate around it — the legend can switch them to gray. Under crew coverage, company coverage, cost gap and rate map the dots are gray, because those surfaces color by rank, not rate. (Uses point-local thinning — see Methodology.) The bar at the bottom-left counts the map’s cells at each rate, in the same colours, with the colour scale’s $58 and $64 ends marked: when most of the map is one colour (at no PL nearly every cell is under $58) it still shows where the cells sit. Hover or focus a bar to outline its cells; the crew-dot switch is there too.'),
    term('Zones', 'A boundary layer, in the <b>Layers</b> group with Wildfires and Alerts. It still cannot share the map with Moat, Coverage or Rate desert (their shapes would lie on top of each other), so turning one on turns the other off and a message says so. Outlines crew markets, with two views (segmented control, top-right). <b>GACC regions</b> (default) draws one clean outline per Geographic Area Coordination Center (10 regions); clicking a region <b>auto-filters</b> the crew list to it (popup “Show all crews” clears it). <b>Dispatch centers</b> draws all 133 NIFC dispatch boundaries; clicking one shows its stats with an opt-in “Filter list to zone.” Both popups show crew count, company count, avg/min/max rate, and the cheapest crew.'),

    sub('Informational layers (independent toggles · never affect ranking)'),
    term('Wildfires', 'Live fire points loaded on demand via the Wildfires toggle, merging two ArcGIS feeds into one styled, filterable layer: NIFC <code>USA_Wildfires</code> current incidents (icon sized by acreage) plus WFIGS incidents reported in the last 24h (shown with the “new start” icon, deduped against the current feed by IrwinID). Click a point for name, size, containment, and cause; clicking a fire also opens an Incident ranking at that location — <b>the map then shows only that fire’s 30 lowest-cost crews</b>, a message and the note above the legend say so, and <b>Clear incident</b> (or <kbd>Esc</kbd>) brings every crew back. Turning Wildfires off clears an incident that was started from a fire.'),
    term('Fire filters', 'A drawer that narrows <b>both</b> fire feeds server-side at once: name, incident type (Wildfire / Prescribed / Complex), cause, containment, “new fires only,” minimum size (log slider), and state / GACC checklists. The footer shows the deduped “showing&nbsp;X of&nbsp;Y.” The <b>Filters</b> button appears under the toolbar while Wildfires is on; opening the filters (<kbd>F</kbd>) with the layer off turns the layer on.'),
    term('Alerts', 'NWS active watches / warnings / advisories polygons, colored by CAP severity (Extreme→deep red, Severe→orange, Moderate→amber, Minor→sky, Unknown→slate). An alert-type filter (All / Red&nbsp;Flag / Wind) appears while it is on. Purely informational.'),
    term('Transportation overlay', 'A fixed, subtle interstate-roads reference (Esri Transportation), always on, drawn above the basemap and beneath the analytics/markers. Not toggleable; opacity fixed at 0.25.'),
    term('Basemap / theme', 'Light (default) uses an Esri World&nbsp;Topo raster basemap; dark uses an Esri “World Navigation (Dark)” vector basemap. Toggle with the sun/moon button or <code>T</code>.'),

    sub('Hypothetical placement'),
    term('Test crew (hypothetical DDL)', 'A what-if crew. Open <b>Test crew</b> (<kbd>H</kbd>), set a rate (default $60, near the field median) and drop it anywhere. It is ranked by the same cost formula as the real crews and appears in the incident table, competitive radius, crew coverage, company coverage and local rates. It never moves the availability threshold, and the real data is never changed; <b>Remove</b> takes it away.'),

    sub('Compare &amp; Planner'),
    term('Compare years', 'A read-only FY2025 → FY2026 comparison. <b>Companies are compared by rate ladder, not by crew ID</b>: each company’s rates are sorted in each year and set side by side — the average of its cheapest third, its median and the average of its priciest third — plus how many of its crews sit in the field’s cheapest quarter. Click a company for its ladder chart. A crew ID is a contract slot a company re-uses: of the 721 IDs in both years only 273 are still at the same home base (448 moved, 325 of them more than 100 miles), so the <b>Crew IDs</b> tab lists those first and marks the rest as re-used. Entered / exited IDs and a zone roll-up (each zone’s median rate) complete it. While it is on, the map dots are replaced by a delta layer (green = cheaper, red = pricier — only for IDs at the same company and base; small gray = re-used ID, ring = entered, gray ghost = exited) and the dispatch-center Zones view is tinted by each zone’s median-rate change. It never feeds any ranking. The <b>Overview</b> above the tabs puts both years’ rates on one axis, gives the head counts (each opens its list), shows how many <b>companies</b> raised, held or lowered their average rate per crew (every crew a company fields counts, whichever ID it carries) and names the largest company moves; click one to open its ladder. The <b>Companies</b> tab opens on a chart of the same figure, one line per company (open dot FY2025, filled dot FY2026), with the whole field drawn above it at five positions of the rate ladder; <b>Table</b> switches to the ladder table.'),
    term('Rate ladder', 'A group’s hourly rates in ascending order. Two ladders are compared by position — cheapest with cheapest, priciest with priciest — so it does not matter which crew ID carries which rate. “IDs re-issued” marks a company whose crew IDs changed, on average, at least twice as much as its ladder did (and at least $1): the company handed its IDs different rates, and a by-ID reading would overstate the change.'),
    term('Planner (Planning workspace)', 'The Planner (<kbd>P</kbd>) starts with its <b>subject</b>: an <b>existing crew</b> (the one open), its <b>company</b>, or a <b>test crew</b>. For a crew it lists four questions, and <b>each question shows its answer in the list</b>; nothing waits for a Run button. Opening a question shows the detail behind its answer. <b>How does its rate affect its standing?</b> has two views: the <b>Chart</b> (the highest rate that holds each rank band near its base) and the <b>Map</b> (which ground it keeps, loses or gains as the rate moves). <b>How does it compare with other companies?</b> lists the companies in the top 20 around it and measures its lead where it is top-20. <b>Where else could it be based?</b> gives the same rate limit at existing real crew bases. <b>What does it add to its company?</b> measures overlap with its sister crews; those sister crews stay in the field even under an availability scenario, because they are what it is compared with. The <b>Company</b> subject has two questions: how each of its crews stands on rate, and which of them cover the same ground. Answers follow the year, the availability assumption, the scenario and the test crew: change any of them and the answers are worked out again. None of these recommends a rate or a site: each shows how the ranking formula responds to a change you choose, under the assumptions in force. A real crew is ranked in the <b>market as it is</b>, or <b>without some sister crews</b> you tick; it is never treated as new or as joining a company. A test crew can be a <b>new company</b>, <b>join</b> a company, or <b>replace</b> crews you tick; each choice says what it changes.'),
    term('Rate limit (“holds to”)', 'The highest hourly rate, to the cent, at which the subject would still rank in a band (top-5, top-10 or top-20) at the chosen share of the places around its base: by default at half of up to ~100 sample points (US land only) within 200 miles. It is worked out exactly from the ranking formula, not by trying a list of rates: at each place the subject’s cost rises in a straight line with its rate, so the rate at which it ties with the 5th, 10th or 20th cheapest other crew is known exactly. The <b>chart</b> draws the share of places for every rate; the table under it gives the same limit at each preparedness level, because the limit rises as cheaper crews are committed. A limit below the current rate means the crew is priced above the rate that would hold the band. It is not a price recommendation: it ignores demand, costs, other companies’ future rates and whether a crew would actually be called.'),
    term('Who is in the top 20 nearby', 'For the places around the subject’s base: the share of them where each company has at least one crew in the top 20, with the number of its crews that appear and its lowest rate among them. The subject’s own row comes first. Click a company to open it.'),
    term('Where could it be based? (possible bases)', 'The same rate limit, worked out at the nearest existing real crew bases (never invented points). The list has one row per town (its best base; the map rings every base), compared with where the crew is now: the limit, the difference, the share of places at its current rate, and the going rate nearby (the Local rates value). Rows and map rings are linked; from a chosen base you can <b>put a test crew there</b> at the same rate. The app does not know whether a site is available, what it costs, or whether it meets the agreement’s location rules: check those before acting.'),
    term('Company rates', 'With a company as the subject: one row per crew with its rate, its rate limit for the chosen band at its own base, and the <b>room</b> between the two (limit minus rate). Above zero it holds the band with room to spare; below zero it is priced above the rate that would hold it. Each row is that crew’s own Rate answer; click it to open the crew.'),
    term('Overlap (does it add new ground?)', 'How much of the subject’s top-20 ground its company’s other crews do not also reach, judged as if the subject were not there. For a real crew the company is its own company unless you pick crews in Coverage. With the <b>Company</b> subject, each crew is compared with the rest the same way. Shared ground is not the same as wasted ground: it is also backup when a crew is committed, and the app has no demand or cost data to weigh the two.'),
    term('Cost gap (was “external-threat cushion”)', 'For each cell the subject holds (rank ≤ 20): the $/day gap to the best competitor from a <b>different company</b>. Warm = thin or contested, sky = safest. It measures how safely a cell is held, not what it is worth. It is drawn on the map while the companies question is open. In an Add or Replace scenario the company crews in scope also count as the subject’s own side, not as threats.'),
    term('Rate on the map (rate sweep)', 'Raises and lowers the subject’s rate across a band and maps each held cell’s fate at every step: <b>kept</b>, <b>taken by a sister crew</b>, <b>lost to another company</b> or <b>gained</b>. Move the slider and the bar above the chart counts the cells in each group at that rate. <b>Cliffs</b> are steps that drop more than the noise threshold of competitive area, with the competitor crossed. The cliff list is summarised in one line and split into <b>raising</b> (ground lost; steps that lose cells first, then largest) and <b>cutting</b> (ground won), five of each until you ask for all. Each row has a bar for its size; hover or focus flashes its cells; click or Enter lists every crew crossed, moves the slider to that rate and pans the map there.'),
    term('Run context chips', 'Legends carry small chips (year, PL or sit-rep, domain) recording what they were computed under. Planner answers need no such flag: they are worked out again whenever the year, the availability assumption, the scenario or the test crew changes.'),

    sub('Experimental / review-only (IMSR live data)'),
    term('IMSR live data', 'An optional, clearly-labeled integration of the daily NIFC Incident Management Situation Report (IMSR), behind a master switch (currently <b>enabled for review</b>). It is <b>unverified review data</b> and <b>never</b> changes ranking, NICC math, or crew membership. It supplies three additive surfaces below, each of which fails safe to “nothing shown.”'),
    term('IMSR PL tint', 'In the GACC-regions zone view, each region is shaded by its IMSR preparedness level (PL1 blue … PL5 red) with a small legend; regions the report gives no level for are gray (“no data”), and an “Nd old” flag appears on the legend and popups if the report is stale (older than 1 day). GACC popups add a review-tagged “IMSR PL” line.'),
    term('Sit-rep thinning (experimental)', 'A “Thinning” toggle (<b>PL</b> | <b>Sit-rep</b>) on the PL bar. Sit-rep derives the keep-fraction from IMSR national crew totals instead of the PL preset. It is an <b>untuned heuristic</b>, review-only. It is only selectable when today’s report carries national crew totals; with stale or missing data the option is disabled (with the reason shown) and the PL preset stays in force. While it is on, the PL preset and intensity slider are locked and every label reads “sit-rep”.'),
    term('IMSR incident debug', 'When you click a wildfire that <b>exactly</b> matches an IMSR incident for the current day, the incident panel shows a small review-only block (IMSR crews / engines / personnel), labeled “not app truth.” It never affects the ranking.'),

    sub('Reference'),
    term('Keyboard', '<code>I</code> incident · <code>H</code> test crew · <code>P</code> planner · <code>/</code> search · <code>Z</code> zones · <code>M</code> crew coverage · <code>C</code> coverage · <code>D</code> local rates · <code>X</code> compare · <code>Y</code> contract year · <code>W</code> wildfires · <code>A</code> alerts · <code>F</code> fire filters · <code>T</code> theme · <code>?</code> this help · <code>Esc</code> cancel/close. In the crew list: <code>↑</code> <code>↓</code> move, <code>Enter</code> opens the crew.'),

    /* ===================== METHODOLOGY ===================== */
    section('Methodology', 'How the numbers are produced, and how to read the map.'),

    term('What the map answers', 'For a given fire location and national readiness level: which crews are the cheapest to dispatch there, and where does each crew or company hold a durable cost advantage. Two crew facts drive everything — the hourly <b>rate</b> (which fixes the labor cost and the rate ranking) and the home <b>DDP</b> (which fixes travel distance).'),
    term('The cost model', 'A crew’s ranking cost at a point is its fixed <code>base_cost</code> (rate × 20 × 14 × 8) plus round-trip travel <code>(rate × 20 ÷ 50) × distance × 2</code>, where distance is straight-line air miles. This is the formula as quoted in the project’s research brief; the contract clause itself is not in this copy, so treat it as unverified until checked against the agreement. Cost rises with both rate and distance, so a crew’s standing is local. Crews with <b>exactly</b> the same cost share a rank: the brief says the agreement settles ties by a drawing, and the app shows the best place a tied crew could draw (the incident table marks them “tied” and says how many share it).'),
    term('Availability — one threshold, one local lens', 'Every ranking view uses one <b>national rate threshold</b>: crews priced under it are treated as busy elsewhere, whatever their location, with equal rates kept together (see Availability assumption). Because the survivors do not depend on the point, ranking them by cost to the point is not circular. Only <b>Local rates</b> uses a second, <b>point-local</b> lens (at each place, the cheapest crews to that place are taken first) to describe market structure; it is never used to rank, because it would remove exactly the crews that beat a subject there. One function computes the effective share (scenario × extra tightening), so every view uses the same one.'),
    term('One shared field', 'The crew you are analyzing is always kept (“if this crew were available here”), and the other crews are filtered by the same threshold as everywhere else. Crew coverage, the incident table and the competitive-radius simulation all use this one field, so a crew’s <b>rank at a point is the same in each</b>. Before 2026-11-30 the cut depended on which crew was selected (and split crews with equal rates by ID); now it does not.'),
    term('Reading crew &amp; company coverage', 'A rank→strength curve anchors rank&nbsp;1 = 1.0, rank&nbsp;10 = 0.70, rank&nbsp;20 = 0.35, fading to 0 by rank&nbsp;40; the five-stop color and the hover wording both track these cutoffs. “Competitive” means top-20 (the useful band); “strong” means top-10. Crew coverage (one crew) reaches 350&nbsp;mi and is land-masked. Coverage reuses the identical per-crew math, reaches 700&nbsp;mi, clips to US land, and unions by best (max) strength. Two-company coloring only re-tints one-sided cells; both/neither cells stay on the plain gradient, so company coverage reads like crew coverage first.'),
    term('Reading the rate desert', `Per cell, ${DESERT_CONFIG.samplesPerCell} sub-points (a 2×2 grid) are sampled, the field is thinned point-locally at each, the cheapest 15 survivors’ rates are averaged, and those are averaged across the sub-points. Color runs teal→orange across roughly $58–$64 (contrast around the ~$61 median). Higher PL removes more cheap crews, so deserts widen.`),
    term('Scenario tools', 'Competitive radius samples ~100 points on a sunflower grid (US-land points only), buckets ranks into exclusive bands, lists main competitors (cheaper at ≥30% of points), and solves the tie rate against the main one exactly. Rate sensitivity re-runs the radius simulation at a test rate; its rate rank excludes the crew’s own current rate so a raise isn’t counted against itself. The test crew competes everywhere like a real crew; all math keys off its rate and location.'),
    term('Interpreting colors &amp; ranks', 'Colors and ranks are about price competitiveness, not quality, contract status, or guaranteed availability. A rank is a position on the cost list, not a prediction of who gets an order: dispatchers work down the list by availability and acceptance, which the app does not model. The top-10/top-20 band is more useful than #1. Skipped numbers in the incident table are expected (unreachable crews are hidden, not renumbered), and equal numbers mean an exact cost tie. Try the availability scenarios to see how a more committed field would reshape each crew’s standing.'),
    term('Layers of logic — what’s trusted vs not', '<b>Drives ranking:</b> the cost formula, rate rank and rank at a point, the availability threshold, the shared field, and crew coverage / company coverage / local rates / zones / incident / competitive-radius / rate-sensitivity / test-crew tools. <b>Informational only (never affects ranking):</b> wildfires, weather alerts, the transportation overlay, and the basemap. <b>Review-only / experimental / additive (IMSR):</b> the PL tint, sit-rep thinning, and incident debug block — unverified, removable, and fail-safe; the master switch is currently on for review. <b>Debug-only:</b> the console helper <code>__moatAudit(lat,lng)</code> cross-checks crew coverage vs incident rank, and on-map sample dots appear only with <code>?debugDots</code> in the URL.'),
    term('Limitations &amp; caveats', 'Distances are straight-line air miles, not road miles or drive time; travel cost and mobilization time are a 50&nbsp;mph approximation plus a flat 3h buffer. The availability shares are assumptions, not live availability, and extra tightening is a what-if (the data-driven option, sit-rep, is unverified). Every place counts the same: there is no fire-likelihood or demand weighting. Competitors keep their published rates. Some crew locations are approximate (geocoded to a city centre; the crew panel says so). The US land mask is a simplified outline (the Great Lakes count as land), so cells near coasts can clip. Tier colors are fixed dollar bands and say nothing about quality, contract status or real availability. GACC membership is computed by point-in-polygon against the dispatch-zone geometry. IMSR data more than a day old (or undated, or dated in the future) is drawn faint and marked <b>OUT OF DATE</b>, and every IMSR feature fails safe to “nothing shown.”'),
  ];

  $('glossary-body').innerHTML = html.join('');
  // Contents links scroll inside the dialog and never change the page URL.
  $('glossary-body').querySelectorAll('.gloss-toc a').forEach(a => a.addEventListener('click', (e) => {
    e.preventDefault();
    const t = document.getElementById(a.getAttribute('href').slice(1));
    if (t) t.scrollIntoView({ block: 'start', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
  }));
}

function capitalize(s) { return s.charAt(0).toUpperCase() + s.slice(1); }

/* ============================================================
   Home company + company panel (2026-11-15, from the UI v2 preview)
   The company the user points the map at. There is no default and the choice is not stored:
   every visit starts with none, and the user picks one from the list under the search box
   (or "Set as home" in any company panel). Matched across contract years by a normalised
   key, because the two rate sheets can spell one company differently ("… Contracting" and
   "… Contracting, Inc."). Display only: it marks crews (violet), opens a summary panel and
   pre-fills Coverage. It never feeds a ranking.
   ============================================================ */
const ICON_HOME = '<svg class="i" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 10.5 12 3l9 7.5"/><path d="M5 9.5V21h14V9.5"/><path d="M10 21v-6h4v6"/></svg>';
const ICON_CHEV_R = '<svg class="i" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9 18 6-6-6-6"/></svg>';
let homeKey = null;              // normalised key of the chosen company; null until the user picks one
lsDel(HOME_LS);                  // a choice stored by an earlier version is dropped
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
/* "Acme Contracting, Inc." → "Acme Contracting" (legal suffix dropped, nothing else). */
function plainCompany(name) { return String(name || '').replace(/,?\s*\b(inc|llc|l\.l\.c|corp|ltd)\b\.?\s*$/i, '').trim() || name; }
function medianOf(vals) {
  const v = vals.slice().sort((a, b) => a - b), n = v.length;
  return !n ? null : n % 2 ? v[(n - 1) / 2] : (v[n / 2 - 1] + v[n / 2]) / 2;
}
/* ---------- Company competitive position (2026-11-30, second pass) ----------
   The question an owner asks first: which of my crews rank top-20 anywhere, and which nowhere?
   It was only findable at the bottom of Planner > Overlap. Same cell math as the Coverage view
   (crewCompetitiveCells: 0.4° land cells within 700 mi of each base, ranked by the agreement cost
   against every real crew of the year, all available). A calculation on the rate sheet; it says
   nothing about how often orders arrive anywhere. Cached per year + company. */
let coPosJob = null;
const coPosCache = new Map();
const coPosKey = (name) => `${STATE.year}|${companyKey(name)}`;
function cancelCompanyPosition() { if (coPosJob) { coPosJob.cancel(); coPosJob = null; hideProgress(); if (companyOpenName) renderCompanyPanel(); } }
function runCompanyPosition(name) {
  const f = companyFacts(name);
  if (!f || coPosJob) return;
  const busy = plannerJob ? 'a Planner run' : (STATE.activeOverlay && STATE.activeOverlay !== 'zones' && !$('overlay-progress').hidden) ? 'a map overlay' : null;
  if (busy) { toast(`${busy[0].toUpperCase() + busy.slice(1)} is still calculating. Wait for it to finish, or press Cancel, then check again.`, { kind: 'warn', key: 'copos-busy' }); return; }
  const field = DATA.crews.filter(c => !c.hypo);
  const key = coPosKey(name), rows = [];
  showProgress(`Checking ${f.crews.length} crew${f.crews.length === 1 ? '' : 's'}…`);
  coPosJob = runChunked(f.crews, (crew) => {
    const cells = crewCompetitiveCells(crew, field);
    let top20 = 0, top10 = 0;
    const keys = [];
    for (const c of cells) if (c.rank <= MOAT_CONFIG.bandOuter) { top20++; keys.push(c.key); if (c.rank <= MOAT_CONFIG.bandTop) top10++; }
    rows.push({ crew, top20, top10, keys });
  }, {
    chunk: 1,
    onProgress: (d, t) => setProgress(`Checking where each crew ranks… ${d}/${t}`),
    onDone: () => {
      coPosJob = null; hideProgress();
      const union = new Set();
      for (const r of rows) for (const k of r.keys) union.add(k);
      rows.sort((a, b) => b.top20 - a.top20 || b.top10 - a.top10 || a.crew.rate - b.crew.rate || a.crew.id.localeCompare(b.crew.id));
      coPosCache.set(key, { rows: rows.map(({ keys, ...r }) => r), union: union.size, fieldN: field.length });
      if (companyOpenName && companyKey(companyOpenName) === companyKey(name)) renderCompanyPanel();
    },
  });
  if (companyOpenName) renderCompanyPanel();
}
function companyPositionHtml(f) {
  const band = MOAT_CONFIG.bandOuter, top = MOAT_CONFIG.bandTop;
  const r = coPosCache.get(coPosKey(f.name));
  const scope = `Ranked by the agreement cost formula on map cells of about 27 mi, on US land within ${MOAT_CONFIG.coverageRadius} mi of each base, against all ${YEARS[STATE.year].label} crews on the rate sheet with every crew available${DATA.crews.some(c => c.hypo) ? ' (your test crew is not counted here; Coverage counts it)' : ''}. A position on the cost list, not a forecast of orders.`;
  if (!r) {
    const busy = !!coPosJob;
    return `<div class="section co-pos">
      <div class="section-title"><span>Competitive position ${infoDot('Competitive position', scope)}</span></div>
      <button class="btn btn-sm btn-primary" data-co="position"${busy ? ' disabled' : ''} title="Which of these ${f.crews.length} crews rank in the top ${band} anywhere on the map, and which nowhere">${busy ? 'Checking…' : 'Check competitive position'}</button>
      <span class="hint" style="margin-left:6px">about ${Math.max(1, Math.round(f.crews.length * 0.25))} s</span>
    </div>`;
  }
  const held = r.rows.filter(x => x.top20 > 0), none = r.rows.filter(x => x.top20 === 0);
  const n = r.rows.length;
  const lead = held.length === 0
    ? `None of the ${n} crews ranks in the top ${band} anywhere.`
    : held.length === n
      ? `All ${n} crew${n === 1 ? '' : 's'} rank in the top ${band} somewhere.`
      : `${held.length} of ${n} crews rank in the top ${band} somewhere; <b>${none.length} rank top-${band} nowhere</b>.`;
  const small = (x) => x.top20 > 0 && x.top20 < 10;
  return `<div class="section co-pos">
    <div class="section-title"><span>Competitive position ${infoDot('Competitive position', scope)}</span><span class="filter-readout">${held.length}/${n}</span></div>
    <p class="co-pos-lead">${lead}${held.length ? ` Together they rank top-${band} in <b>${r.union.toLocaleString()}</b> map cells.` : ''}</p>
    ${held.length ? `<table class="dtable co-pos-t">
      <thead><tr><th>Crew</th><th class="num">Rate</th><th class="num" title="Map cells where this crew ranks ${band} or better">Top-${band} cells</th><th class="num" title="Map cells where this crew ranks ${top} or better">Top-${top}</th></tr></thead>
      <tbody>${held.map(x => `<tr class="clickable" data-id="${esc(x.crew.id)}" tabindex="0"><td>${esc(x.crew.id)}${small(x) ? ' <span class="hint" title="Fewer than 10 cells: a thin edge, sensitive to small changes">thin</span>' : ''}</td><td class="num">${fmtRate(x.crew.rate)}</td><td class="num">${x.top20.toLocaleString()}</td><td class="num">${x.top10.toLocaleString()}</td></tr>`).join('')}</tbody>
    </table>` : ''}
    ${none.length ? `<div class="co-pos-none"><b>Top-${band} nowhere:</b> ${none.map(x => `<button type="button" class="link-btn" data-id="${esc(x.crew.id)}">${esc(x.crew.id)}</button> <span class="hint">${fmtRate(x.crew.rate)}</span>`).join(', ')}</div>` : ''}
    <div class="hint" style="margin-top:6px">A position on the cost list, not a forecast of orders. Click a crew for its own coverage map.</div>
  </div>`;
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
  renderHomePick(!name);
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
/* No home company yet (or none in this contract year): the card gives way to a list of every
   company on the rate sheet. Picking one sets it for this visit only. */
function renderHomePick(show) {
  const box = $('home-pick'), sel = $('home-select');
  if (!box || !sel) return;
  box.hidden = !show;
  if (!show) return;
  sel.innerHTML = '<option value="">Choose your home company…</option>' +
    companyList().map(c => `<option value="${esc(c.name)}">${esc(c.name)} · ${c.count} crew${c.count === 1 ? '' : 's'}</option>`).join('');
  sel.value = '';
}
function setHomeCompany(name) {
  homeKey = companyKey(name);
  renderHomeCard();
  applyFiltersAndRender();          // list accents + map rings (icons are rebuilt by the filter pass)
  renderRateHist();
  if (companyOpenName) renderCompanyPanel();
  toast(`${name} is now the home company for this visit: its crews are marked in violet on the map and in the list.`, { kind: 'ok' });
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
        <div class="kv"><span class="kv-label">Lowest rate</span><span class="kv-val big">${fmtRate(f.min)}</span><span class="hint">${esc(f.best.id)} · ${rateRankWords(f.best)}</span></div>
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
      ${companyPositionHtml(f)}
      <div class="section">
        <div class="section-title"><span>Crews · lowest rate first</span><span class="filter-readout">${f.crews.length}</span></div>
        <table class="dtable co-crews">
          <thead><tr><th>Crew</th><th>Dispatch zone</th><th class="num">Rate</th><th class="num" title="Position among all ${YEARS[STATE.year].label} rates, lowest first. Price only: no travel, no location.">Rate rank</th></tr></thead>
          <tbody>${f.crews.map(c => `<tr class="clickable${c.id === selId ? ' me' : ''}" data-id="${esc(c.id)}" tabindex="0">
            <td><span class="tdot" style="background:var(--${c.color})"></span>${esc(c.id)}</td>
            <td class="t-company">${esc(c.hucc_name || c.hucc)}</td>
            <td class="num">${fmtRate(c.rate)}</td><td class="num">${rateRankText(c)}</td></tr>`).join('')}</tbody>
        </table>
        <div class="hint" style="margin-top:6px">Rate rank compares price only, across all ${DATA.crews.filter(c => !c.hypo).length} ${YEARS[STATE.year].label} crews (1 = lowest rate). Crews that charge the same rate share one rank, wherever they are based. Rank at a fire adds travel. Click a crew to open it.</div>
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
  const pos = el('.co-pos', panel);
  pos.addEventListener('click', (e) => open(e.target.closest('[data-id]')));
  pos.addEventListener('keydown', (e) => { if ((e.key === 'Enter' || e.key === ' ') && e.target.matches('tr[data-id]')) { e.preventDefault(); open(e.target); } });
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
  else if (tool === 'position') runCompanyPosition(f.name);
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
/* The engine's own availability numbers (dispatch.js fieldAvailability): crews priced
   under the scenario's rate threshold are set aside, ties together. */
function updatePlField(previewSlider = STATE.plSlider) {
  const out = $('pl-field-n');
  if (!out || !DATA.crews) return;
  const keep = effectiveKeepFraction(STATE.plKey, previewSlider);
  const av = fieldAvailability(DATA.crews, keep);
  const n = av.total, left = av.kept;
  out.textContent = left.toLocaleString();
  $('pl-field-total').textContent = n.toLocaleString();
  $('pl-meter-fill').style.width = (n ? left / n * 100 : 100) + '%';
  $('pl-field-out').textContent = left < n ? `${(n - left).toLocaleString()} under ${fmtRate(av.cutoffRate)} set aside` : 'nobody set aside';
  $('pl-field').title = `${left} of ${n} crews are treated as available${left < n ? `; the ${n - left} crews priced under ${fmtRate(av.cutoffRate)}/hr are assumed committed elsewhere (crews with the same rate are kept or set aside together)` : ''}. A crew you select is always kept; selecting it never changes who else is available. This is an assumption for stress-testing, not a forecast.`;
}

/* ============================================================
   Help tips (2026-11-15) — a short methodology note on a few controls
   Shown on hover (after a pause) and on keyboard focus; the underlined terms also open
   on click / tap. One small box, placed next to its control, never interactive, gone on
   Esc, on leaving, or when the control is used. Text is condensed from the glossary.
   ============================================================ */
const TIPS = {
  year:      { h: 'Contract year', k: 'Y', t: 'Each contract year is its own field of crews with its own rates and ranks (FY2025: 802 crews · FY2026: 880). Switching re-ranks everything on the new field; an incident pin is kept.' },
  rate:      { h: 'Hourly rate', t: () => `Bars count crews per $1 of hourly rate in ${YEARS[STATE.year].label}. The axis spans both contract years, so the two years read on one scale. Drag the handles to list and map only a rate range; a handle at its end means no limit on that side. Colour is price, not quality.` },
  tiers:     { h: 'Rate tiers', t: () => {
    const rows = TIER_ORDER.map(t => {
      const n = y => (DATA.crewsByYear[y] || []).filter(c => c.color === t).length;
      return `<tr><td><span class="ldot" style="background:var(--${t})"></span>${TIERS[t].name}</td><td>${TIERS[t].label}</td><td class="n">${n(2025)}</td><td class="n">${n(2026)}</td></tr>`;
    }).join('');
    return `<table class="tip-tbl"><tr><th>Tier</th><th>Rate</th><th>FY25</th><th>FY26</th></tr>${rows}</table>Fixed dollar bands, the same in both contract years, so a colour means the same price in either year. They are not shares of the field (FY2026 has far more green crews than FY2025) and not a contract category.`;
  } },
  pl:        { h: 'Availability assumption', t: 'A stress test, not a contract rule or a forecast. It treats the lowest-priced crews as already busy on other fires: None keeps everyone; the PL2–PL5 buttons keep about 90 / 70 / 43 / 18% of the field. Those shares are planning assumptions — no dispatch data calibrates them, and 2026 orders often went to crews well down the cost list. Crews with the same rate are kept or set aside together. A crew you select is always kept. Every ranking uses it (Local rates applies the same share point by point).' },
  intensity: { h: 'Extra tightening', t: 'Sets aside more of the field on top of the scenario: dragging right keeps less, down to 40% of the scenario’s share. A what-if, not data.' },
  thinning:  { h: 'Thinning source', t: 'PL uses the preset above. Sit-rep (experimental) takes the share of crews still available from today’s IMSR national totals instead; it can only be chosen when today’s report carries them.' },
  planner:   { h: 'Planner', k: 'P', t: 'Three questions about a selected crew or a test crew: how does its rate affect its standing, where could it be based, and does it add new ground for its company. None recommends a rate or a site. One question shows at a time; nothing is computed until you press its button.' },
  hypo:      { h: 'Test crew', k: 'H', t: 'Place a what-if crew at any point and rate. It joins the field as a real competitor in every ranking and overlay until you remove it.' },
  zones:     { h: 'Zones', k: 'Z', t: 'Outlines the 10 GACC regions or the 133 dispatch-center boundaries. Click one for its crew count and rates; a GACC click also filters the crew list to it. Cannot be shown together with Moat, Coverage or Rate desert.' },
  moat:      { h: 'Crew coverage', k: 'M', t: 'Where ONE selected crew ranks top-10 or top-20 against the available field, cell by cell, within 350 mi of its base. Colour is rank, not price. Select a crew first.' },
  coverage:  { h: 'Company coverage', k: 'C', t: 'The same rank cells for a whole company: every selected crew’s cells within 700 mi combined, coloured by the best-ranked crew in each cell. Add a second company to see who holds which ground.' },
  desert:    { h: 'Local rates', k: 'D', t: 'The average rate of the 15 cheapest crews still available at each place after PL thinning. Teal = cheap field, orange = only expensive crews remain. Most useful at PL3 or higher.' },
  compare:   { h: 'Compare years', k: 'X', t: 'Read-only FY2025 → FY2026 comparison. Companies are compared by rate ladder — cheapest third, median, priciest third — not by crew ID, because a company re-uses its IDs across bases and rates. It never feeds a ranking.' },
};
/* Info popovers (third pass, 2026-11-30). Secondary explanations sit behind small "i"
   buttons (and the underlined terms). Nothing opens on hover. A click or Enter opens the note;
   a second click, Escape (focus goes back to the button), a click elsewhere, scrolling or using
   another control closes it. One note at a time. Content: TIPS[key] or a note registered by
   infoDot() for text built at render time. */
const INFO_DYN = new Map();
let infoSeq = 0;
function infoDot(label, html, { cls = '' } = {}) {
  const id = 'n' + (++infoSeq);
  INFO_DYN.set(id, { h: label, t: html });
  if (INFO_DYN.size > 600) INFO_DYN.delete(INFO_DYN.keys().next().value);
  return `<button type="button" class="info-dot${cls ? ' ' + cls : ''}" data-info="${id}" aria-label="About: ${esc(label)}" aria-expanded="false">i</button>`;
}
function infoDotKey(key, label) {
  return `<button type="button" class="info-dot" data-info="${key}" aria-label="About: ${esc(label || (TIPS[key] && TIPS[key].h) || key)}" aria-expanded="false">i</button>`;
}
function infoContent(node) {
  const k = node.dataset.info || node.dataset.tip;
  const d = TIPS[k] || INFO_DYN.get(k);
  if (!d) return null;
  return { h: d.h, k: d.k, t: typeof d.t === 'function' ? d.t() : d.t };
}
function wireTips() {
  const tip = document.createElement('div');
  tip.id = 'app-tip'; tip.className = 'app-tip'; tip.setAttribute('role', 'dialog'); tip.hidden = true;
  tip.setAttribute('aria-labelledby', 'app-tip-h');
  document.body.append(tip);
  let shown = null;
  const hide = ({ refocus = false } = {}) => {
    if (shown) { shown.setAttribute('aria-expanded', 'false'); shown.removeAttribute('aria-describedby'); if (refocus && document.contains(shown)) shown.focus({ preventScroll: true }); }
    shown = null; tip.hidden = true;
  };
  const show = (node) => {
    const d = infoContent(node);
    if (!d || !document.contains(node)) return;
    if (shown && shown !== node) hide();
    shown = node;
    tip.innerHTML = `<div class="tip-h" id="app-tip-h"><span>${d.h}</span>${d.k ? `<kbd>${d.k}</kbd>` : ''}</div><div class="tip-t">${d.t}</div>`;
    tip.hidden = false;
    node.setAttribute('aria-expanded', 'true');
    node.setAttribute('aria-describedby', 'app-tip');
    // below the control, kept on screen; above it when there is no room below
    const r = node.getBoundingClientRect(), w = tip.offsetWidth, h = tip.offsetHeight, vw = window.innerWidth, vh = window.innerHeight;
    const left = Math.max(8, Math.min(vw - w - 8, r.left + r.width / 2 - w / 2));
    const top = r.bottom + 8 + h <= vh - 8 ? r.bottom + 8 : Math.max(8, r.top - 8 - h);
    tip.style.left = Math.round(left) + 'px'; tip.style.top = Math.round(top) + 'px';
  };
  // the underlined terms and the info dots have no other job: a click opens or closes the
  // note. Any other click (a control being used, the map) puts the note away.
  document.addEventListener('click', (e) => {
    if (e.target.closest && e.target.closest('#app-tip')) return;
    const n = e.target.closest ? e.target.closest('.info-dot, .tip-term[data-tip]') : null;
    if (n) { e.preventDefault(); e.stopPropagation(); if (shown === n) hide(); else show(n); return; }
    if (shown) hide();
  }, true);
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || !shown) return;
    e.stopPropagation(); e.preventDefault();   // Escape closes the note only, not the panel under it
    hide({ refocus: true });
  }, true);
  document.addEventListener('focusin', (e) => { if (shown && e.target !== shown && !tip.contains(e.target)) hide(); });
  window.addEventListener('scroll', (e) => { if (shown && !tip.contains(e.target)) hide(); }, true);
  window.addEventListener('resize', () => hide());
}

/* Every tier label on screen comes from TIERS (config.js): chip titles, the map key and Help. */
function hydrateTierLabels() {
  const mk = $('map-key-tiers');
  if (mk) mk.innerHTML = TIER_ORDER.map(t => `<span title="${esc(TIERS[t].name)} tier"><span class="ldot ${t}"></span>${esc(TIERS[t].range)}</span>`).join('');
}

/* ============================================================
   Boot — last statement in the module on purpose (see note above init()).
   ============================================================ */
init().catch((err) => {
  console.error('[boot] failed:', err);
  showError('App failed to start', `${err && err.message ? err.message : err}. Reload to retry.`);
});
