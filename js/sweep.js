/* ============================================================
   sweep.js — Phase 1, Step 3: rate sweep + cliff detection +
   sibling inheritance. PURE (no DOM, no Leaflet).

   Same contract as planner.js / cushion.js / valuation.js: NO cost
   or rank formula is invented here. Every dollar is costToPoint on
   an engine-made rate variant (makeRateVariant); the field is the
   engine's own composed+thinned field; rank = "1 + how many field
   costs are strictly cheaper" — the LITERAL definition inside
   computeRankAtPoint, applied as a counting fold over engine costs
   (cross-checked against computeRankAtPoint in the harness); exact
   crossing rates come from the engine's breakevenRate. Scores fold
   through bandScore (the canonical rank_weight, Step-1 ruling).

   Why one field pass per cell is exact: competitors' costs do not
   depend on the SUBJECT's rate, and PL thinning is GLOBAL (thin-
   FieldGlobal is point-independent), so the surviving field and its
   per-cell costs are fixed across the whole sweep. Only the
   subject's own cost moves — recomputed per rate through
   costToPoint(makeRateVariant(...)), never scaled or approximated.

   Language guardrail (spec): everything here is "competitive area
   at rate X" — never "value". No recommended rate exists anywhere
   in this module's outputs.
   ============================================================ */

import {
  competitiveField, costToPoint, makeRateVariant, breakevenRate,
  moatLatticePoints, coverageCellKey, bandScore, haversine,
} from './dispatch.js';
import { MOAT_CONFIG } from './config.js';

/* ---------- Shared red/amber/green fate convention ----------
   THE single implementation (spec: reused by Steps 5 and 7 — import
   these, never redefine per view). `gained` covers rate DECREASES
   (the default band reaches −10%), outside the ceded-cell R/A/G. */
export const FATE = { RETAINED: 'retained', INHERITED: 'inherited', LOST: 'lost', GAINED: 'gained' };
export const FATE_COLORS = {
  retained:  [ 16, 185, 129],  // green — still held by the subject
  inherited: [245, 158, 11],   // amber — a same-company sibling holds the band
  lost:      [239,  68,  68],  // red — ceded to an external competitor
  gained:    [139,  92, 246],  // violet — newly held (rate decrease)
};

/* ---------- Sweep grid ----------
   Default band −10%…+25% of the current rate (spec), step $0.25/hr
   (app rates are $/hr; the spec's $/day example converts to ≈$0.16/hr
   at 20 crew × 8 hr — $0.25 is the nearest sane UI step). The CURRENT
   rate is always inserted exactly: it is the baseline every diff and
   cliff percentage is anchored to. Reuses planner.js's cap philosophy:
   a typo must not freeze the tab; truncation is reported, never silent. */
export const SWEEP_GRID_CAP = 120;
/* When the requested step would need more than the cap, the STEP IS WIDENED so the whole
   band is still covered — it is never cut short. (Cutting at the cap always removed the
   top of the band, i.e. the rate INCREASES the sweep exists to test: at a $0.05 step a
   $60 crew was swept $54.00–$59.95 and nothing above its current rate, after which the
   lose-rate surface painted every cell "held through the grid".) `widened` + `stepUsed`
   report it. `baseInserted` says the current rate was added between two regular grid
   points — detectCliffs needs that so the split interval is still judged as one step. */
export function sweepGrid(currentRate, { minPct = -10, maxPct = 25, step = 0.25 } = {}) {
  const lo = Math.max(1, currentRate * (1 + minPct / 100));
  const hi = currentRate * (1 + maxPct / 100);
  const base = Math.round(currentRate * 100) / 100;
  const rates = [];
  if (!(step > 0) || !(hi >= lo)) return { rates, truncated: false, widened: false, stepUsed: step, baseInserted: false, baseRate: base };
  const span = hi - lo, room = SWEEP_GRID_CAP - 1;          // one slot is kept for the current rate
  let stepUsed = step;
  if (Math.floor(span / step + 1e-9) + 1 > room) stepUsed = Math.ceil(span / (room - 1) * 100) / 100;
  const n = Math.floor(span / stepUsed + 1e-9);
  const seen = new Set();
  for (let i = 0; i <= n; i++) {
    const r = Math.round((lo + i * stepUsed) * 100) / 100;   // from the index, never accumulated
    if (!seen.has(r)) { seen.add(r); rates.push(r); }
  }
  const baseInserted = !seen.has(base);
  if (baseInserted) { rates.push(base); rates.sort((a, b) => a - b); }
  return { rates, truncated: false, widened: stepUsed !== step, stepUsed, baseInserted, baseRate: base };
}

/* ---------- Cell table (one engine field pass per cell) ----------
   The effective competitor field is composed ONCE by the engine
   (competitiveField applies the same global thinning + subject
   exemption computeRankAtPoint uses; keep=1 spec fields pass through
   unchanged). Per cell we hold the engine costs sorted ascending,
   plus each same-company sibling's fixed rank among competitors.
   `siblings`: DEC-1b — same c.company as the subject for a real
   crew; for scenario mates (hypo add/replace) pass spec.mates ids
   via opts.siblingIds instead. */
export function effectiveFieldFor(subject, field, keep) {
  // Global thinning ⇒ the survivor set is location-independent; compose at the
  // subject's own coordinates and drop the prepended/duplicate subject.
  return competitiveField(field, subject.lat, subject.lng, keep, subject)
    .filter((c) => c.id !== subject.id);
}

export function sweepCellRow(subject, lat, lng, effField, siblingIds) {
  const rows = [];
  for (const c of effField) rows.push({ c, cost: costToPoint(c, lat, lng) });
  rows.sort((a, b) => a.cost - b.cost);
  const costs = rows.map((r) => r.cost);
  const siblings = [];
  for (let i = 0; i < rows.length; i++) {
    if (siblingIds.has(rows[i].c.id)) {
      // rank among FIXED crews only: 1 + strictly-cheaper fixed crews
      // (lowerBound excludes self — a cost is never < itself).
      siblings.push({ id: rows[i].c.id, cost: rows[i].cost, fixedRank: 1 + lowerBound(costs, rows[i].cost) });
    }
  }
  return { key: coverageCellKey(lat, lng), lat, lng, rows, costs, siblings };
}

export function sweepLattice(subject, cfg = MOAT_CONFIG, landMask = true) {
  return moatLatticePoints(subject, cfg, { landMask });
}

/* first index with costs[i] >= x  ⇒  count of strictly-cheaper costs */
function lowerBound(costs, x) {
  let lo = 0, hi = costs.length;
  while (lo < hi) { const m = (lo + hi) >> 1; if (costs[m] < x) lo = m + 1; else hi = m; }
  return lo;
}

/* Subject rank at a cell for a given subject cost: the exact
   computeRankAtPoint definition (1 + strictly cheaper competitors). */
const rankAt = (cell, subjCost) => 1 + lowerBound(cell.costs, subjCost);

/* ---------- The sweep ----------
   For each rate: an engine rate variant, its engine cost per cell,
   rank, bandScore fold (crew scope), and the company-net fold — each
   cell counted ONCE at min(subject rank, best sibling rank), i.e.
   companyScore's accounting restricted to this lattice domain. Both
   scores are AREA-basis on the subject's 350mi disc; the company-net
   line is exact within that domain (outside it, only crews whose
   costs never change hold their ranks). */
export function runSweep(subject, rates, cells, { band = MOAT_CONFIG.bandOuter } = {}) {
  const steps = [];
  for (const rate of rates) {
    const variant = makeRateVariant(subject, rate);
    let score = 0, companyScore = 0, heldCount = 0;
    const ranks = new Int32Array(cells.length);
    const held = new Set();
    for (let i = 0; i < cells.length; i++) {
      const cell = cells[i];
      const subjCost = costToPoint(variant, cell.lat, cell.lng);
      const rank = rankAt(cell, subjCost);
      ranks[i] = rank;
      score += bandScore(rank);
      let best = rank;
      for (const s of cell.siblings) {
        const sRank = s.fixedRank + (subjCost < s.cost ? 1 : 0);
        if (sRank < best) best = sRank;
      }
      companyScore += bandScore(best);
      if (rank <= band) { held.add(cell.key); heldCount++; }
    }
    steps.push({ rate, score, companyScore, ranks, held, heldCount });
  }
  return steps;
}

/* ---------- Fate classification (shared R/A/G) ----------
   Diff of one step against the CURRENT-rate baseline step. For every
   cell the baseline holds (rank ≤ band): retained / inherited (a
   same-company sibling holds the band at the new rate) / lost. Cells
   newly held at the step (rate decrease) are gained. Returns
   [{cell, fate, rankBefore, rankAfter, inheritor|winner}]. */
export function classifyFates(baseStep, step, cells, subject, rate, { band = MOAT_CONFIG.bandOuter } = {}) {
  const variant = makeRateVariant(subject, rate);
  const out = [];
  for (let i = 0; i < cells.length; i++) {
    const cell = cells[i];
    const before = baseStep.ranks[i], after = step.ranks[i];
    const wasHeld = before <= band, isHeld = after <= band;
    if (!wasHeld && !isHeld) continue;
    let fate, inheritor = null, winner = null;
    if (wasHeld && isHeld) fate = FATE.RETAINED;
    else if (!wasHeld && isHeld) fate = FATE.GAINED;
    else {
      const subjCost = costToPoint(variant, cell.lat, cell.lng);
      let bestSib = null, bestSibRank = Infinity;
      for (const s of cell.siblings) {
        const sRank = s.fixedRank + (subjCost < s.cost ? 1 : 0);
        if (sRank < bestSibRank) { bestSibRank = sRank; bestSib = s; }
      }
      if (bestSibRank <= band) { fate = FATE.INHERITED; inheritor = bestSib.id; }
      else { fate = FATE.LOST; winner = cell.rows.length ? cell.rows[0].c.id : null; }
    }
    out.push({ key: cell.key, lat: cell.lat, lng: cell.lng, fate, rankBefore: before, rankAfter: after, inheritor, winner });
  }
  return out;
}

/* ---------- Cliff detection ----------
   Steps ascend by rate; the score is non-increasing in rate (a higher
   rate can only raise the subject's cost). A cliff is a consecutive-
   step drop exceeding noisePct% of the BASELINE (current-rate) score.
   Per cliff: the ceded cells, the competitor(s) crossed there (field
   crews whose fixed cost falls between the subject's costs at the two
   rates), and the EXACT crossing rate per competitor from the
   engine's breakevenRate — the acceptance criterion's cliff−ε/+ε
   verification runs against these exact rates in the harness. */
/* `skipIdx`: index of a step that was INSERTED between two regular grid points (the
   current rate, when it is not on the grid — true for most real rates). Without it the
   one grid interval that contains the current rate was judged as two shorter steps, each
   under the threshold, so a real cliff right at the current rate went unflagged (FY2026
   T2C232 at PL3: −1.48% and −1.39% for a −2.87% step; 73 crews at PL4). With it, that
   interval is compared end to end like every other step.
   Reference for the % threshold and for dScorePct: the current-rate score; if the crew
   holds no competitive area at its current rate, the PEAK score in the swept band
   (`refKind` says which) — a 0 baseline used to turn the threshold into 0.02 raw score
   units and print every drop as "−0.0%". No area anywhere in the band → no cliffs. */
export function detectCliffs(steps, cells, subject, baseStep, { band = MOAT_CONFIG.bandOuter, noisePct = 2, skipIdx = -1 } = {}) {
  const cliffs = [];
  const refKind = baseStep.score > 0 ? 'current' : 'peak';
  const ref = refKind === 'current' ? baseStep.score : Math.max(0, ...steps.map((s) => s.score));
  if (!(ref > 0)) return cliffs;
  const noise = (noisePct / 100) * ref;
  const order = [];
  for (let k = 0; k < steps.length; k++) if (k !== skipIdx) order.push(k);
  for (let q = 0; q + 1 < order.length; q++) {
    const a = steps[order[q]], b = steps[order[q + 1]];
    const drop = a.score - b.score;
    if (drop <= noise) continue;
    const lostKeys = [];
    const crossings = new Map(); // crewId -> { crew, cells, exactRates[] }
    const vA = makeRateVariant(subject, a.rate), vB = makeRateVariant(subject, b.rate);
    const collect = (cell) => {
      const cA = costToPoint(vA, cell.lat, cell.lng), cB = costToPoint(vB, cell.lat, cell.lng);
      const from = lowerBound(cell.costs, cA), to = lowerBound(cell.costs, cB);
      for (let j = from; j < to; j++) {
        const crew = cell.rows[j].c;
        let x = crossings.get(crew.id);
        if (!x) { x = { crew, cells: 0, exactRates: [] }; crossings.set(crew.id, x); }
        x.cells++;
        const br = breakevenRate(subject, crew, cell.lat, cell.lng); // engine-exact crossing
        if (br != null && br > a.rate - 1e-9 && br <= b.rate + 1e-9) x.exactRates.push(br);
      }
    };
    for (let i = 0; i < cells.length; i++) {
      if (a.ranks[i] > band || b.ranks[i] <= band) continue; // ceded in (a,b] only
      lostKeys.push(cells[i].key);
      collect(cells[i]);
    }
    // A drop with NO ceded cell is the subject slipping to a worse rank where it still
    // scores (inside the band, or in the fading tail just outside it). It used to be
    // reported as a cliff that "crosses nobody and loses 0 cells", with no region. Name
    // the competitors crossed in the cells whose score fell instead; cliffs that do cede
    // cells are annotated exactly as before.
    const slipKeys = [];
    if (!lostKeys.length) {
      for (let i = 0; i < cells.length; i++) {
        if (bandScore(b.ranks[i]) >= bandScore(a.ranks[i])) continue;
        slipKeys.push(cells[i].key);
        collect(cells[i]);
      }
    }
    const crossed = [...crossings.values()]
      .map((x) => ({
        id: x.crew.id, company: x.crew.company, rate: x.crew.rate, cells: x.cells,
        exactRateMin: x.exactRates.length ? Math.min(...x.exactRates) : null,
        exactRateMax: x.exactRates.length ? Math.max(...x.exactRates) : null,
      }))
      .sort((p, q) => q.cells - p.cells);
    cliffs.push({
      fromRate: a.rate, toRate: b.rate,
      dScore: drop, dScorePct: (drop / ref) * 100, refKind,
      dCells: a.heldCount - b.heldCount,
      lostKeys, slipKeys, crossed,
      region: regionLabel(subject, cells, lostKeys.length ? lostKeys : slipKeys),
    });
  }
  return cliffs;
}

/* ---------- Lose-rate surface (isochrone layer data) ----------
   Per baseline-held cell: the highest swept rate at which it is still
   held, and what happens at loss (inherited by which sibling / lost
   to the cheapest competitor / held through the whole grid). Equal-
   lose-rate bands ARE the rate isochrones, as one readable surface. */
export function loseRateSurface(steps, cells, baseStep, subject, { band = MOAT_CONFIG.bandOuter } = {}) {
  const out = [];
  for (let i = 0; i < cells.length; i++) {
    if (baseStep.ranks[i] > band) continue;
    const cell = cells[i];
    let loseAt = null, prev = null;
    for (const st of steps) {
      if (st.ranks[i] <= band) { prev = st; continue; }
      loseAt = st; break;
    }
    let fate = null, inheritor = null;
    if (loseAt) {
      const subjCost = costToPoint(makeRateVariant(subject, loseAt.rate), cell.lat, cell.lng);
      let bestSib = null, bestSibRank = Infinity;
      for (const s of cell.siblings) {
        const sRank = s.fixedRank + (subjCost < s.cost ? 1 : 0);
        if (sRank < bestSibRank) { bestSibRank = sRank; bestSib = s; }
      }
      if (bestSibRank <= band) { fate = FATE.INHERITED; inheritor = bestSib.id; }
      else fate = FATE.LOST;
    }
    out.push({
      key: cell.key, lat: cell.lat, lng: cell.lng,
      heldToRate: prev ? prev.rate : null,      // last swept rate still held
      lostAtRate: loseAt ? loseAt.rate : null,  // null = held through the grid
      fate, inheritor,
      winner: cell.rows.length ? cell.rows[0].c.id : null,
    });
  }
  return out;
}

/* ---------- Human-readable region label ----------
   Display-only geometry (no market math): centroid bearing + distance
   from the subject's DDL, e.g. "NE · ~140 mi". The east-west offset is
   scaled by cos(latitude): a degree of longitude is only ~0.7 of a degree
   of latitude at 45°N, and without the scaling a region lying NNE of the
   crew was labelled NE and one lying ENE was labelled E. */
export function regionLabel(subject, cells, keys) {
  if (!keys.length) return '';
  const set = new Set(keys);
  let lat = 0, lng = 0, n = 0;
  for (const c of cells) if (set.has(c.key)) { lat += c.lat; lng += c.lng; n++; }
  if (!n) return '';
  lat /= n; lng /= n;
  const dist = haversine(subject.lat, subject.lng, lat, lng);
  const east = (lng - subject.lng) * Math.cos(((lat + subject.lat) / 2) * Math.PI / 180);
  const ang = Math.atan2(east, lat - subject.lat) * 180 / Math.PI; // 0 = N, 90 = E
  const dirs = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
  const dir = dirs[Math.round(((ang + 360) % 360) / 45) % 8];
  return `${dir} · ~${Math.round(dist)} mi`;
}
