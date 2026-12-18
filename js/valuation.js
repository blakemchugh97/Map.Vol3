/* ============================================================
   valuation.js — Phase 1, Step 1: the reference definition of the
   v0 area-basis accounting. PURE (no DOM, no Leaflet).

   NOT imported by the app. The shipped tools fold this same
   accounting from ranks they already hold (ui.js moatAreaScore,
   map.js coverageAreaScore, sweep.js runSweep, planner.js) rather
   than re-rank every cell here. What holds them to this file is
   tests/coverage.test.js "valuation …": score ≡ Σ computeCrewFootprint,
   companyScore ≡ the Coverage best-per-cell fold, marginalValue, and
   the pluggable layers. Change the accounting here and there together.

   ⚠ NO ranking or cost math lives in this file (same contract as
   planner.js). Ranks come from the UNMODIFIED engine
   (computeRankAtPoint over moatLatticePoints cells); the canonical
   rank→weight mapping is the engine's own bandScore. This module
   only folds engine outputs through pluggable weight layers.

   score(crew, config) = Σ over cells:
     demand_weight(cell) × rank_weight(rank_of(crew, cell)) × rate_factor(crew)

   CANONICAL_BASELINE (owner ruling 2026-07-16): the GRADED
   bandScore surface — v0 rank_weight ≡ dispatch.js:bandScore, so
   with v0 layers score(crew) reproduces Σ computeCrewFootprint(...)
   .score EXACTLY (regression fixture). The build spec's "top-N
   binary" v0 is a simplified description, NOT the fixture; a binary
   table is available as an optional override only.

   Honesty labels: everything here is area-basis under
   `demand: uniform (v0)` and `competitors: static`. Nothing in this
   module is a "value". ASSUMPTION_LABELS is that wording; the app's
   copy of it is ui.js ASSUME_HTML.
   ============================================================ */

import {
  computeRankAtPoint, moatLatticePoints, coverageCellKey, bandScore,
} from './dispatch.js';
import { MOAT_CONFIG } from './config.js';

/* ---------- Pluggable v0 layers ---------- */
export const DEMAND_UNIFORM = () => 1.0;              // v0: uniform demand
export const RANK_WEIGHT_BASELINE = bandScore;        // v0 CANONICAL (graded)
export const RATE_FACTOR_UNIT = () => 1.0;            // v0: score = weighted area

/* Optional non-canonical override: the spec's top-N binary, provided
   as a factory so tools can offer it explicitly — never the default. */
export const rankWeightTopN = (n) => (rank) => (rank <= n ? 1.0 : 0.0);

/* Labels every scored output must render (Phase 1 honesty rules). */
export const ASSUMPTION_LABELS = ['demand: uniform (v0)', 'competitors: static'];
export const BASIS_LABEL = 'area-basis (v0)';

/* Cell config for company-level accounting (DEC-1a, proposed default):
   the company-coverage reach + US-land mask, matching planner.js
   crewCompetitiveCells / map.js showCoverage. Single-crew score()
   defaults to the single-crew moat disc (MOAT_CONFIG, no mask). */
export const COMPANY_CELL_CFG = {
  cellDegrees: MOAT_CONFIG.cellDegrees,
  maxRadius:   MOAT_CONFIG.coverageRadius,
};

/* ---------- config ----------
   { field, keep }         REQUIRED — the evaluated crew field + keep
                           fraction, exactly as composeScenarioField
                           (planner.js) returns them, or realCrews +
                           effectiveKeepFraction(plKey) for "current
                           reality". The scenario mechanism IS this
                           parameter; the engine never changes.
   { cellCfg, landMask }   cell lattice (defaults differ per function)
   { demandWeight, rankWeight, rateFactor }  pluggable layers (v0 above)
*/

/* ---------- score(crew, config) ----------
   With v0 layers and default cellCfg this equals
   Σ computeCrewFootprint(crew, field, keep).score exactly
   (same lattice, same computeRankAtPoint, same bandScore). */
export function score(crew, config) {
  const {
    field, keep,
    cellCfg = MOAT_CONFIG, landMask = false,
    demandWeight = DEMAND_UNIFORM,
    rankWeight = RANK_WEIGHT_BASELINE,
    rateFactor = RATE_FACTOR_UNIT,
  } = config;
  const rf = rateFactor(crew, config);
  let total = 0;
  const cells = [];
  for (const [lat, lng] of moatLatticePoints(crew, cellCfg, { landMask })) {
    const { rank } = computeRankAtPoint(crew, lat, lng, field, keep);
    const weight = demandWeight(lat, lng) * rankWeight(rank) * rf;
    total += weight;
    cells.push({ key: coverageCellKey(lat, lng), lat, lng, rank, weight });
  }
  return { total, cells };
}

/* ---------- companyScore(companyCrews, config) ----------
   Company-net accounting: each lattice cell counts ONCE, at the
   company's BEST (lowest) rank there — the exact best-per-cell fold
   aggregateCoverageCells uses (bandScore is non-increasing in rank,
   so best rank ⇔ max cell score). Prevents double counting.
   rate_factor is intentionally absent at company level in v0 (it is
   1.0; a per-crew factor over a shared cell is Phase-2 semantics). */
export function companyScore(companyCrews, config) {
  const {
    field, keep,
    cellCfg = COMPANY_CELL_CFG, landMask = true,
    demandWeight = DEMAND_UNIFORM,
    rankWeight = RANK_WEIGHT_BASELINE,
  } = config;
  const best = new Map(); // cell key -> { lat, lng, rank, crewId }
  for (const crew of companyCrews) {
    for (const [lat, lng] of moatLatticePoints(crew, cellCfg, { landMask })) {
      const key = coverageCellKey(lat, lng);
      const { rank } = computeRankAtPoint(crew, lat, lng, field, keep);
      const b = best.get(key);
      if (!b || rank < b.rank) best.set(key, { lat, lng, rank, crewId: crew.id });
    }
  }
  let total = 0;
  for (const c of best.values()) total += demandWeight(c.lat, c.lng) * rankWeight(c.rank);
  return { total, cells: best };
}

/* ---------- marginalValue(crew, companyCrews, config) ----------
   companyScore(all) − companyScore(all − crew). Counterfactual is
   FULL removal: the crew leaves both the company set AND the
   evaluated field (siblings' ranks may improve where it was ahead —
   the honest "crew gone" world; ≥ 0 by construction). Area-basis,
   never labeled "value" in UI despite the spec's name. */
export function marginalValue(crew, companyCrews, config) {
  const withAll = companyScore(companyCrews, config).total;
  const others = companyCrews.filter((c) => c.id !== crew.id);
  const without = companyScore(others, {
    ...config,
    field: config.field.filter((c) => c.id !== crew.id),
  }).total;
  return { marginal: withAll - without, withAll, without };
}
