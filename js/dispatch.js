/* ============================================================
   dispatch.js — pure math & simulation engine.
   No DOM. No Leaflet. Deterministic, testable functions.
   ============================================================ */

import { NICC, ZONE_SIM, MOAT_CONFIG, DESERT_CONFIG, effectiveKeepFraction, tierForRank } from './config.js';

/* ---------- Geometry ---------- */
export function haversine(lat1, lng1, lat2, lng2) {
  const R = NICC.earthRadiusMiles;
  const dLat = (lat2 - lat1) * Math.PI / 180;
  const dLng = (lng2 - lng1) * Math.PI / 180;
  const a = Math.sin(dLat / 2) ** 2 +
            Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) *
            Math.sin(dLng / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

/* ---------- NICC dispatch cost ---------- */
// base_cost is pre-computed (rate × 20 × 14 × 8).
// Travel term: rate × 20 people ÷ 50 mph × dist × 2 (round trip).
export function niccCost(crew, dist) {
  return crew.base_cost + (crew.rate * NICC.crewSize / NICC.speed) * dist * 2;
}

/* Same formula as the stored base_cost, with binary floating-point noise removed.
   The rounding (to a millionth of a dollar) is NOT a model change. The data files
   store the exact decimal (131801.6), but rate × 20 × 14 × 8 in binary floating point
   lands a hair off for 108 FY2025 / 183 FY2026 crews (58.84 → 131801.60000000003).
   A what-if copy of a crew at its OWN rate (makeRateVariant) was therefore a
   trillionth of a dollar dearer than the real crew, lost every cost tie it should
   win as the subject, and dropped behind its same-DDP same-rate neighbours — so
   "rate sensitivity" at an unchanged rate reported a change (T2C216 FY2026: top-10
   70% → 45%) and the planner's rate sweep started from a wrong baseline. Rounded,
   baseCostFor(c.rate) === c.base_cost for every crew in both years (see tests). */
export function baseCostFor(rate) {
  return Math.round(rate * NICC.crewSize * NICC.rotation * NICC.hoursPerDay * 1e6) / 1e6;
}

export function costToPoint(crew, lat, lng) {
  return niccCost(crew, haversine(crew.lat, crew.lng, lat, lng));
}

/* ---------- PL thinning (POINT-LOCAL) ----------
   Drop the cheapest (1 - keepFraction) of crews BY COST TO A SPECIFIC POINT.
   This models "the cheapest option AT THIS POINT is already taken" and is the
   right lens for the rate-desert overlay (a per-location market-structure view).

   ⚠️ Do NOT use this to thin a crew's competitors for ranking. Ranking by cost to
   the same point you thinned by is circular: it deletes exactly the competitors
   that beat the subject *here*, so an expensive crew with no real local advantage
   rockets to rank #1 (its 42 beaters get thinned). Ranking views use the GLOBAL
   thinning below instead. See [[competitiveField]]. */
export function thinField(crews, incidentLat, incidentLng, keepFraction) {
  if (keepFraction >= 1.0) return crews.slice();
  // Precompute each cost once (N haversines), then sort — NOT in the comparator,
  // which would recompute costToPoint O(n log n) times.
  const ranked = crews
    .map(c => ({ c, cost: costToPoint(c, incidentLat, incidentLng) }))
    .sort((a, b) => a.cost - b.cost);
  return ranked.slice(Math.floor(ranked.length * (1 - keepFraction))).map(x => x.c);
}

/* ---------- PL thinning (GLOBAL — the availability model for ranking) ----------
   ASSUMPTION, NOT CONTRACT. The agreement ranks crews by the cost formula above and calls
   down the list until an available crew accepts; it says nothing about preparedness
   levels. This scenario treats the cheapest (1 − keep) share of the field as already
   committed elsewhere, nationally, regardless of the point being scored. The keep shares
   per PL (config.js PL_CONFIG) are planning assumptions with no calibration data behind
   them; see the Help text "Availability assumption".

   Because the surviving set is point-INDEPENDENT (the higher-rate crews, the same
   everywhere), ranking the survivors by cost-to-point is not circular: an expensive crew
   is still beaten by the cheaper survivors near it.

   THE CUT IS A RATE THRESHOLD (2026-11-30). It used to be a crew count — drop exactly
   floor(n × (1 − keep)) crews after a stable sort — which had three faults:
     • the cut usually fell inside a group of crews with the same rate (FY2026 PL3: 12 of
       the 24 crews at $59.25 were dropped, 12 kept), and which ones went was decided by
       crew-id order — arbitrary, and nothing in the contract supports it;
     • selecting a crew removed it from the count (n − 1), which moved the cut by one crew
       and so changed OTHER crews' ranks depending on which crew happened to be selected;
     • adding a hypothetical crew or a what-if rate shifted the cut the same way.
   Now the threshold is the base cost of the crew at position floor(n × (1 − keep)) in the
   REAL field (hypothetical crews left out; what-if variants counted at their real rate),
   and every crew at or above it is kept. Crews tied on rate are kept or set aside
   together, the result does not depend on input order, and selecting a crew or placing a
   hypothetical never changes who else is available. The kept share is therefore "at
   least keep", e.g. 628 of 880 at PL3 rather than 616. Deterministic and pure. */
const _cutCache = new WeakMap();   // crews array → Map(keep → base-cost threshold)
const realBase = (c) => (c._realBaseCost != null ? c._realBaseCost : c.base_cost);

export function thinCutoff(crews, keepFraction) {
  if (!(keepFraction < 1.0)) return -Infinity;
  let byKeep = _cutCache.get(crews);
  if (byKeep && byKeep.has(keepFraction)) return byKeep.get(keepFraction);
  const costs = [];
  for (const c of crews) if (!c.hypo) costs.push(realBase(c));
  costs.sort((a, b) => a - b);
  const idx = Math.floor(costs.length * (1 - keepFraction));
  const cut = idx <= 0 ? -Infinity : (idx >= costs.length ? Infinity : costs[idx]);
  if (!byKeep) { byKeep = new Map(); _cutCache.set(crews, byKeep); }
  byKeep.set(keepFraction, cut);
  return cut;
}

/* Is this crew available under the scenario's threshold? A what-if variant is judged at
   the rate it is being tested at; real crews at their own rate. */
const keptBy = (cut) => (c) => c.base_cost >= cut;

export function thinFieldGlobal(crews, keepFraction, cutoff = thinCutoff(crews, keepFraction)) {
  if (keepFraction >= 1.0) return crews.slice();
  return crews.filter(keptBy(cutoff));
}

/* What a keep share means for a real field, in crews and dollars — for labels. One
   source for the Field card, the crew list and the Planner, so none of them re-derives
   the thinning arithmetic. `cutoffRate` is the lowest hourly rate still available
   (null when nobody is set aside). */
export function fieldAvailability(crews, keepFraction) {
  const real = crews.filter(c => !c.hypo);
  const cut = thinCutoff(crews, keepFraction);
  const kept = real.filter(keptBy(cut)).length;
  const cutCrew = cut > -Infinity ? real.find(c => c.base_cost === cut) : null;
  return { total: real.length, kept, setAside: real.length - kept,
           cutoffRate: cutCrew ? cutCrew.rate : null };
}

/* ---------- The ONE competitive field (Model D) ----------
   Single source of truth for "who is available to fight a fire at this point,"
   shared by every ranking view (moat color/hover, zone sim, dropped incident) so
   they can never disagree. Two ideas combine here:

   1. AVAILABILITY — the global rate threshold above (point-independent).
   2. THE SUBJECT (Model D) — the analyzed crew is the question being asked ("if this
      crew is available, where does it stand?") and is ALWAYS kept, even when its own
      rate is below the threshold. With `selectedCrew` null the whole field is thinned
      literally. The threshold is computed from the whole field INCLUDING the subject
      (at its real rate), so who else survives never depends on which crew is selected.

   `lat`/`lng` are accepted for signature stability but unused (thinning is global). */
export function competitiveField(allCrews, lat, lng, keepFraction, selectedCrew = null) {
  if (!selectedCrew) return thinFieldGlobal(allCrews, keepFraction);
  const cut = thinCutoff(allCrews, keepFraction);
  const survivors = allCrews.filter(c => c.id !== selectedCrew.id && (keepFraction >= 1.0 || c.base_cost >= cut));
  return [selectedCrew, ...survivors];
}

/* ---------- Coverage competitive field (multi-subject, SET exemption) ----------
   The company-coverage union evaluates a whole SET of selected crews at once: every
   selected crew is always available (exempt from thinning) and every non-selected crew
   is thinned by the same global threshold as everywhere else (computed from the whole
   field, so it matches the single-crew views). Deselecting a crew moves it into the
   thinnable external field. The set is point-independent, so callers build it once and
   rank over it with no further thinning (keep = 1). `cutoff` may be passed to pin the
   threshold to a larger reference field (the Planner's Replace scenario removes crews
   from the market but keeps the year's threshold). Pure. */
export function coverageCompetitiveField(selectedCrews, allCrews, keepFraction, cutoff = thinCutoff(allCrews, keepFraction)) {
  const selectedIds = new Set(selectedCrews.map(c => c.id));
  const external = allCrews.filter(c => !selectedIds.has(c.id));
  return [...selectedCrews, ...thinFieldGlobal(external, keepFraction, cutoff)];
}

/* Competition rank of a cost among a list of costs: 1 + how many are STRICTLY cheaper.
   The contract settles exact cost ties by a chance drawing; the app does not simulate
   the drawing. Every surface reports the best place a tied crew could draw and says how
   many crews it is tied with, so one crew has one rank everywhere. */
export function competitionRank(myCost, costs) {
  let rank = 1, tied = 0;
  for (const k of costs) { if (k < myCost) rank++; else if (k === myCost) tied++; }
  return { rank, tied };
}

/* ---------- Incident ranking ----------
   Rank every available crew by cost to the incident point, over the SAME Model-D
   field the moat/zone sim use (so a selected crew's incident rank equals the rank
   the moat overlay shows at that point). Returns rows with distance, travel/mob
   hours, cost. `selectedCrew` is the hypothesis to keep always-available (null when
   no crew is selected → literal full-field thinning).

   THE TIME FILTER IS A DISPLAY LENS, NOT A RANK INPUT. Rank is a pure function of
   the NICC cost ordering, so it is assigned over the FULL cost field FIRST, and the
   time filter only HIDES rows whose mobilization exceeds the limit afterward. The
   ranks of the surviving rows are therefore their true cost ranks (with gaps where
   unreachable crews were removed). If we filtered before ranking — the old behavior
   — removing far-but-cheap crews silently renumbered everyone, inflating a nearby
   expensive crew from (say) #130 to #15 and CONTRADICTING the moat overlay, which
   never time-filters. Ranking first guarantees moat rank === incident rank for any
   crew the time filter leaves visible. */
export function rankIncident(crews, lat, lng, plKey, timeFilter, selectedCrew = null) {
  const keepFraction = effectiveKeepFraction(plKey);
  const field = competitiveField(crews, lat, lng, keepFraction, selectedCrew);

  let rows = field.map(crew => {
    const dist = haversine(crew.lat, crew.lng, lat, lng);
    const travelHours = dist / NICC.speed;
    const mobHours = travelHours + NICC.mobBufferHours;
    return { crew, dist, travelHours, mobHours, cost: niccCost(crew, dist) };
  });

  // Rank over the full cost ordering BEFORE hiding anything, so ranks match the moat.
  // Competition ranking ("1 + strictly cheaper"): crews with exactly the same cost (same
  // rate, same base) share a rank and carry `tied` = how many others share it. The
  // contract breaks such ties by a drawing; the rank shown is the best a tied crew can draw.
  rows.sort((a, b) => a.cost - b.cost);
  for (let i = 0; i < rows.length; ) {
    let j = i;
    while (j + 1 < rows.length && rows[j + 1].cost === rows[i].cost) j++;
    for (let k = i; k <= j; k++) { rows[k].rank = i + 1; rows[k].tied = j - i; }
    i = j + 1;
  }

  // Time filter hides unreachable crews from the list; it does NOT renumber ranks.
  if (timeFilter != null) rows = rows.filter(r => r.mobHours <= timeFilter);
  return rows;
}

/* ---------- Sample points inside a circle ----------
   Sunflower (Vogel) distribution: the golden-angle spiral places ~n points with
   quasi-uniform spatial density and no row/column banding — visually far more
   even than a square lattice clipped to a disc. r = sqrt(t) gives equal-area
   radial density (points don't bunch at the center). Returns exactly n points,
   all inside the radius, as [lat, lng] pairs. */
export function generateGridPoints(centerLat, centerLng, radiusMiles, n = ZONE_SIM.points) {
  const points = [];
  const degLat = radiusMiles / 69.0;
  const degLng = radiusMiles / (69.0 * Math.cos(centerLat * Math.PI / 180));
  const golden = Math.PI * (3 - Math.sqrt(5)); // ~2.39996 rad
  // Always sample the crew's own DDP (center) first.
  points.push([centerLat, centerLng]);
  for (let i = 1; i < n; i++) {
    const r = Math.sqrt(i / (n - 1));   // 0..1, equal-area
    const theta = i * golden;
    points.push([
      centerLat + r * degLat * Math.sin(theta),
      centerLng + r * degLng * Math.cos(theta),
    ]);
  }
  return points;
}

/* The points the radius simulation and the planner's placement tests actually score:
   the sunflower grid above, minus points that are not US land (ZONE_SIM.landMask).
   generateGridPoints itself is unchanged — this only decides which of its points count,
   using the same US-land polygon the moat / coverage / cushion / sweep cells are cut by.
   For a crew far from any coast or border nothing is dropped and results are identical
   to the unmasked grid. Returns [lat, lng][] (may be fewer than n; empty only when no
   US land lies within the radius). */
export function zoneSamplePoints(centerLat, centerLng, radiusMiles, n = ZONE_SIM.points) {
  const pts = generateGridPoints(centerLat, centerLng, radiusMiles, n);
  return ZONE_SIM.landMask ? pts.filter(([la, ln]) => isUSLand(la, ln)) : pts;
}

/* ---------- Band-based moat scoring ----------
   Maps a crew's rank at a point to a 0..1 score representing how safely it sits in
   the "useful competitive band" (top-10 to top-20). 1.0 = deeply in top-10 |
   0.0 = at/beyond ~2× the outer band (rank 40+).
   The anchors at rank 1 (1.0), 10 (0.70) and 20 (0.35) are load-bearing: the
   two-company coverage tints (classifyDuoCell / duoTintFraction, DUO_TOP10) read
   strength against them, so they MUST NOT move. Only the post-top-20 tail was
   steepened — it used to crawl to ~0.10 at rank 40 and not reach 0 until rank ~90,
   which painted ranks the incident table calls "weak" (25–40) as lingering orange.
   It now fades linearly to 0 by rank 40 so color stops over-implying competitiveness
   past the band. */
export function bandScore(rank) {
  if (rank <= 10) return Math.max(0.70, 1.0 - (rank - 1) * 0.033); // 1→1.0, 10→0.70
  if (rank <= 20) return 0.70 - (rank - 10) * 0.035;                // 10→0.70, 20→0.35
  if (rank <= 40) return Math.max(0, 0.35 - (rank - 20) * 0.0175);  // 20→0.35, 40→0.00
  return 0;                                                          // 40+ → no moat strength
}

/* Exact rank of selectedCrew at a point over the shared Model-D field (subject
   always available, competitors thinned). This is the SAME field rankIncident
   builds, so the moat's rank here equals the subject's rank in the incident table.
   Returns { rank, myCost, fieldSize, bestComp, bestCompCost }. */
export function computeRankAtPoint(selectedCrew, lat, lng, allCrews, keepFraction) {
  const field = competitiveField(allCrews, lat, lng, keepFraction, selectedCrew); // subject first
  const myCost = costToPoint(selectedCrew, lat, lng);
  let rank = 1, tied = 0, bestComp = null, bestCompCost = Infinity;
  for (const c of field) {
    if (c.id === selectedCrew.id) continue; // skip the subject; rank it against competitors
    const cost = costToPoint(c, lat, lng);
    if (cost < myCost) rank++;
    else if (cost === myCost) tied++;      // exact tie: shares the rank (see competitionRank)
    if (cost < bestCompCost) { bestCompCost = cost; bestComp = c; }
  }
  return { rank, tied, myCost, fieldSize: field.length, bestComp, bestCompCost };
}

/* ============================================================
   Company-wide coverage (multi-crew moat) — pure helpers
   These reuse the EXACT single-crew rank math (computeRankAtPoint) so the
   company view follows identical behavior; only the rendering differs (map.js).
   ============================================================ */

/* Stable cell id for a lattice point. Footprints from different crews are snapped
   to the same global lattice (see moatLatticePoints), so coincident cells share a
   key and can be aggregated into overlap. */
export const coverageCellKey = (lat, lng) => `${lat.toFixed(4)},${lng.toFixed(4)}`;

/* Crew selection for the coverage view — the "select by price range" primitive.
   Returns the subset of allCrews constrained by company, price tier(s), and/or an
   explicit id set (all provided constraints are AND-ed; null/empty = unconstrained).
   Tier reuses the app-wide price→color mapping (tierForRank), so a "range" is a
   tier band — no new mapping is invented. */
export function selectCoverageCrews(allCrews, { company = null, tiers = null, ids = null } = {}) {
  const tierSet = tiers && tiers.length ? new Set(tiers) : null;
  const idSet   = ids && ids.length ? new Set(ids) : null;
  return allCrews.filter((c) => {
    if (company != null && c.company !== company) return false;
    if (tierSet && !tierSet.has(tierForRank(c.rate))) return false;
    if (idSet && !idSet.has(c.id)) return false;
    return true;
  });
}

/* Lattice points (cell centers) within a crew's competitive disc, snapped to a
   GLOBAL grid of cfg.cellDegrees so footprints from different crews coincide.
   Geometry only — no ranking. With { landMask: true }, cells over ocean / Canada /
   Mexico are dropped (same US-land polygon the rate-desert overlay uses), so the
   company-coverage map cuts off at the coastline and border. Returns [lat, lng][]. */
export function moatLatticePoints(crew, cfg = MOAT_CONFIG, { landMask = false } = {}) {
  const step = cfg.cellDegrees, r = cfg.maxRadius;
  const degLat = r / 69.0;
  const degLng = r / (69.0 * Math.cos(crew.lat * Math.PI / 180));
  const snap = (v) => Math.round(v / step) * step;
  const pts = [];
  for (let lat = snap(crew.lat - degLat); lat <= crew.lat + degLat + 1e-9; lat += step)
    for (let lng = snap(crew.lng - degLng); lng <= crew.lng + degLng + 1e-9; lng += step) {
      if (haversine(crew.lat, crew.lng, lat, lng) > r) continue;
      if (landMask && !isUSLand(lat, lng)) continue;
      pts.push([lat, lng]);
    }
  return pts;
}

/* Evaluate ONE cell for a crew using the EXACT single-crew moat math: the crew's
   rank vs the full field (computeRankAtPoint) mapped to the 0..1 band score
   (bandScore) the single-crew moat colors by. Every cell in the disc is returned
   (no threshold) so the company map shows the same red→emerald gradient. */
export function moatScoreCell(crew, lat, lng, allCrews, keepFraction) {
  const { rank, fieldSize, bestComp } = computeRankAtPoint(crew, lat, lng, allCrews, keepFraction);
  return { rank, fieldSize, bestComp, score: bandScore(rank) };
}

/* A crew's full moat: every cell across its disc with rank + band score. This is
   exactly the single-crew moat, just returned as data. Synchronous convenience for
   tests; the live overlay runs the same per-cell evaluation through runChunked. */
export function computeCrewFootprint(crew, allCrews, keepFraction, cfg = MOAT_CONFIG) {
  const out = [];
  for (const [lat, lng] of moatLatticePoints(crew, cfg)) {
    const { rank, score } = moatScoreCell(crew, lat, lng, allCrews, keepFraction);
    out.push({ key: coverageCellKey(lat, lng), lat, lng, rank, score });
  }
  return out;
}

/* Union many crews' moats into one cell map: each cell takes the BEST (max) band
   score across the crews whose disc covers it — i.e. "is ANY selected crew
   competitive here?" — so coloring by that score yields corridors of green where
   at least one crew has an advantage. `crews` keeps every covering crew (id, rank,
   score) for the hover readout. Pure. Input: [{ crew, cells }]. */
export function aggregateCoverageCells(perCrew) {
  const byCell = new Map();
  for (const { crew, cells } of perCrew) {
    for (const cell of cells) {
      let agg = byCell.get(cell.key);
      if (!agg) { agg = { key: cell.key, lat: cell.lat, lng: cell.lng, best: -Infinity, bestCrew: null, crews: [] }; byCell.set(cell.key, agg); }
      agg.crews.push({ id: crew.id, rank: cell.rank, score: cell.score });
      if (cell.score > agg.best) { agg.best = cell.score; agg.bestCrew = crew.id; }
    }
  }
  return byCell;
}

/* "Competitive here" for the coverage view: a crew counts as competitive at a cell
   when its rank falls within the moat's outer band (top-20). This is the SAME
   threshold the coverage hover readout and per-crew highlight already use, reused
   here so the single-company gradient and the two-company discrete coloring agree
   on what "competitive" means. */
export function isCoverageCompetitive(rank) { return rank <= MOAT_CONFIG.bandOuter; }

/* Two-company classification for a unioned coverage cell. `groupOf(id)` maps a
   covering crew id to 'A' | 'B' | null (null = assigned to neither company, e.g. an
   excluded hypo). Returns { a, b, category, strengthA, strengthB } where:
     - a/b      = "this company has at least one competitive crew (top-20) here"
     - category ∈ 'both' | 'a' | 'b' | 'neither'
     - strengthA/strengthB = each company's best-rank moat strength here, the SAME
       0..1 bandScore the single-company moat shades by (bandScore of the company's
       best/lowest rank among its covering crews; 0 if the company isn't here).
   The strengths drive the one-sided company tint in map.js (companyBlendColor),
   reusing the existing rank-band fade rather than any new scoring. Pure. */
export function classifyDuoCell(agg, groupOf) {
  let a = false, b = false, bestRankA = Infinity, bestRankB = Infinity;
  for (const c of agg.crews) {
    const g = groupOf(c.id);
    if (g === 'A') { if (c.rank < bestRankA) bestRankA = c.rank; if (isCoverageCompetitive(c.rank)) a = true; }
    else if (g === 'B') { if (c.rank < bestRankB) bestRankB = c.rank; if (isCoverageCompetitive(c.rank)) b = true; }
  }
  const strengthA = bestRankA === Infinity ? 0 : bandScore(bestRankA);
  const strengthB = bestRankB === Infinity ? 0 : bandScore(bestRankB);
  return { a, b, category: a && b ? 'both' : a ? 'a' : b ? 'b' : 'neither', strengthA, strengthB };
}

/* ---------- Zone (competitive radius) simulation ----------
   Model D: the analyzed crew is the hypothesis ("if dispatched here") and is
   ALWAYS available. PL thinning models *competitors* being drawn to other fires,
   not the subject — so we thin only the competitor field and always include the
   selected crew. (Thinning the full field, as in the brief's literal spec, lets
   a locally-cheap crew thin itself out of its own analysis at high PL.) This also
   makes the zone sim consistent with the moat overlay, which already exempts the
   selected crew. */
export function runZoneSimulation(selectedCrew, radiusMiles, allCrews, plKey) {
  const points = zoneSamplePoints(selectedCrew.lat, selectedCrew.lng, radiusMiles);
  const keepFraction = effectiveKeepFraction(plKey);
  const results = {
    ranks: [], win: 0, top5: 0, top10: 0, top20: 0,
    band1_5: 0, band6_10: 0, band11_20: 0, band21plus: 0,
    threats: {}, points,
    // grid points left out because they are not US land (0 unless ZONE_SIM.landMask)
    off_land: ZONE_SIM.points - points.length,
  };

  for (const [lat, lng] of points) {
    // Same Model-D field as the moat + incident table (subject always available,
    // competitors thinned), so the zone sim's ranks match what they show.
    const ranked = competitiveField(allCrews, lat, lng, keepFraction, selectedCrew)
      .map(c => ({ c, cost: costToPoint(c, lat, lng) }))
      .sort((a, b) => a.cost - b.cost)
      .map(x => x.c);
    const myIdx = ranked.findIndex(c => c.id === selectedCrew.id);
    if (myIdx === -1) continue; // defensive; selectedCrew is always present
    const myRank = myIdx + 1;
    results.ranks.push(myRank);
    if (myRank === 1)  results.win++;
    if (myRank <= 5)   results.top5++;
    if (myRank <= 10)  results.top10++;
    if (myRank <= 20)  results.top20++;
    // exclusive band buckets
    if      (myRank <= 5)  results.band1_5++;
    else if (myRank <= 10) results.band6_10++;
    else if (myRank <= 20) results.band11_20++;
    else                   results.band21plus++;

    for (let i = 0; i < myIdx; i++) {
      const t = ranked[i].id;
      results.threats[t] = (results.threats[t] || 0) + 1;
    }
  }

  const n = results.ranks.length;
  results.win_pct    = n > 0 ? (results.win   / n * 100).toFixed(1) : '0';
  results.top5_pct   = n > 0 ? (results.top5  / n * 100).toFixed(1) : '0';
  results.top10_pct  = n > 0 ? (results.top10 / n * 100).toFixed(1) : '0';
  results.top20_pct  = n > 0 ? (results.top20 / n * 100).toFixed(1) : '0';
  results.avg_rank   = n > 0 ? (results.ranks.reduce((a, b) => a + b, 0) / n).toFixed(1) : '0';
  if (n > 0) {
    const s = [...results.ranks].sort((a, b) => a - b);
    results.median_rank = (n % 2 === 0
      ? ((s[n / 2 - 1] + s[n / 2]) / 2)
      : s[Math.floor(n / 2)]).toFixed(1);
  } else {
    results.median_rank = '0';
  }
  results.total_pts = n;

  results.threat_list = Object.entries(results.threats)
    .filter(([, cnt]) => cnt / n >= ZONE_SIM.threatThreshold)
    .sort((a, b) => b[1] - a[1])
    .slice(0, ZONE_SIM.maxThreats)
    .map(([id, cnt]) => ({
      id,
      beat_pct: (cnt / n * 100).toFixed(0),
      crew: allCrews.find(c => c.id === id),
    }));

  return results;
}

/* ---------- Rate sensitivity ---------- */
/* A what-if copy of a crew at another rate. `_realBaseCost` remembers the crew's real
   base cost so the availability threshold (thinCutoff) is computed from the real field:
   testing a rate must not move who else is assumed available. */
export function makeRateVariant(crew, testRate, overrides = {}) {
  return { ...crew, rate: testRate, base_cost: baseCostFor(testRate),
           _realBaseCost: realBase(crew), ...overrides };
}

export function rateSensitivity(selectedCrew, testRate, radius, allCrews, plKey) {
  const testCrew = makeRateVariant(selectedCrew, testRate);
  const base = runZoneSimulation(selectedCrew, radius, allCrews, plKey);
  const test = runZoneSimulation(
    testCrew, radius,
    allCrews.map(c => (c.id === selectedCrew.id ? testCrew : c)),
    plKey
  );
  return {
    base, test,
    delta_top10: (parseFloat(test.top10_pct) - parseFloat(base.top10_pct)).toFixed(1),
    delta_top20: (parseFloat(test.top20_pct) - parseFloat(base.top20_pct)).toFixed(1),
    delta_top5:  (parseFloat(test.top5_pct)  - parseFloat(base.top5_pct)).toFixed(1),
    delta_win:   (parseFloat(test.win_pct)   - parseFloat(base.win_pct)).toFixed(1),
    delta_rank:  (parseFloat(test.avg_rank)  - parseFloat(base.avg_rank)).toFixed(1),
    delta_base:  baseCostFor(testRate) - baseCostFor(selectedCrew.rate),
    // Rank among the OTHER crews at the test rate. Excluding the subject is
    // load-bearing: allCrews still holds the subject at its CURRENT rate, so a
    // raise (testRate > current) would otherwise count the subject's own old self
    // as "cheaper" and inflate the new rank by one.
    new_gl_rank: allCrews.filter(c => c.id !== selectedCrew.id && c.rate < testRate).length + 1,
  };
}

/* ---------- Breakeven rate ----------
   Rate at which selected crew ties the #1 threat crew at the zone center.
   Both NICC costs are linear in rate, so solve for testRate exactly. */
export function breakevenRate(selectedCrew, threatCrew, centerLat, centerLng) {
  if (!threatCrew) return null;
  const dThis   = haversine(selectedCrew.lat, selectedCrew.lng, centerLat, centerLng);
  const dThreat = haversine(threatCrew.lat, threatCrew.lng, centerLat, centerLng);
  // cost(rate) = rate × (crewSize·shiftHours·days + crewSize/speed·2·d) — linear in rate
  const fixed = NICC.crewSize * NICC.rotation * NICC.hoursPerDay;
  const perMile = NICC.crewSize / NICC.speed * 2;
  const threatCost = threatCrew.rate * (fixed + perMile * dThreat);
  const myFactor   = fixed + perMile * dThis;
  return threatCost / myFactor;
}

/* ---------- Moat cell readout ----------
   Full exact readout at a point: the selected crew's NICC cost, the single
   cheapest *available* OTHER crew after PL thinning, and the margin
   (bestCompetitorCost - myCost; positive => selected crew is cheaper).
   If PL thinned out every competitor, the crew is effectively the only option,
   so margin caps at strongAdvantage (reads green rather than blank). */
export function moatReadout(selectedCrew, cellLat, cellLng, allCrews, keepFraction) {
  const myCost = niccCost(selectedCrew, haversine(selectedCrew.lat, selectedCrew.lng, cellLat, cellLng));
  // At PL-none (keep>=1) the only requirement is the single cheapest competitor,
  // so iterate the full list directly (skipping self) — no array copies. Thinning
  // only needs the allocated/sorted path when PL actually removes the cheap field.
  let field, needsSkip;
  if (keepFraction >= 1.0) { field = allCrews; needsSkip = true; }
  else { field = thinFieldGlobal(allCrews.filter(c => c.id !== selectedCrew.id), keepFraction); needsSkip = false; }
  let bestCompCost = Infinity, bestCompCrew = null;
  for (const c of field) {
    if (needsSkip && c.id === selectedCrew.id) continue;
    const cost = costToPoint(c, cellLat, cellLng);
    if (cost < bestCompCost) { bestCompCost = cost; bestCompCrew = c; }
  }
  const margin = bestCompCrew ? bestCompCost - myCost : MOAT_CONFIG.strongAdvantage;
  return { myCost, bestCompCost, bestCompCrew, margin };
}

export function computeMoatCell(cellLat, cellLng, selectedCrew, allCrews, keepFraction) {
  const dist = haversine(selectedCrew.lat, selectedCrew.lng, cellLat, cellLng);
  if (dist > MOAT_CONFIG.maxRadius) return null;
  return moatReadout(selectedCrew, cellLat, cellLng, allCrews, keepFraction).margin;
}

/* ---------- Debug: cross-check the four views at one point ----------
   Side-by-side readout of everything that should agree at a coordinate, for the
   PL-thinning consistency audit. Returns the moat color/hover rank
   (computeRankAtPoint) + its band score, the legacy dollar margin (moatReadout,
   a DIFFERENT concept — kept here so the audit shows it explicitly), and the
   subject's rank in the dropped-incident table (rankIncident) at the SAME coords
   and PL. After the Model-D unification `moatRank === incidentRank` (consistent:true).
   Pure; ui.js exposes it on window.__moatAudit for manual console testing. */
export function auditMoatPoint(selectedCrew, lat, lng, allCrews, plKey, timeFilter = null) {
  const keepFraction = effectiveKeepFraction(plKey);
  const ro = computeRankAtPoint(selectedCrew, lat, lng, allCrews, keepFraction);
  const incident = rankIncident(allCrews, lat, lng, plKey, timeFilter, selectedCrew);
  const myRow = incident.find(r => r.crew.id === selectedCrew.id);
  const { margin } = moatReadout(selectedCrew, lat, lng, allCrews, keepFraction);
  // The time filter only HIDES rows; it never changes rank. So the subject is either
  // visible with its true (moat-matching) rank, or hidden because it cannot mobilize
  // in time — which is an availability fact, NOT a moat/incident contradiction.
  const mobHours = haversine(selectedCrew.lat, selectedCrew.lng, lat, lng) / NICC.speed + NICC.mobBufferHours;
  const subjectReachable = timeFilter == null || mobHours <= timeFilter;
  return {
    crew: selectedCrew.id, rate: selectedCrew.rate, coords: { lat, lng }, plKey, keepFraction, timeFilter,
    moatRank: ro.rank, moatFieldSize: ro.fieldSize, bandScore: bandScore(ro.rank),
    cheapestCompetitor: ro.bestComp ? ro.bestComp.id : null,
    moatMargin: margin, // moatReadout's dollar gap to the cheapest competitor (legacy concept)
    incidentRank: myRow ? myRow.rank : null,       // null === hidden by the time filter
    incidentVisible: !!myRow, subjectReachable, mobHours: +mobHours.toFixed(1),
    incidentFieldSize: incident.length,
    // Consistent when the subject's visible rank equals the moat rank, OR when it is
    // hidden purely because the time filter says it can't reach in time.
    consistent: myRow ? myRow.rank === ro.rank : !subjectReachable,
  };
}

/* ---------- Rate desert hover stats ----------
   Aggregate the surviving cheapest-topN rate across a cell's sample points.
   For each point we thin the field, take the cheapest `topN` survivors, and
   record the avg / lowest / highest RATE among them. The cell's reported value
   is the mean of those per-point stats (mirrors the existing avg-of-avgs), so
   the min ≤ avg ≤ max ordering is preserved.
   Returns { avg, min, max, n } or null if no sample point had any survivors
   (graceful empty handling for ocean / fully-thinned cells). */
export function computeRateDesertHoverStats(points, allCrews, keepFraction) {
  const per = [];
  for (const [lat, lng] of points) {
    const field = thinField(allCrews, lat, lng, keepFraction);
    if (field.length === 0) continue;
    // precompute costs once, then sort (avoid haversine in the comparator)
    const ranked = field
      .map(c => ({ c, cost: costToPoint(c, lat, lng) }))
      .sort((a, b) => a.cost - b.cost);
    const topN = ranked.slice(0, Math.min(DESERT_CONFIG.topN, ranked.length));
    const rates = topN.map(x => x.c.rate);
    per.push({
      avg: rates.reduce((s, r) => s + r, 0) / rates.length,
      min: Math.min(...rates),
      max: Math.max(...rates),
    });
  }
  if (!per.length) return null;
  const mean = (sel) => per.reduce((s, p) => s + sel(p), 0) / per.length;
  return { avg: mean(p => p.avg), min: mean(p => p.min), max: mean(p => p.max), n: per.length };
}

/* ---------- Rate desert cell (single point) ----------
   Back-compat scalar (avg only); delegates to the stats helper above. */
export function computeDesertCell(cellLat, cellLng, allCrews, keepFraction) {
  const s = computeRateDesertHoverStats([[cellLat, cellLng]], allCrews, keepFraction);
  return s ? s.avg : null;
}

/* ---------- Rate desert: the overlay's cell for a location ----------
   The overlay (map.js showDesert) tiles DESERT_CONFIG.bounds in cellDegrees squares,
   skips cells that hold no US land, and scores each as the mean over a samplesPerCell
   sub-grid (land points only). "Holds US land" = its centre or any of its sub-sample
   points is land. (The test used to be the centre alone: the whole northern row, whose
   centres sit exactly on the 49° border line, and 45 other coast / border cells were
   never drawn although the code below already scores a cell on its land sub-samples —
   leaving crews along the Canadian border and the Oregon coast with no rate-desert
   reading.)
   These two helpers ARE that layout — shared so the overlay and anything that quotes
   "the rate-desert value here" (planner.js premiumViability) read the same cell the
   same way and cannot drift apart. Geometry only; the metric itself is unchanged. */
export function desertSamplePoints(latS, lngW, d = DESERT_CONFIG.cellDegrees, n = DESERT_CONFIG.samplesPerCell) {
  const s = Math.max(1, Math.round(Math.sqrt(n)));
  const pts = [];
  for (let r = 0; r < s && pts.length < n; r++)
    for (let c = 0; c < s && pts.length < n; c++)
      pts.push([latS + (r + 0.5) / s * d, lngW + (c + 0.5) / s * d]);
  const land = pts.filter(([la, ln]) => isUSLand(la, ln));
  return land.length ? land : [[latS + d / 2, lngW + d / 2]];
}
/* Does the cell whose SW corner is (latS, lngW) hold any US land? */
export function desertCellHasLand(latS, lngW, d = DESERT_CONFIG.cellDegrees, n = DESERT_CONFIG.samplesPerCell) {
  if (isUSLand(latS + d / 2, lngW + d / 2)) return true;
  const s = Math.max(1, Math.round(Math.sqrt(n)));
  for (let r = 0; r < s; r++)
    for (let c = 0; c < s; c++)
      if (isUSLand(latS + (r + 0.5) / s * d, lngW + (c + 0.5) / s * d)) return true;
  return false;
}
/* The overlay cell containing (lat, lng), or null when the overlay draws no cell there
   (outside its bounds, or the cell holds no US land). */
export function desertCellAt(lat, lng) {
  const d = DESERT_CONFIG.cellDegrees, b = DESERT_CONFIG.bounds;
  if (!(lat >= b.minLat && lat < b.maxLat && lng >= b.minLng && lng < b.maxLng)) return null;
  const latS = b.minLat + Math.floor((lat - b.minLat) / d) * d;
  const lngW = b.minLng + Math.floor((lng - b.minLng) / d) * d;
  return desertCellHasLand(latS, lngW) ? { latS, lngW, cLat: latS + d / 2, cLng: lngW + d / 2 } : null;
}

/* ---------- US land mask ----------
   Simplified contiguous-US outline ([lng,lat]) used as a practical land mask so
   the rate-desert grid skips obvious ocean / non-US cells. Great Lakes count as
   land (acceptable approximation). */
export const US_LAND_POLY = [
  [-124.7, 48.4], [-124.4, 46.3], [-124.4, 43.0], [-124.2, 40.4], [-122.4, 37.8],
  [-120.6, 34.5], [-117.1, 32.5], [-114.7, 32.7], [-111.1, 31.3], [-108.2, 31.3],
  [-106.5, 31.8], [-103.0, 29.0], [-101.5, 29.8], [-99.5, 27.5], [-97.4, 25.9],
  [-97.2, 27.8], [-95.3, 28.9], [-93.8, 29.7], [-91.0, 29.2], [-89.0, 29.2],
  [-88.0, 30.4], [-85.5, 29.7], [-83.0, 29.1], [-82.8, 27.8], [-81.8, 26.0],
  [-80.4, 25.2], [-80.6, 28.5], [-81.4, 30.7], [-80.9, 32.0], [-78.5, 33.8],
  [-75.5, 35.2], [-76.0, 37.0], [-75.1, 38.8], [-74.0, 40.5], [-71.9, 41.3],
  [-70.7, 41.7], [-70.8, 43.1], [-67.0, 44.8], [-69.2, 47.4], [-71.5, 45.0],
  [-75.0, 45.0], [-76.5, 43.6], [-79.2, 43.3], [-82.5, 41.7], [-83.2, 46.0],
  [-84.4, 46.5], [-88.4, 48.3], [-90.0, 48.1], [-95.2, 49.0], [-104.0, 49.0],
  [-114.0, 49.0], [-123.0, 49.0],
];
export function pointInPoly(lng, lat, poly) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i][0], yi = poly[i][1], xj = poly[j][0], yj = poly[j][1];
    const hit = ((yi > lat) !== (yj > lat)) &&
      (lng < (xj - xi) * (lat - yi) / (yj - yi) + xi);
    if (hit) inside = !inside;
  }
  return inside;
}
export function isUSLand(lat, lng) { return pointInPoly(lng, lat, US_LAND_POLY); }

// True point-in-polygon for a GeoJSON Polygon/MultiPolygon, layered on pointInPoly.
// A point is inside a part when it's inside that part's outer ring and outside its
// holes; for a MultiPolygon it's inside if inside ANY part (so islands count). Border
// points resolve deterministically via pointInPoly's half-open (yi>lat)!==(yj>lat)
// rule, so a crew exactly on a shared GACC border lands in exactly one region.
export function pointInGeometry(lng, lat, geom) {
  const parts = geom.type === 'Polygon' ? [geom.coordinates]
              : geom.type === 'MultiPolygon' ? geom.coordinates : [];
  for (const rings of parts) {
    if (!pointInPoly(lng, lat, rings[0])) continue;        // outside this part's outer ring
    let inHole = false;
    for (let k = 1; k < rings.length; k++) {
      if (pointInPoly(lng, lat, rings[k])) { inHole = true; break; }
    }
    if (!inHole) return true;
  }
  return false;
}

/* ---------- Zone stats ---------- */
// Summarize a set of crews into the popup stat shape (or null if empty).
function summarizeCrew(zoneCrew) {
  if (zoneCrew.length === 0) return null;
  const rates = zoneCrew.map(c => c.rate);
  const companies = [...new Set(zoneCrew.map(c => c.company))];
  const sorted = zoneCrew.slice().sort((a, b) => a.rate - b.rate);
  return {
    crew_count: zoneCrew.length,
    company_count: companies.length,
    avg_rate: (rates.reduce((a, b) => a + b, 0) / rates.length).toFixed(2),
    min_rate: Math.min(...rates).toFixed(2),
    max_rate: Math.max(...rates).toFixed(2),
    cheapest: sorted[0],
  };
}

export function zoneStats(dispUnitID, allCrews) {
  return summarizeCrew(allCrews.filter(c => c.disp_unit_id === dispUnitID));
}

// Aggregate stats across a GACC region. `gaccOfCrew` maps crew.id -> GACC
// abbreviation by true point-in-polygon membership (see ui.js buildCrewGacc), so the
// popup stats match the auto-filtered list exactly.
export function gaccStats(gacc, allCrews, gaccOfCrew) {
  if (!gacc) return null;
  return summarizeCrew(allCrews.filter(c => gaccOfCrew[c.id] === gacc));
}

/* ---------- Async chunked iteration (non-blocking overlays) ----------
   Calls `work(item, index)` for each item, yielding to the browser
   every `chunk` items. `onProgress(done,total)` fires after each chunk.
   Uses setTimeout(0) so it keeps progressing even in throttled/background
   tabs where requestAnimationFrame is paused. Returns a cancel handle. */
export function runChunked(items, work, { chunk = 60, onProgress, onDone } = {}) {
  let i = 0;
  let cancelled = false;
  const total = items.length;
  function step() {
    if (cancelled) return;
    const end = Math.min(i + chunk, total);
    for (; i < end; i++) work(items[i], i);
    if (onProgress) onProgress(i, total);
    if (i < total) setTimeout(step, 0);
    else if (onDone) onDone();
  }
  setTimeout(step, 0);
  return { cancel() { cancelled = true; } };
}
