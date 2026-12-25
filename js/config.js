/* ============================================================
   config.js — constants, tunables, and global state
   No logic beyond data definitions.
   ============================================================ */

/* ---------- NICC cost model ---------- */
/* The ranking formula as quoted from the agreement's dispatch clause (C.24(b)(2)) by the
   project's research brief — the clause text itself is not in the project files, so treat
   the wording as unverified: a 20-person crew, a 14-hour standard shift, an 8-day
   assignment, and round-trip air miles at 50 mph. It is a RANKING device only (pay terms
   differ). The two field names below are historical: `rotation` holds the 14-hour SHIFT
   and `hoursPerDay` the 8-DAY assignment. Their product (112) is what the formula uses, so
   swapping the labels changes no number; the names are kept so nothing else moves. */
export const NICC = {
  crewSize:   20,    // persons
  speed:      50,    // mph, applied to straight-line (air) miles
  rotation:   14,    // HOURS per standard shift (historical name)
  hoursPerDay: 8,    // DAYS of the notional assignment (historical name)
  earthRadiusMiles: 3958.8,
  mobBufferHours: 3, // prep/mobilization added to travel time
};

/* ---------- PL thinning model ---------- */
export const PL_CONFIG = {
  none: { keepFraction: 1.00, label: 'All competitors included' },
  PL2:  { keepFraction: 0.90, label: '~90% of field available' },
  PL3:  { keepFraction: 0.70, label: '~70% of field available' },
  PL4:  { keepFraction: 0.43, label: '~43% of field available' },
  PL5:  { keepFraction: 0.18, label: '~18% of field available' },
};

/* ---------- PL fine-tune slider ----------
   The PL preset sets the NOMINAL keepFraction (the fraction of the competitor
   field that survives thinning). This slider ADDS filtering intensity on top of
   the preset — it does not replace it. Left-anchored:
     slider 0   = nominal (the preset's keepFraction, no added filtering)  ← default, left edge
     slider 100 = heaviest filtering (keep = base * heavyFloorFactor)
   Tune `heavyFloorFactor` to taste: at the heavy extreme the effective keep is
   `base * heavyFloorFactor` (0.40 => remove up to 60% more of the field). */
export const PL_SLIDER = {
  min: 0, max: 100, default: 0, step: 1,
  heavyFloorFactor: 0.40,
};

/* ---------- Hypothetical DDL tool ----------
   A user-placed "what-if" crew. Once dropped it is injected into the live crew
   set and behaves like any real competitor in every analysis. */
export const HYPO_CONFIG = {
  id:          'HYPO',   // single, reserved crew id for the hypothetical DDL
  defaultRate: 60.00,    // $/hr starting rate (≈ field median); easy to tune
};

/* ---------- Rate tier breakpoints ($/hr) ---------- */
/* Fixed dollar bands, the SAME in both contract years, so a colour always means the same
   price (FY2025 and FY2026 can be read on one scale). They are not quantiles of either year
   and not a contract category. Rates are quoted to the cent, so each band's upper edge is
   written as the last cent inside it ("$59.50–60.99") instead of an ambiguous "$59.50–61".
   Every label in the app is generated from this table (2026-11-30, third pass). */
export const TIERS = {
  green:  { max: 59.50,    name: 'Green',  label: 'Under $59.50',      range: '<$59.50',      css: 'green'  },
  yellow: { max: 61.00,    name: 'Yellow', label: '$59.50 to $60.99',  range: '$59.50–60.99', css: 'yellow' },
  orange: { max: 63.00,    name: 'Orange', label: '$61.00 to $62.99',  range: '$61–62.99',    css: 'orange' },
  red:    { max: Infinity, name: 'Red',    label: '$63.00 and up',     range: '$63+',         css: 'red'    },
};
export const TIER_ORDER = ['green', 'yellow', 'orange', 'red'];
export const TIER_COLORS = { green: '#2dd47f', yellow: '#eab308', orange: '#f97316', red: '#f05252' };

/* ---------- Contract years ----------
   FY2025 and FY2026 are kept as SEPARATE, frozen datasets (never merged into one
   competitive field). FY2026 is the default. See DATA (below) and ui.js loadYear/
   selectYear for how each year's frozen canonical is loaded and swapped in. */
export const YEARS = {
  2025: { file: 'crews.json',      label: 'FY2025' },
  2026: { file: 'crews_2026.json', label: 'FY2026' },
};
export const DEFAULT_YEAR = 2026;

/* ---------- Rate range (filter bounds) ----------
   Derived from the ACTIVE year's data at load and on every year switch (see
   selectYear in ui.js), so the rate slider always spans the active field. The
   object identity is stable (importers hold this reference); only .min/.max are
   reassigned. Initialized to the FY2026 span; overwritten on load regardless. */
export const RATE_BOUNDS = { min: 47, max: 89 };

/* ---------- Zone simulation ---------- */
export const ZONE_SIM = {
  defaultRadius: 200,
  minRadius: 50,
  maxRadius: 800,
  points: 100,
  // Count only sample points on US land. The sunflower grid fills the whole disc, so for
  // a coastal / border crew a share of the points fell in the Pacific, Canada or Mexico —
  // places no dispatch can happen, and where the crew looks strong only because inland
  // competitors are far away (FY2026 at 200 mi: 605 of 880 crews had such points, ~21 of
  // 100 on average; worst case top-10 54% → 32% on land). The moat, coverage, cushion and
  // sweep cells were already cut to US land; this brings the radius simulation and the
  // planner's optimizer / finder onto the same domain. Set false to restore the old
  // whole-disc sampling.
  landMask: true,
  threatThreshold: 0.30, // crew must beat selected in >=30% of points to be a "threat"
  maxThreats: 8,
  sampleDotsOnMap: 20,
};

/* ---------- Moat overlay ---------- */
// Absolute, symmetric, interpretable color ladder (ported from vol9):
//   margin >= strongAdvantage      -> full green  (meaningful cost advantage)
//   |margin| <= yellowBand         -> pure yellow (near parity / marginal)
//   margin <= strongExposed        -> full red    (exposed)
// A yellow deadband around $0 stops tiny margins from rendering deep green/red.
export const MOAT_CONFIG = {
  cellDegrees:     0.4,   // ~27mi cells
  maxRadius:       350,   // competitive disc reach from the crew DDP (single-crew moat)
  coverageRadius:  700,   // company-coverage union ONLY: larger reach so the unioned
                          //   map extends out until each crew's advantage fully fades.
                          //   Coverage cells are also clipped to US land. The single-crew
                          //   moat is unaffected (it uses maxRadius).
  fillOpacity:     0.52,
  // Rank-band thresholds for the band-based moat score
  bandTop:         10,    // "useful band" top-N (comfortably competitive)
  bandOuter:       20,    // outer band boundary (marginal zone) — also the
                          //   "competitive here" cutoff for two-company coverage
  // Two-company coverage. `both` / `neither` cells are NOT special-cased anymore:
  // they render with the exact single-crew red→emerald rank-band gradient
  // (bandMoatColor), so the overlay reads as the normal moat first. Only one-sided
  // cells tint that gradient toward a company hue. `a` / `b` are the company base
  // hues blended IN by companyBlendColor(); `both` / `neither` are kept for the
  // legend swatches (they equal the gradient's emerald / red ends). RGB triples,
  // shared by map.js fill + ui.js legend.
  duoColors: {
    both:    [ 16, 185, 129],  // emerald — gradient top (both competitive); legend only
    a:       [ 56, 189, 248],  // sky blue — Company A hue blended into the moat gradient
    b:       [232,  84, 178],  // magenta — Company B hue blended into the moat gradient
    neither: [220,  38,  38],  // deep red — gradient bottom (neither competitive); legend only
  },
  // One-sided tint strength. A one-sided cell starts from the moat gradient at the
  // competitive company's own rank-band strength (bandScore of its best rank), then
  // is mixed toward that company's hue by one of three fractions. The level is the
  // SAME rank-band qualifier the single-company moat uses (top-10 vs top-20), plus
  // whether the opponent has any lurking presence near the band:
  //   strong (full hue): company top-10  AND opponent has no meaningful presence
  //   medium:            company top-10  OR  opponent absent (one of the two holds)
  //   soft:              company only top-20 (marginal) and opponent is lurking
  duoTint: {
    strong: 1.00,   // full company hue
    medium: 0.60,   // mostly company hue, softened toward the moat gradient
    soft:   0.34,   // gentle company tint over the moat gradient
    // Opponent counts as "present/lurking" when its best-rank bandScore is >= this.
    // In a one-sided cell the opponent is always outside top-20 (bandScore < 0.35),
    // so this distinguishes an opponent at ~rank 21–28 (lurking) from far outside.
    opponentPresent: 0.25,
  },
  // Legacy dollar field kept so moatReadout() doesn't break if called externally
  strongAdvantage: 2500,
  normScale:       12000,
};

/* ---------- Rate desert overlay ---------- */
// Metric per cell: average RATE of the cheapest `topN` crews still available
// after PL thinning, sub-sampled across the cell and masked to US land.
// Tighter low/high band ($58-$64) gives contrast around the ~$61 median.
export const DESERT_CONFIG = {
  cellDegrees:    1.0,    // ~70mi cells (coarser, but sub-sampled)
  samplesPerCell: 4,      // sampled incident points per cell (a 2×2 sub-grid), then averaged.
                          //   Was "6", but the sampler lays out round(√n)² points, so 6 always
                          //   produced 2×2 = 4 — the legend/glossary over-stated it. 4 is the
                          //   SAME computation, now labelled truthfully.
  topN:           15,     // avg rate of cheapest N survivors
  lowRate:        58,     // <= this: cheap field dominates (teal)
  highRate:       64,     // >= this: strong rate desert (orange)
  fillOpacity:    0.55,
  bounds: { minLat: 24.5, maxLat: 49.5, minLng: -125, maxLng: -66.5 },
};

/* ---------- Map ---------- */
export const MAP_CONFIG = {
  center: [42.5, -113.0],   // western US
  zoom: 5,
  minZoom: 3,
  maxZoom: 14,
  conus: { minLat: 24, maxLat: 50, minLng: -125, maxLng: -65 },
  tiles: {
    // Two DIFFERENT basemap kinds, swapped by setTheme() (see js/map.js):
    //   light = Esri World Topo raster XYZ (.../MapServer/tile/{z}/{y}/{x}) — the
    //           default/standard basemap, a real full-opacity background (L.tileLayer).
    //   dark  = ArcGIS ITEM ID for "World Navigation Map (Dark)" — an Esri vector
    //           basemap STYLE, passed to L.esri.Vector.vectorTileLayer() which resolves
    //           the item to its dark style + vector source (+ maplibre-gl renderer).
    //           This MUST be the item id, NOT the bare VectorTileServer URL: many Esri
    //           basemaps share one service (World_Basemap_v2) and differ only by item
    //           style, so the URL loads the service's DEFAULT (topographic) style, not
    //           the dark one. setTheme() adds/removes whole layers (different types).
    light: 'https://services.arcgisonline.com/ArcGIS/rest/services/World_Topo_Map/MapServer/tile/{z}/{y}/{x}',
    dark:  'b69e76a446ac479998ff31de839ba323',
  },
  // Attribution for the light raster topo basemap. The dark vector basemap supplies
  // its own attribution automatically (esri-leaflet-vector reads the service copyright).
  tileAttribution: 'Topo &copy; <a href="https://www.esri.com/">Esri</a>, HERE, Garmin, USGS, NPS &middot; &copy; <a href="https://www.openstreetmap.org/copyright">OSM</a>',
  defaultClusterRadius: 0,
};

/* ---------- Wildfire layer (ArcGIS live incidents) ----------
   NIFC "Current Incidents" point service, loaded on demand through the
   esri-leaflet plugin. A standalone, informational toggle — independent of the
   exclusive moat/desert/zones overlays and never feeds any crew analysis. */
export const WILDFIRE_CONFIG = {
  url: 'https://services9.arcgis.com/RHVPKKiFTONKtxq3/arcgis/rest/services/USA_Wildfires_v1/FeatureServer/0',
  markerSize: 12,  // px; rendered as a compact hazard-triangle divIcon (see .wildfire-marker)
};

/* ---------- Last-24h incident source (WFIGS) ----------
   Wildland Fire Interagency Geospatial Services "Incident Locations" reported in
   the last 24 hours. This is the SECOND data source merged into the wildfire
   layer: it loads alongside USA_Wildfires_v1 under the single 🔥 toggle, shares
   the same filter, and renders every feature with the "New (Past 24-hour)" icon. */
export const ACTIVE_INCIDENTS_CONFIG = {
  url: 'https://services3.arcgis.com/T4QMspbfLg3qTGWY/arcgis/rest/services/WFIGS_Incident_Locations_Last24h/FeatureServer/0',
};

/* ---------- NWS Watches & Warnings overlay (ArcGIS live) ----------
   National Weather Service active watches / warnings / advisories polygon feed
   ("Events Ordered by Size and Severity"). A standalone informational toggle,
   loaded on demand through esri-leaflet — independent of the exclusive
   moat/desert/zones overlays and never feeding any crew analysis. Polygons are
   colored by the layer's CAP `Severity` field. */
export const WATCHES_CONFIG = {
  url: 'https://services9.arcgis.com/RHVPKKiFTONKtxq3/arcgis/rest/services/NWS_Watches_Warnings_v1/FeatureServer/6',
  fillOpacity: 0.18,
  severityColors: {
    Extreme:  '#b91c1c',   // deep red
    Severe:   '#ea580c',   // orange-red
    Moderate: '#eab308',   // amber
    Minor:    '#38bdf8',   // sky blue
    Unknown:  '#94a3b8',   // slate (missing/unknown severity)
  },
  // Alert-type filter categories for the small popover on the Alerts control.
  // Each category becomes a server-side WHERE on the CAP `Event` field (matched
  // case-insensitively as a substring, so wording variants still match). `match`
  // is a list of substrings OR'd together; `null` clears the filter (show all).
  // Add new groups here — the filter UI builds itself from this list.
  categories: [
    { key: 'all',     label: 'All',      match: null },
    { key: 'redflag', label: 'Red Flag', match: ['Red Flag', 'Fire Weather'] },
    { key: 'wind',    label: 'Wind',     match: ['Wind'] },
  ],
};

/* ---------- ArcGIS transportation overlay (fixed transparency, no UI) ----------
   A single, subtle reference overlay drawn ABOVE the basemap and BENEATH the
   analytic overlays/markers, loaded through esri-leaflet (already on the page). It
   is NOT toggleable and the transparency is NOT adjustable — opacity is fixed at
   0.25 (i.e. 75% transparent). World_Topo_Map is NO LONGER an overlay here: it is
   now the default basemap (see MAP_CONFIG.tiles.light).
     • roads — Esri Transportation_v1. A FeatureServer REQUIRES a layer index;
               /0 = Primary_Roads_Interstates (5M scale), the tier that fits this
               continental view. Rendered via L.esri.featureLayer (polylines),
               kept subtle so it sits lightly over the topo base. */
export const ARCGIS_OVERLAY_CONFIG = {
  opacity: 0.25,   // fixed, subtle: 75% transparent (1 − 0.25). No slider, not adjustable.
  roads: {
    // FeatureServer needs a layer index — /0 = Primary_Roads_Interstates (5M scale).
    url: 'https://services2.arcgis.com/FiaPA4ga0iQKduv3/arcgis/rest/services/Transportation_v1/FeatureServer/0',
    attribution: 'Transportation: Esri',
    color: '#64748b',  // slate road lines, kept subtle over the light topo base
    weight: 1,
  },
};

/* ---------- Zone overlay styling ----------
   Shared by both Zones views. "Dispatch centers" mode strokes each dispatch zone as
   its own outline; "GACC regions" mode renders pre-dissolved region features (one per
   GACC, from gacc_regions.geojson), so the same stroke draws one clean region outline
   with no internal dispatch-center seams. */
export const ZONE_STYLE = {
  default: { fillColor: '#1e3a5f', fillOpacity: 0.15, color: '#3b82f6', weight: 1.5, opacity: 0.7 },
  hover:   { fillOpacity: 0.30, weight: 2 },
  active:  { fillColor: '#3b82f6', fillOpacity: 0.25, color: '#f59e0b', weight: 2, opacity: 1 },
  empty:   { fillColor: '#2a3347', fillOpacity: 0.10, color: '#2a3347', weight: 1, opacity: 0.6, dashArray: '4 4' },
};

/* ---------- Global application state ---------- */
export const STATE = {
  year:         DEFAULT_YEAR, // active contract year (2025 | 2026). FY2026 default.
  compareYear:  null,         // compare-mode ONLY (Phase 4); never drives the engine.
  mode:         'browse',     // 'browse' | 'incident' | 'hypo_placing'
  selectedCrew: null,
  incidentPin:  null,         // { lat, lng }
  incidentSource: null,       // 'manual' (map-click, visible pin) | 'fire' (fire-click, no pin) | null
  hypoCrew:     null,         // injected hypothetical crew object (or null)
  activeOverlay: null,        // 'moat' | 'desert' | 'zones' | null
  plKey:        'none',
  plSlider:     0,            // 0..100 added filter intensity within the PL preset (0 = nominal)
  timeFilter:   null,         // hours or null
  incidentRadius: 0,          // miles, visual circle only
  rateFilter:   { min: 51, max: 68 },
  searchQuery:  '',
  zoneFilter:   null,         // disp_unit_id or null
  gaccFilter:   null,         // GACC abbreviation or null (region-level list filter)
  zoneMode:     'gacc',       // Zones overlay view: 'gacc' (regions) | 'dispatch' (centers). Defaults to GACC.
  theme:        'light',
  sidebarOpen:  true,
  clusterRadius: 0,
  showAllIncident: false,     // incident list top-50 vs all
  wildfireOn:   false,        // merged wildfire layer toggle (current incidents + last-24h)
  watchesOn:    false,        // NWS watches & warnings polygon overlay toggle
  watchesCategory: 'redflag', // active alert-type filter key (see WATCHES_CONFIG.categories)
};

/* Loaded data (populated at startup by ui.js).
   YEAR ISOLATION: each contract year is loaded once into a FROZEN canonical
   (crewsByYear[y] — Object.frozen array of Object.frozen crews) plus frozen
   derived lookups (byIdByYear/ddpGroupsByYear). `crews`/`byId`/`ddpGroups` are
   the ACTIVE-year working views, swapped by selectYear() in ui.js: they are
   mutable COPIES of the frozen canonicals (the hypothetical-DDL tool pushes into
   them), so the frozen source data can never bleed across years. Nothing should
   read crewsByYear directly for analysis — always go through the active `crews`
   (i.e. the active year's field). */
export const DATA = {
  crews: [],         // ACTIVE year working field (mutable copy; may hold the hypo)
  byId: {},          // id -> crew   (active year working copy)
  ddpGroups: {},     // "lat,lng" -> [crews]  (active year working copy)
  crewsByYear: {},      // year -> frozen crews[]  (canonical, never mutated)
  byIdByYear: {},       // year -> frozen {id: crew}
  ddpGroupsByYear: {},  // year -> frozen {"lat,lng": frozen crew[]}
  rateBoundsByYear: {}, // year -> { min, max }  (slider span per year)
  zones: null,       // dispatch-zone geojson, lazy-loaded (Dispatch centers view)
  gaccZones: null,   // dissolved GACC-region geojson, lazy-loaded (GACC regions view)
};

/* Assign a tier css name from rate ($/hr) */
export function tierForRank(rate) {
  if (rate < TIERS.green.max)  return 'green';
  if (rate < TIERS.yellow.max) return 'yellow';
  if (rate < TIERS.orange.max) return 'orange';
  return 'red';
}

/* ---------- PL slider → effective filtering ----------
   Maps a preset's nominal keepFraction + the intensity slider (0..100) to the
   effective keepFraction actually used by every filtering path. Single source
   of truth so incident, radius, moat, and rate-desert all thin consistently.
   Left-anchored: the slider only ADDS filtering on top of the preset.
     slider 0   -> base (nominal, no change)
     slider 100 -> base * heavyFloorFactor (heaviest)
   Linear in between (more slider = heavier = keep less). */
export function applyPlSliderToFiltering(baseKeepFraction, sliderValue = STATE.plSlider) {
  const s = Math.max(0, Math.min(100, sliderValue)) / 100; // 0..1
  const floor = baseKeepFraction * PL_SLIDER.heavyFloorFactor;
  return baseKeepFraction + (floor - baseKeepFraction) * s;
}

/* ---------- IMSR-LIVE (removable): optional keep-fraction override ----------
   Default null = byte-identical PL behavior below. When the optional sit-rep
   thinning mode is selected, ui.js installs an override fn here; a returned
   FINITE value in (0,1] is used, anything else is ignored (fail safe back to the
   PL preset). This does NOT change the PL presets, the slider math, or the
   thinning algorithms — only which keep-fraction VALUE is returned, and only when
   a mode is explicitly selected. Remove this block + the setKeepFractionOverride
   call in ui.js to fully revert. */
let _keepFractionOverride = null;
export function setKeepFractionOverride(fn) {
  _keepFractionOverride = (typeof fn === 'function') ? fn : null;
}

/* Plain words for an EFFECTIVE keep-fraction (preset × intensity slider, or the sit-rep
   value). Labels that quoted the preset's own text ("~70% of field available") were wrong
   whenever the intensity slider or sit-rep thinning had moved the real figure. */
export function keepLabel(keepFraction) {
  return keepFraction >= 1 ? 'All competitors included' : `~${Math.round(keepFraction * 100)}% of field available`;
}

/* Effective keepFraction for a PL key, given the current slider state. */
export function effectiveKeepFraction(plKey, sliderValue = STATE.plSlider) {
  if (_keepFractionOverride) {                                   // IMSR-LIVE (removable)
    const v = _keepFractionOverride(plKey, sliderValue);
    if (typeof v === 'number' && isFinite(v) && v > 0 && v <= 1) return v;
  }
  const base = (PL_CONFIG[plKey] || PL_CONFIG.none).keepFraction;
  return applyPlSliderToFiltering(base, sliderValue);
}
