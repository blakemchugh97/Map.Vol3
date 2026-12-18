/* ============================================================
   map.js — Leaflet map, markers, clustering, all overlays.
   Exposes MapView; emits user interactions via handlers passed to init.
   ============================================================ */

import {
  MAP_CONFIG, ZONE_STYLE, MOAT_CONFIG, DESERT_CONFIG, PL_CONFIG, STATE,
  WILDFIRE_CONFIG, ACTIVE_INCIDENTS_CONFIG, WATCHES_CONFIG, ARCGIS_OVERLAY_CONFIG,
  effectiveKeepFraction, keepLabel,
} from './config.js';
import {
  computeRankAtPoint, bandScore, computeRateDesertHoverStats, isUSLand, runChunked,
  moatLatticePoints, moatScoreCell, aggregateCoverageCells, coverageCellKey, classifyDuoCell,
  coverageCompetitiveField, desertSamplePoints, desertCellHasLand,
} from './dispatch.js';

let map, tileLayer, darkBasemapLayer = null, handlers = {};
let clusterGroup;
let markersByKey = {};      // ddpKey -> { marker, crews, key }
let crewKeyById = {};       // crew.id -> ddpKey
let selectedMarkerKey = null;

let incidentMarker, incidentCircle, hypoMarker, radiusCircle;
let zoneLayer = null, zonesByKey = {}, activeZoneKey = null;
// IMSR-LIVE (removable): optional per-key style override for zone fills (used to
// tint GACC regions by IMSR PL). Null in normal use → behavior unchanged.
let zoneStyleOf = null, zoneStatsOf = null;
function baseStyleFor(key) {
  const stats = zoneStatsOf ? zoneStatsOf(key) : null;
  const base = stats ? { ...ZONE_STYLE.default } : { ...ZONE_STYLE.empty };
  if (zoneStyleOf) { const o = zoneStyleOf(key, stats); if (o) return { ...base, ...o }; }
  return base;
}
let overlayCells = null;     // L.layerGroup for moat/desert
let sampleDots = null;       // L.layerGroup for zone-sim dots
let plannerSites = null;     // L.layerGroup for Planning-workspace candidate markers
let plannerSitesRenderer = null;
let overlayJob = null;       // active chunked job (cancel handle)
let coverageHighlight = null, coverageHighlightRenderer = null; // hovered-crew footprint outline

// All overlay caches are keyed by STATE.year FIRST so FY2025 and FY2026 cells can
// never collide (cross-year bleed). Both years' cells coexist, so flipping years
// stays fast.
const moatCache = {};        // `${year}|${crewId}|${plKey}|${plSlider}` -> cells
const desertCache = {};
let lastDesertCells = null;   // the cells now on the map (third pass: read by the Local rates bar)      // `${year}|${plKey}|${plSlider}` -> cells
const coverageCache = {};    // `${year}|${crewId}|${plKey}|${plSlider}|${sig}` -> footprint cells

/* ---------- helpers ---------- */
function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }

function rgb(r, g, b) { return `rgb(${Math.round(r)},${Math.round(g)},${Math.round(b)})`; }
function lerp(a, b, t) { return a + (b - a) * t; }
const money = (n) => '$' + Math.round(n).toLocaleString();

/* ============================================================
   Init
   ============================================================ */
export function initMap(h) {
  handlers = h || {};
  map = L.map('map', {
    center: MAP_CONFIG.center,
    zoom: MAP_CONFIG.zoom,
    minZoom: MAP_CONFIG.minZoom,
    maxZoom: MAP_CONFIG.maxZoom,
    zoomControl: false,
    attributionControl: true,
    preferCanvas: true,
  });
  L.control.zoom({ position: 'bottomright' }).addTo(map);
  map.attributionControl.setPosition('bottomright');

  // Dedicated low-z pane shared by BOTH basemaps (raster topo + dark vector), so a
  // theme swap never lets a basemap sit above the transportation/analytic overlays
  // or markers. zIndex 200 = Leaflet's tile level, below overlayPane (400)/markers (600).
  const basePane = map.createPane('basemap');
  basePane.style.zIndex = 200;
  // Light/default basemap = Esri World Topo (MAP_CONFIG.tiles.light), a real
  // full-opacity raster background. Created here but ADDED by setTheme() so the
  // visible basemap always matches the current theme at boot (no toggle needed).
  tileLayer = L.tileLayer(MAP_CONFIG.tiles.light, {
    pane: 'basemap', attribution: MAP_CONFIG.tileAttribution, subdomains: 'abcd', maxZoom: 19,
  });
  // Offline / blocked tile host: the map is a blank canvas with dots on it and nothing says
  // why. Report it (ui.js shows one note); a handful of failures, not a single stray 404.
  let tileErrors = 0;
  tileLayer.on('tileerror', () => { if (++tileErrors === 4) layerStatus('basemap', 'error'); });
  tileLayer.on('tileload', () => { tileErrors = 0; });
  setTheme(STATE.theme);   // sync basemap to theme immediately (light→topo, dark→vector)

  // Subtle, fixed-opacity ArcGIS transportation overlay (esri-leaflet), drawn just
  // above the basemap and beneath the analytic overlays/markers. Not toggleable.
  addArcgisOverlay();

  map.on('click', (e) => {
    if (handlers.onMapClick) handlers.onMapClick(e.latlng.lat, e.latlng.lng);
  });

  overlayCells = L.layerGroup().addTo(map);
  sampleDots = L.layerGroup().addTo(map);
  plannerSites = L.layerGroup().addTo(map);   // planner candidate-site markers (Planning workspace)
  // Their own SVG pane above the analysis-cell canvas. Drawn into the shared canvas, any
  // overlay switched on after a finder run painted its cells over the dots: tinted, showing
  // the cell's tooltip instead of the site's, and no longer clickable. An SVG pane only
  // catches the pointer on the dots themselves, so the cells beneath stay hoverable.
  const sitePane = map.createPane('plannerSites');
  // Third pass: above the crew dots (marker pane 600) and below tooltips (650). The sites ARE
  // crew bases, so at 460 the finder's dots sat under the crew markers and could not be seen.
  // They are drawn as hollow rings (no fill), so the crew dot inside stays visible and clickable.
  sitePane.style.zIndex = 640;
  plannerSitesRenderer = L.svg({ pane: 'plannerSites' });
  // Dedicated pane above the overlay canvas for the coverage hover-highlight, so a
  // single crew's footprint draws cleanly on top of the blended cells.
  const hlPane = map.createPane('coverageHighlight');
  hlPane.style.zIndex = 450;
  hlPane.style.pointerEvents = 'none';
  coverageHighlightRenderer = L.svg({ pane: 'coverageHighlight' });
  coverageHighlight = L.layerGroup().addTo(map);
  return map;
}

export function getMap() { return map; }

/* Tell ui.js what a live layer is doing ('loading' | 'loaded' | 'error') so the toolbar can
   show it. Never throws into Leaflet's event loop. */
function layerStatus(kind, status) {
  if (kind === 'basemap' && status === 'error') drawFallbackGeography();
  try { if (handlers.onLayerStatus) handlers.onLayerStatus(kind, status); } catch (e) { console.warn('[layer-status]', e); }
}
/* Offline / blocked tiles (2026-11-30): with no basemap the dots floated on a blank canvas.
   Draw the local geographic-area (GACC) outlines in the basemap pane so there is still a map
   to read. Local file, no network; drawn once; purely visual. */
let fallbackGeo = null;
async function drawFallbackGeography() {
  if (fallbackGeo || !map) return;
  fallbackGeo = 'loading';
  try {
    const res = await fetch('gacc_regions.geojson');
    if (!res.ok) throw new Error(res.status);
    const gj = await res.json();
    fallbackGeo = L.geoJSON(gj, { pane: 'basemap', interactive: false,
      style: { color: '#94a3b8', weight: 1, opacity: 0.8, fillColor: '#94a3b8', fillOpacity: 0.06 } }).addTo(map);
  } catch (e) { fallbackGeo = null; console.warn('[fallback-geo]', e); }
}
/* Several feeds can share one toolbar button (the wildfire button shows two). Their states
   are combined: 'error' if any feed last failed, else 'loading' if any is loading, else
   'loaded' — so one feed finishing no longer clears the other's error mark or spinner. */
const feedStates = {};   // kind -> Map(layer -> state)
function watchLayerStatus(layer, kind) {
  const states = feedStates[kind] || (feedStates[kind] = new Map());
  const report = (state) => {
    states.set(layer, state);
    const all = [...states.values()];
    if (state === 'error') layerStatus(kind, 'error');   // announce each failure
    layerStatus(kind, all.includes('error') ? 'error-held' : all.includes('loading') ? 'loading' : 'loaded');
  };
  layer.on('loading', () => report('loading'));
  layer.on('load', () => report('loaded'));
  layer.on('requesterror', () => report('error'));
}

// Dark basemap = ArcGIS "World Navigation Map (Dark)" item (MAP_CONFIG.tiles.dark, an
// item id) — an Esri vector basemap STYLE loaded via esri-leaflet-vector (+ maplibre-gl).
// vectorTileLayer() accepts the item id and resolves it to that dark style. Built lazily
// on first dark switch and pinned to the low-z 'basemap' pane. Guarded: if the vector
// plugin is missing/blocked, return null so setTheme() falls back to the topo raster
// instead of crashing or blanking the map.
function webglAvailable() {
  try { const c = document.createElement('canvas'); return !!(c.getContext('webgl2') || c.getContext('webgl')); }
  catch (e) { return false; }
}
function makeDarkBasemap() {
  // The dark basemap needs the vector plugin AND a working WebGL context (maplibre-gl).
  if (!(window.L && L.esri && L.esri.Vector && typeof L.esri.Vector.vectorTileLayer === 'function') || !webglAvailable()) {
    console.warn('[basemap] esri-leaflet-vector / WebGL unavailable — dark theme falls back to World Topo');
    return null;
  }
  const layer = L.esri.Vector.vectorTileLayer(MAP_CONFIG.tiles.dark, { pane: 'basemap' });
  // esri-leaflet-vector 4.2.3's onRemove() dereferences its inner GL layer, which only
  // exists once the style has loaded. Removing the layer before that (theme toggled twice
  // quickly, or the style never loaded) threw inside Leaflet and left the map with NO
  // basemap in either theme until reload.
  const origOnRemove = layer.onRemove;
  layer.onRemove = function (m) { if (this._maplibreGL) origOnRemove.call(this, m); else this.off('ready'); };
  // Style failed to load (arcgis.com unreachable / blocked): put the topo basemap back
  // instead of leaving a blank map, and let the next dark switch try again.
  layer.on('load-error', () => {
    console.warn('[basemap] dark vector style failed to load — falling back to World Topo');
    layerStatus('basemap', 'error');
    if (map.hasLayer(layer)) map.removeLayer(layer);
    if (darkBasemapLayer === layer) darkBasemapLayer = null;
    if (tileLayer && !map.hasLayer(tileLayer)) { tileLayer.addTo(map); if (tileLayer.bringToBack) tileLayer.bringToBack(); }
  });
  return layer;
}

// Swap the active basemap to match the theme: light/default → World Topo raster,
// dark → World_Basemap_v2 vector. Idempotent (safe to call repeatedly / at boot):
// it only adds the wanted layer and removes the other. The two basemaps are
// different layer TYPES, so we add/remove whole layers rather than setUrl().
export function setTheme(theme) {
  if (!map) return;
  let useDark = theme !== 'light';
  if (useDark && !darkBasemapLayer) darkBasemapLayer = makeDarkBasemap();
  if (useDark && !darkBasemapLayer) useDark = false;   // fail safe → topo
  const add    = useDark ? darkBasemapLayer : tileLayer;
  const remove = useDark ? tileLayer : darkBasemapLayer;
  if (remove && map.hasLayer(remove)) map.removeLayer(remove);
  if (add && !map.hasLayer(add)) add.addTo(map);
  if (add && typeof add.bringToBack === 'function') add.bringToBack();
}

/* ---- ArcGIS transportation overlay (fixed transparency) ----
   Transportation_v1 FeatureServer polylines on layer /0 → L.esri.featureLayer,
   styled with a fixed, subtle opacity (0.25 = 75% transparent). Drawn above the
   basemap and beneath the analytic overlays/markers. World Topo is the default
   basemap now (MAP_CONFIG.tiles.light) — not an overlay. */
const esriReady = () => !!(window.L && L.esri && typeof L.esri.featureLayer === 'function');
function addArcgisOverlay() {
  // Decorative only — a missing esri-leaflet must never take the whole app down at boot.
  if (!esriReady()) { console.warn('[roads] esri-leaflet unavailable — road overlay skipped'); return; }
  const cfg = ARCGIS_OVERLAY_CONFIG;
  L.esri.featureLayer({
    url: cfg.roads.url,
    attribution: cfg.roads.attribution,
    style: () => ({ color: cfg.roads.color, weight: cfg.roads.weight, opacity: cfg.opacity }),
  }).addTo(map);
}

/* ============================================================
   Crew markers + clustering
   ============================================================ */
/* Home-company ring: ui.js supplies the test (a crew → is it one of "ours"?). Display only. */
let homeTest = null;
export function setHomeTest(fn) {
  homeTest = fn;
  for (const key in markersByKey) {
    const rec = markersByKey[key];
    rec.marker.setIcon(makeIcon(rec._visCrews || rec.crews, key === selectedMarkerKey));
  }
}
/* Frame a set of crews (the company panel's "show on map"). */
export function fitToCrews(crews) {
  if (!map || !crews || !crews.length) return;
  const sz = map.getSize();
  if (!sz.x || !sz.y) return;
  map.fitBounds(L.latLngBounds(crews.map(c => [c.lat, c.lng])).pad(0.15), { animate: true, maxZoom: 9 });
}

function makeIcon(group, selected) {
  const cheapest = group.reduce((a, b) => (a.rank <= b.rank ? a : b));
  const sel = (selected ? ' selected' : '') + (homeTest && group.some(homeTest) ? ' home' : '');
  // No numeric count badge — shared DDPs are revealed via the click panel,
  // keeping the map marker clean. Slightly smaller than before (was 16px).
  const size = 12;
  return L.divIcon({
    className: '',
    html: `<div class="crew-marker ${cheapest.color}${sel}" style="width:${size}px;height:${size}px"></div>`,
    iconSize: [size, size],
    iconAnchor: [size / 2, size / 2],
  });
}

export function buildMarkers(crews, ddpGroups, clusterRadius) {
  if (clusterGroup) map.removeLayer(clusterGroup);   // idempotent: drop the prior group (year switch / cluster rebuild)
  markersByKey = {};
  crewKeyById = {};

  clusterGroup = L.markerClusterGroup({
    maxClusterRadius: clusterRadius,
    spiderfyOnMaxZoom: true,
    showCoverageOnHover: false,
    chunkedLoading: true,
    iconCreateFunction(cluster) {
      const count = cluster.getChildCount();
      const size = count < 10 ? 30 : count < 50 ? 38 : 46;
      return L.divIcon({
        html: `<div style="width:${size}px;height:${size}px;display:grid;place-items:center;
                 background:var(--accent-dim);border:2px solid var(--accent);border-radius:50%;
                 color:var(--accent-hi);font-weight:700;font-size:12px;">${count}</div>`,
        className: '', iconSize: [size, size],
      });
    },
  });

  for (const key in ddpGroups) {
    const group = ddpGroups[key];
    const c0 = group[0];
    // keyboard:false — 400+ unnamed dots used to sit in the tab order ahead of every map
    // control. Every crew is reachable by keyboard through the sidebar list instead.
    const marker = L.marker([c0.lat, c0.lng], { icon: makeIcon(group, false), keyboard: false });
    marker.on('click', () => {
      if (handlers.onMarkerClick) handlers.onMarkerClick(crewsUnderDot(rec), key);
    });
    const rec = { marker, crews: group, key };
    // Hover label: which crew(s) this dot is, without having to click it. Built lazily at
    // open time from the crews currently visible at this DDP (filters can hide some).
    marker.bindTooltip(() => markerTip(rec._visCrews || rec.crews), { direction: 'top', offset: [0, -6], className: 'cell-tip' });
    markersByKey[key] = rec;
    group.forEach(c => { crewKeyById[c.id] = key; });
    clusterGroup.addLayer(marker);
  }
  if (!compareLayer) map.addLayer(clusterGroup);   // compare mode replaces the crew dots with its delta layer
}

/* The crews a click on this dot should offer: its own home base, PLUS any other visible
   dot that is both next door on the ground (≤ 400 m) and drawn on top of it at this zoom
   (≤ 5 px). Some home bases are yards apart (FY2026: 4 crews at 43.8836,-117.0055 and 3 more
   72 ft away) — one dot hid the other at every zoom, so those crews could not be opened
   from the map at all. An isolated dot returns its own group unchanged. */
function crewsUnderDot(rec) {
  if (!map || !clusterGroup) return rec.crews;
  const here = rec.marker.getLatLng(), p = map.latLngToContainerPoint(here);
  let out = null;
  for (const k in markersByKey) {
    const o = markersByKey[k];
    if (o === rec || !clusterGroup.hasLayer(o.marker)) continue;
    const ll = o.marker.getLatLng();
    if (Math.abs(ll.lat - here.lat) > 0.01 || Math.abs(ll.lng - here.lng) > 0.01) continue;   // cheap reject
    const q = map.latLngToContainerPoint(ll);
    if (Math.abs(q.x - p.x) > 5 || Math.abs(q.y - p.y) > 5 || map.distance(here, ll) > 400) continue;
    (out || (out = (rec._visCrews || rec.crews).slice())).push(...(o._visCrews || o.crews));
  }
  return out || rec.crews;
}

const escHtml = (v) => String(v).replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]));
function markerTip(crews) {
  const cheapest = crews.reduce((a, b) => (a.rank <= b.rank ? a : b));
  const rate = `$${(+cheapest.rate).toFixed(2)}/hr`;
  if (crews.length === 1) return `<b>${escHtml(cheapest.id)}</b> · ${rate} · rate rank #${cheapest.rank}<br>${escHtml(cheapest.company)}`;
  const companies = new Set(crews.map((c) => c.company)).size;
  return `<b>${crews.length} crews</b> at this home base · from ${rate}<br>${companies === 1 ? escHtml(cheapest.company) : companies + ' companies'} — click to choose`;
}

/* Filter visible markers: visibleIds = Set of crew ids that pass filters.
   A marker shows if any of its crews is visible. */
export function applyFilter(visibleIds) {
  if (!clusterGroup) return;
  clusterGroup.clearLayers();
  const toAdd = [];
  for (const key in markersByKey) {
    const rec = markersByKey[key];
    const visCrews = rec.crews.filter(c => visibleIds.has(c.id));
    if (visCrews.length === 0) continue;
    rec.marker.setIcon(makeIcon(visCrews, key === selectedMarkerKey));
    rec._visCrews = visCrews;
    toAdd.push(rec.marker);
  }
  clusterGroup.addLayers(toAdd);
}

export function setClusterRadius(px, visibleIds) {
  if (!clusterGroup) return;
  map.removeLayer(clusterGroup);
  // markercluster radius is fixed at creation; rebuild the group.
  const groups = {};
  for (const key in markersByKey) groups[key] = markersByKey[key].crews;
  buildMarkers(null, groups, px);
  if (visibleIds) applyFilter(visibleIds);
  if (selectedMarkerKey) highlightCrewKey(selectedMarkerKey);
}

export function highlightCrew(crew) {
  if (!crew) return clearHighlight();
  // Only ring a dot that really holds this crew: after a cluster-radius rebuild the lookup
  // could still point a moved hypothetical at the real-crew dot it once shared.
  const key = crewKeyById[crew.id], rec = markersByKey[key];
  highlightCrewKey(rec && rec.crews.some((c) => c.id === crew.id) ? key : undefined);
}
function highlightCrewKey(key) {
  if (selectedMarkerKey && markersByKey[selectedMarkerKey]) {
    const prev = markersByKey[selectedMarkerKey];
    prev.marker.setIcon(makeIcon(prev._visCrews || prev.crews, false));
    prev.marker.setZIndexOffset(0);
  }
  selectedMarkerKey = key;
  const rec = markersByKey[key];
  if (rec) {
    rec.marker.setIcon(makeIcon(rec._visCrews || rec.crews, true));
    rec.marker.setZIndexOffset(1000);   // the selected dot sits above its neighbours (the CSS z-index on the inner div could not do this)
  }
}
export function clearHighlight() {
  if (selectedMarkerKey && markersByKey[selectedMarkerKey]) {
    const rec = markersByKey[selectedMarkerKey];
    rec.marker.setIcon(makeIcon(rec._visCrews || rec.crews, false));
    rec.marker.setZIndexOffset(0);
  }
  selectedMarkerKey = null;
}

export function flyToCrew(crew) {
  if (!crew) return;
  // A map with no size yet (the instant after boot, or a hidden pane) makes flyTo throw
  // "Invalid LatLng (NaN, NaN)" — which aborted the whole crew selection. Jump instead.
  const sz = map.getSize();
  if (!sz.x || !sz.y) { map.setView([crew.lat, crew.lng], Math.max(map.getZoom(), 8), { animate: false }); return; }
  const z = Math.max(map.getZoom(), 8);
  if (window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches) map.setView([crew.lat, crew.lng], z, { animate: false });
  else map.flyTo([crew.lat, crew.lng], z, { duration: 0.6 });
}
export function panTo(lat, lng) { map.panTo([lat, lng]); }

/* ============================================================
   Incident pin + radius
   ============================================================ */
export function setIncidentPin(lat, lng) {
  if (incidentMarker) map.removeLayer(incidentMarker);
  const icon = L.divIcon({ className: '', html: '<div class="incident-marker"></div>', iconSize: [20, 20], iconAnchor: [10, 18] });
  incidentMarker = L.marker([lat, lng], {
    icon, zIndexOffset: 1000, draggable: true, keyboard: false,
    title: 'Incident pin — drag to move it', alt: 'Incident pin',
  }).addTo(map);
  // Dragging the pin is the direct way to try another location: re-rank where it lands.
  incidentMarker.on('dragend', () => {
    const ll = incidentMarker.getLatLng();
    if (handlers.onIncidentDrag) handlers.onIncidentDrag(ll.lat, ll.lng);
  });
}
export function clearIncidentPin() {
  if (incidentMarker) { map.removeLayer(incidentMarker); incidentMarker = null; }
  if (incidentCircle) { map.removeLayer(incidentCircle); incidentCircle = null; }
}
export function setIncidentRadius(lat, lng, miles) {
  if (incidentCircle) { map.removeLayer(incidentCircle); incidentCircle = null; }
  if (!miles || miles <= 0) return;
  incidentCircle = L.circle([lat, lng], {
    radius: miles * 1609.34, color: '#f59e0b', weight: 1.5, opacity: 0.7,
    fillColor: '#f59e0b', fillOpacity: 0.06,
    interactive: false,   // like the zone-analysis ring: never block cell tooltips / zone + map clicks beneath it
  }).addTo(map);
}

/* ============================================================
   Competitive-radius circle (zone analysis)
   ============================================================ */
// Distinct violet dashed disc (ported from vol9) centered on the analyzed crew.
// Kept separate from the amber incidentCircle so the two never conflict.
export function setRadiusCircle(lat, lng, miles) {
  if (radiusCircle) { map.removeLayer(radiusCircle); radiusCircle = null; }
  if (!miles || miles <= 0) return;
  radiusCircle = L.circle([lat, lng], {
    radius: miles * 1609.34,
    color: '#a78bfa', weight: 2, opacity: 0.9, dashArray: '6,4',
    fillColor: '#a78bfa', fillOpacity: 0.06, interactive: false,
  }).addTo(map);
}
export function clearRadiusCircle() {
  if (radiusCircle) { map.removeLayer(radiusCircle); radiusCircle = null; }
}

/* ============================================================
   Hypothetical DDL crew marker
   Distinct violet "H" pin for the user-placed what-if crew. Clickable so it can
   be selected and analyzed like any other crew (routes to onHypoMarkerClick).
   ============================================================ */
export function setHypoPin(lat, lng) {
  if (hypoMarker) map.removeLayer(hypoMarker);
  const icon = L.divIcon({ className: '', html: '<div class="hypo-marker">H</div>', iconSize: [22, 22], iconAnchor: [11, 11] });
  hypoMarker = L.marker([lat, lng], { icon, zIndexOffset: 1100, title: 'Test crew (hypothetical) — click to open its panel', alt: 'Test crew' }).addTo(map);
  hypoMarker.on('click', (e) => {
    L.DomEvent.stopPropagation(e);
    if (handlers.onHypoMarkerClick) handlers.onHypoMarkerClick();
  });
}
/* "Only analyzed crews" in Coverage hides the test crew's pin when it is not in the analysis. */
export function setHypoPinHidden(hidden) {
  if (!hypoMarker || !hypoMarker._icon) return;
  hypoMarker._icon.style.display = hidden ? 'none' : '';
}
export function clearHypoPin() {
  if (hypoMarker) { map.removeLayer(hypoMarker); hypoMarker = null; }
}

/* ============================================================
   Crosshair cursor
   ============================================================ */
export function setCrosshair(on) {
  const wrap = document.querySelector('.map-wrap');
  if (wrap) wrap.classList.toggle('crosshair', !!on);
}

/* ============================================================
   Zone overlay (geojson)
   ============================================================ */
// Render the zone overlay. `keyOf(props)` groups features (DispUnitID in dispatch
// mode, GACCAbbreviation in GACC mode) and `statsFor(key)` returns popup stats for
// a key. Several features can share a key (a GACC dissolves many dispatch zones):
// they share one style, hover/active highlight as a unit, and click reports the key.
// Render the zone overlay. `keyOf(props)` groups features (DispUnitID in dispatch
// mode; GACCAbbreviation in GACC mode, where each feature is already one dissolved
// region) and `statsFor(key)` returns popup stats. Features sharing a key highlight
// as a unit and click reports the key.
export function showZones(geojson, { keyOf, statsFor, styleOf = null }) {
  if (zoneLayer) return;
  zonesByKey = {};
  activeZoneKey = null;
  zoneStyleOf = styleOf;            // IMSR-LIVE (removable): null in normal use
  zoneStatsOf = statsFor;
  zoneLayer = L.geoJSON(geojson, {
    style(feature) {
      return baseStyleFor(keyOf(feature.properties));
    },
    onEachFeature(feature, layer) {
      const key = keyOf(feature.properties);
      (zonesByKey[key] ||= []).push(layer);
      const stats = statsFor(key);
      const restStyle = () => baseStyleFor(key);
      layer.on('mouseover', () => { if (key !== activeZoneKey) setKeyStyle(key, ZONE_STYLE.hover); });
      layer.on('mouseout',  () => { if (key !== activeZoneKey) setKeyStyle(key, restStyle()); });
      layer.on('click', (e) => {
        L.DomEvent.stopPropagation(e);
        // e.latlng goes along: zone polygons blanket the whole US, so while the user is
        // dropping an incident / placing the hypo the UI must treat this as a map click.
        if (handlers.onZoneClick) handlers.onZoneClick(feature.properties, stats, layer, key, e.latlng);
      });
    },
  }).addTo(map);
  zoneLayer.bringToBack();
}
function setKeyStyle(key, style) {
  (zonesByKey[key] || []).forEach(l => l.setStyle(style));
}
export function hideZones() {
  if (zoneLayer) { map.removeLayer(zoneLayer); zoneLayer = null; activeZoneKey = null; zonesByKey = {}; }
  zoneStyleOf = null; zoneStatsOf = null;   // IMSR-LIVE (removable)
}
export function setActiveZone(key) {
  // Deselect to the zone's TRUE base style via baseStyleFor: ZONE_STYLE.empty for a
  // no-crew zone, ZONE_STYLE.default for a populated one, plus any IMSR PL tint. The
  // old hardcoded ZONE_STYLE.default repainted empty zones as populated (blue fill +
  // a lingering dash) after a select→deselect. baseStyleFor with no styleOf returns
  // exactly ZONE_STYLE.default for populated zones, so populated behavior is unchanged.
  if (activeZoneKey) setKeyStyle(activeZoneKey, baseStyleFor(activeZoneKey));
  if (zonesByKey[key]) { setKeyStyle(key, ZONE_STYLE.active); activeZoneKey = key; }
}
// Open at the clicked point (latlng) — without it Leaflet opens at the polygon's centre
// and auto-pans the map there, which for a GACC region can be hundreds of miles away.
export function bindZonePopup(layer, html, latlng = null) {
  layer.bindPopup(html, { className: 'zone-popup', maxWidth: 280 });
  if (latlng) layer.openPopup(latlng); else layer.openPopup();
}

/* ============================================================
   Moat overlay
   ============================================================ */
// Five-stop gradient: deep-red → orange → amber → lime → emerald.
// score: 0..1 from bandScore() — 1 = comfortably in top-10, 0 = outside top-20+.
function bandMoatRGB(score) {
  const s = clamp(score, 0, 1);
  const stops = [
    [220,  38,  38],  // 0.00  deep red   — outside useful band
    [249, 115,  22],  // 0.25  orange      — just outside top-20
    [234, 179,   8],  // 0.50  amber       — at top-20 boundary
    [132, 204,  22],  // 0.75  lime        — inside top-10, competitive
    [ 16, 185, 129],  // 1.00  emerald     — comfortably in top-10
  ];
  const t = s * (stops.length - 1);
  const i = Math.min(Math.floor(t), stops.length - 2);
  const u = t - i;
  const [r1, g1, b1] = stops[i], [r2, g2, b2] = stops[i + 1];
  return [lerp(r1, r2, u), lerp(g1, g2, u), lerp(b1, b2, u)];
}
function bandMoatColor(score) {
  const [r, g, b] = bandMoatRGB(score);
  return { color: rgb(r, g, b), opacity: MOAT_CONFIG.fillOpacity };
}
// Text band for the hover; cutoffs track bandScore so the words match the fill
// color (bandScore fades to 0 by rank 40 — past which the cell is red, "outside").
function bandBucket(rank) {
  if (rank <= 5)  return 'top-5 — strong';
  if (rank <= 10) return 'top-10 — competitive';
  if (rank <= 20) return 'top-20 — marginal';
  if (rank <= 40) return 'rank 21–40 — fading';
  return 'rank 40+ — outside useful band';
}

// Frame the crew's competitive disc so the moat fills the view (a continental
// view would show a tiny green core lost in red).
export function focusMoat(crew) {
  if (!crew || !map) return;
  const pad = 1.08, r = MOAT_CONFIG.maxRadius;
  const dLat = (r / 69) * pad;
  const dLng = (r / (69 * Math.cos(crew.lat * Math.PI / 180))) * pad;
  map.fitBounds([[crew.lat - dLat, crew.lng - dLng], [crew.lat + dLat, crew.lng + dLng]], { animate: true });
}

export function showMoat(selectedCrew, allCrews, plKey, { onProgress, onDone, focus = true } = {}) {
  cancelOverlayJob();
  clearOverlayCells();
  // Frame the disc when the moat is switched on or moves to another crew — NOT on a
  // recompute for a PL / intensity / hypothetical change, which used to snap the view back
  // every time and made it impossible to watch one area across settings.
  if (focus) focusMoat(selectedCrew);
  // Cache key includes the fine-tune slider so changing it never serves stale cells.
  const cacheKey = `${STATE.year}|${selectedCrew.id}|${plKey}|${STATE.plSlider}`;
  if (moatCache[cacheKey]) {
    drawCells(moatCache[cacheKey]);
    lastMoatRun = { cacheKey, crewId: selectedCrew.id, cells: moatCache[cacheKey] };
    onDone && onDone();
    return;
  }

  const keepFraction = effectiveKeepFraction(plKey);
  const step = MOAT_CONFIG.cellDegrees;
  const plLabel = keepLabel(keepFraction);   // the EFFECTIVE availability (preset × intensity, or sit-rep) — not the preset's own text
  // Source cells from the shared land-masked lattice so the single-crew moat cuts
  // off at the coastline / Canada-Mexico border, matching the company coverage moat.
  const cells = moatLatticePoints(selectedCrew, MOAT_CONFIG, { landMask: true });
  const computed = [];
  overlayJob = runChunked(cells, ([lat, lng]) => {
    const ro = computeRankAtPoint(selectedCrew, lat, lng, allCrews, keepFraction);
    const { color, opacity } = bandMoatColor(bandScore(ro.rank));
    const tip =
      `<b>${escHtml(selectedCrew.id)}</b> · rank <b>#${ro.rank}</b> of ${ro.fieldSize} · ${plLabel}<br>` +
      `<span style="opacity:.9">${bandBucket(ro.rank)}</span><br>` +
      `${escHtml(selectedCrew.id)} cost: ${money(ro.myCost)}<br>` +
      (ro.bestComp
        ? `Cheapest competitor: <b>${escHtml(ro.bestComp.id)}</b> @ $${(+ro.bestComp.rate).toFixed(2)}/hr · ${money(ro.bestCompCost)}`
        : `No competitors at this PL`);
    const rect = drawRect(lat, lng, step, color, opacity, tip);
    // `rank` rides along as display metadata (already computed above) so the
    // legend can fold an area score and the pin-diff can join runs by cell.
    computed.push({ lat, lng, step, color, opacity, tip, rank: ro.rank });
    if (rect) overlayCells.addLayer(rect);
  }, {
    chunk: 40,
    onProgress,
    onDone() {
      moatCache[cacheKey] = computed;
      // Keep the cache bounded (one entry per crew × PL × intensity visited, ~650 cells each):
      // drop the oldest beyond 24.
      const keys = Object.keys(moatCache);
      for (let i = 0; i < keys.length - 24; i++) delete moatCache[keys[i]];
      lastMoatRun = { cacheKey, crewId: selectedCrew.id, cells: computed };
      onDone && onDone();
    },
  });
}

/* ---------- Pinned-moat diff (Wave 2) — pure re-rendering ----------
   Joins two ALREADY-COMPUTED moat runs on the shared cell lattice and colors
   each shared cell by the change in engine rank. No recomputation: both inputs
   are the cached cell arrays showMoat produced. The palette is a deliberate
   blue↔orange lane (NOT the moat red→emerald) so a delta can never be misread
   as a strength level. */
let lastMoatRun = null;   // { cacheKey, crewId, cells } — the currently drawn moat
export function getLastMoatRun() { return lastMoatRun; }

export function showMoatDiff(pinCells, curCells, labels = {}) {
  cancelOverlayJob();
  clearOverlayCells();
  const step = MOAT_CONFIG.cellDegrees;
  const key = (c) => `${c.lat.toFixed(4)},${c.lng.toFixed(4)}`;
  const pinBy = new Map();
  for (const c of pinCells) if (c.rank != null) pinBy.set(key(c), c);
  let shared = 0;
  const SKY = [14, 165, 233], ORANGE = [234, 88, 12], SLATE = [148, 163, 184];
  for (const c of curCells) {
    if (c.rank == null) continue;
    const p = pinBy.get(key(c));
    if (!p) continue;
    shared++;
    const d = c.rank - p.rank;              // + = rank number grew = WORSE now
    let color;
    if (d === 0) color = rgb(...SLATE);
    else {
      const to = d < 0 ? SKY : ORANGE;      // improved → sky, worse → orange
      const t = clamp(Math.abs(d) / 20, 0.18, 1);
      color = rgb(lerp(SLATE[0], to[0], t), lerp(SLATE[1], to[1], t), lerp(SLATE[2], to[2], t));
    }
    const tip =
      `<b>${labels.pin || 'pinned'}</b>: rank #${p.rank}<br>` +
      `<b>${labels.cur || 'current'}</b>: rank #${c.rank}<br>` +
      (d === 0 ? 'unchanged' : `Δrank ${d > 0 ? '+' : ''}${d} — ${d < 0 ? 'better' : 'worse'} now`);
    const rect = drawRect(c.lat, c.lng, step, color, MOAT_CONFIG.fillOpacity, tip);
    if (rect) overlayCells.addLayer(rect);
  }
  return { shared, onlyPin: pinBy.size - shared, onlyCur: curCells.length - shared };
}

/* Area-basis footprint score for the coverage legend (Wave 2): Σ best band
   score over the unioned cells — companyScore's best-per-cell accounting,
   folded from the coverage cache. Display fold only; nothing is recomputed. */
/* Cell counts for the coverage legend (2026-11-30): how many map cells within reach have a
   selected crew in the top 20 / top 10, and — for two companies — which side holds them.
   Plain counts of equal-sized cells; no demand weighting. */
export function coverageCellTally(selectedCrews, plKey, groupOf = null) {
  const perCrew = selectedCrews.map((c) => ({ crew: c, cells: coverageCache[coverageKey(c.id, plKey)] || [] }));
  const t = { reach: 0, top20: 0, top10: 0, a: 0, b: 0, both: 0 };
  for (const agg of aggregateCoverageCells(perCrew).values()) {
    t.reach++;
    const best = Math.min(...agg.crews.map((c) => c.rank));
    if (best <= MOAT_CONFIG.bandOuter) t.top20++;
    if (best <= MOAT_CONFIG.bandTop) t.top10++;
    if (groupOf) { const k = classifyDuoCell(agg, groupOf).category; if (k !== 'neither') t[k]++; }
  }
  return t;
}

export function coverageAreaScore(selectedCrews, plKey) {
  const perCrew = selectedCrews.map((c) => ({ crew: c, cells: coverageCache[coverageKey(c.id, plKey)] || [] }));
  let total = 0, cells = 0;
  for (const agg of aggregateCoverageCells(perCrew).values()) { total += agg.best; cells++; }
  return { total, cells };
}

/* ============================================================
   External-threat cushion overlay (Phase 1, Step 2) — ADDITIVE.
   Draws PRECOMPUTED cushion cells (cushion.js does every number;
   ui.js drives the chunked compute). Rendering only: a continuous
   warm→cool ramp over cushion $/day — thin = warm/alarming,
   thick = cool/safe — with stops anchored to the user's thin
   threshold T so the legend breakpoints and the fill agree.
     ≤ $0 (contested/underwater)  deep red
     0 → T                        red → amber
     T → 2T                       amber → lime
     2T → 4T                      lime → teal
     ≥ 4T                         sky (safest)
   ============================================================ */
const CUSHION_STOPS = [
  [0, [220, 38, 38]],   // red — contested edge
  [1, [245, 158, 11]],  // amber — at the thin threshold
  [2, [132, 204, 22]],  // lime
  [4, [20, 184, 166]],  // teal
  [6, [14, 165, 233]],  // sky — cap (values ≥ 4T..6T read cool)
];
export function cushionRGB(perDay, thinPerDay) {
  const x = Math.max(0, Math.min(6, perDay / thinPerDay)); // in threshold units
  let lo = CUSHION_STOPS[0], hi = CUSHION_STOPS[CUSHION_STOPS.length - 1];
  for (let i = 1; i < CUSHION_STOPS.length; i++) {
    if (x <= CUSHION_STOPS[i][0]) { lo = CUSHION_STOPS[i - 1]; hi = CUSHION_STOPS[i]; break; }
  }
  const t = hi[0] === lo[0] ? 0 : (x - lo[0]) / (hi[0] - lo[0]);
  return [lerp(lo[1][0], hi[1][0], t), lerp(lo[1][1], hi[1][1], t), lerp(lo[1][2], hi[1][2], t)];
}
const perDayMoney = (n) => (n < 0 ? '−' : '') + '$' + Math.abs(Math.round(n)).toLocaleString() + '/day';

export function showCushionCells(subject, cells, thinPerDay) {
  cancelOverlayJob();
  clearOverlayCells();
  focusMoat(subject);
  const step = MOAT_CONFIG.cellDegrees;
  for (const c of cells) {
    let color, tip;
    if (c.cushionPerDay == null) {
      color = rgb(148, 163, 184); // slate — no external competitor at this PL
      tip = `<b>${subject.id}</b> · rank <b>#${c.rank}</b><br>No crew from another company is available here — no cost gap to measure`;
    } else {
      const [r, g, b] = cushionRGB(c.cushionPerDay, thinPerDay);
      color = rgb(r, g, b);
      tip =
        `<b>${subject.id}</b> · rank <b>#${c.rank}</b><br>` +
        `Cost gap to the cheapest other-company crew: <b>${perDayMoney(c.cushionPerDay)}</b>` +
        (c.contested ? ' · <b>contested</b>' : c.cushionPerDay < 0 ? ' · external already cheaper' : '') + '<br>' +
        `Best external: <b>${c.bestExternal.id}</b> @ $${(+c.bestExternal.rate).toFixed(2)}/hr` +
        (c.siblingAdjacent ? '<br><span style="opacity:.85">sibling holds the adjacent position</span>' : '');
    }
    const rect = drawRect(c.lat, c.lng, step, color, MOAT_CONFIG.fillOpacity, tip);
    if (rect) overlayCells.addLayer(rect);
  }
}

/* ============================================================
   Rate-sweep layers (Phase 1, Step 3) — ADDITIVE, rendering only.
   All classification comes precomputed from sweep.js (the single
   shared R/A/G implementation); this block just fills rectangles.
   ============================================================ */
const SWEEP_FATE_TIP = {
  retained:  'retained — still held at this rate',
  inherited: 'inherited — a sibling holds the band here',
  lost:      'lost — ceded to an external competitor',
  gained:    'gained — newly held at this rate',
};

/* R/A/G diff of one swept rate vs the current rate. `fates` from
   sweep.js classifyFates; `fateColors` from sweep.js FATE_COLORS. */
export function showSweepFates(subject, fates, fateColors, rateLabel) {
  cancelOverlayJob();
  clearOverlayCells();
  const step = MOAT_CONFIG.cellDegrees;
  for (const f of fates) {
    const [r, g, b] = fateColors[f.fate];
    const who = f.fate === 'inherited' ? `<br>Inheritor: <b>${f.inheritor}</b>`
      : f.fate === 'lost' && f.winner ? `<br>Cell winner: <b>${f.winner}</b>` : '';
    const tip =
      `<b>${subject.id}</b> · ${rateLabel}<br>` +
      `<b>${SWEEP_FATE_TIP[f.fate]}</b><br>` +
      `rank #${f.rankBefore} → #${f.rankAfter}${who}`;
    const rect = drawRect(f.lat, f.lng, step, rgb(r, g, b), MOAT_CONFIG.fillOpacity, tip);
    if (rect) overlayCells.addLayer(rect);
  }
}

/* Lose-rate surface (the isochrone view): each baseline-held cell
   colored by the rate at which the subject loses it — equal-color
   bands are the rate isochrones. Warm = lost early (fragile),
   cool = held through the swept grid. Amber-tinted border cells that
   a sibling inherits keep their surface color; the tip says so. */
export function showLoseRateSurface(subject, surface, gridMin, gridMax) {
  cancelOverlayJob();
  clearOverlayCells();
  const step = MOAT_CONFIG.cellDegrees;
  const span = Math.max(1e-9, gridMax - gridMin);
  for (const c of surface) {
    let color, tip;
    if (c.lostAtRate == null) {
      color = rgb(14, 165, 233); // sky — held through the whole grid
      tip = `<b>${escHtml(subject.id)}</b> · held through $${gridMax.toFixed(2)}/hr (top of swept grid)`;
    } else {
      const t = Math.max(0, Math.min(1, (c.lostAtRate - gridMin) / span));
      // warm→cool: red (lost immediately) → amber → lime → teal
      const stops = [[220, 38, 38], [245, 158, 11], [132, 204, 22], [20, 184, 166]];
      const x = t * (stops.length - 1), i = Math.min(stops.length - 2, Math.floor(x)), u = x - i;
      color = rgb(
        lerp(stops[i][0], stops[i + 1][0], u),
        lerp(stops[i][1], stops[i + 1][1], u),
        lerp(stops[i][2], stops[i + 1][2], u));
      const after = c.fate === 'inherited'
        ? `then <b>inherited</b> by ${escHtml(c.inheritor)}` : `then <b>lost</b>${c.winner ? ' — cell winner ' + escHtml(c.winner) : ''}`;
      tip = `<b>${escHtml(subject.id)}</b> · held to <b>$${(c.heldToRate ?? c.lostAtRate).toFixed(2)}/hr</b>, ${after}`;
    }
    const rect = drawRect(c.lat, c.lng, step, color, MOAT_CONFIG.fillOpacity, tip);
    if (rect) overlayCells.addLayer(rect);
  }
}

/* Flash a cliff's ceded region (panel hover ↔ map linkage). Uses its
   own pane-less group so it never disturbs the sweep layer below. */
let sweepHighlight = null;
export function highlightSweepCells(cellList) {
  clearSweepHighlight();
  if (!map) return;
  if (!sweepHighlight) sweepHighlight = L.layerGroup().addTo(map);
  const step = MOAT_CONFIG.cellDegrees;
  for (const c of cellList) {
    L.rectangle(
      [[c.lat - step / 2, c.lng - step / 2], [c.lat + step / 2, c.lng + step / 2]],
      { stroke: true, color: '#ffffff', weight: 2, fill: true, fillColor: '#ffffff', fillOpacity: 0.35, interactive: false },
    ).addTo(sweepHighlight);
  }
}
export function clearSweepHighlight() { if (sweepHighlight) sweepHighlight.clearLayers(); }
export function sweepHighlightCount() { return sweepHighlight ? sweepHighlight.getLayers().length : 0; }

/* Company audit map (third pass): every cell where at least one crew of the company ranks
   top-20, coloured by HOW MANY of its crews do (1 = only one crew: emerald; 2+ = shared:
   amber, deeper with more crews). Hovering a row outlines that crew's own cells: its unique
   cells and its shared cells, the same sets the row's numbers count. */
let auditLayer = null, auditHi = null;
export const AUDIT_COLORS = { unique: '#10b981', shared: '#f59e0b' };
export function showAuditCells(cells) {
  clearAuditCells();
  if (!map) return;
  auditLayer = L.layerGroup().addTo(map);
  const step = MOAT_CONFIG.cellDegrees;
  for (const c of cells) {
    const shared = c.n >= 2;
    L.rectangle([[c.lat - step / 2, c.lng - step / 2], [c.lat + step / 2, c.lng + step / 2]], {
      stroke: false, interactive: false,
      fillColor: shared ? AUDIT_COLORS.shared : AUDIT_COLORS.unique,
      fillOpacity: shared ? Math.min(0.62, 0.3 + 0.08 * (c.n - 2)) : 0.42,
    }).addTo(auditLayer);
  }
}
export function highlightAuditCrew(uniqueCells, sharedCells) {
  clearAuditHighlight();
  if (!map) return;
  if (!auditHi) auditHi = L.layerGroup().addTo(map);
  const step = MOAT_CONFIG.cellDegrees;
  const draw = (c, color, dash) => L.rectangle([[c.lat - step / 2, c.lng - step / 2], [c.lat + step / 2, c.lng + step / 2]], {
    interactive: false, color, weight: 2, opacity: 0.95, dashArray: dash, fill: true, fillColor: color, fillOpacity: 0.18,
  }).addTo(auditHi);
  for (const c of uniqueCells) draw(c, '#047857', null);
  for (const c of sharedCells) draw(c, '#b45309', '3 2');
}
export function clearAuditHighlight() { if (auditHi) auditHi.clearLayers(); }
export function clearAuditCells() {
  clearAuditHighlight();
  if (auditLayer) { auditLayer.remove(); auditLayer = null; }
}
export function auditCellCount() { return auditLayer ? auditLayer.getLayers().length : 0; }
export function auditHighlightCount() { return auditHi ? auditHi.getLayers().length : 0; }

/* ============================================================
   Company coverage overlay (company-wide moat)
   Runs the normal single-crew moat for each selected crew (rank vs the full field
   → band score), then UNIONS them: every cell takes the best (max) band score
   across the crews, colored with the same red→emerald moat gradient. The result is
   one "company-wide moat" with corridors of green wherever at least one crew is
   competitive. Per-crew moats are cached (keyed crew|pl|slider) so toggling crews
   re-unions instantly and only newly-needed crews compute.
   ============================================================ */
// A coverage footprint depends on the WHOLE selected (exempt) set, not just its own
// crew — deselecting any crew rebuilds the field for every other crew (see
// coverageCompetitiveField). So the cache is keyed by a signature of the selection,
// set by showCoverage before any key is built. Without this, a footprint computed for
// one selection would be wrongly reused after the user toggles a crew.
let coverageSelectionSig = '';
const coverageKey = (crewId, plKey) => `${STATE.year}|${crewId}|${plKey}|${STATE.plSlider}|${coverageSelectionSig}`;
// Coverage union uses a larger reach than the single-crew moat (so the map extends
// until advantage fades) at the same cell size, with cells clipped to US land.
const coverageCfg = { cellDegrees: MOAT_CONFIG.cellDegrees, maxRadius: MOAT_CONFIG.coverageRadius };

// Fit the map to the selected crews' DDPs (padded). Fallback for when no cells were
// drawn (no crews) — the multi-crew analog of focusMoat().
function focusCoverage(crews) {
  if (!crews.length || !map) return;
  const lats = crews.map((c) => c.lat), lngs = crews.map((c) => c.lng);
  const pad = 0.6;
  map.fitBounds(
    [[Math.min(...lats) - pad, Math.min(...lngs) - pad], [Math.max(...lats) + pad, Math.max(...lngs) + pad]],
    { animate: true, padding: [20, 20] },
  );
}

// Hover readout for a unioned cell: which selected crews are competitive here
// (top-20), best first, plus how many crews reach this cell at all.
function coverageTip(agg) {
  const comp = agg.crews.filter((c) => c.rank <= MOAT_CONFIG.bandOuter).sort((a, b) => a.rank - b.rank);
  if (!comp.length) {
    const n = agg.crews.length;
    return `No selected crew is competitive here<br><span style="opacity:.7">${n} crew${n === 1 ? '' : 's'} in range, all ranked &gt;20</span>`;
  }
  const head = `<b>${comp.length}</b> of ${agg.crews.length} selected crew${agg.crews.length === 1 ? '' : 's'} competitive here`;
  const lines = comp.slice(0, 8).map((c) => `<b>${c.id}</b> · #${c.rank} · ${bandBucket(c.rank)}`).join('<br>');
  const more = comp.length > 8 ? `<br><span style="opacity:.7">+${comp.length - 8} more…</span>` : '';
  return `${head}<br>${lines}${more}`;
}

/* ---- Two-company coloring. The union math is unchanged (same per-crew moats,
   same aggregate). `both` / `neither` cells render with the EXACT single-crew moat
   gradient (bandMoatColor(agg.best)), so the overlay still reads as the moat first.
   Only one-sided cells diverge: the moat gradient at the competitive company's own
   rank-band strength, tinted toward that company's hue.

   companyBlendColor reuses the single-company rank-band qualifier (bandScore →
   top-10 / top-20) via the strengths from classifyDuoCell. The tint LEVEL is:
     strong (full hue): company top-10  AND opponent has no lurking presence
     medium:            exactly one of {company top-10, opponent absent} holds
     soft:              company only top-20 (marginal) and opponent is lurking
   so company hues read as modulations of the moat palette, not flat ownership blocks. */
const DUO_TOP10 = bandScore(MOAT_CONFIG.bandTop); // moat strength at the top-10 boundary
function duoTintFraction(strength, opponentStrength) {
  const t = MOAT_CONFIG.duoTint;
  const top10 = strength >= DUO_TOP10;                       // company comfortably competitive
  const oppAbsent = opponentStrength < t.opponentPresent;    // opponent not lurking near the band
  if (top10 && oppAbsent) return t.strong;
  if (top10 || oppAbsent) return t.medium;
  return t.soft;
}
function companyBlendColor(company, strength, opponentStrength) {
  const base = bandMoatRGB(strength);                        // moat gradient at this strength
  const hue = MOAT_CONFIG.duoColors[company === 'A' ? 'a' : 'b'];
  const f = duoTintFraction(strength, opponentStrength);
  return {
    color: rgb(lerp(base[0], hue[0], f), lerp(base[1], hue[1], f), lerp(base[2], hue[2], f)),
    opacity: MOAT_CONFIG.fillOpacity,
  };
}

// Hover readout for a two-company cell: the case (both / one-sided / neither) plus
// the competitive crews here, each tagged with its company name.
function coverageDuoTip(agg, render, cls) {
  const { groupOf, labels = {} } = render;
  const nameA = escHtml(labels.A || 'Company A'), nameB = escHtml(labels.B || 'Company B');
  const nameFor = (g) => (g === 'A' ? nameA : g === 'B' ? nameB : '—');
  const head = { both: 'Both companies competitive here', a: `${nameA} only`, b: `${nameB} only`, neither: 'Neither company competitive here' }[cls.category];
  const comp = agg.crews.filter((c) => c.rank <= MOAT_CONFIG.bandOuter).sort((a, b) => a.rank - b.rank);
  if (!comp.length) {
    const n = agg.crews.length;
    return `<b>${head}</b><br><span style="opacity:.7">${n} crew${n === 1 ? '' : 's'} in range, all ranked &gt;${MOAT_CONFIG.bandOuter}</span>`;
  }
  const lines = comp.slice(0, 8).map((c) => `<b>${escHtml(c.id)}</b> · #${c.rank} · ${nameFor(groupOf(c.id))}`).join('<br>');
  const more = comp.length > 8 ? `<br><span style="opacity:.7">+${comp.length - 8} more…</span>` : '';
  return `<b>${head}</b><br>${lines}${more}`;
}

// Union the cached per-crew moats and draw one layer. Single-company: the best-band
// red→emerald gradient (unchanged). Two-company (render.duo): the four discrete
// presence colors. Returns the drawn cells' lat/lng bounds (or null if none).
function drawCoverage(selectedCrews, plKey, render = {}) {
  clearOverlayCells();
  clearCoverageHighlight();
  const perCrew = selectedCrews.map((c) => ({ crew: c, cells: coverageCache[coverageKey(c.id, plKey)] || [] }));
  const byCell = aggregateCoverageCells(perCrew);
  const duo = render.duo && typeof render.groupOf === 'function';
  let minLat = Infinity, maxLat = -Infinity, minLng = Infinity, maxLng = -Infinity, n = 0;
  for (const agg of byCell.values()) {
    let color, opacity, tip;
    if (duo) {
      const cls = classifyDuoCell(agg, render.groupOf);
      if (cls.category === 'a' || cls.category === 'b') {
        // One-sided: tint the moat gradient toward the competitive company's hue.
        const company = cls.category === 'a' ? 'A' : 'B';
        const strength = company === 'A' ? cls.strengthA : cls.strengthB;
        const oppStrength = company === 'A' ? cls.strengthB : cls.strengthA;
        ({ color, opacity } = companyBlendColor(company, strength, oppStrength));
      } else {
        // both / neither: the plain single-crew moat gradient (no company tint).
        ({ color, opacity } = bandMoatColor(agg.best));
      }
      tip = coverageDuoTip(agg, render, cls);
    } else {
      ({ color, opacity } = bandMoatColor(agg.best)); // same gradient as the single-crew moat
      tip = coverageTip(agg);
    }
    const rect = drawRect(agg.lat, agg.lng, MOAT_CONFIG.cellDegrees, color, opacity, tip);
    if (rect) overlayCells.addLayer(rect);
    minLat = Math.min(minLat, agg.lat); maxLat = Math.max(maxLat, agg.lat);
    minLng = Math.min(minLng, agg.lng); maxLng = Math.max(maxLng, agg.lng); n++;
  }
  if (!n) return null;
  const h = MOAT_CONFIG.cellDegrees / 2; // include the cell extent (centers → edges)
  return [[minLat - h, minLng - h], [maxLat + h, maxLng + h]];
}

/* ---- Hover highlight: light up where ONE crew is competitive (its own moat's
   top-20 area) on a pane above the unioned cells, so you can attribute a corridor
   to a specific crew. ---- */
export function highlightCoverageCrew(crewId, plKey) {
  clearCoverageHighlight();
  const cells = coverageCache[coverageKey(crewId, plKey)];
  if (!cells || !cells.length || !map) return;
  const step = MOAT_CONFIG.cellDegrees;
  for (const c of cells) {
    if (c.rank > MOAT_CONFIG.bandOuter) continue; // only where THIS crew is competitive (top-20)
    L.rectangle(
      [[c.lat - step / 2, c.lng - step / 2], [c.lat + step / 2, c.lng + step / 2]],
      { renderer: coverageHighlightRenderer, stroke: false,
        fillColor: '#ffffff', fillOpacity: c.rank <= MOAT_CONFIG.bandTop ? 0.5 : 0.25, interactive: false },
    ).addTo(coverageHighlight);
  }
}
export function clearCoverageHighlight() { if (coverageHighlight) coverageHighlight.clearLayers(); }

export function showCoverage(selectedCrews, allCrews, plKey, { onProgress, onDone, groupOf, duo, labels, fit = true } = {}) {
  cancelOverlayJob();
  clearOverlayCells();
  if (!selectedCrews.length) { onDone && onDone({ crews: 0, cells: 0 }); return; }
  const keepFraction = effectiveKeepFraction(plKey);
  const render = { groupOf, duo, labels }; // two-company coloring context (ignored when !duo)

  // The ONE competitive field for the whole union: the SELECTED crews are the exempt
  // subject set (always available) and every NON-selected crew is an external
  // competitor thinned by PL. So `selected set === exemption set === coverage set` —
  // deselecting a crew drops it out of the exempt set into the thinnable field with no
  // same-company protection and no dependence on the full company roster. The field is
  // point-independent (global thinning), so build it once; the per-cell rank then runs
  // the shared moat math over it with no further thinning (keep = 1).
  const field = coverageCompetitiveField(selectedCrews, allCrews, keepFraction);
  // Two companies (2026-11-30): each company is ranked over ITS OWN field — its crews
  // exempt, the other company's crews thinned like any competitor. Exempting both sides at
  // once made each company's rival immune to the availability scenario, so at PL3 Torres
  // vs Alta Pacific showed 243 top-20 cells for T2C239 where the single-company view (and
  // the Planner) showed 599. Now a company's footprint is the same here as when it is
  // shown alone.
  const fieldByGroup = {};
  if (duo && groupOf) {
    for (const g of ['A', 'B']) {
      const side = selectedCrews.filter((c) => groupOf(c.id) === g);
      if (side.length) fieldByGroup[g] = coverageCompetitiveField(side, allCrews, keepFraction);
    }
  }
  const fieldFor = (crew) => (duo && groupOf && fieldByGroup[groupOf(crew.id)]) || field;

  // Footprints depend on the whole exempt set, so cache them per selection: re-key by a
  // selection signature and drop stale footprints when the selection changes (toggling
  // any crew rebuilds the field — and thus the rank — for every other crew).
  const sideOf = (c) => (duo && groupOf ? ':' + (groupOf(c.id) || '-') : '');
  const sig = selectedCrews.map((c) => c.id + sideOf(c)).sort().join(',');
  if (sig !== coverageSelectionSig) { for (const k in coverageCache) delete coverageCache[k]; coverageSelectionSig = sig; }

  // Only crews without a cached footprint (for this pl|slider|selection) need computing.
  // Keys are fixed NOW: the job must store its footprints under the settings it was
  // computed with, never under whatever the live state happens to be when it finishes.
  const keyAtStart = new Map(selectedCrews.map((c) => [c.id, coverageKey(c.id, plKey)]));
  const need = selectedCrews.filter((c) => !coverageCache[keyAtStart.get(c.id)]);
  const acc = new Map();
  need.forEach((c) => acc.set(c.id, []));
  const work = [];
  for (const crew of need)
    for (const [lat, lng] of moatLatticePoints(crew, coverageCfg, { landMask: true })) work.push({ crew, lat, lng });

  const finish = () => {
    need.forEach((c) => { coverageCache[keyAtStart.get(c.id)] = acc.get(c.id); });
    const bounds = drawCoverage(selectedCrews, plKey, render);
    // Frame the actual footprint (full competitive reach); if it's empty, at least
    // frame the selected crews so the user sees where coverage is missing.
    // …when the view was asked to follow (overlay switched on / company changed). Ticking
    // one crew or moving the PL must not throw the map back to the whole footprint.
    if (fit) {
      if (bounds && map) map.fitBounds(bounds, { animate: true, padding: [30, 30] });
      else focusCoverage(selectedCrews);
    }
    onDone && onDone({ crews: selectedCrews.length, cells: overlayCells.getLayers().length });
  };

  if (!work.length) { finish(); return; }
  overlayJob = runChunked(work, ({ crew, lat, lng }) => {
    // Rank over the prebuilt set-exempt field; it is already thinned, so keep = 1.
    const { rank, score } = moatScoreCell(crew, lat, lng, fieldFor(crew), 1.0);
    acc.get(crew.id).push({ key: coverageCellKey(lat, lng), lat, lng, rank, score });
  }, { chunk: 150, onProgress, onDone: finish });
}

/* ============================================================
   Rate desert overlay
   ============================================================ */
// teal (cheap field) -> amber -> deep orange (rate desert), across lowRate..highRate.
export function desertColor(rate) {
  const { lowRate, highRate } = DESERT_CONFIG;
  const t = clamp((rate - lowRate) / (highRate - lowRate), 0, 1);
  if (t < 0.5) { const u = t / 0.5; return rgb(lerp(20, 245, u), lerp(184, 158, u), lerp(166, 11, u)); }
  const u = (t - 0.5) / 0.5; return rgb(lerp(245, 234, u), lerp(158, 88, u), lerp(11, 12, u));
}

// Each cell is scored over a sub-sampled set of land points (dispatch.js desertSamplePoints —
// shared with the planner's finder so both quote the same value for a cell), then averaged.

/* The Local rates cells now drawn (avg / min / max per cell), or null while computing. */
export function desertCells() { return lastDesertCells; }
/* Outline the cells whose average falls in [lo, hi) — the bar's hover/focus link to the map. */
let desertHi = null;
export function highlightDesertRange(lo, hi) {
  clearDesertRange();
  if (!lastDesertCells) return 0;
  desertHi = L.layerGroup().addTo(map);
  let n = 0;
  for (const c of lastDesertCells) {
    if (!(c.avg >= lo && c.avg < hi)) continue;
    const s = (c.step || 1) / 2;
    L.rectangle([[c.lat - s, c.lng - s], [c.lat + s, c.lng + s]], { pane: 'coverageHighlight', color: '#0f172a', weight: 1.5, opacity: .85, fill: false, interactive: false }).addTo(desertHi);
    n++;
  }
  return n;
}
export function clearDesertRange() { if (desertHi) { desertHi.remove(); desertHi = null; } }
export function desertRangeCount() { return desertHi ? desertHi.getLayers().length : 0; }

export function showDesert(allCrews, plKey, { onProgress, onDone } = {}) {
  cancelOverlayJob();
  clearOverlayCells();
  const cacheKey = `${STATE.year}|${plKey}|${STATE.plSlider}`;
  if (desertCache[cacheKey]) { lastDesertCells = desertCache[cacheKey]; drawCells(lastDesertCells); onDone && onDone(); return; }
  lastDesertCells = null;

  const keepFraction = effectiveKeepFraction(plKey);
  const d = DESERT_CONFIG.cellDegrees;
  const b = DESERT_CONFIG.bounds;
  const N = DESERT_CONFIG.samplesPerCell;
  // Build land-masked cell list first (cheap), then score in chunks.
  const cells = [];
  for (let lat = b.minLat; lat < b.maxLat - 1e-9; lat += d) {
    for (let lng = b.minLng; lng < b.maxLng - 1e-9; lng += d) {
      const cLat = lat + d / 2, cLng = lng + d / 2;
      if (!desertCellHasLand(lat, lng, d, N)) continue; // skip cells with no US land in them
      cells.push({ latS: lat, lngW: lng, cLat, cLng });
    }
  }
  const computed = [];
  overlayJob = runChunked(cells, (cell) => {
    const use = desertSamplePoints(cell.latS, cell.lngW, d, N);   // land points; the centre if none
    const stats = computeRateDesertHoverStats(use, allCrews, keepFraction);
    if (!stats) return; // no survivors anywhere in the cell — skip gracefully
    const avg = stats.avg;
    const color = desertColor(avg);
    const klass = avg >= DESERT_CONFIG.highRate ? 'strong rate desert'
      : avg <= DESERT_CONFIG.lowRate ? 'cheap field dominates' : 'mixed';
    // Hover shows the avg, lowest, and highest rate among the surviving top-N.
    const tip = `Surviving top-${DESERT_CONFIG.topN} rate<br>` +
      `avg <b>$${stats.avg.toFixed(2)}</b> · low <b>$${stats.min.toFixed(2)}</b> · high <b>$${stats.max.toFixed(2)}</b><br>` +
      `<span style="opacity:.8">(${klass})</span> · ${cell.cLat.toFixed(1)}°, ${Math.abs(cell.cLng).toFixed(1)}°W`;
    const rect = drawRect(cell.cLat, cell.cLng, d, color, DESERT_CONFIG.fillOpacity, tip);
    computed.push({ lat: cell.cLat, lng: cell.cLng, step: d, color, opacity: DESERT_CONFIG.fillOpacity, tip, avg, min: stats.min, max: stats.max });
    if (rect) overlayCells.addLayer(rect);
  }, {
    chunk: 40,
    onProgress,
    onDone() { desertCache[cacheKey] = computed; lastDesertCells = computed; onDone && onDone(); },
  });
}

/* ---------- overlay cell helpers ---------- */
function drawRect(lat, lng, step, color, opacity, tip) {
  const bounds = [[lat - step / 2, lng - step / 2], [lat + step / 2, lng + step / 2]];
  const rect = L.rectangle(bounds, { stroke: false, fillColor: color, fillOpacity: opacity, interactive: !!tip });
  if (tip) rect.bindTooltip(tip, { sticky: true, className: 'cell-tip' });
  return rect;
}
function drawCells(cells) {
  for (const c of cells) {
    const step = c.step || MOAT_CONFIG.cellDegrees;
    const rect = drawRect(c.lat, c.lng, step, c.color, c.opacity, c.tip);
    overlayCells.addLayer(rect);
  }
}
export function clearOverlayCells() { if (overlayCells) overlayCells.clearLayers(); }
export function cancelOverlayJob() { if (overlayJob) { overlayJob.cancel(); overlayJob = null; } }
/* Drop cached moat/desert cells — call whenever the crew field changes (e.g.
   a hypothetical DDL is placed, re-rated, or removed) so overlays recompute. */
export function invalidateOverlayCaches() {
  for (const k in moatCache) delete moatCache[k];
  for (const k in desertCache) delete desertCache[k];
  for (const k in coverageCache) delete coverageCache[k];
}

/* ============================================================
   Zone-sim sample dots
   ============================================================ */
export function showSampleDots(points) {
  clearSampleDots();
  for (const [lat, lng] of points) {
    L.circleMarker([lat, lng], {
      radius: 2, color: '#8b5cf6', weight: 1, opacity: 0.8,
      fillColor: '#8b5cf6', fillOpacity: 0.35, interactive: false,
    }).addTo(sampleDots);
  }
}
export function clearSampleDots() { if (sampleDots) sampleDots.clearLayers(); }

/* ---------- Compare delta layer (Phase 4) ----------
   READ-ONLY, informational. Held ids that stayed with the same company at the same base are
   recolored by rate_delta on a diverging green(cheaper)↔red(pricier) scale; re-used ids are
   small gray dots (no rate colour) at their FY2026 DDP; entered crews are hollow
   sky rings (FY2026 DDP); exited crews are gray ghosts at their FY2025 DDP. This
   layer replaces the marker VIEW while active but never touches the engine's
   ranking / thinning / caches. */
let compareLayer = null;
function divergingRate(d) {
  const neutral = [148, 163, 184], green = [45, 212, 127], red = [240, 82, 82];
  const t = Math.max(-1, Math.min(1, (d || 0) / 12));   // clamp to ±$12
  const to = t < 0 ? green : red, k = Math.abs(t);
  return `rgb(${Math.round(neutral[0] + (to[0] - neutral[0]) * k)},${Math.round(neutral[1] + (to[1] - neutral[1]) * k)},${Math.round(neutral[2] + (to[2] - neutral[2]) * k)})`;
}
export function showCompareLayer(data, opts = {}) {
  hideCompareLayer();
  if (clusterGroup) map.removeLayer(clusterGroup);   // hide the engine dots underneath
  // No private L.canvas renderer here: a per-layer renderer adds its OWN canvas on
  // top of the map's shared canvas, and that canvas swallows every click/hover for
  // the vector layers beneath it (zones, moat/desert cells) — and stays in the DOM
  // after compare exits, killing them for the rest of the session. Draw on the
  // shared renderer instead, and keep the dots non-interactive (pure info layer)
  // so they never steal hit-tests from the zone polygons below.
  compareLayer = L.layerGroup();
  // Optional movement encoding (Wave 2): dashed gold lines from each moved
  // crew's FY2025 DDP to its FY2026 DDP — drawn first so dots sit on top.
  // Pure display of fields compare.js already returns (lat_from/lng_from).
  if (opts.showMoves) {
    for (const h of data.held) {
      if (!h.ddp_moved || h.lat_from == null || h.lng_from == null) continue;
      L.polyline([[h.lat_from, h.lng_from], [h.lat, h.lng]], {
        interactive: false, color: '#f59e0b', weight: 1.5, opacity: 0.55, dashArray: '4 3',
      }).addTo(compareLayer);
    }
  }
  for (const x of data.exited)   // gray ghosts at FY2025 DDP (underneath)
    L.circleMarker([x.lat, x.lng], { interactive: false, radius: 4, color: '#9aa4b2', weight: 1, fillColor: '#9aa4b2', fillOpacity: 0.28 }).addTo(compareLayer);
  // A crew id is a slot the company re-uses: only an id that is with the same company at the
  // same home base in both years (`stayed`) gets a cheaper / pricier colour. A re-used id is
  // drawn small and gray — its rate change says nothing about the crew now based there.
  for (const h of data.held) if (!h.stayed)
    L.circleMarker([h.lat, h.lng], { interactive: false, radius: 3.5, color: 'rgba(0,0,0,.35)', weight: 0.6, fillColor: '#94a3b8', fillOpacity: 0.55 }).addTo(compareLayer);
  for (const h of data.held) if (h.stayed)   // diverging by rate_delta at the (unchanged) DDP, on top
    L.circleMarker([h.lat, h.lng], { interactive: false, radius: 5, color: 'rgba(0,0,0,.45)', weight: 0.6, fillColor: divergingRate(h.rate_delta), fillOpacity: 0.92 }).addTo(compareLayer);
  for (const e of data.entered)  // hollow sky rings at FY2026 DDP
    L.circleMarker([e.lat, e.lng], { interactive: false, radius: 5, color: '#38bdf8', weight: 2, fill: false }).addTo(compareLayer);
  compareLayer.addTo(map);
}
export function hideCompareLayer() {
  if (compareLayer) { map.removeLayer(compareLayer); compareLayer = null; }
  if (clusterGroup && !map.hasLayer(clusterGroup)) map.addLayer(clusterGroup);
}

/* ============================================================
   Planning-workspace candidate markers
   Additive layer for the finder's candidate DDL sites: a clickable colored
   dot per site (color decided by the caller from existing components — no math
   here). Mirrors showSampleDots but interactive, so a row and its map location
   stay linked. Never drawn unless the planner draws it; cleared on close.
   ============================================================ */
export function showPlannerSites(sites) {
  clearPlannerSites();
  for (const s of sites) {
    const r = s.selected ? 13 : 9;
    // halo: a wide pale ring under the coloured one, so it reads on any basemap or overlay
    L.circleMarker([s.lat, s.lng], {
      radius: r, color: 'rgba(255,255,255,.92)', weight: s.selected ? 7 : 6, fill: false,
      interactive: false, renderer: plannerSitesRenderer || undefined, className: 'site-halo',
    }).addTo(plannerSites);
    const m = L.circleMarker([s.lat, s.lng], {
      radius: r, color: s.color, weight: s.selected ? 4 : 3, fill: false,
      renderer: plannerSitesRenderer || undefined, className: 'site-ring' + (s.selected ? ' sel' : ''),
    });
    if (s.label) m.bindTooltip(s.label, { direction: 'top', className: 'cell-tip' });
    if (typeof s.onClick === 'function') m.on('click', (e) => {
      L.DomEvent.stopPropagation(e);
      // While an incident / hypothetical is being placed the click is a placement (a
      // candidate site is exactly where a hypothetical gets dropped) — same rule as alerts.
      if (handlers.isPlacing && handlers.isPlacing() && handlers.onMapClick) handlers.onMapClick(s.lat, s.lng);
      else s.onClick();
    });
    m.addTo(plannerSites);
  }
}
export function clearPlannerSites() { if (plannerSites) plannerSites.clearLayers(); }

/* ============================================================
   Wildfire layer (live ArcGIS incidents via esri-leaflet)
   Lazily built on first show, then added/removed on toggle. Independent of the
   analytic overlays, so it can coexist with moat / desert / zones.
   ============================================================ */
// The wildfire toggle drives TWO data sources rendered as one unified layer:
//   • primary — USA_Wildfires_v1 "current incidents" (sized fire icons by acreage)
//   • last24  — WFIGS incidents reported in the last 24h (all share the "new start" icon)
// Both obey one shared filter (a per-source WHERE, since their field names differ)
// and toggle together.
let wildfireLayer = null;
let last24Layer = null;
let wildfireWanted = false; // desired on/off, in case toggle flips during async symbol load
let wildfireWhere = '1=1';  // current filter for the primary source
let last24Where = '1=1';    // current filter for the last-24h source

// Resolve a source key ('primary' | 'last24') to its FeatureServer URL.
function fireSourceUrl(source) {
  return source === 'last24' ? ACTIVE_INCIDENTS_CONFIG.url : WILDFIRE_CONFIG.url;
}

// Server-side filter for the merged wildfire layer. esri-leaflet's setWhere()
// re-fetches and re-renders only matching features. Each source gets its own
// WHERE (different acreage field, no FireDiscoveryAge on the last-24h feed).
// Stored even while the layer is off so it's applied on the next build.
export function setWildfireWhere(primaryWhere, last24WhereArg) {
  wildfireWhere = primaryWhere || '1=1';
  last24Where = last24WhereArg != null ? last24WhereArg : wildfireWhere;
  if (wildfireLayer && wildfireLayer.setWhere) wildfireLayer.setWhere(wildfireWhere);
  if (last24Layer && last24Layer.setWhere) last24Layer.setWhere(last24Where);
}

// The two feeds key incidents by IrwinID but in different formats — primary is
// lowercase, no braces ("cf3d…"); WFIGS is uppercase, braced ("{A037…}"). Strip
// braces + lowercase so the same incident matches across both.
const normIrwin = (v) => (v == null ? '' : String(v).replace(/[{}]/g, '').toLowerCase());

// IrwinIDs matching a filter on a given source — used for the deduped count
// (the union across both feeds). Resolves to { ids: normalized[], loose: number }
// where `loose` counts features lacking a usable id (can't be deduped). Null on
// failure.
export function queryWildfireIds(where, source = 'primary') {
  const url = `${fireSourceUrl(source)}/query?where=${encodeURIComponent(where || '1=1')}`
    + '&outFields=IrwinID&returnGeometry=false&f=json';
  return fetch(url)
    .then((r) => r.json())
    .then((d) => {
      if (!d || !Array.isArray(d.features)) return null;
      const ids = [];
      let loose = 0;
      for (const f of d.features) {
        const n = normIrwin(f.attributes && f.attributes.IrwinID);
        if (n) ids.push(n); else loose++;
      }
      return { ids, loose };
    })
    .catch(() => null);
}

// Distinct values for a string field (e.g. POOState, GACC) on a given source —
// used once at startup to populate the State / GACC pickers. Resolves to string[].
// NOTE: these services only honor returnDistinctValues when returnGeometry=false;
// without it the query returns one row per feature (i.e. no dedupe).
export function queryWildfireDistinct(field, source = 'primary') {
  const url = `${fireSourceUrl(source)}/query?where=1%3D1&outFields=${encodeURIComponent(field)}`
    + `&returnGeometry=false&returnDistinctValues=true&orderByFields=${encodeURIComponent(field)}&f=json`;
  return fetch(url)
    .then((r) => r.json())
    .then((d) => (d && Array.isArray(d.features)
      ? d.features.map((f) => f.attributes[field]).filter((v) => v != null && String(v).trim() !== '')
      : []))
    .catch(() => []);
}

// Official ESRI fire icons: fetched once from the layer's drawingInfo renderer
// and cached at module level (the prompt's per-feature fetch is explicitly
// avoided). Resolves to a { label -> { dataUri, px } } map, or null if the def
// can't be loaded — in which case we fall back to the triangle divIcon below.
let fireSymbolPromise = null;

function loadFireSymbols() {
  if (fireSymbolPromise) return fireSymbolPromise;
  fireSymbolPromise = fetch(`${WILDFIRE_CONFIG.url}?f=pjson`)
    .then((r) => r.json())
    .then((def) => {
      const infos = def && def.drawingInfo && def.drawingInfo.renderer
        ? def.drawingInfo.renderer.uniqueValueInfos : null;
      if (!def || !def.drawingInfo) {
        console.warn('[wildfire] layer def missing drawingInfo — using triangle markers');
        return null;
      }
      if (!infos) return null;
      const out = {};
      for (const info of infos) {
        const sym = info.symbol;
        if (!sym || !sym.imageData) continue;
        // width is in points; ×1.333 → CSS px (matches the renderer's display size).
        out[info.value] = {
          dataUri: `data:${sym.contentType};base64,${sym.imageData}`,
          px: Math.round((sym.width || 13.5) * 1.333),
        };
      }
      return Object.keys(out).length ? out : null;
    })
    .catch((err) => {
      console.warn('[wildfire] failed to load symbol icons — using triangle markers', err);
      // Don't cache a transient failure: clear the promise so a later toggle can
      // retry the fetch instead of being stuck on the triangle fallback forever.
      fireSymbolPromise = null;
      return null;
    });
  return fireSymbolPromise;
}

// Mirrors the renderer's Arcade expression: classify a feature to a symbol label.
function getFireSymbolLabel(p) {
  const acres = p.DailyAcres;
  const age = p.FireDiscoveryAge;
  const type = p.IncidentTypeCategory;
  if (type === 'RX') return 'Prescribed Fire';
  if (type === 'CX') return 'Incident Complex';
  if (age === 0) return 'New (Past 24-hour)';
  if (acres == null || isNaN(acres)) return '0-999'; // null acres → smallest tier
  if (acres < 1000) return '0-999';
  if (acres < 10000) return '1,000-9,999';
  if (acres < 50000) return '10,000-49,999';
  if (acres < 300000) return '50,000-299,999';
  return '300,000 or more';
}

// Build an L.icon for a specific symbol label, falling back to the smallest tier.
function fireIconForLabel(symbols, label) {
  const sym = symbols[label] || symbols['0-999'];
  const px = sym.px;
  return L.icon({
    iconUrl: sym.dataUri,
    iconSize: [px, px],
    iconAnchor: [px / 2, px / 2],
    popupAnchor: [0, -(px / 2)],
  });
}

// Primary source: classify each feature to its acreage/type-based symbol.
function getFireIcon(symbols, p) {
  return fireIconForLabel(symbols, getFireSymbolLabel(p));
}

// Fallback hazard-triangle divIcon, used if the symbol fetch fails.
function wildfireTriangleIcon() {
  const s = WILDFIRE_CONFIG.markerSize;
  return L.divIcon({
    className: '', html: '<div class="wildfire-marker"></div>',
    iconSize: [s, s], iconAnchor: [s / 2, s / 2],
  });
}

function addWildfireLayers() {
  if (wildfireLayer) wildfireLayer.addTo(map);
  if (last24Layer) last24Layer.addTo(map);
}

// Route a fire feature click into ui.js (non-visual incident ranking) while
// keeping the feature's own popup. Mirrors the zone/hypo click-router pattern:
// stop propagation so the underlying map-click handler doesn't also fire.
function bindFireClick(feature, layer) {
  layer.on('click', (e) => {
    L.DomEvent.stopPropagation(e);
    if (!handlers.onFireClick) return;
    if (handlers.isPlacing && handlers.isPlacing()) map.closePopup();   // the click is a placement, not "show this fire"
    const ll = (layer.getLatLng && layer.getLatLng()) || e.latlng;
    handlers.onFireClick(feature.properties || {}, ll.lat, ll.lng, layer);
  });
}

/* ---- Cross-source dedup ----
   The same brand-new fire can appear in BOTH feeds. We keep the primary marker
   (richer acreage data) and hide the last-24h duplicate. Done client-side so it
   tracks the live filter + viewport: a fire only counts as a duplicate while its
   primary counterpart is actually loaded. */
const primaryIrwinIds = new Set();

function refreshPrimaryIrwinIds() {
  primaryIrwinIds.clear();
  if (!wildfireLayer || !wildfireLayer.eachFeature) return;
  wildfireLayer.eachFeature((l) => {
    const id = normIrwin(l.feature && l.feature.properties && l.feature.properties.IrwinID);
    // eachFeature walks every CACHED feature, including ones the current filter removed
    // from the map; only a primary that is actually displayed may hide its last-24h twin.
    if (id && map.hasLayer(l)) primaryIrwinIds.add(id);
  });
}

function reconcileDedup() {
  if (!last24Layer || !last24Layer.eachFeature) return;
  last24Layer.eachFeature((l) => {
    const id = normIrwin(l.feature && l.feature.properties && l.feature.properties.IrwinID);
    const dup = !!id && primaryIrwinIds.has(id);
    if (l.setOpacity) l.setOpacity(dup ? 0 : 1);
    // A hidden duplicate must not steal clicks from the primary marker beneath it.
    if (l._icon) l._icon.style.pointerEvents = dup ? 'none' : '';
  });
}

// Both layers stream features in (viewport/filter changes), so coalesce the
// rebuild into one pass per animation frame-ish window.
let dedupTimer = null;
function scheduleDedup() {
  clearTimeout(dedupTimer);
  dedupTimer = setTimeout(() => { refreshPrimaryIrwinIds(); reconcileDedup(); }, 120);
}

// Returns false when the layer cannot be shown at all (plugin missing) so the caller can
// keep its button honest; true otherwise.
export function toggleWildfire(on) {
  if (!map) return false;
  if (on && !esriReady()) { console.warn('[wildfire] esri-leaflet unavailable'); return false; }
  wildfireWanted = on;
  if (!on) {
    if (wildfireLayer) map.removeLayer(wildfireLayer);
    if (last24Layer) map.removeLayer(last24Layer);
    return true;
  }
  if (wildfireLayer && last24Layer) { addWildfireLayers(); return true; }
  layerStatus('wildfire', 'loading');
  // First show: load the official icons, then build both source layers. They're
  // built once; subsequent toggles reuse them via the guard above.
  loadFireSymbols().then((symbols) => {
    if (!wildfireLayer) {
      wildfireLayer = L.esri.featureLayer({
        url: WILDFIRE_CONFIG.url,
        where: wildfireWhere, // honor any filter set while the layer was off
        pointToLayer: (geojson, latlng) => L.marker(latlng, {
          icon: symbols ? getFireIcon(symbols, geojson.properties || {}) : wildfireTriangleIcon(),
          keyboard: false,
        }),
        onEachFeature: (feature, layer) => {
          layer.bindPopup(wildfirePopup(feature.properties), { className: 'wildfire-popup' });
          bindFireClick(feature, layer);
        },
      });
      // Primary set changes (stream-in / filter / pan) → re-evaluate duplicates.
      wildfireLayer.on('load createfeature removefeature', scheduleDedup);
      watchLayerStatus(wildfireLayer, 'wildfire');
    }
    if (!last24Layer) {
      last24Layer = L.esri.featureLayer({
        url: ACTIVE_INCIDENTS_CONFIG.url,
        where: last24Where,
        // Merged style: every last-24h incident shares the "New (Past 24-hour)" icon.
        pointToLayer: (_geojson, latlng) => L.marker(latlng, {
          icon: symbols ? fireIconForLabel(symbols, 'New (Past 24-hour)') : wildfireTriangleIcon(),
          keyboard: false,
        }),
        onEachFeature: (feature, layer) => {
          layer.bindPopup(activeIncidentPopup(feature.properties), { className: 'wildfire-popup' });
          bindFireClick(feature, layer);
        },
      });
      // New last-24h features arrive un-hidden; reconcile to hide any duplicates.
      last24Layer.on('load createfeature removefeature', scheduleDedup);
      watchLayerStatus(last24Layer, 'wildfire');
    }
    if (wildfireWanted) addWildfireLayers(); // toggled back off mid-load? leave detached.
  });
  return true;
}

// External feed → escape values before injecting into popup HTML.
function wildfirePopup(p) {
  p = p || {};
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const name = p.IncidentName ? esc(p.IncidentName) : 'Wildfire incident';
  const state = p.POOState ? esc(String(p.POOState).replace(/^US-/, '')) : '';
  const acres = p.DailyAcres ?? p.CalculatedAcres;
  const acreStr = (acres != null && !isNaN(acres) && acres > 0) ? `${Math.round(acres).toLocaleString()} acres` : 'size n/a';
  const contained = (p.PercentContained != null && !isNaN(p.PercentContained)) ? ` · ${Math.round(p.PercentContained)}% contained` : '';
  const cause = p.FireCause ? `<br><span style="opacity:.75">Cause: ${esc(p.FireCause)}</span>` : '';
  return `<b>${name}</b>${state ? ` · ${state}` : ''}<br>${acreStr}${contained}${cause}`;
}

/* ============================================================
   Last-24h source popup (WFIGS) — used by the merged wildfire layer above.
   ============================================================ */
// External feed → escape values before injecting into popup HTML.
function activeIncidentPopup(p) {
  p = p || {};
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const name = p.IncidentName ? esc(p.IncidentName) : 'Active incident';
  const state = p.POOState ? esc(String(p.POOState).replace(/^US-/, '')) : '';
  const acres = p.IncidentSize ?? p.DiscoveryAcres;
  // Many last-24h entries are brand-new sub-acre discoveries — show "<1 acre"
  // rather than rounding them down to a misleading "0 acres".
  const acreStr = (acres == null || isNaN(acres) || acres <= 0) ? 'size n/a'
    : acres < 1 ? '<1 acre'
    : `${Math.round(acres).toLocaleString()} acres`;
  const contained = (p.PercentContained != null && !isNaN(p.PercentContained)) ? ` · ${Math.round(p.PercentContained)}% contained` : '';
  const cause = p.FireCause ? `<br><span style="opacity:.75">Cause: ${esc(p.FireCause)}</span>` : '';
  const reported = fmtReported(p.FireDiscoveryDateTime);
  return `<b>${name}</b>${state ? ` · ${state}` : ''}<br>${acreStr}${contained}${reported}${cause}`;
}

// Epoch ms → short "reported" timestamp; blank if missing/unparseable.
function fmtReported(ms) {
  if (ms == null || isNaN(ms)) return '';
  const d = new Date(ms);
  if (isNaN(d.getTime())) return '';
  const when = d.toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  return `<br><span style="opacity:.75">Reported: ${when}</span>`;
}

/* ============================================================
   NWS Watches & Warnings overlay (live ArcGIS polygons via esri-leaflet)
   Lazily built on first show, then added/removed on toggle. Like the wildfire
   layer it's independent of the analytic overlays, so it can coexist with
   moat / desert / zones and never feeds any crew analysis.
   ============================================================ */
let watchesLayer = null;
let watchesWanted = false; // desired on/off (kept for symmetry with the toggle)
let watchesWhere  = '1=1'; // active alert-type filter (server-side WHERE on Event)

// Polygon style keyed on the layer's CAP `Severity` field.
function watchesStyle(feature) {
  const sev = feature && feature.properties && feature.properties.Severity;
  const color = WATCHES_CONFIG.severityColors[sev] || WATCHES_CONFIG.severityColors.Unknown;
  return { color, weight: 1, opacity: 0.9, fillColor: color, fillOpacity: WATCHES_CONFIG.fillOpacity };
}

// External feed → escape values before injecting into popup HTML.
function watchesPopup(p) {
  p = p || {};
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const event = p.Event ? esc(p.Event) : 'Weather alert';
  const sev = p.Severity ? esc(p.Severity) : '';
  const affected = p.Affected ? `<br><span style="opacity:.75">${esc(p.Affected)}</span>` : '';
  const expiry = fmtWatchExpiry(p.HrsUntilExpiration, p.End_);
  return `<b>${event}</b>${sev ? ` · ${sev}` : ''}${expiry}${affected}`;
}

// Friendly expiry line from HrsUntilExpiration (preferred) or the End_ date.
function fmtWatchExpiry(hrs, endMs) {
  if (hrs != null && !isNaN(hrs)) {
    if (hrs <= 0)  return '<br><span style="opacity:.75">Expiring now</span>';
    if (hrs < 24)  return `<br><span style="opacity:.75">Expires in ~${hrs}h</span>`;
    return `<br><span style="opacity:.75">Expires in ~${Math.round(hrs / 24)}d</span>`;
  }
  if (endMs != null && !isNaN(endMs)) {
    const d = new Date(endMs);
    if (!isNaN(d.getTime())) {
      const when = d.toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
      return `<br><span style="opacity:.75">Until ${when}</span>`;
    }
  }
  return '';
}

export function toggleWatches(on) {
  if (!map) return false;
  if (on && !esriReady()) { console.warn('[alerts] esri-leaflet unavailable'); return false; }
  watchesWanted = on;
  if (!on) {
    if (watchesLayer) map.removeLayer(watchesLayer);
    return true;
  }
  if (watchesLayer) { watchesLayer.addTo(map).bringToBack(); return true; }
  // First show: build the polygon layer once; subsequent toggles reuse it.
  watchesLayer = L.esri.featureLayer({
    url: WATCHES_CONFIG.url,
    where: watchesWhere, // honor any alert-type filter set while the layer was off
    style: watchesStyle,
    onEachFeature: (feature, layer) => {
      layer.bindPopup(watchesPopup(feature.properties), { className: 'watches-popup', maxWidth: 280 });
      // Show the alert on click; don't let it bubble into a map-click. EXCEPT while the
      // user is placing an incident / hypo: then the click is a placement (Red Flag areas
      // are exactly where incidents get dropped), so forward it and skip the popup.
      layer.on('click', (e) => {
        L.DomEvent.stopPropagation(e);
        if (handlers.isPlacing && handlers.isPlacing() && handlers.onMapClick) {
          map.closePopup();
          handlers.onMapClick(e.latlng.lat, e.latlng.lng);
        }
      });
    },
  });
  // esri-leaflet streams features in AFTER addTo(), so a bringToBack() right here moved
  // nothing and alert polygons ended up above the analysis cells, stealing their hover.
  // Re-assert the order every time a batch of features has loaded.
  const toBack = () => {
    if (!watchesLayer || !map.hasLayer(watchesLayer)) return;
    watchesLayer.bringToBack();
    if (zoneLayer) zoneLayer.bringToBack();
  };
  watchesLayer.on('load', () => {
    toBack();
    // After a filter change esri-leaflet swaps the polygon set in an animation frame that
    // runs AFTER this 'load' — the re-added polygons landed on top of the cells again.
    // Re-assert once the swap has happened.
    requestAnimationFrame(() => requestAnimationFrame(toBack));
    setTimeout(toBack, 400);
  });
  watchLayerStatus(watchesLayer, 'watches');
  if (watchesWanted) watchesLayer.addTo(map).bringToBack();
  return true;
}

// Server-side alert-type filter for the watches layer. Stored even while the
// layer is hidden so it's applied on next (re)build; esri-leaflet's setWhere()
// re-fetches only matching polygons, so filtering hides them from the map.
export function setWatchesWhere(where) {
  watchesWhere = where || '1=1';
  if (watchesLayer && watchesLayer.setWhere) watchesLayer.setWhere(watchesWhere);
}

/* ============================================================
   Invalidate size (after sidebar toggle)
   ============================================================ */
export function invalidate() { if (map) setTimeout(() => map.invalidateSize(), 230); }
