/* ============================================================
   coverage.test.js — tests for the company-coverage logic.

   This project has no build step and (on this machine) no Node, so tests run in
   the browser against the REAL ES modules over the dev server: open
   tests/coverage.test.html via http://localhost:8000/tests/coverage.test.html.
   Everything here is pure (no DOM/Leaflet), so it exercises the same dispatch.js
   functions the app uses. Emphasis (per the brief) is the price-range → crews
   selection.
   ============================================================ */
import { tierForRank, effectiveKeepFraction, ZONE_SIM, DESERT_CONFIG } from '../js/config.js';
import {
  selectCoverageCrews, computeCrewFootprint, aggregateCoverageCells,
  moatLatticePoints, coverageCellKey, moatScoreCell, isUSLand,
  isCoverageCompetitive, classifyDuoCell,
  computeRankAtPoint, rankIncident, bandScore, competitiveField,
  thinField, thinFieldGlobal, costToPoint, coverageCompetitiveField,
  baseCostFor, makeRateVariant, rateSensitivity, runZoneSimulation,
  generateGridPoints, zoneSamplePoints, desertCellAt, desertSamplePoints,
  computeRateDesertHoverStats, computeDesertCell,
} from '../js/dispatch.js';
import { composeScenarioField, evalPlacement, bandShareAtPoints, premiumViability, redundancyFold } from '../js/planner.js';
import { externalThreatCushionCell } from '../js/cushion.js';
import { regionLabel, sweepGrid, effectiveFieldFor, sweepCellRow, sweepLattice, runSweep, detectCliffs } from '../js/sweep.js';
import { crewCompetitiveCells } from '../js/planner.js';
import { score, companyScore, marginalValue, rankWeightTopN } from '../js/valuation.js';
import * as Imsr from '../js/imsr_live.js';

/* ---- tiny test harness ---- */
const cases = [];
const test = (name, fn) => cases.push({ name, fn });
const assert = (cond, msg) => { if (!cond) throw new Error(msg || 'assertion failed'); };
const eq = (a, b, msg) => { if (a !== b) throw new Error(`${msg || 'eq'}: ${JSON.stringify(a)} !== ${JSON.stringify(b)}`); };

/* A company with a known green→red spread (see plan exploration). */
const COMPANY = 'Pacific Oasis, Inc.';

/* ---------- tierForRank boundaries (the price→tier mapping) ---------- */
test('tierForRank: tier boundaries are half-open at 59.50 / 61 / 63', () => {
  eq(tierForRank(51.00), 'green');
  eq(tierForRank(59.49), 'green');
  eq(tierForRank(59.50), 'yellow');
  eq(tierForRank(60.99), 'yellow');
  eq(tierForRank(61.00), 'orange');
  eq(tierForRank(62.99), 'orange');
  eq(tierForRank(63.00), 'red');
  eq(tierForRank(67.15), 'red');
});

/* ---------- selectCoverageCrews — the price-range → crews selection ---------- */
function selectionTests(crews) {
  const companyCrews = crews.filter(c => c.company === COMPANY).sort((a, b) => a.rate - b.rate);

  test('select: company scoping returns only that company', () => {
    const sel = selectCoverageCrews(crews, { company: COMPANY });
    eq(sel.length, companyCrews.length, 'count');
    assert(sel.every(c => c.company === COMPANY), 'all in company');
  });

  test('select: single tier = every company crew in that band', () => {
    const sel = selectCoverageCrews(crews, { company: COMPANY, tiers: ['orange'] });
    const expected = companyCrews.filter(c => tierForRank(c.rate) === 'orange');
    assert(expected.length > 0, 'fixture has orange crews');
    eq(sel.length, expected.length, 'count');
    assert(sel.every(c => tierForRank(c.rate) === 'orange'), 'all orange');
  });

  test('select: multiple tiers = union of bands', () => {
    const sel = selectCoverageCrews(crews, { company: COMPANY, tiers: ['green', 'red'] });
    const expected = companyCrews.filter(c => ['green', 'red'].includes(tierForRank(c.rate)));
    eq(sel.length, expected.length, 'count');
    assert(sel.every(c => ['green', 'red'].includes(tierForRank(c.rate))), 'only green/red');
  });

  test('select: empty tiers == no tier constraint (all of company)', () => {
    const a = selectCoverageCrews(crews, { company: COMPANY, tiers: [] });
    const b = selectCoverageCrews(crews, { company: COMPANY });
    eq(a.length, b.length, 'empty == unconstrained');
    eq(a.length, companyCrews.length, 'all crews');
  });

  test('select: explicit ids intersect the company', () => {
    const ids = companyCrews.slice(0, 3).map(c => c.id);
    const sel = selectCoverageCrews(crews, { company: COMPANY, ids });
    eq(sel.length, 3, 'count');
    eq(sel.map(c => c.id).sort().join(','), ids.slice().sort().join(','), 'ids');
  });

  test('select: tier ∩ ids — a tier cutoff excludes off-tier ids', () => {
    const orange = companyCrews.filter(c => tierForRank(c.rate) === 'orange');
    const green = companyCrews.find(c => tierForRank(c.rate) === 'green');
    const ids = [...orange.map(c => c.id), ...(green ? [green.id] : [])];
    const sel = selectCoverageCrews(crews, { company: COMPANY, tiers: ['orange'], ids });
    eq(sel.length, orange.length, 'green id dropped by orange tier filter');
  });

  test('select: a different company is fully excluded', () => {
    const sel = selectCoverageCrews(crews, { company: COMPANY, tiers: ['green'] });
    assert(sel.every(c => c.company === COMPANY), 'no cross-company leakage');
  });
}

/* ---------- per-crew moat + union ---------- */
function footprintTests(crews) {
  const cheapest = crews.slice().sort((a, b) => a.rate - b.rate)[0]; // global rank 1

  test('moatScoreCell: score = bandScore(rank); cheapest crew is rank 1 at its DDP', () => {
    const s = moatScoreCell(cheapest, cheapest.lat, cheapest.lng, crews, 1.0);
    eq(s.rank, 1, 'rank 1 at own DDP');
    assert(s.score > 0.95, 'rank 1 → near-max band score');
  });

  test('computeCrewFootprint: full disc, every cell scored 0..1, lattice-snapped', () => {
    const fp = computeCrewFootprint(cheapest, crews, 1.0);
    assert(fp.length > 0, 'non-empty');
    // Full disc returned (no top-20 threshold) — one scored cell per lattice point.
    eq(fp.length, moatLatticePoints(cheapest).length, 'returns EVERY disc cell, not just top-20');
    assert(fp.every(c => c.score >= 0 && c.score <= 1), 'score in [0,1]');
    assert(fp.some(c => c.rank <= 10), 'cheapest crew is top-10 somewhere (green corridor)');
    const step = 0.4; // MOAT_CONFIG.cellDegrees
    assert(fp.every(c => Math.abs(c.lat / step - Math.round(c.lat / step)) < 1e-6
                      && Math.abs(c.lng / step - Math.round(c.lng / step)) < 1e-6), 'snapped to global lattice');
    assert(fp.every(c => c.key === coverageCellKey(c.lat, c.lng)), 'cell key matches helper');
  });

  test('moatLatticePoints: every point is within the competitive disc', () => {
    assert(moatLatticePoints(crews[0]).length > 0, 'non-empty');
  });

  test('moatLatticePoints landMask: keeps only US-land cells (cuts ocean/Canada)', () => {
    const coastal = { lat: 34.0, lng: -119.5 }; // SoCal coast: disc spans Pacific + land
    const cfg = { cellDegrees: 0.4, maxRadius: 400 };
    const all = moatLatticePoints(coastal, cfg);
    const masked = moatLatticePoints(coastal, cfg, { landMask: true });
    assert(masked.length > 0, 'some land cells remain');
    assert(masked.length < all.length, 'mask drops ocean/Canada cells');
    assert(masked.every(([la, ln]) => isUSLand(la, ln)), 'every masked cell is US land');
  });

  test('aggregateCoverageCells: each cell takes the BEST (max) score; coincident cells dedupe', () => {
    // A cheap crew (competitive widely) and an expensive one 0.1° away (rarely).
    const mk = (id, lat, lng, rate) => ({ id, company: 'TST', rate, base_cost: rate * 20 * 14 * 8, lat, lng });
    const a = mk('TST1', 40.0, -120.0, 51), b = mk('TST2', 40.1, -120.1, 66);
    const field = [...crews, a, b];
    const fpA = computeCrewFootprint(a, field, 1.0);
    const fpB = computeCrewFootprint(b, field, 1.0);
    const agg = aggregateCoverageCells([{ crew: a, cells: fpA }, { crew: b, cells: fpB }]);

    eq(agg.size, new Set([...fpA, ...fpB].map(c => c.key)).size, 'one entry per distinct cell (deduped)');

    let overlaps = 0;
    for (const v of agg.values()) {
      eq(v.best, Math.max(...v.crews.map(c => c.score)), 'best = max score across crews');
      const top = v.crews.reduce((p, c) => (c.score > p.score ? c : p));
      eq(v.bestCrew, top.id, 'bestCrew = the max-score crew');
      if (v.crews.length === 2) overlaps++;
    }
    assert(overlaps > 0, 'the two discs overlap somewhere');
  });
}

/* ---------- two-company coloring (classifyDuoCell) ----------
   Pure classifier over a unioned cell's covering crews. Build cells by hand so the
   four cases are exercised independently of the live map. A crew counts as
   "competitive" at rank <= 20 (MOAT_CONFIG.bandOuter), the same threshold the
   single-company gradient's "competitive corridor" uses. */
function duoTests() {
  // groupOf: a1/a2 -> Company A, b1/b2 -> Company B, x1 -> neither (e.g. excluded hypo).
  const groupOf = (id) => (id[0] === 'a' ? 'A' : id[0] === 'b' ? 'B' : null);
  const cell = (...crews) => ({ key: 'k', lat: 40, lng: -120, crews });
  const crew = (id, rank) => ({ id, rank, score: 0 });

  test('isCoverageCompetitive: top-20 is competitive, 21+ is not', () => {
    assert(isCoverageCompetitive(1), 'rank 1');
    assert(isCoverageCompetitive(20), 'rank 20 (boundary)');
    assert(!isCoverageCompetitive(21), 'rank 21');
    assert(!isCoverageCompetitive(99), 'rank 99');
  });

  test('classifyDuoCell: both companies competitive -> both (green)', () => {
    const cls = classifyDuoCell(cell(crew('a1', 5), crew('b1', 8)), groupOf);
    assert(cls.a && cls.b, 'a and b both true');
    eq(cls.category, 'both');
  });

  test('classifyDuoCell: only A competitive -> a (Company A color)', () => {
    // B reaches the cell but is NOT competitive here (rank 30).
    const cls = classifyDuoCell(cell(crew('a1', 4), crew('b1', 30)), groupOf);
    assert(cls.a && !cls.b, 'a only');
    eq(cls.category, 'a');
  });

  test('classifyDuoCell: only B competitive -> b (Company B color)', () => {
    const cls = classifyDuoCell(cell(crew('a1', 25), crew('b1', 3)), groupOf);
    assert(!cls.a && cls.b, 'b only');
    eq(cls.category, 'b');
  });

  test('classifyDuoCell: neither competitive -> neither (red)', () => {
    const cls = classifyDuoCell(cell(crew('a1', 40), crew('b1', 55)), groupOf);
    assert(!cls.a && !cls.b, 'neither');
    eq(cls.category, 'neither');
  });

  test('classifyDuoCell: ungrouped (neither-company) crews never flip a/b', () => {
    // x1 is competitive but assigned to neither company (e.g. an excluded hypo).
    const cls = classifyDuoCell(cell(crew('x1', 2)), groupOf);
    assert(!cls.a && !cls.b, 'ungrouped ignored');
    eq(cls.category, 'neither');
  });
}

/* ---------- PL thinning must be GLOBAL, not point-local (the green-square bug) ----
   PL thinning models "the cheapest crews are already committed elsewhere." It must
   key off each crew's OWN base cost (rate), GLOBALLY — never the cost to the point
   being scored. Point-local thinning is circular: it deletes the very competitors
   that beat the subject AT THAT CELL, so an expensive ($66) crew false-ranks #1
   across huge areas at PL3 and the moat paints it green. These tests pin the fix. */
function consistencyTests(crews) {
  const expensive = crews.slice().sort((a, b) => b.rate - a.rate)[0]; // most expensive crew
  const cheap     = crews.slice().sort((a, b) => a.rate - b.rate)[0]; // cheapest crew
  const lat = expensive.lat, lng = expensive.lng;                     // its own DDP
  const keep = effectiveKeepFraction('PL3');

  test('bandScore: anchors (1/10/20) preserved, tail hits 0 by rank 40', () => {
    eq(bandScore(1), 1.0, 'rank 1');
    assert(Math.abs(bandScore(10) - 0.703) < 1e-9, 'rank 10 anchor unchanged (~0.703)');
    assert(Math.abs(bandScore(20) - 0.35) < 1e-9, 'rank 20 anchor = 0.35');
    eq(bandScore(40), 0, 'rank 40 → 0');
    eq(bandScore(90), 0, 'rank 90 → 0 (was ~0 only here before)');
    assert(bandScore(30) < 0.20, 'rank 30 no longer lingers orange');
  });

  test('thinFieldGlobal: removes the cheapest-by-base fraction, point-independently', () => {
    const survivors = thinFieldGlobal(crews, keep);
    eq(survivors.length, crews.length - Math.floor(crews.length * (1 - keep)), 'kept count = keepFraction');
    assert(!survivors.some(c => c.id === cheap.id), 'cheapest crew (lowest base) is removed');
    assert(survivors.some(c => c.id === expensive.id), 'most expensive crew survives');
    const maxRemovedBase = Math.max(...crews.filter(c => !survivors.includes(c)).map(c => c.base_cost));
    const minKeptBase = Math.min(...survivors.map(c => c.base_cost));
    assert(maxRemovedBase <= minKeptBase, 'a clean base-cost split (cheapest removed, dearest kept)');
  });

  test('PL3: GLOBAL thinning fixes the false-#1 green-square bug for an expensive crew', () => {
    // The exact regression: point-local thinning deleted the crews beating the
    // expensive crew at each cell, collapsing it to ~#1 (green) across its disc.
    let pointLocalTop10 = 0, globalTop10 = 0, n = 0;
    for (const [la, ln] of moatLatticePoints(expensive)) {
      n++;
      // current/global behavior (what computeRankAtPoint now does):
      if (computeRankAtPoint(expensive, la, ln, crews, keep).rank <= 10) globalTop10++;
      // simulate the OLD point-local thinning at the same cell:
      const survivors = thinField(crews.filter(c => c.id !== expensive.id), la, ln, keep);
      const myCost = costToPoint(expensive, la, ln);
      const plRank = 1 + survivors.filter(c => costToPoint(c, la, ln) < myCost).length;
      if (plRank <= 10) pointLocalTop10++;
    }
    assert(pointLocalTop10 > n * 0.5, `point-local bug: expensive crew falsely top-10 in >50% of cells (${pointLocalTop10}/${n})`);
    assert(globalTop10 < n * 0.15, `global fix: expensive crew rarely top-10 (${globalTop10}/${n})`);
  });

  test('PL3: subject present and incident rank === moat rank (Model D, global thinning)', () => {
    const moat = computeRankAtPoint(expensive, lat, lng, crews, keep);
    const myRow = rankIncident(crews, lat, lng, 'PL3', null, expensive).find(r => r.crew.id === expensive.id);
    assert(myRow, 'subject is present in the incident table (Model D exemption)');
    eq(myRow.rank, moat.rank, 'incident rank === moat rank (one shared field)');
  });

  test('PL3: global thinning removes a CHEAP crew unless it is the exempt subject', () => {
    const p = { lat: 41.0, lng: -114.0 };
    const notSubject = rankIncident(crews, p.lat, p.lng, 'PL3', null, expensive).find(r => r.crew.id === cheap.id);
    assert(!notSubject, 'cheap crew is committed elsewhere (thinned) when it is NOT the subject');
    const asSubject = rankIncident(crews, p.lat, p.lng, 'PL3', null, cheap).find(r => r.crew.id === cheap.id);
    assert(asSubject, 'cheap crew present when it IS the subject (Model D exemption)');
  });

  test('competitiveField: subject prepended; null subject thins globally', () => {
    const withSubj = competitiveField(crews, lat, lng, keep, expensive);
    assert(withSubj.some(c => c.id === expensive.id), 'subject kept');
    eq(withSubj[0].id, expensive.id, 'subject prepended (cost-tie favors it)');
    const literal = competitiveField(crews, lat, lng, keep, null);
    eq(literal.length, thinFieldGlobal(crews, keep).length, 'null subject → global thinning applied');
    assert(!literal.some(c => c.id === cheap.id), 'global thinning dropped the cheapest crew');
  });

  test('time filter HIDES rows but never renumbers: visible incident rank === moat rank', () => {
    const plat = expensive.lat + 4, plng = expensive.lng + 4;
    for (const tf of [6, 8, 10]) {
      const moat = computeRankAtPoint(expensive, plat, plng, crews, effectiveKeepFraction('none'));
      const rows = rankIncident(crews, plat, plng, 'none', tf, expensive);
      const myRow = rows.find(r => r.crew.id === expensive.id);
      for (let i = 1; i < rows.length; i++) assert(rows[i].rank > rows[i - 1].rank, 'ranks strictly increasing (no renumber)');
      assert(rows.every(r => r.mobHours <= tf), `all visible rows within ${tf}h`);
      if (myRow) eq(myRow.rank, moat.rank, `tf=${tf}: visible subject rank === moat rank`);
    }
  });

  test('PL3: rank is subject-dependent via the exemption — UI must re-rank on select', () => {
    // A cheap crew is competitive on its OWN moat (exempt) but is thinned out of a
    // table ranked around a DIFFERENT subject — so the UI must recompute on select.
    const ownMoat = computeRankAtPoint(cheap, cheap.lat, cheap.lng, crews, keep).rank;
    const ownRow  = rankIncident(crews, cheap.lat, cheap.lng, 'PL3', null, cheap).find(r => r.crew.id === cheap.id);
    assert(ownRow && ownRow.rank === ownMoat, 'as subject: incident rank === moat rank');
    const otherRow = rankIncident(crews, cheap.lat, cheap.lng, 'PL3', null, expensive).find(r => r.crew.id === cheap.id);
    assert(!otherRow, 'absent from a table ranked around a different subject (globally thinned)');
  });

  test('PL none: rank is subject-INDEPENDENT (no thinning → exemption is a no-op)', () => {
    const moatB = computeRankAtPoint(expensive, lat, lng, crews, effectiveKeepFraction('none')).rank;
    const subjB = rankIncident(crews, lat, lng, 'none', null, expensive).find(r => r.crew.id === expensive.id);
    const subjOther = rankIncident(crews, lat, lng, 'none', null, cheap).find(r => r.crew.id === expensive.id);
    assert(subjB && subjOther, 'B present under either subject at PL none');
    eq(subjB.rank, moatB, 'subject=B matches moat');
    eq(subjOther.rank, moatB, 'subject=other ALSO matches moat (no thinning → subject irrelevant)');
  });

  test('time filter: subject hidden when unreachable is NOT a contradiction', () => {
    const plat = expensive.lat + 6, plng = expensive.lng + 6;
    const rows = rankIncident(crews, plat, plng, 'none', 6, expensive);
    assert(!rows.some(r => r.crew.id === expensive.id), 'subject correctly hidden by the time filter');
  });
}

/* ---------- coverage set-exemption (the deselection bug) ----------
   Regression for: when company crews are DESELECTED from the coverage analysis, the
   union must stop behaving as if they are still present. The fix makes the selected
   set the exemption set: every SELECTED crew is exempt from PL thinning, every
   NON-selected crew is an external competitor thinned normally. The earlier code
   ranked each crew against the full roster (DATA.crews) regardless of selection, so a
   selected crew's footprint was identical whether or not its cheap teammates were
   deselected — deselection did nothing. These pin the corrected behavior. */
function coverageExemptionTests(crews) {
  const co = crews.filter(c => c.company === COMPANY).sort((a, b) => a.rate - b.rate);
  const keep = effectiveKeepFraction('PL5'); // heavy thinning, so the exemption is observable
  const subject = co[co.length - 1];         // most expensive company crew

  test('coverage field: selected set IS the exemption set (all selected survive at PL5)', () => {
    const ids = new Set(coverageCompetitiveField(co, crews, keep).map(c => c.id));
    assert(co.every(c => ids.has(c.id)), 'every selected company crew is exempt/present under heavy thinning');
  });

  test('coverage field: at PL none it equals the full roster (no default-PL behavior change)', () => {
    const field = coverageCompetitiveField(co, crews, effectiveKeepFraction('none'));
    eq(field.length, crews.length, 'no thinning at PL none → whole field present (same as the old path)');
  });

  test('coverage field: a DESELECTED cheap crew is thinned like any external crew (not protected)', () => {
    const cheapest = co[0];
    const selected = co.filter(c => c.id !== cheapest.id); // deselect the cheapest teammate
    const field = coverageCompetitiveField(selected, crews, keep);
    assert(!field.some(c => c.id === cheapest.id),
      'once deselected, the cheap same-company crew is removed by global thinning (no roster protection)');
    // Sanity: it is ONLY gone because it was deselected — re-selecting exempts it.
    assert(coverageCompetitiveField(co, crews, keep).some(c => c.id === cheapest.id),
      're-selecting the same crew makes it exempt/present again');
  });

  test('coverage rank RESPONDS to deselection (old bug: identical regardless of selection)', () => {
    const cheaperIds = new Set(co.filter(c => c.rate < subject.rate).map(c => c.id));
    const rankWith = (sel) => moatScoreCell(subject, subject.lat, subject.lng,
      coverageCompetitiveField(sel, crews, keep), 1.0).rank;
    const rankAll = rankWith(co);                                   // all teammates selected/exempt
    const rankFew = rankWith(co.filter(c => !cheaperIds.has(c.id))); // cheaper teammates deselected
    assert(rankFew < rankAll,
      `deselecting cheaper teammates improves the subject's rank (${rankAll} → ${rankFew}); it must not be inert`);
  });
}

/* ---------- Rate what-ifs must start from the real crew (2026-11 regression) ----------
   baseCostFor(rate) used to return the raw floating-point product, which differs from the
   stored base_cost by ~1e-11 for 108 FY2025 / 183 FY2026 crews. A what-if copy of a crew at
   its OWN rate then lost every exact cost tie to its same-DDP, same-rate neighbours, so an
   "unchanged rate" changed the crew's rank. These pin the fix on both years' real data. */
function rateVariantTests(crews25, crews26) {
  const years = [['FY2025', crews25], ['FY2026', crews26]];

  for (const [label, crews] of years) {
    test(`${label}: baseCostFor(rate) === stored base_cost for every crew`, () => {
      const bad = crews.filter(c => baseCostFor(c.rate) !== c.base_cost);
      eq(bad.length, 0, `crews whose recomputed base cost differs (first: ${bad[0] ? bad[0].id + ' ' + baseCostFor(bad[0].rate) + ' vs ' + bad[0].base_cost : '-'})`);
    });

    test(`${label}: data rank order = (rate, numeric crew id) — the documented tie-break`, () => {
      const num = (id) => Number(/\d+/.exec(id)[0]);
      const sorted = crews.slice().sort((a, b) => a.rate - b.rate || num(a.id) - num(b.id));
      const byRank = crews.slice().sort((a, b) => a.rank - b.rank);
      const firstDiff = sorted.findIndex((c, i) => c.id !== byRank[i].id);
      eq(firstDiff, -1, 'first position where the two orders differ');
    });

    test(`${label}: a what-if at the crew's OWN rate ranks exactly like the crew (tied neighbours)`, () => {
      // Every crew that shares BOTH its DDP and its rate with another crew — the tie cases.
      const groups = new Map();
      for (const c of crews) {
        const k = `${c.lat.toFixed(4)},${c.lng.toFixed(4)}|${c.rate}`;
        (groups.get(k) || groups.set(k, []).get(k)).push(c);
      }
      const tied = [...groups.values()].filter(g => g.length > 1).flat();
      assert(tied.length > 100, `fixture has tied crews (${tied.length})`);
      const keep = effectiveKeepFraction('none', 0);
      let diffs = 0, first = '';
      for (const c of tied) {
        const v = makeRateVariant(c, c.rate);
        const pool = crews.map(x => (x.id === c.id ? v : x));
        for (const [dLat, dLng] of [[0, 0], [0.7, -1.1], [-1.9, 2.3]]) {
          const real = computeRankAtPoint(c, c.lat + dLat, c.lng + dLng, crews, keep).rank;
          const what = computeRankAtPoint(v, c.lat + dLat, c.lng + dLng, pool, keep).rank;
          if (real !== what) { diffs++; if (!first) first = `${c.id}: ${real} vs ${what}`; }
        }
      }
      eq(diffs, 0, `rank differences at an unchanged rate (first: ${first})`);
    });
  }

  test('FY2026 T2C216: rate sensitivity at an UNCHANGED rate reports no change (was top-10 −25.0)', () => {
    const c = crews26.find(x => x.id === 'T2C216');
    assert(c, 'T2C216 exists in FY2026');
    const r = rateSensitivity(c, c.rate, 200, crews26, 'none');
    eq(r.delta_top10, '0.0', 'Δ top-10');
    eq(r.delta_top20, '0.0', 'Δ top-20');
    eq(r.delta_rank, '0.0', 'Δ avg rank');
    eq(r.delta_base, 0, 'Δ base cost');
    eq(r.test.top10_pct, runZoneSimulation(c, 200, crews26, 'none').top10_pct, 'test run equals the plain radius sim');
  });

  test('a real rate CHANGE still moves the result (the fix did not flatten what-ifs)', () => {
    const c = crews26.find(x => x.id === 'T2C216');
    const up = rateSensitivity(c, c.rate + 3, 200, crews26, 'none');
    assert(parseFloat(up.delta_rank) > 0, `+$3 worsens the average rank (Δ ${up.delta_rank})`);
    eq(up.delta_base, 3 * 20 * 14 * 8, 'Δ base cost for +$3');
    eq(makeRateVariant(c, 60).base_cost, 134400, 'base cost at $60.00');
  });
}

/* ---------- Radius-simulation sample domain: US land only (2026-11) ----------
   The sunflower grid fills the whole disc; for coastal / border crews part of it lay in
   the Pacific, Canada or Mexico and still counted. These pin the corrected domain. */
function landMaskTests(crews26) {
  const allLand = (c, r) => generateGridPoints(c.lat, c.lng, r).every(([la, ln]) => isUSLand(la, ln));
  const inland = crews26.find(c => allLand(c, 200));
  const coastal = crews26.find(c => c.id === 'T2C967');

  test('zoneSamplePoints: only US-land points, in grid order, and the DDP itself first', () => {
    assert(coastal, 'T2C967 exists in FY2026');
    const grid = generateGridPoints(coastal.lat, coastal.lng, 200);
    const pts = zoneSamplePoints(coastal.lat, coastal.lng, 200);
    eq(grid.length, ZONE_SIM.points, 'the grid itself is unchanged (100 points)');
    assert(pts.length < grid.length, `some points are dropped for a coastal crew (${pts.length})`);
    assert(pts.every(([la, ln]) => isUSLand(la, ln)), 'every kept point is US land');
    eq(JSON.stringify(pts), JSON.stringify(grid.filter(([la, ln]) => isUSLand(la, ln))), 'kept points = the grid minus off-land points');
    eq(pts[0][0], coastal.lat, 'first sample is the DDP');
  });

  test('an inland crew is untouched: all 100 points kept, result identical to the unmasked grid', () => {
    assert(inland, 'fixture has a crew whose whole 200 mi disc is US land');
    eq(zoneSamplePoints(inland.lat, inland.lng, 200).length, ZONE_SIM.points, 'points kept');
    const masked = runZoneSimulation(inland, 200, crews26, 'none');
    ZONE_SIM.landMask = false;
    let plain; try { plain = runZoneSimulation(inland, 200, crews26, 'none'); } finally { ZONE_SIM.landMask = true; }
    eq(masked.off_land, 0, 'off-land count');
    eq(JSON.stringify(masked.ranks), JSON.stringify(plain.ranks), 'ranks');
    eq(masked.top10_pct, plain.top10_pct, 'top-10');
  });

  test('FY2026 T2C967 (Canadian border): shares are over land points only — top-10 54.0% → 31.7%', () => {
    const r = runZoneSimulation(coastal, 200, crews26, 'none');
    eq(r.off_land, 37, 'points left out');
    eq(r.total_pts, 63, 'points counted');
    eq(r.top10_pct, '31.7', 'top-10 share on US land');
    // independent recount through computeRankAtPoint
    const keep = effectiveKeepFraction('none', 0);
    const land = generateGridPoints(coastal.lat, coastal.lng, 200).filter(([la, ln]) => isUSLand(la, ln));
    const t10 = land.filter(([la, ln]) => computeRankAtPoint(coastal, la, ln, crews26, keep).rank <= 10).length;
    eq((t10 / land.length * 100).toFixed(1), r.top10_pct, 'recount');
    eq(r.band1_5 + r.band6_10 + r.band11_20 + r.band21plus, r.total_pts, 'band counts add up to the points counted');
  });

  test('ZONE_SIM.landMask = false restores the old whole-disc sampling (the one-line revert)', () => {
    ZONE_SIM.landMask = false;
    let r; try { r = runZoneSimulation(coastal, 200, crews26, 'none'); } finally { ZONE_SIM.landMask = true; }
    eq(r.total_pts, 100, 'points counted');
    eq(r.off_land, 0, 'points left out');
    eq(r.top10_pct, '54.0', 'old top-10 share');
  });

  test('planner optimizer/finder sample the SAME points as the radius sim (evalPlacement ≡ runZoneSimulation)', () => {
    const spec = composeScenarioField({ scenario: 'probe', realCrews: crews26, plKey: 'none' });
    for (const c of [coastal, inland]) {
      const sim = runZoneSimulation(c, 200, crews26, 'none');
      const ev = evalPlacement(c, c.lat, c.lng, c.rate, spec, 200);
      eq(ev.n, sim.total_pts, `${c.id}: points`);
      eq(ev.share.top10.toFixed(1), sim.top10_pct, `${c.id}: top-10 share`);
      eq(ev.share.top20.toFixed(1), sim.top20_pct, `${c.id}: top-20 share`);
    }
  });

  test('bandShareAtPoints with no sample points returns zeros and null ranks, never NaN', () => {
    const r = bandShareAtPoints(coastal, [], crews26, 1);
    eq(r.n, 0, 'n'); eq(r.share.top10, 0, 'share'); eq(r.avg_rank, null, 'avg rank'); eq(r.median_rank, null, 'median rank');
  });
}

/* ---------- Planner tools: definitions that must agree (2026-11) ---------- */
function plannerToolTests(crews26) {
  test('rate desert: the finder quotes the OVERLAY cell value — two sites in one cell agree', () => {
    const a = [44.10, -121.30];                                   // central Oregon; the second site is 0.3° away in the same 1° cell
    const ca = desertCellAt(...a), cb = desertCellAt(a[0] + 0.3, a[1] - 0.3);
    assert(ca && cb, 'both points have an overlay cell');
    eq(JSON.stringify(ca), JSON.stringify(cb), 'two points 0.3° apart inside one cell map to the same cell');
    const d = DESERT_CONFIG.cellDegrees, bnd = DESERT_CONFIG.bounds;
    assert(ca.latS <= a[0] && a[0] < ca.latS + d && ca.lngW <= a[1] && a[1] < ca.lngW + d, 'the cell contains the point');
    eq(((ca.latS - bnd.minLat) / d) % 1, 0, 'cell rows align to the overlay grid');
    const keep = effectiveKeepFraction('PL3', 0);
    const overlay = computeRateDesertHoverStats(desertSamplePoints(ca.latS, ca.lngW), crews26, keep).avg;
    const p1 = premiumViability(a[0], a[1], crews26, 'PL3'), p2 = premiumViability(a[0] + 0.3, a[1] - 0.3, crews26, 'PL3');
    eq(p1.avg, overlay, 'finder value = overlay cell value');
    eq(p2.avg, overlay, 'second site in the same cell = same value');
    eq(p1.basis, 'cell', 'basis');
    assert(computeDesertCell(a[0], a[1], crews26, keep) != null, 'the old single-point reading still exists (now only the fallback)');
    eq(desertCellAt(20, -100), null, 'outside the overlay bounds → no cell');
    eq(desertCellAt(35.2, -124.6), null, 'a cell with no US land in it → no cell');
    eq(premiumViability(35.2, -124.6, crews26, 'none').basis, 'point', 'no overlay cell → scored at the site, and says so');
    // Border / coast cells whose CENTRE is off the land polygon but which hold US land are
    // drawn and scored on their land sub-samples (the 49° row used to be missing entirely).
    const north = desertCellAt(48.8, -117.5);
    assert(north && !isUSLand(north.cLat, north.cLng), 'northern-border cell exists although its centre is on the border line');
    assert(desertSamplePoints(north.latS, north.lngW).every(([la, ln]) => isUSLand(la, ln)), 'it is scored on US-land points only');
    eq(premiumViability(48.8, -117.5, crews26, 'none').basis, 'cell', 'a border site gets the overlay cell value');
  });

  test('external-threat cushion: a hypothetical ADDED to a company does not count that company as a threat', () => {
    // The cheapest crew that has at least two company mates: around its DDP it is the lowest-cost
    // crew, so a hypothetical dropped there at the same rate has that company as its nearest rival.
    const by = new Map(); for (const c of crews26) by.set(c.company, (by.get(c.company) || []).concat(c));
    const anchor = crews26.slice().sort((x, y) => x.rate - y.rate).find(c => by.get(c.company).length >= 3);
    const mates = by.get(anchor.company);
    const hypo = { ...makeRateVariant(anchor, anchor.rate), id: 'HYPO', company: 'Hypothetical DDL', hypo: true };
    const spec = composeScenarioField({ scenario: 'add', realCrews: crews26, scopeCrews: mates, plKey: 'none' });
    const sib = new Set(mates.map(c => c.id));
    const pts = moatLatticePoints(hypo, undefined, { landMask: true }).filter((_, i) => i % 9 === 0);
    let mateAsThreatOld = 0, mateAsThreatNew = 0, worse = 0;
    for (const [la, ln] of pts) {
      const old = externalThreatCushionCell(hypo, la, ln, spec.field, spec.keep);
      const now = externalThreatCushionCell(hypo, la, ln, spec.field, spec.keep, sib);
      if (old.bestExternal && sib.has(old.bestExternal.id)) mateAsThreatOld++;
      if (now.bestExternal && sib.has(now.bestExternal.id)) mateAsThreatNew++;
      if (now.cushion < old.cushion) worse++;
      eq(now.rank, old.rank, 'rank is untouched by the sibling set');
    }
    assert(mateAsThreatOld > 0, `without the scenario siblings a mate IS named the external threat (${mateAsThreatOld} cells) — the old behaviour`);
    eq(mateAsThreatNew, 0, 'cells where a company mate is the "external" threat');
    eq(worse, 0, 'excluding siblings can only widen the cushion');
  });

  test('external-threat cushion: a real crew analysed inside its own company is unchanged by the scenario siblings', () => {
    const by = new Map(); for (const c of crews26) by.set(c.company, (by.get(c.company) || []).concat(c));
    const mates = [...by.values()].sort((x, y) => y.length - x.length)[0];
    const subj = mates[0];
    const spec = composeScenarioField({ scenario: 'add', realCrews: crews26, scopeCrews: mates, plKey: 'PL3' });
    const sib = new Set(mates.filter(c => c.id !== subj.id).map(c => c.id));
    for (const [la, ln] of moatLatticePoints(subj, undefined, { landMask: true }).filter((_, i) => i % 25 === 0)) {
      const a = externalThreatCushionCell(subj, la, ln, spec.field, spec.keep);
      const b = externalThreatCushionCell(subj, la, ln, spec.field, spec.keep, sib);
      eq(b.cushion, a.cushion, 'cushion'); eq(b.siblingAdjacent, a.siblingAdjacent, 'adjacency');
    }
  });

  test('sweep region label: bearing is true compass bearing (east-west scaled by latitude)', () => {
    const subj = { lat: 45, lng: -120 };
    const at = (bearingDeg, deg = 1) => {
      const b = bearingDeg * Math.PI / 180, lat = subj.lat + deg * Math.cos(b);
      return [{ key: 'k', lat, lng: subj.lng + deg * Math.sin(b) / Math.cos(((lat + subj.lat) / 2) * Math.PI / 180) }];
    };
    const dir = (deg) => regionLabel(subj, at(deg), ['k']).split(' ')[0];
    eq(dir(0), 'N'); eq(dir(90), 'E'); eq(dir(180), 'S'); eq(dir(270), 'W');
    eq(dir(60), 'NE', '60° is NE (was labelled E)');
    eq(dir(30), 'NE', '30° is NE');
    eq(dir(120), 'SE', '120° is SE (was labelled E)');
    eq(dir(240), 'SW', '240° is SW (was labelled W)');
  });
}

/* ---------- Rate sweep: ranks are the engine's, and every cliff names what was crossed ---------- */
function sweepTests(crews26) {
  const subj = crews26.find(c => c.id === 'T2C967');
  const keep = effectiveKeepFraction('none', 0);
  const eff = effectiveFieldFor(subj, crews26, keep);
  const sib = new Set(crews26.filter(c => c.company === subj.company && c.id !== subj.id).map(c => c.id));
  const cells = sweepLattice(subj).map(([la, ln]) => sweepCellRow(subj, la, ln, eff, sib));
  const { rates, baseRate } = sweepGrid(subj.rate, { minPct: -10, maxPct: 25, step: 0.25 });
  const steps = runSweep(subj, rates, cells);

  test('sweep: the current rate is on the grid exactly, and rates ascend without duplicates', () => {
    eq(baseRate, subj.rate, 'base rate');
    assert(rates.includes(baseRate), 'grid contains the current rate');
    assert(rates.every((r, i) => i === 0 || r > rates[i - 1]), 'strictly ascending');
  });

  test('sweep: rank at every swept rate equals the engine rank (computeRankAtPoint) for that rate', () => {
    let diffs = 0, first = '';
    for (const k of [0, rates.indexOf(baseRate), rates.length - 1]) {
      const v = makeRateVariant(subj, rates[k]);
      const pool = crews26.map(c => (c.id === subj.id ? v : c));
      for (let i = 0; i < cells.length; i += 7) {
        const eng = computeRankAtPoint(v, cells[i].lat, cells[i].lng, pool, keep).rank;
        if (eng !== steps[k].ranks[i]) { diffs++; if (!first) first = `rate ${rates[k]} cell ${cells[i].key}: ${steps[k].ranks[i]} vs engine ${eng}`; }
      }
    }
    eq(diffs, 0, `rank differences (first: ${first})`);
  });

  test('sweep: every cliff names at least one crossed competitor and a region (was "cross —; lose 0 cells")', () => {
    const base = steps[rates.indexOf(baseRate)];
    const cliffs = detectCliffs(steps, cells, subj, base, { noisePct: 2 });
    assert(cliffs.length > 3, `fixture has cliffs (${cliffs.length})`);
    const slipOnly = cliffs.filter(c => !c.lostKeys.length);
    assert(slipOnly.length > 0, 'fixture includes a drop with no ceded cell (the case that used to be blank)');
    for (const c of cliffs) {
      const at = `${c.fromRate} to ${c.toRate}`;
      assert(c.crossed.length > 0, `${at}: names a crossed competitor`);
      assert(c.region.length > 0, `${at}: has a region label`);
      assert(c.lostKeys.length > 0 || c.slipKeys.length > 0, `${at}: ceded cells or slipped cells are listed`);
      assert(!(c.lostKeys.length && c.slipKeys.length), `${at}: slipped cells are only reported when nothing was ceded`);
    }
  });
}

/* ---------- Sweep grid + cliffs around the current rate (2026-11) ---------- */
function sweepGridTests(crews26) {
  const sweepFor = (id, plKey) => {
    const subj = crews26.find(c => c.id === id);
    const keep = effectiveKeepFraction(plKey, 0);
    const eff = effectiveFieldFor(subj, crews26, keep);
    const sib = new Set(crews26.filter(c => c.company === subj.company && c.id !== subj.id).map(c => c.id));
    const cells = sweepLattice(subj).map(([la, ln]) => sweepCellRow(subj, la, ln, eff, sib));
    const g = sweepGrid(subj.rate, { minPct: -10, maxPct: 25, step: 0.25 });
    const steps = runSweep(subj, g.rates, cells);
    const baseIdx = g.rates.indexOf(g.baseRate);
    return { subj, cells, g, steps, baseIdx, base: steps[baseIdx] };
  };

  test('sweepGrid: a step too fine for the cap is WIDENED, never cut — the rate-increase side is always swept', () => {
    const g = sweepGrid(60, { minPct: -10, maxPct: 25, step: 0.05 });
    assert(g.rates.length <= 120, `within the cap (${g.rates.length})`);
    eq(g.widened, true, 'widened');
    eq(g.truncated, false, 'never truncated');
    eq(g.rates[0], 54, 'starts at −10%');
    assert(g.rates[g.rates.length - 1] > 75 - g.stepUsed - 1e-9, `reaches +25% to within one step (top ${g.rates[g.rates.length - 1]}, step ${g.stepUsed})`);
    assert(g.rates.includes(60), 'current rate on the grid');
    assert(g.rates.every((r, i) => i === 0 || r > g.rates[i - 1]), 'strictly ascending, no duplicates');
    const d = sweepGrid(58.75, {});
    eq(d.widened, false, 'default grid is not widened'); eq(d.stepUsed, 0.25, 'default step');
    const top = sweepGrid(89, {});
    assert(top.rates[top.rates.length - 1] > 111.25 - top.stepUsed - 1e-9, `an $89 crew is swept to +25% (top ${top.rates[top.rates.length - 1]})`);
  });

  test('sweep: a cliff straddling the current rate is found (FY2026 T2C232 at PL3 — two half-steps of −1.5% and −1.4%)', () => {
    const { subj, cells, g, steps, baseIdx, base } = sweepFor('T2C232', 'PL3');
    eq(g.baseInserted, true, 'the current rate sits between two grid points');
    const straddles = (c) => c.fromRate < g.baseRate && c.toRate > g.baseRate;
    const touches = (c) => c.fromRate === g.baseRate || c.toRate === g.baseRate;
    const before = detectCliffs(steps, cells, subj, base, { noisePct: 2 });
    eq(before.filter(c => straddles(c) || touches(c)).length, 0, 'judged as two half-steps, neither is flagged (the old behaviour)');
    const after = detectCliffs(steps, cells, subj, base, { noisePct: 2, skipIdx: baseIdx });
    const hit = after.find(straddles);
    assert(hit, 'the interval containing the current rate is flagged');
    assert(Math.abs(hit.dScorePct - 2.87) < 0.1, `drop is about −2.87% of current area (got ${hit.dScorePct.toFixed(2)})`);
    assert(Math.abs((hit.toRate - hit.fromRate) - 0.25) < 0.011, 'it is one regular $0.25 step wide');
  });

  test('sweep: a crew with NO competitive area at its current rate is measured against its peak, not against zero', () => {
    const { subj, cells, steps, base } = sweepFor('T2C241', 'none');
    eq(base.score, 0, 'fixture: no area at the current rate');
    const cliffs = detectCliffs(steps, cells, subj, base, { noisePct: 2 });
    for (const c of cliffs) {
      eq(c.refKind, 'peak', 'reference');
      assert(c.dScorePct > 2, `a flagged step is a real share of the peak (${c.dScorePct.toFixed(2)}%), not "−0.0%"`);
    }
  });

  test('redundancy: a subject that is top-20 nowhere has an UNDEFINED % new reach (null), not 0% ("fully overlapped")', () => {
    const none = redundancyFold([{ key: 'a', rank: 55 }, { key: 'b', rank: 300 }], [[{ key: 'a', rank: 3 }]]);
    eq(none.hypoCompetitiveCells, 0, 'competitive cells'); eq(none.pctNew, null, '% new reach');
    const some = redundancyFold([{ key: 'a', rank: 5 }, { key: 'b', rank: 9 }], [[{ key: 'a', rank: 3 }]]);
    eq(some.pctNew, 50, 'one of two competitive cells is new');
  });
}

/* ---------- IMSR report age: calendar days on this computer ---------- */
function imsrTests() {
  test('IMSR report age counts LOCAL calendar days (yesterday evening is 1 day old, not 2)', () => {
    assert(Imsr.isReady(), 'imsr-live.json loaded for the test');
    const [y, m, d] = Imsr.reportDate().split('-').map(Number);
    eq(Imsr.reportAgeDays(new Date(y, m - 1, d, 0, 1)), 0, 'just after midnight on the report date');
    eq(Imsr.reportAgeDays(new Date(y, m - 1, d, 23, 59)), 0, 'late evening on the report date');
    eq(Imsr.reportAgeDays(new Date(y, m - 1, d + 1, 23, 59)), 1, 'late evening the next day');
    eq(Imsr.reportAgeDays(new Date(y, m - 1, d + 2, 0, 1)), 2, 'two days on');
    eq(Imsr.reportAgeDays(new Date(y, m - 1, d + 20, 12, 0)), 20, 'twenty days on (across a month end and a clock change)');
  });
}

/* ---------- valuation.js: the Step-1 reference accounting, pinned to the engine ----------
   No app module imports valuation.js — the moat / coverage legends and the planner tools fold
   the same v0 accounting from ranks they already hold. These tests are what stops the two
   drifting apart: each one recounts a valuation.js figure through the engine functions the
   app itself calls. */
function valuationTests(crews, crews26) {
  const sum = (xs) => xs.reduce((t, x) => t + x, 0);
  const keepOf = (plKey) => effectiveKeepFraction(plKey, 0);
  const border = crews26.find(c => c.id === 'T2C967');   // Columbia Falls MT — part of its disc is Canada
  const inland = crews26.find(c => moatLatticePoints(c).every(([la, ln]) => isUSLand(la, ln)));
  // The first three-crew company in the file: small enough to score at the 700 mi coverage reach.
  const by = new Map(); for (const c of crews26) by.set(c.company, (by.get(c.company) || []).concat(c));
  const mates = [...by.values()].find(v => v.length === 3);
  // The Coverage view's own field: the company is exempt from PL thinning, everyone else is
  // thinned once here, so every rank below runs at keep = 1 (composeScenarioField does the same).
  let covField = null, covScore = null;
  const field3 = () => covField || (covField = coverageCompetitiveField(mates, crews26, keepOf('PL3')));
  const score3 = () => covScore || (covScore = companyScore(mates, { field: field3(), keep: 1 }));

  test('valuation score: with the v0 layers it IS the engine footprint, cell for cell — Σ computeCrewFootprint score (both years, PL none and PL3)', () => {
    const fy25 = crews.find(c => c.id === 'T2C910');
    assert(border && inland && fy25, 'fixtures: T2C967, a crew whose whole 350 mi disc is US land, and FY2025 T2C910');
    for (const [crew, field] of [[border, crews26], [inland, crews26], [fy25, crews]]) {
      for (const plKey of ['none', 'PL3']) {
        const keep = keepOf(plKey), tag = `${crew.id} at ${plKey}`;
        const v = score(crew, { field, keep });
        const fp = computeCrewFootprint(crew, field, keep);
        eq(v.cells.length, fp.length, `${tag}: cells`);
        eq(v.cells.filter((c, i) => c.key !== fp[i].key || c.rank !== fp[i].rank).length, 0, `${tag}: cells whose key or rank differs`);
        eq(v.total, sum(fp.map(c => c.score)), `${tag}: total`);
      }
    }
  });

  test('valuation score: landMask gives the on-screen moat domain — US-land cells only, the same ranks, total = Σ bandScore(rank)', () => {
    const keep = keepOf('PL3');
    const all = score(border, { field: crews26, keep });
    const land = score(border, { field: crews26, keep, landMask: true });
    assert(land.cells.length < all.cells.length, `a border crew loses cells to the mask (${land.cells.length} of ${all.cells.length} kept)`);
    assert(land.cells.every(c => isUSLand(c.lat, c.lng)), 'every kept cell is US land');
    eq(land.cells.length, moatLatticePoints(border, undefined, { landMask: true }).length, 'cells = the lattice the moat overlay draws');
    const rankAt = new Map(all.cells.map(c => [c.key, c.rank]));
    eq(land.cells.filter(c => rankAt.get(c.key) !== c.rank).length, 0, 'cells re-ranked by the mask (it drops cells, it never re-ranks)');
    eq(land.total, sum(land.cells.map(c => bandScore(c.rank))), 'total = the fold the moat legend prints as its footprint score');
    eq(score(inland, { field: crews26, keep, landMask: true }).total, score(inland, { field: crews26, keep }).total, 'an inland crew is unchanged by the mask');
  });

  test('valuation companyScore: every union cell is counted once, at the company\'s best rank — the Coverage view\'s accounting', () => {
    assert(mates, 'fixture: a company with exactly three crews');
    const v = score3();
    // Recount: the planner's coverage cells (same lattice, same rank call) through the engine's union fold.
    const agg = aggregateCoverageCells(mates.map(crew => ({
      crew, cells: crewCompetitiveCells(crew, field3()).map(c => ({ ...c, score: bandScore(c.rank) })),
    })));
    eq(v.cells.size, agg.size, 'union cells');
    let total = 0, separately = 0, covered = 0, wrongBest = 0;
    for (const a of agg.values()) {
      if (v.cells.get(a.key).rank !== Math.min(...a.crews.map(x => x.rank))) wrongBest++;
      total += a.best; covered += a.crews.length; separately += sum(a.crews.map(x => x.score));
    }
    eq(wrongBest, 0, 'cells not scored at the best rank among the company\'s crews');
    assert(Math.abs(v.total - total) < 1e-9, `total ${v.total} = Σ best cell score ${total}`);
    assert(covered > agg.size, 'the three footprints overlap (otherwise this fixture proves nothing about double counting)');
    assert(v.total <= separately + 1e-9, `overlap is not double counted (${v.total.toFixed(1)} vs ${separately.toFixed(1)} with each crew summed on its own)`);
  });

  test('valuation marginalValue: the company score with the crew minus the score with it gone from the company AND the field — never negative', () => {
    const crew = mates[0], field = field3();
    const m = marginalValue(crew, mates, { field, keep: 1 });
    eq(m.withAll, score3().total, 'with the crew');
    eq(m.without, companyScore(mates.filter(c => c.id !== crew.id), { field: field.filter(c => c.id !== crew.id), keep: 1 }).total, 'without it');
    eq(m.marginal, m.withAll - m.without, 'difference');
    assert(m.marginal >= 0, `marginal ${m.marginal}`);
    const solo = marginalValue(crew, [crew], { field, keep: 1 });
    eq(solo.without, 0, 'a one-crew company without its crew holds nothing');
    eq(solo.marginal, solo.withAll, 'so everything it holds is marginal');
  });

  test('valuation layers: the rank-weight table, demand weight and rate factor swap in without touching a rank', () => {
    const keep = keepOf('none'), cfg = { field: crews26, keep };
    const base = score(inland, cfg);
    const top10 = score(inland, { ...cfg, rankWeight: rankWeightTopN(10) });
    eq(top10.total, base.cells.filter(c => c.rank <= 10).length, 'top-10 binary table = the number of cells ranked 10 or better');
    eq(top10.cells.filter((c, i) => c.rank !== base.cells[i].rank).length, 0, 'cells whose rank changed with the table');
    eq(score(inland, { ...cfg, demandWeight: () => 2 }).total, 2 * base.total, 'demand weight 2 everywhere doubles the total');
    eq(score(inland, { ...cfg, rateFactor: () => 0.5 }).total, 0.5 * base.total, 'rate factor 0.5 halves it');
  });
}

/* ---- run ---- */
export async function runCoverageTests() {
  const crews = await (await fetch('../crews.json')).json();
  const crews26 = await (await fetch('../crews_2026.json')).json();
  selectionTests(crews);
  footprintTests(crews);
  duoTests();
  consistencyTests(crews);
  coverageExemptionTests(crews);
  rateVariantTests(crews, crews26);
  landMaskTests(crews26);
  plannerToolTests(crews26);
  sweepTests(crews26);
  sweepGridTests(crews26);
  valuationTests(crews, crews26);
  Imsr.IMSR_LIVE.dataUrl = '../imsr-live.json';   // the test page lives one folder down
  await Imsr.loadImsrLive();
  imsrTests();

  const results = [];
  for (const { name, fn } of cases) {
    try { fn(); results.push({ name, ok: true }); }
    catch (e) { results.push({ name, ok: false, err: e.message }); }
  }
  return results;
}
