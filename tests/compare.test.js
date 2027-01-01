/* ============================================================
   compare.test.js — tests for the FY2025 → FY2026 comparison (js/compare.js).

   Why this file exists (2026-11-29): the comparison used to read every change BY CREW ID.
   A crew ID is a contract slot a company re-uses across bases and rates, so the by-ID
   reading reported large "rate changes" that were only IDs being handed different rates.
   Companies are now compared by RATE LADDER (sorted rates, position by position). These
   tests pin the ladder arithmetic, prove it does not depend on which ID carries which
   rate, and recount the headline figures straight from the two crew files.

   Runs in the browser against the real module: open tests/compare.test.html through the
   local server. Pure — no DOM, no Leaflet, nothing from the dispatch engine.
   ============================================================ */
import { buildCompare, ladderStats, ladderGap, quantile, SAME_BASE_MILES } from '../js/compare.js';

const cases = [];
const test = (name, fn) => cases.push({ name, fn });
const assert = (cond, msg) => { if (!cond) throw new Error(msg || 'assertion failed'); };
const eq = (a, b, msg) => { if (a !== b) throw new Error(`${msg || 'eq'}: ${JSON.stringify(a)} !== ${JSON.stringify(b)}`); };
const near = (a, b, tol, msg) => { if (!(Math.abs(a - b) <= tol)) throw new Error(`${msg || 'near'}: ${a} vs ${b} (±${tol})`); };

/* independent helpers (deliberately not imported from the module under test) */
const nameKey = (n) => String(n).toLowerCase().replace(/[.,]/g, ' ')
  .replace(/\b(inc|llc|l l c|co|corp|corporation|ltd|company)\b/g, ' ').replace(/\s+/g, ' ').trim();
const miles = (a, b) => {
  const R = 3958.8, r = (d) => d * Math.PI / 180;
  const h = Math.sin(r(b.lat - a.lat) / 2) ** 2 + Math.cos(r(a.lat)) * Math.cos(r(b.lat)) * Math.sin(r(b.lng - a.lng) / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
};
const asc = (a) => [...a].sort((x, y) => x - y);

/* ---------- ladder arithmetic ---------- */
test('ladderStats: cheapest / priciest third are means of ceil(n/3) crews; median and range as usual', () => {
  const a = ladderStats([66, 58, 60]);
  eq(a.n, 3); eq(a.min, 58); eq(a.max, 66); eq(a.median, 60); eq(a.spread, 8);
  eq(a.low, 58, 'cheapest third of 3 = the one cheapest crew'); eq(a.high, 66, 'priciest third of 3');
  const b = ladderStats([70, 58, 59, 60, 61, 64]);
  eq(b.low, 58.5, 'mean of the 2 cheapest of 6'); eq(b.high, 67, 'mean of the 2 priciest of 6'); eq(b.median, 60.5);
  const one = ladderStats([61.25]);
  eq(one.low, 61.25); eq(one.high, 61.25); eq(one.spread, 0, 'a one-crew company');
  eq(ladderStats([]), null, 'no crews → no ladder');
  eq(JSON.stringify(ladderStats([3, 1, 2]).rates), '[1,2,3]', 'rates come back ascending; the input is not mutated order-dependently');
});

test('quantile / ladderGap: position by position; equal ladders gap 0; a uniform +$1 gaps exactly 1', () => {
  eq(quantile([10, 20, 30], 0), 10); eq(quantile([10, 20, 30], 1), 30); eq(quantile([10, 20, 30], 0.5), 20);
  eq(quantile([10, 20], 0.25), 12.5, 'interpolated');
  eq(ladderGap([58, 60, 66], [58, 60, 66]), 0);
  eq(ladderGap([58, 60, 66], [59, 61, 67]), 1);
  eq(ladderGap([60], [63]), 3, 'single crew each');
  eq(ladderGap([58, 62], [58, 60, 62]), 0, 'a longer ladder on the same line reads as no change');
  eq(ladderGap([], [60]), null, 'nothing to compare');
});

function dataTests(c25, c26) {
  const cmp = buildCompare(c25, c26);
  const by25 = new Map(c25.map(c => [c.id, c])), by26 = new Map(c26.map(c => [c.id, c]));
  const row = (name) => cmp.companyRollup.find(r => r.company === name);

  test('THE POINT: shuffling which crew ID carries which rate does not move a company\'s ladder at all', () => {
    // Same company, same crews, same set of rates — only the ID ↔ rate assignment is rotated.
    const NAME = 'Torres Contracting, Inc.';
    const mine = c26.filter(c => c.company === NAME).sort((a, b) => a.id.localeCompare(b.id));
    assert(mine.length >= 10, 'fixture: a company with enough crews');
    const rates = mine.map(c => c.rate);
    const rotated = new Map(mine.map((c, i) => [c.id, rates[(i + 7) % rates.length]]));
    const shuffled = c26.map(c => (rotated.has(c.id) ? { ...c, rate: rotated.get(c.id) } : c));
    const r = buildCompare(c26, shuffled).companyRollup.find(x => x.company === NAME);
    for (const k of ['d_min', 'd_low', 'd_median', 'd_high', 'd_max', 'd_spread', 'd_mean']) eq(r[k], 0, `${k} unchanged by the shuffle`);
    eq(r.ladder_gap, 0, 'ladder gap');
    eq(r.cheap_from, r.cheap_to, 'crews in the field\'s cheapest quarter');
    assert(r.id_mean_abs > 1, `yet BY CREW ID the same crews "changed" $${r.id_mean_abs} on average`);
    eq(r.reshuffled, true, 'and the company is flagged as having re-issued its IDs');
    const others = buildCompare(c26, shuffled).companyRollup.filter(x => x.company !== NAME);
    assert(others.every(x => x.d_median === 0 && !x.reshuffled), 'no other company is affected');
  });

  test('crew IDs are slots: 721 in both years, 273 still at the same base, 448 re-used (recounted here)', () => {
    eq(cmp.counts.held, 721, 'ids in both years'); eq(cmp.counts.entered, 159); eq(cmp.counts.exited, 81);
    // independent recount: company by the id-majority bridge, distance by great circle
    const votes = new Map();
    for (const a of c25) { const b = by26.get(a.id); if (!b) continue; const m = votes.get(a.company) || new Map(); m.set(b.company, (m.get(b.company) || 0) + 1); votes.set(a.company, m); }
    const bridge = (n) => { const m = votes.get(n); if (!m) return n; return [...m.entries()].sort((x, y) => y[1] - x[1])[0][0]; };
    let stayed = 0, far = 0;
    for (const a of c25) {
      const b = by26.get(a.id); if (!b) continue;
      const d = Math.round(miles(a, b) * 10) / 10;
      if (d > 100) far++;
      if (bridge(a.company) === b.company && d <= SAME_BASE_MILES) stayed++;
    }
    eq(cmp.counts.stayed, stayed, 'stayed count matches the recount');
    eq(stayed, 273, 'same company and same base'); eq(cmp.counts.reassigned, 448, 're-used ids');
    eq(far, 325, 'ids now more than 100 miles from their FY2025 base');
    assert(cmp.held.every(h => !h.stayed || (h.company_same && h.miles_moved <= SAME_BASE_MILES)), 'stayed ⇒ same company and within the distance');
    // No id changed company. A plain name comparison says 58 did — those are the renamed companies.
    eq(cmp.held.filter(h => !h.company_same).length, 0, 'ids that changed company (renames bridged)');
    eq(cmp.held.filter(h => nameKey(h.company_from) !== nameKey(h.company_to)).length, 58, 'ids whose company NAME differs between the years');
  });

  test('company bridge: the id-majority vote agrees with the name wherever the two years\' names match', () => {
    const keys26 = new Map([...new Set(c26.map(c => c.company))].map(n => [nameKey(n), n]));
    let matched = 0, renamed = 0;
    for (const n of new Set(c25.map(c => c.company))) {
      const byName = keys26.get(nameKey(n)), byIds = cmp.alias.get(n);
      if (byName) { matched++; eq(byIds, byName, `${n}`); }
      else if (byIds) renamed++;
    }
    eq(matched, 93, 'companies whose names match across the years');
    eq(renamed, 13, 'renames the name match would miss and the id vote catches');
  });

  test('Torres Contracting: ladder read straight from the two files; by-ID reading overstates the change', () => {
    const r = row('Torres Contracting, Inc.');
    const a = asc(c25.filter(c => nameKey(c.company) === 'torres contracting').map(c => c.rate));
    const b = asc(c26.filter(c => nameKey(c.company) === 'torres contracting').map(c => c.rate));
    eq(r.count_from, a.length); eq(r.count_to, b.length); eq(a.length, 18); eq(b.length, 26);
    eq(r.ladder_from.min, a[0]); eq(r.ladder_from.max, a[a.length - 1]);
    eq(r.ladder_to.min, b[0]); eq(r.ladder_to.max, b[b.length - 1]);
    eq(r.ladder_from.min, 58.34); eq(r.ladder_to.min, 58.75); eq(r.ladder_from.max, 66.55); eq(r.ladder_to.max, 70);
    near(r.ladder_from.median, 61.43, 0.011, 'median 2025'); near(r.ladder_to.median, 60.25, 0.011, 'median 2026');
    near(r.ladder_from.low, a.slice(0, 6).reduce((s, v) => s + v, 0) / 6, 0.006, 'cheapest third = mean of the 6 cheapest of 18');
    near(r.ladder_to.high, b.slice(-9).reduce((s, v) => s + v, 0) / 9, 0.006, 'priciest third = mean of the 9 priciest of 26');
    near(r.id_mean_abs, 4.24, 0.011, 'mean |Δ| by crew ID'); near(r.ladder_gap, 1.56, 0.011, 'mean |Δ| by ladder position');
    eq(r.reshuffled, true, 'flagged');
    // 2026-12-18: the company's average rate per crew, EVERY crew counted, whichever id it carries
    const avg = (x) => x.reduce((t, v) => t + v, 0) / x.length;
    near(r.mean_from, avg(a), 0.006, 'mean 2025 = the average of all 18 crews'); near(r.mean_to, avg(b), 0.006, 'mean 2026 = the average of all 26 crews');
    near(r.mean_from, 61.83, 0.011, 'mean 2025'); near(r.mean_to, 62.21, 0.011, 'mean 2026');
    near(r.d_mean, avg(b) - avg(a), 0.011, 'change in the average rate per crew'); assert(r.d_mean > 0 && r.d_median < 0, 'the average rose although the median fell (a few high-rate crews were added)');
  });

  test('every company: counts add up to the two fields, ladders hold exactly its crews, quarter counts recount', () => {
    eq(cmp.companyRollup.reduce((s, r) => s + r.count_from, 0), c25.length, 'FY2025 crews');
    eq(cmp.companyRollup.reduce((s, r) => s + r.count_to, 0), c26.length, 'FY2026 crews');
    for (const r of cmp.companyRollup) {
      eq(r.ladder_from ? r.ladder_from.n : 0, r.count_from, `${r.company} FY2025 ladder size`);
      eq(r.ladder_to ? r.ladder_to.n : 0, r.count_to, `${r.company} FY2026 ladder size`);
      if (r.ladder_from && r.ladder_to) {
        eq(r.d_median, Math.round((r.ladder_to.median - r.ladder_from.median) * 100) / 100, `${r.company} median Δ`);
        assert(r.ladder_to.low <= r.ladder_to.median + 1e-9 && r.ladder_to.median <= r.ladder_to.high + 1e-9, `${r.company}: low ≤ median ≤ high`);
      } else {
        eq(r.d_low, null, `${r.company}: no Δ when one year is missing`); eq(r.reshuffled, false);
        eq(r.d_mean, null, `${r.company}: no average-rate change when one year is missing`);
      }
    }
    const q25 = (arr) => quantile(asc(arr.map(c => c.rate)), 0.25);
    eq(cmp.companyRollup.reduce((s, r) => s + r.cheap_from, 0), c25.filter(c => c.rate <= q25(c25)).length, 'FY2025 crews at or below the field\'s 25th-percentile rate');
    eq(cmp.companyRollup.reduce((s, r) => s + r.cheap_to, 0), c26.filter(c => c.rate <= q25(c26)).length, 'FY2026 likewise');
  });

  test('whole-field ladder: cheap end and middle got cheaper, the top got pricier', () => {
    const f = (label) => cmp.fieldLadder.find(x => x.label === label);
    eq(f('Median').from, 61.9); eq(f('Median').to, 60.5);
    eq(f('Cheapest crew').to, 47.93); eq(f('Priciest crew').to, 89);
    assert(f('Cheapest 10%').delta < 0 && f('Median').delta < 0 && f('Priciest 10%').delta > 0, 'the ladder stretched at both ends');
    for (let i = 1; i < cmp.fieldLadder.length; i++) {
      assert(cmp.fieldLadder[i].from >= cmp.fieldLadder[i - 1].from && cmp.fieldLadder[i].to >= cmp.fieldLadder[i - 1].to, 'non-decreasing along the ladder');
    }
  });

  test('inputs are not mutated and the result is the same on a second call', () => {
    const before = JSON.stringify(c25.slice(0, 40)) + JSON.stringify(c26.slice(0, 40));
    const again = buildCompare(c25, c26);
    eq(JSON.stringify(c25.slice(0, 40)) + JSON.stringify(c26.slice(0, 40)), before, 'crew arrays untouched');
    eq(JSON.stringify(again.companyRollup), JSON.stringify(cmp.companyRollup), 'deterministic');
  });
}

export async function runCompareTests() {
  const [c25, c26] = await Promise.all(['../crews.json', '../crews_2026.json'].map(async (u) => {
    const res = await fetch(u);
    if (!res.ok) throw new Error(`${u}: HTTP ${res.status}`);
    return res.json();
  }));
  dataTests(c25, c26);
  const results = [];
  for (const { name, fn } of cases) {
    try { fn(); results.push({ name, ok: true }); }
    catch (e) { results.push({ name, ok: false, err: e.message }); }
  }
  return results;
}
