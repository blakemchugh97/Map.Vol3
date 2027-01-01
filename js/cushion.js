/* ============================================================
   cushion.js — Phase 1, Step 2: EXTERNAL-THREAT CUSHION.
   PURE (no DOM, no Leaflet). Same contract as planner.js /
   valuation.js: NO ranking or cost math is invented here — ranks
   come from computeRankAtPoint, every dollar from costToPoint,
   the cell lattice from moatLatticePoints. This module only folds.

   NAMING RULE (spec): this metric is "external-threat cushion"
   everywhere — never plain "cushion" — so it cannot be misread as
   an all-in market cushion that includes same-company siblings.

   Definition per cell where the subject holds rank ≤ band:
     external_threat_cushion = delivered_cost(best NON-SIBLING
     competitor) − delivered_cost(subject)
   Sibling (DEC-1b, confirmed 2026-07-16) = same `c.company` as the
   subject (regardless of the Coverage selection), PLUS — in an Add /
   Replace scenario — the scenario's company mates, passed in as
   `siblingIds`. A hypothetical has no company of its own, so as a NEW
   company (probe) it has no siblings and every competitor is external;
   but in "existing company adding / replacing crews" it is being
   evaluated AS a crew of that company, and the company's own crews are
   not an external threat to it. (Before 2026-11 the mates were counted
   as external there: a hypothetical added to a 29-crew company showed a
   median "external-threat" cushion of −$379/day that was really the gap
   to its own future siblings; excluding them it is +$471/day.)
   Ties: subject cost == best external cost → cushion $0, contested.
   Negative cushion is possible for band cells the subject holds at
   rank > 1 (an external is already cheaper): shown, never clamped.
   Costs are whole-assignment dollars (the engine's unit); the
   user-facing figure is $/day = total / the assignment's days. Under the
   research brief's reading the formula is 14-hour shift × 8-day assignment,
   so days = NICC.hoursPerDay (8; historical field name). Until 2026-11-30
   this divided by NICC.rotation (14), which under that reading is hours,
   so every $/day figure was 8/14 of the per-day gap.
   ============================================================ */

import {
  competitiveField, costToPoint,
  moatLatticePoints, coverageCellKey,
} from './dispatch.js';
import { MOAT_CONFIG, NICC } from './config.js';

/* DEC-2 (confirmed): default "thin" threshold in $/day. User-configurable;
   ui.js persists the user's value (localStorage) and passes it in. */
export const CUSHION_DEFAULTS = { thinPerDay: 250 };

/* ---------- One cell ----------
   Rank comes from the engine (computeRankAtPoint — tie-consistent with the
   moat/incident table). The external scan walks the SAME Model-D field the
   engine ranked over (competitiveField with the subject exempt+prepended)
   and takes a plain minimum over non-sibling costs — no rank math.
   Sibling-adjacency (feeds Step 4 shield detection): the crew holding the
   cost position immediately ahead of or behind the subject is a sibling.
   Equal-cost neighbors make adjacency best-effort (sort order among ties is
   unspecified); the cushion dollars themselves are exact either way. */
export function externalThreatCushionCell(subject, lat, lng, field, keep, siblingIds = null) {
  const ro = competitiveFieldRank(subject, lat, lng, field, keep);
  const rows = ro.rows;
  const isSib = (c) => isSibling(subject, c, siblingIds);
  let bestExt = null, bestExtCost = Infinity;
  for (const r of rows) {
    if (!isSib(r.c) && r.cost < bestExtCost) { bestExtCost = r.cost; bestExt = r.c; }
  }
  rows.sort((a, b) => a.cost - b.cost);
  const ahead = rows[ro.rank - 2] || null;   // cost position immediately ahead
  const behind = rows[ro.rank - 1] || null;  // immediately behind
  const cushion = bestExt ? bestExtCost - ro.myCost : null; // null = no external at this PL
  return {
    rank: ro.rank, myCost: ro.myCost,
    bestExternal: bestExt, bestExternalCost: bestExt ? bestExtCost : null,
    cushion,
    cushionPerDay: cushion == null ? null : cushion / NICC.hoursPerDay,   // 8 assignment DAYS (see header)
    contested: cushion === 0,
    siblingAdjacent: !!((ahead && isSib(ahead.c)) || (behind && isSib(behind.c))),
  };
}

/* Same company as the subject, or one of the scenario's company mates (siblingIds:
   a Set of crew ids, or null when the scenario adds none). */
function isSibling(subject, crew, siblingIds = null) {
  if (subject.company != null && crew.company === subject.company) return true;
  return !!(siblingIds && siblingIds.has(crew.id));
}

/* Engine rank + the exact per-crew costs of the field it ranked over, in one
   pass (computeRankAtPoint's own loop yields rank; we keep the cost rows it
   would discard, so the external minimum and adjacency read the SAME costs). */
function competitiveFieldRank(subject, lat, lng, field, keep) {
  const f = competitiveField(field, lat, lng, keep, subject);
  const myCost = costToPoint(subject, lat, lng);
  let rank = 1;
  const rows = [];
  for (const c of f) {
    if (c.id === subject.id) continue;
    const cost = costToPoint(c, lat, lng);
    rows.push({ c, cost });
    if (cost < myCost) rank++;
  }
  return { rank, myCost, rows };
}

/* ---------- Whole-crew fold ----------
   Every land-masked cell of the subject's single-crew moat disc where it
   holds rank ≤ band (default: the app's competitive cutoff, top-20).
   Heavy (cells × field): callers drive it through runChunked; this module
   also exposes the per-cell fn so chunking stays in the caller. */
export function crewCushionCells(subject, field, keep,
    { band = MOAT_CONFIG.bandOuter, cfg = MOAT_CONFIG, landMask = true, siblingIds = null } = {}) {
  const out = [];
  for (const [lat, lng] of moatLatticePoints(subject, cfg, { landMask })) {
    const cc = externalThreatCushionCell(subject, lat, lng, field, keep, siblingIds);
    if (cc.rank > band) continue;
    out.push({ key: coverageCellKey(lat, lng), lat, lng, ...cc });
  }
  return out;
}

/* The lattice + per-cell pair for chunked driving (ui.js runChunked). */
export function cushionLattice(subject, cfg = MOAT_CONFIG, landMask = true) {
  return moatLatticePoints(subject, cfg, { landMask });
}

/* ---------- Distribution summary ----------
   Median external-threat cushion ($/day), share of held cells under the
   thin threshold, sibling-adjacent count, and the full second-threat tally:
   for each external competitor, how many held cells it is the BEST external
   threat in (spec: "top competitors by amount of won area they sit second
   in"; the #1 row is "the competitor most frequently sitting second").
   Percentages are returned WITH their absolute bases (honesty rule). */
export function cushionSummary(cells, thinPerDay = CUSHION_DEFAULTS.thinPerDay) {
  const withExt = cells.filter((c) => c.cushionPerDay != null);
  const vals = withExt.map((c) => c.cushionPerDay).sort((a, b) => a - b);
  const n = vals.length;
  const median = !n ? null : n % 2 ? vals[(n - 1) / 2] : (vals[n / 2 - 1] + vals[n / 2]) / 2;
  const thin = withExt.filter((c) => c.cushionPerDay < thinPerDay);
  const tally = new Map(); // external crew id -> { crew, cells }
  for (const c of withExt) {
    let t = tally.get(c.bestExternal.id);
    if (!t) { t = { crew: c.bestExternal, cells: 0 }; tally.set(c.bestExternal.id, t); }
    t.cells++;
  }
  const threats = [...tally.values()]
    .map((t) => ({ id: t.crew.id, rate: t.crew.rate, company: t.crew.company,
                   cells: t.cells, pctOfHeld: (t.cells / withExt.length) * 100 }))
    .sort((a, b) => b.cells - a.cells);
  return {
    heldCells: cells.length,
    withExternal: withExt.length,          // base for every % below
    noExternal: cells.length - withExt.length,
    medianPerDay: median,
    thinPerDay,
    thinCells: thin.length,
    thinPct: withExt.length ? (thin.length / withExt.length) * 100 : 0,
    contestedCells: withExt.filter((c) => c.contested).length,
    negativeCells: withExt.filter((c) => c.cushionPerDay < 0).length,
    siblingAdjacentCells: cells.filter((c) => c.siblingAdjacent).length,
    primaryThreat: threats[0] || null,
    threats,
  };
}
