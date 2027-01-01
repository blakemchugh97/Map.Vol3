/* ============================================================
   planner.js — Part 1 planning tools: scenario field composition
   and result folding. PURE (no DOM, no Leaflet).

   ⚠ NO ranking or cost math lives in this file. Every rank, cost,
   share, and market number comes from the UNMODIFIED engine in
   dispatch.js — computeRankAtPoint / competitiveField / niccCost /
   coverageCompetitiveField / computeDesertCell. This module only
   decides WHICH crews are in the evaluated field (the approved
   scenario semantics) and counts/folds engine outputs into rows.
   If a function here ever starts computing a cost or a rank
   directly, that is the logic drift Part 1 exists to avoid.
   ============================================================ */

import {
  computeRankAtPoint, coverageCompetitiveField, makeRateVariant,
  zoneSamplePoints, moatLatticePoints, moatScoreCell, coverageCellKey,
  isCoverageCompetitive, computeDesertCell, computeRateDesertHoverStats,
  desertCellAt, desertSamplePoints, haversine, costToPoint, thinCutoff,
  competitiveField, breakevenRate,
} from './dispatch.js';
import { MOAT_CONFIG, DESERT_CONFIG, effectiveKeepFraction } from './config.js';

/* ---------- Scenario field composition (approved 2026-07-16) ----------
   The engine never changes; only the COMPOSITION of the evaluated crew
   field changes with the scenario:

   • probe  ("new company entering the market"): the hypothetical is scored
     against the UNMODIFIED market. Field = the real crews; PL thinning runs
     inside the engine exactly as for any selected crew (computeRankAtPoint
     exempts + prepends the subject — Model D).
   • add    ("existing company adding crews"): the hypothetical is evaluated
     as part of the company field — the app's own set-exemption concept
     (coverageCompetitiveField): the company-scope crews are exempt from PL
     thinning, externals thin by base cost. Thinning is applied HERE, so all
     per-point ranking runs at keep = 1 (the exact pattern map.js
     showCoverage documents and uses).
   • replace ("existing company replacing crews"): same as add, but the
     crews in `replaceIds` are removed from BOTH the company set and the
     external market — replaced crews are gone, never silently active.

   Company scope (approved): the coverage panel's selected-crew set
   (coverageSelectedIds), passed in as `scopeCrews`. Returns a spec:
   { ok, scenario, field, keep, plKey, mates, removed } — `field`+`keep`
   feed computeRankAtPoint directly. On a scope problem returns
   { ok:false, reason } instead of guessing. */
export function composeScenarioField({ scenario, realCrews, scopeCrews = [], replaceIds = new Set(), plKey, keepFraction = null }) {
  // `keepFraction` (optional): judge the same scenario at another availability level than the
  // live one (the Planner's "by preparedness level" rows). Omitted = the live setting.
  const liveKeep = keepFraction == null ? effectiveKeepFraction(plKey) : keepFraction;
  if (scenario === 'probe') {
    return { ok: true, scenario, field: realCrews, keep: liveKeep,
             plKey, mates: [], removed: [] };
  }
  if (!scopeCrews.length) return { ok: false, reason: 'no-scope' };
  const removed = scenario === 'replace' ? scopeCrews.filter(c => replaceIds.has(c.id)) : [];
  if (scenario === 'replace' && !removed.length) return { ok: false, reason: 'no-replace' };
  const gone = new Set(removed.map(c => c.id));
  const mates = scopeCrews.filter(c => !gone.has(c.id));
  const market = gone.size ? realCrews.filter(c => !gone.has(c.id)) : realCrews;
  // Set-exemption field, thinning applied once here → rank at keep = 1.
  // The hypothetical is NOT baked in: computeRankAtPoint exempts + prepends
  // the subject itself, so the same field serves the hypo's own rank AND the
  // company mates' ranks (the pre-hypo footprint) without recomposition.
  // The availability threshold comes from the whole market BEFORE any crew is replaced, so
  // replacing crews never changes which other crews are assumed available.
  const keepF = liveKeep;
  const field = coverageCompetitiveField(mates, market, keepF, thinCutoff(realCrews, keepF));
  return { ok: true, scenario, field, keep: 1.0, plKey, mates, removed };
}

/* ---------- Band share at sampled points ----------
   Counts how often the subject's EXACT engine rank (computeRankAtPoint —
   the same function the moat and coverage overlays rank with, tie-consistent
   with runZoneSimulation's subject-first ordering) lands in the top-5/10/20
   bands across the sample points. This counting fold is new; the ranks are
   not. Bands are 5/10/20 only — top-30 is explicitly NOT exposed (owner
   instruction, 2026-07-16). */
export function bandShareAtPoints(subject, points, field, keep) {
  let t5 = 0, t10 = 0, t20 = 0, sum = 0;
  const ranks = [];
  for (const [lat, lng] of points) {
    const { rank } = computeRankAtPoint(subject, lat, lng, field, keep);
    ranks.push(rank); sum += rank;
    if (rank <= 5) t5++;
    if (rank <= 10) t10++;
    if (rank <= 20) t20++;
  }
  const n = ranks.length;
  // No sample points (a placement with no US land inside the radius): shares are 0 and
  // the rank summaries are null — never NaN, which would read as a number downstream.
  if (!n) return { n: 0, top5: 0, top10: 0, top20: 0, share: { top5: 0, top10: 0, top20: 0 }, avg_rank: null, median_rank: null };
  const s = [...ranks].sort((a, b) => a - b);
  return {
    n, top5: t5, top10: t10, top20: t20,
    share: { top5: t5 / n * 100, top10: t10 / n * 100, top20: t20 / n * 100 },
    avg_rank: sum / n,
    median_rank: n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2,
  };
}

/* One placement × one rate through the exact engine: the subject is a rate/
   location variant of the hypo template (makeRateVariant — the engine's own
   what-if helper), sampled on the SAME points the radius simulation scores
   (zoneSamplePoints: the engine's sunflower grid, US-land points only), so a
   placement's band share here equals the crew-detail radius sim's for it. */
export function evalPlacement(hypoTemplate, lat, lng, rate, spec, radiusMiles) {
  const subject = makeRateVariant(hypoTemplate, rate, { lat, lng });
  const points = zoneSamplePoints(lat, lng, radiusMiles);
  return { rate, ...bandShareAtPoints(subject, points, spec.field, spec.keep) };
}

/* ---------- Exact rate limits (2026-12-18) ----------
   "Up to what rate does it still rank in the top N here?" has an exact answer, so the
   Planner no longer reads it off a grid of tested rates. At one point the subject ranks in
   the top N exactly while its cost is not above the N-th cheapest competitor's cost there
   (rank = 1 + competitors strictly cheaper). Every cost is linear in the crew's own rate, so
   the rate at which it ties that competitor is the engine's own breakevenRate. Nothing else
   moves with the subject's rate: the competitors' costs are theirs, and who is available is
   set from the real field (makeRateVariant keeps the crew's real base cost for that).

   Returns, per band, the limit rate at each sample point (same points, same field and same
   thinning as evalPlacement). Infinity = fewer than N competitors are available there, so
   any rate ranks in the band. No cost or rank formula is written here: costs are
   costToPoint, the field is competitiveField, the crossing is breakevenRate. */
export const LIMIT_BANDS = [['top5', 5], ['top10', 10], ['top20', 20]];
export function rankLimitsAt(template, lat, lng, spec, radiusMiles) {
  const subject = makeRateVariant(template, template.rate, { lat, lng });
  const points = zoneSamplePoints(lat, lng, radiusMiles);
  const comp = competitiveField(spec.field, lat, lng, spec.keep, subject).filter(c => c.id !== subject.id);
  const thr = { top5: new Float64Array(points.length), top10: new Float64Array(points.length), top20: new Float64Array(points.length) };
  // Only the N cheapest competitors at a point matter, so keep the cheapest `deep` (the
  // widest band) in order as the field is walked, instead of sorting all of it per point.
  const deep = LIMIT_BANDS[LIMIT_BANDS.length - 1][1];
  const bestCost = new Float64Array(deep), bestCrew = new Array(deep);
  points.forEach(([plat, plng], i) => {
    let have = 0;
    for (let j = 0; j < comp.length; j++) {
      const cost = costToPoint(comp[j], plat, plng);
      if (have === deep && cost >= bestCost[deep - 1]) continue;
      let k = have < deep ? have++ : deep - 1;
      while (k > 0 && bestCost[k - 1] > cost) { bestCost[k] = bestCost[k - 1]; bestCrew[k] = bestCrew[k - 1]; k--; }
      bestCost[k] = cost; bestCrew[k] = comp[j];
    }
    for (const [key, n] of LIMIT_BANDS) thr[key][i] = have >= n ? breakevenRate(subject, bestCrew[n - 1], plat, plng) : Infinity;
  });
  return { n: points.length, points, thr, competitors: comp.length };
}
/* A rate is "at or under" a limit to within a billionth of a dollar: a crew priced exactly
   like the competitor it ties (same rate, same base) shares the rank, and the division
   inside breakevenRate can land one floating-point step either side of that rate. */
const LIMIT_EPS = 1e-9;
/* Share of the sample points (0..100) where a crew at `rate` ranks in the band. */
export function shareAtRate(limits, bandKey, rate) {
  const t = limits.thr[bandKey];
  if (!t.length) return 0;
  let k = 0;
  for (let i = 0; i < t.length; i++) if (rate <= t[i] + LIMIT_EPS) k++;
  return k / t.length * 100;
}
/* The highest rate, to the cent, at which the crew still ranks in the band at
   `thresholdPct` or more of the points. Returns { rate, unbounded }:
   rate null + unbounded false = no points to judge; unbounded true = any rate passes
   (too few competitors available to push it out of the band). The cent is confirmed
   against the engine's own ranks by the caller-supplied `check(rate) -> share %`
   (bandShareAtPoints via evalPlacement), so the figure printed is one the engine agrees
   with at that cent and disagrees with one cent higher. */
export function limitRate(limits, bandKey, thresholdPct, check = null) {
  const t = limits.thr[bandKey];
  const n = t.length;
  if (!n) return { rate: null, unbounded: false };
  const need = Math.max(1, Math.ceil(thresholdPct / 100 * n - 1e-9));   // points that must pass
  const sorted = Float64Array.from(t).sort().reverse();                 // highest limit first
  const at = sorted[need - 1];
  if (!isFinite(at)) return { rate: null, unbounded: true };
  let rate = Math.floor((at + LIMIT_EPS) * 100) / 100;
  if (check) {
    const cents = (v) => Math.round(v * 100) / 100;
    for (let i = 0; i < 5 && check(rate) < thresholdPct - 1e-9; i++) rate = cents(rate - 0.01);
    for (let i = 0; i < 5 && check(cents(rate + 0.01)) >= thresholdPct - 1e-9; i++) rate = cents(rate + 0.01);
  }
  return { rate, unbounded: false };
}

/* ---------- Who holds the ground nearby ----------
   For "how does it compare with other companies": at each sample point around the base,
   the crews that rank in the top `band` there (the subject competing at its own rate), and
   a tally by company: at what share of the points a company has a crew in the band, how
   many of its crews appear, and its lowest rate among them. Counting only; ranks and costs
   are the engine's (the same field and sample points as the rate limits above). */
export function localLeaders(subject, spec, radiusMiles, band = MOAT_CONFIG.bandOuter) {
  const points = zoneSamplePoints(subject.lat, subject.lng, radiusMiles);
  const comp = competitiveField(spec.field, subject.lat, subject.lng, spec.keep, subject).filter(c => c.id !== subject.id);
  const byCo = new Map();
  let mine = 0, rankSum = 0;
  const ranks = [];
  const rows = new Array(comp.length);
  for (const [plat, plng] of points) {
    const my = costToPoint(subject, plat, plng);
    for (let j = 0; j < comp.length; j++) rows[j] = { c: comp[j], cost: costToPoint(comp[j], plat, plng) };
    rows.sort((a, b) => a.cost - b.cost);
    let rank = 1;
    for (const r of rows) { if (r.cost < my) rank++; else break; }
    ranks.push(rank); rankSum += rank;
    if (rank <= band) mine++;
    // crews in the band at this point: competitors with fewer than `band` crews strictly cheaper,
    // the subject counted among those crews where it is cheaper
    const seen = new Set();
    for (let j = 0; j < rows.length; j++) {
      let cheaper = j;                                   // competitors before it (ties resolved below)
      while (cheaper > 0 && rows[cheaper - 1].cost === rows[j].cost) cheaper--;
      const r = 1 + cheaper + (my < rows[j].cost ? 1 : 0);
      if (r > band) break;
      const co = rows[j].c.company;
      let t = byCo.get(co);
      if (!t) { t = { company: co, points: 0, crews: new Map(), minRate: Infinity }; byCo.set(co, t); }
      if (!seen.has(co)) { seen.add(co); t.points++; }
      t.crews.set(rows[j].c.id, (t.crews.get(rows[j].c.id) || 0) + 1);
      if (rows[j].c.rate < t.minRate) t.minRate = rows[j].c.rate;
    }
  }
  const n = points.length;
  ranks.sort((a, b) => a - b);
  const companies = [...byCo.values()].map(t => ({
    company: t.company, points: t.points, share: n ? t.points / n * 100 : 0,
    crews: t.crews.size, minRate: t.minRate,
    topCrew: [...t.crews.entries()].sort((a, b) => b[1] - a[1])[0][0],
  })).sort((a, b) => b.points - a.points || a.minRate - b.minRate);
  return {
    n, band, competitors: comp.length, companies,
    subjectShare: n ? mine / n * 100 : 0, subjectPoints: mine,
    avgRank: n ? rankSum / n : null,
    medianRank: !n ? null : n % 2 ? ranks[(n - 1) / 2] : (ranks[n / 2 - 1] + ranks[n / 2]) / 2,
  };
}

/* ---------- Rate grid ----------
   User-visible, user-controlled grid. Hard cap keeps a typo from freezing the
   tab; a truncated grid is REPORTED, never silent. */
export const RATE_GRID_CAP = 60;
export function rateGrid({ min, max, step }) {
  const rates = [];
  let truncated = false;
  if (!(step > 0) || !(max >= min)) return { rates, truncated };
  for (let r = min; r <= max + 1e-9; r = Math.round((r + step) * 100) / 100) {
    if (rates.length >= RATE_GRID_CAP) { truncated = true; break; }
    rates.push(Math.round(r * 100) / 100);
  }
  return { rates, truncated };
}

/* ---------- Rate headroom ----------
   Approved semantics: a placement "meets band N" when its appearance-
   frequency share (share of sampled points with rank ≤ N) is ≥ the user's
   threshold X%. Headroom = the HIGHEST tested rate that still qualifies —
   explicitly a function of the reported grid. If qualification is
   non-contiguous over the grid (re-entry at a higher rate), that is
   surfaced, never smoothed. `rows` must be ascending by rate. */
export function headroomFromRows(rows, bandKey, thresholdPct) {
  const qual = rows.map(r => r.share[bandKey] >= thresholdPct);
  let headroom = null, headroomRow = null;
  for (let i = rows.length - 1; i >= 0; i--) {
    if (qual[i]) { headroom = rows[i].rate; headroomRow = rows[i]; break; }
  }
  const firstFail = qual.indexOf(false);
  const lastPass = qual.lastIndexOf(true);
  const nonMonotonic = firstFail !== -1 && lastPass > firstFail;
  // Where the answer sits on the tested grid (2026-11-30). A pass at the highest tested rate
  // only says the limit is AT LEAST that; a pass at only the lowest says it may be lower; no
  // pass says nothing about where the limit is. The UI used to print all three as a plain
  // dollar figure or a bare "—".
  const n = rows.length;
  const status = !n ? 'empty'
    : lastPass === -1 ? 'none'
    : lastPass === n - 1 ? 'at-top'
    : lastPass === 0 ? 'at-bottom'
    : 'within';
  // Closest miss (for 'none'): the tested rate with the highest share in the band.
  let best = null;
  for (const r of rows) if (!best || r.share[bandKey] > best.share[bandKey]) best = r;
  return {
    headroom, headroomRow, nonMonotonic, status, bestRow: best,
    qualifyingRates: rows.filter((r, i) => qual[i]).map(r => r.rate),
  };
}

/* ---------- Premium viability (read-only Rate Desert consumer) ----------
   Consumes the EXISTING Rate Desert metric exactly as the overlay computes a
   cell: the overlay cell that contains the site (desertCellAt), scored over the
   overlay's own sub-sample points (desertSamplePoints) by the overlay's own
   stats fold (computeRateDesertHoverStats) — average rate of the cheapest topN
   survivors after the desert's point-local thinning at the current PL. So the
   figure quoted for a site IS the number the Rate Desert overlay shows when you
   hover that spot. (It used to score the site's single point, which the overlay
   never does — the two differed by up to ~$2/hr at the same place, enough to
   flip the class label.) Where the overlay draws no cell (centre off US land /
   outside its bounds) the site's own point is used and `basis` says so.
   Nothing is re-derived; class labels reuse DESERT_CONFIG's thresholds and the
   overlay's wording. Always evaluated over the REAL market (the desert is a
   market-structure view; scenario composition never alters it). */
export function premiumViability(lat, lng, realCrews, plKey) {
  const keep = effectiveKeepFraction(plKey);
  const cell = desertCellAt(lat, lng);
  const stats = cell ? computeRateDesertHoverStats(desertSamplePoints(cell.latS, cell.lngW), realCrews, keep) : null;
  const avg = stats ? stats.avg : computeDesertCell(lat, lng, realCrews, keep);
  if (avg == null) return null;
  const klass = avg >= DESERT_CONFIG.highRate ? 'strong rate desert'
    : avg <= DESERT_CONFIG.lowRate ? 'cheap field dominates' : 'mixed';
  return { avg, klass, topN: DESERT_CONFIG.topN, basis: stats ? 'cell' : 'point' };
}

/* ---------- Candidate DDL pool (approved: unique real crew DDP sites) ----------
   The distinct real dispatch locations in the active year (398 in FY2025, 470 in FY2026) — exact
   coordinates of proven places. Never generated grid points, never centroids.
   The 4-decimal key matches DATA.ddpGroups' existing site identity. */
export function candidateSites(realCrews) {
  const seen = new Map();
  for (const c of realCrews) {
    const key = `${c.lat.toFixed(4)},${c.lng.toFixed(4)}`;
    let s = seen.get(key);
    if (!s) { s = { key, lat: c.lat, lng: c.lng, label: c.hucc_name, ddl: c.ddl, crews: [] }; seen.set(key, s); }
    s.crews.push(c.id);
  }
  return [...seen.values()];
}

/* Nearest K sites to an anchor (engine haversine), for bounding the search. */
export function nearestSites(sites, lat, lng, k) {
  return sites
    .map(s => ({ ...s, dist: haversine(lat, lng, s.lat, s.lng) }))
    .sort((a, b) => a.dist - b.dist)
    .slice(0, k);
}

/* ---------- Redundancy / cannibalization cells ----------
   A crew's competitive cells over a prebuilt scenario field, using the EXACT
   company-coverage cell math from map.js showCoverage: the shared global
   lattice (moatLatticePoints at coverage reach, US-land-masked) ranked by
   moatScoreCell over the composed field at keep = 1. */
const PLANNER_COV_CFG = { cellDegrees: MOAT_CONFIG.cellDegrees, maxRadius: MOAT_CONFIG.coverageRadius };
export function crewCompetitiveCells(crew, field) {
  const out = [];
  for (const [lat, lng] of moatLatticePoints(crew, PLANNER_COV_CFG, { landMask: true })) {
    // `cost` is kept so redundancyFold can take a crew OUT of the field exactly (below).
    const { rank, myCost } = computeRankAtPoint(crew, lat, lng, field, 1.0);
    out.push({ key: coverageCellKey(lat, lng), lat, lng, rank, cost: myCost });
  }
  return out;
}

/* Fold hypo cells vs the company's existing footprint. "Competitive here"
   reuses isCoverageCompetitive (top-20, the coverage view's own cutoff).
   Components, not a verdict:
     overlap   = hypo-competitive cells the company already covers
     improves  = overlap cells where the hypo's rank BEATS the company's best
     newReach  = hypo-competitive cells the company does not cover
     pctNew    = newReach / hypo-competitive cells */
/* `without` (2026-11-30): the crew being judged, when it is part of the field the
   company footprints were ranked over. The question is "what ground does the REST of the
   company hold without this crew?" — but the rest's ranks were computed with the crew
   present, so wherever it is cheaper than a sister crew it pushed that sister one place
   down (rank 20 → 21 drops it out of the band). Before this fix those cells were counted
   as the crew's "new reach" (Torres T2C239 at PL3: 33% unique reported, 26% true).
   Removing one crew changes another crew's competition rank by exactly one where the
   removed crew was strictly cheaper, so the correction is exact and needs no re-run.
   Company cells must carry `cost` (crewCompetitiveCells provides it). */
export function redundancyFold(hypoCells, companyCellsList, { without = null, collect = false } = {}) {
  const companyBest = new Map(); // cell key -> company's best (lowest) competitive rank
  for (const cells of companyCellsList) {
    for (const c of cells) {
      const rank = without && c.cost != null && costToPoint(without, c.lat, c.lng) < c.cost ? c.rank - 1 : c.rank;
      if (!isCoverageCompetitive(rank)) continue;
      const b = companyBest.get(c.key);
      if (b == null || rank < b) companyBest.set(c.key, rank);
    }
  }
  const hypoComp = hypoCells.filter(c => isCoverageCompetitive(c.rank));
  let overlap = 0, newReach = 0, improves = 0;
  const newCells = [], sharedCells = [];   // collect: the cells behind the two counts (map view)
  for (const c of hypoComp) {
    const b = companyBest.get(c.key);
    if (b == null) { newReach++; if (collect) newCells.push(c); }
    else { overlap++; if (c.rank < b) improves++; if (collect) sharedCells.push(c); }
  }
  return {
    ...(collect ? { newCells, sharedCells } : {}),
    hypoCompetitiveCells: hypoComp.length, overlap, newReach, improves,
    // null = the subject is top-20 nowhere on the lattice: "share of its footprint that is
    // new" is undefined then — it is NOT 0% new (which read as "fully overlapped").
    pctNew: hypoComp.length ? newReach / hypoComp.length * 100 : null,
    companyCompetitiveCells: companyBest.size,
    band: MOAT_CONFIG.bandOuter,
  };
}
