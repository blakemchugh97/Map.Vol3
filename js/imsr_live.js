/* ============================================================
   imsr_live.js — FIRST live IMSR integration (additive, removable).

   The ENTIRE live-IMSR surface lives here behind IMSR_LIVE.enabled (default
   false → the app behaves EXACTLY as before). To remove the feature: delete this
   file + imsr-live.json, and revert the few `// IMSR-LIVE` hooks in
   config.js / map.js / ui.js / css/app.css.

   Data is the CURATED current-day file from tools/imsr_build_live.py: EXACT-tier
   incidents only, plus per-GACC PL and national totals. Every accessor FAILS SAFE
   to null/empty when disabled, unloaded, or missing a value, so callers keep
   existing behavior / show nothing. This is UNVERIFIED review data, NOT core app
   truth, and it never changes ranking, NICC math, or crew membership.
   ============================================================ */

export const IMSR_LIVE = {
  enabled: true,                  // MASTER SWITCH — ON (user-approved); set false to fully revert
  dataUrl: 'imsr-live.json',
  // Per-GACC PL fill colors (kept subtle; distinct from the analytic overlays).
  plColors: { 1: '#3b82f6', 2: '#22c55e', 3: '#eab308', 4: '#f97316', 5: '#ef4444' },
  plFillOpacity: 0.22,
  noDataColor: '#94a3b8',         // regions the report carries no PL for
  // Safeguard: data whose source_date is older than this many days is flagged
  // as stale in the legend (the IMSR file is built per-day; see tools/imsr_build_live.py).
  staleAfterDays: 1,
  loadTimeoutMs: 4000,            // startup waits at most this long for the data file
  // EXPERIMENTAL sit-rep thinning heuristic (NOT validated): more crews committed
  // nationally => fewer available => lower keep. referenceCrews/floor are untuned
  // placeholders; the derived value is shown in the UI and is review-only.
  sitrep: { referenceCrews: 1000, floor: 0.20 },
};

let _data = null;
let _loadError = null;     // why the file did not load (shown to the user, not only the console)

/* Every value from the data file that reaches innerHTML goes through this. The file is
   built from a public PDF and a public incident layer — an incident or region name with
   markup in it must render as text. */
const escH = (v) => String(v).replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));

export async function loadImsrLive() {
  if (!IMSR_LIVE.enabled) return false;
  // The app's startup awaits this. A local file answers in milliseconds, but a hung
  // request (flaky share, sleeping server) must not hold the whole map hostage: give up
  // after loadTimeoutMs and boot without IMSR (same fail-safe path as a missing file).
  const ctl = typeof AbortController === 'function' ? new AbortController() : null;
  const timer = ctl ? setTimeout(() => ctl.abort(), IMSR_LIVE.loadTimeoutMs) : null;
  try {
    // no-store: the file changes daily under a stable URL, and a plain static server sends
    // no cache headers — the browser then kept serving yesterday's (or last month's) copy
    // for hours to days after a newer one was pulled.
    const res = await fetch(IMSR_LIVE.dataUrl, { cache: 'no-store', signal: ctl ? ctl.signal : undefined });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const d = await res.json();
    // An empty object / array is not "loaded": without a dated meta block nothing here can
    // be shown honestly (no report date, no staleness check).
    if (!d || typeof d !== 'object' || Array.isArray(d) || !d.meta || typeof d.meta.source_date !== 'string') throw new Error('bad shape');
    _data = d;
    _loadError = null;
    return true;
  } catch (err) {
    const why = err && err.name === 'AbortError' ? `no answer in ${IMSR_LIVE.loadTimeoutMs} ms`
      : err && /HTTP 404/.test(err.message) ? 'file not found'
      : err && err.message === 'bad shape' ? 'file has no dated report'
      : err instanceof SyntaxError ? 'file is not valid JSON' : (err && err.message) || 'unknown error';
    console.warn('[imsr-live] disabled — could not load data:', why);
    _data = null;                 // fail safe: stay inert
    _loadError = why;
    return false;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export function isReady() { return !!(IMSR_LIVE.enabled && _data); }
/* Why the live file is not in use, in words, or null when it loaded (or the feature is off). */
export function loadError() { return IMSR_LIVE.enabled && !_data ? (_loadError || 'not loaded') : null; }
export function reportDate() { return isReady() && _data.meta ? (_data.meta.source_date || null) : null; }
// Calendar days between the report's date and TODAY ON THIS COMPUTER (null if unknown).
// The report date is a calendar date, not an instant, so it is compared with the local
// calendar date. (It used to be measured against UTC midnight: from late afternoon in US
// time zones — already "tomorrow" in UTC — yesterday's report read as 2 days old and was
// declared stale a day early.) `now` is injectable for tests.
export function reportAgeDays(now = new Date()) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(reportDate() || '');
  if (!m) return null;
  const then = Date.UTC(+m[1], +m[2] - 1, +m[3]);
  // A date that does not exist (2026-11-31 rolls over to Dec 1) is treated as undated.
  const back = new Date(then);
  if (back.getUTCFullYear() !== +m[1] || back.getUTCMonth() !== +m[2] - 1 || back.getUTCDate() !== +m[3]) return null;
  const today = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
  return isFinite(then) ? Math.round((today - then) / 86400000) : null;
}
export function isStale(now = new Date()) {
  if (!isReady()) return false;
  const age = reportAgeDays(now);
  // Unknown age (missing / unparseable source_date) counts as stale: fail SAFE, not open.
  // So does a report dated in the FUTURE (age < 0): a wrong date must not read as current.
  return age == null || age < 0 || age > IMSR_LIVE.staleAfterDays;
}

/* ---------------- (A) GAC preparedness level ---------------- */
export function gaccPL(gacc) {
  if (!isReady() || !gacc) return null;
  const v = _data.gac_pl && _data.gac_pl[gacc];
  return (Number.isInteger(v) && v >= 1 && v <= 5) ? v : null;   // fail safe
}
export function plColor(pl) { return IMSR_LIVE.plColors[pl] || null; }
// Leaflet style override for a region key, or null (→ region keeps its normal style).
export function plFillStyle(gacc) {
  const pl = gaccPL(gacc);
  // No level in the report for this region: an explicit neutral gray. Leaving the default
  // zone style (navy fill, #3b82f6 outline — the PL1 legend color) made "no data" regions
  // read as PL1 next to genuinely PL1 ones.
  if (!pl) return isReady() ? { fillColor: IMSR_LIVE.noDataColor, fillOpacity: 0.12, color: IMSR_LIVE.noDataColor, dashArray: '3 4' } : null;
  // A stale report is drawn faint and dashed (2026-11-30): a 16-day-old level painted at full
  // strength looked like today's. The legend and popups say how old it is.
  if (isStale()) return { fillColor: plColor(pl), fillOpacity: IMSR_LIVE.plFillOpacity * 0.35, dashArray: '4 4' };
  return { fillColor: plColor(pl), fillOpacity: IMSR_LIVE.plFillOpacity };
}
// " · 20d old" when the report is stale (or " · undated"), else ''. For popups / debug blocks.
export function staleSuffix() {
  if (!isStale()) return '';
  const age = reportAgeDays();
  return age == null ? ' · undated' : age < 0 ? ' · dated in the future' : ` · ${age}d old`;
}
export function plLegendHtml() {
  if (!isReady()) return '';
  const items = [1, 2, 3, 4, 5].map(pl =>
    `<span class="imsr-leg-item"><span class="imsr-leg-sw" style="background:${plColor(pl)}"></span>PL${pl}</span>`).join('');
  // Safeguard: make stale data obvious instead of silently showing an old date.
  const age = reportAgeDays();
  const stale = isStale()
    ? ` <span class="imsr-leg-stale" title="${age == null ? 'The IMSR file has no usable report date' : age < 0 ? 'The IMSR report date is in the future — check the file' : `IMSR data is ${age} days old`} — this copy has no newer report. Either none was published (NICC reports less often outside fire season) or the daily refresh has not reached this copy (git pull, or check the GitHub Action). Colors are drawn faint while the data is out of date.">· OUT OF DATE (${age == null ? 'undated' : age < 0 ? 'future date' : age + ' days old'})</span>`
    : '';
  const noData = `<span class="imsr-leg-item"><span class="imsr-leg-sw" style="background:${IMSR_LIVE.noDataColor};opacity:.6"></span>no data</span>`;
  return `<div class="imsr-pl-legend"><span class="imsr-leg-title">IMSR PL · ${escH(reportDate() || '')} (review)${stale}</span>${items}${noData}</div>`;
}

/* ---------------- (B) optional sit-rep thinning (experimental) ---------------- */
export function nationalTotals() { return isReady() ? (_data.national_totals || null) : null; }
// Returns a keep-fraction in (0,1], or null (→ caller falls back to PL behavior).
export function sitrepKeepFraction() {
  // Never thin today's field with an old sit-rep: stale data falls back to the PL preset
  // (config.js ignores a null return), exactly like missing data does.
  if (isStale()) return null;
  const t = nationalTotals();
  if (!t) return null;
  const crews = t.crews;
  if (typeof crews !== 'number' || !isFinite(crews) || crews < 0) return null;
  const { referenceCrews, floor } = IMSR_LIVE.sitrep;
  let keep = 1 - (crews / referenceCrews);
  keep = Math.max(floor, Math.min(1, keep));
  return (keep > 0 && keep <= 1) ? keep : null;
}
// Why sit-rep thinning cannot be used right now, in words ('' when it can).
export function sitrepUnavailableReason(short = false) {
  if (!isReady()) return short ? 'IMSR file not loaded' : 'the IMSR file did not load';
  if (isStale()) {
    const a = reportAgeDays();
    if (a == null) return short ? 'IMSR report undated' : 'the IMSR file has no report date';
    return short ? `report is ${a} days old` : `the IMSR report (${reportDate()}) is ${a} days old`;
  }
  const t = nationalTotals();
  if (!t || typeof t.crews !== 'number') return short ? 'no national crew total' : `the IMSR report (${reportDate()}) carries no national crew total`;
  return sitrepKeepFraction() == null ? (short ? 'crew total unusable' : 'the IMSR national crew total is not usable') : '';
}
export function sitrepReadout() {
  const t = nationalTotals(); const k = sitrepKeepFraction();
  if (isStale()) { const a = reportAgeDays(); return `sit-rep ${a == null ? 'undated' : a + 'd old'} → using PL`; }
  if (!t || k == null) return 'sit-rep unavailable → PL';
  return `${Math.round(k * 100)}% kept · ${t.crews} crews nat'l (exp.)`;
}

/* ---------------- (C) debug-only incident enrichment ---------------- */
// EXACT IMSR match for a clicked fire, by UniqueFireIdentifier; EXACT only.
export function exactIncidentForFire(props) {
  if (!isReady() || !props) return null;
  const ufi = props.UniqueFireIdentifier;
  if (!ufi) return null;
  const rec = _data.exact_incidents && _data.exact_incidents[ufi];
  return (rec && rec.tier === 'EXACT') ? rec : null;
}
// Small clearly-labeled debug block for the incident panel, or '' when no EXACT match.
export function incidentDebugHtml(props) {
  const r = exactIncidentForFire(props);
  if (!r) return '';
  const f = (v) => (v == null ? '—' : escH(v));
  return `<div class="imsr-debug">
    <div class="imsr-debug-head">IMSR · debug / review-only <span class="imsr-tier">${escH(r.tier)}</span></div>
    <div class="imsr-debug-grid">
      <span>Report date</span><b>${f(r.report_date)}${staleSuffix()}</b>
      <span>IMSR crews</span><b>${f(r.crews)}</b>
      <span>IMSR engines</span><b>${f(r.engines)}</b>
      <span>IMSR personnel</span><b>${f(r.total_personnel)}</b>
    </div>
    <div class="imsr-debug-foot">unverified IMSR values — not app truth; does not change ranking</div>
  </div>`;
}
