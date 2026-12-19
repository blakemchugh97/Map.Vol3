/* ============================================================
   compare.js — READ-ONLY FY2025 vs FY2026 cross-year diff.

   Computes purely from the two FROZEN crew arrays.

   WHAT IS COMPARED WITH WHAT (changed 2026-11-29):
   A crew ID is a CONTRACT SLOT, not a fixed crew. Of the 721 ids present in both
   years only 273 are still at the same home base; 448 sit more than a mile from
   where they were (325 more than 100 miles). No id changed company — 58 only look
   as if they did, because 13 companies were renamed — so a company keeps its ids
   and re-issues them across its locations and rates: "T2C232 went from $66.55 to
   $58.75" describes the slot, not a crew that re-priced.
     · COMPANIES are compared by RATE LADDER: each year's rates sorted, then the
       cheapest third, the median and the priciest third set side by side. Which
       id carries which rate plays no part. This is the primary comparison.
     · CREW IDS are still listed, each flagged `stayed` (same company AND within
       SAME_BASE_MILES of its FY2025 base) or not. Only a `stayed` row is a
       like-for-like rate change.
     · Company identity across years is bridged by a MAJORITY VOTE of the
       company's ids (buildCompanyAlias). That vote agrees with the company name
       in every case where the names match and also catches the 13 renames a
       name match misses, so it is kept; nothing else leans on ids.

   This module imports NOTHING from the dispatch engine and never feeds
   its output back into any ranking / thinning / overlay computation.
   It only reads the frozen inputs and returns plain data for the UI.

   Truthful interpretation (per the brief): the field grew 802 -> 880,
   so a rank shift is NOT the same as a rate shift. `rate_delta` is the
   primary signal; `rank_delta` must be labeled as field-size-affected.
   ============================================================ */

const EARTH_MILES = 3958.8;
function haversine(aLat, aLng, bLat, bLng) {
  const toRad = (d) => (d * Math.PI) / 180;
  const dLat = toRad(bLat - aLat), dLng = toRad(bLng - aLng);
  const s = Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(aLat)) * Math.cos(toRad(bLat)) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_MILES * Math.asin(Math.min(1, Math.sqrt(s)));
}
const round = (n, d = 2) => (Number.isFinite(n) ? Math.round(n * 10 ** d) / 10 ** d : null);
function median(arr) {
  if (!arr.length) return null;
  const s = [...arr].sort((a, b) => a - b), m = s.length >> 1;
  return round(s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2);
}

/* Per-2025-company -> the MAJORITY 2026 company among the SAME crew ids (the
   id-derived alias). null when none of that company's crews are held into 2026
   (a company that fully exited). This is how company rollups bridge the two
   years WITHOUT any fuzzy name matching. */
function buildCompanyAlias(from, toById) {
  const byCompany = new Map();
  for (const c of from) {
    if (!byCompany.has(c.company)) byCompany.set(c.company, []);
    byCompany.get(c.company).push(c.id);
  }
  const alias = new Map();
  for (const [company, ids] of byCompany) {
    const votes = new Map();
    for (const id of ids) {
      const b = toById.get(id);
      if (b) votes.set(b.company, (votes.get(b.company) || 0) + 1);
    }
    let best = null, bestN = 0;
    for (const [name, n] of votes) if (n > bestN) { best = name; bestN = n; }
    alias.set(company, best);
  }
  return alias;
}

/* ---------- Rate ladders (2026-11-29) ----------
   A ladder is one group's hourly rates in ascending order. Two ladders are compared by
   POSITION (cheapest with cheapest … priciest with priciest), never by crew id. */
export const SAME_BASE_MILES = 1;   // an id within this distance of its FY2025 base "stayed"
const mean = (a) => (a.length ? a.reduce((s, v) => s + v, 0) / a.length : null);
/* Value at position p (0 = cheapest, 1 = priciest) of an ASCENDING array, interpolated. */
export function quantile(sorted, p) {
  if (!sorted.length) return null;
  const x = p * (sorted.length - 1), lo = Math.floor(x), hi = Math.min(sorted.length - 1, lo + 1);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (x - lo);
}
/* The points a ladder is read at. "low" / "high" are the mean of the cheapest / priciest
   THIRD of the crews (at least one crew), so one outlier crew does not stand for a company's
   whole cheap or expensive end the way min / max alone would. */
export function ladderStats(rates) {
  const s = [...rates].sort((a, b) => a - b), n = s.length;
  if (!n) return null;
  const k = Math.ceil(n / 3);
  return {
    n, rates: s, min: s[0], max: s[n - 1], spread: round(s[n - 1] - s[0]),
    low: round(mean(s.slice(0, k))), median: median(s), high: round(mean(s.slice(n - k))),
  };
}
/* Mean absolute gap between two ASCENDING ladders, position by position. Ladders of
   different length are read at the same relative positions (the longer one's count). */
export function ladderGap(a, b) {
  if (!a.length || !b.length) return null;
  const m = Math.max(a.length, b.length);
  if (m === 1) return round(Math.abs(b[0] - a[0]));
  let sum = 0;
  for (let j = 0; j < m; j++) { const p = j / (m - 1); sum += Math.abs(quantile(b, p) - quantile(a, p)); }
  return round(sum / m);
}
const FIELD_POINTS = [['Cheapest crew', 0], ['Cheapest 10%', 0.1], ['Cheapest quarter', 0.25], ['Median', 0.5],
  ['Priciest quarter', 0.75], ['Priciest 10%', 0.9], ['Priciest crew', 1]];

function crewLite(c) {
  return {
    id: c.id, company: c.company, rate: c.rate, rank: c.rank, color: c.color,
    hucc: c.hucc, hucc_code: c.hucc_code, hucc_name: c.hucc_name,
    lat: c.lat, lng: c.lng, ddl: c.ddl,
  };
}

/* Build the full cross-year diff. `from` = FY2025 crews, `to` = FY2026 crews
   (both frozen). Returns { counts, held[], entered[], exited[], alias,
   companyRollup[], zoneRollup[] }. Inputs are never mutated. */
export function buildCompare(from, to) {
  const fromById = new Map(from.map((c) => [c.id, c]));
  const toById = new Map(to.map((c) => [c.id, c]));

  const alias = buildCompanyAlias(from, toById);
  const canon = (company2025) => alias.get(company2025) || company2025;

  // Held ids (present in BOTH years) — one diff row per id.
  const held = [];
  for (const a of from) {
    const b = toById.get(a.id);
    if (!b) continue;
    const rate_delta = round(b.rate - a.rate);
    const miles = round(haversine(a.lat, a.lng, b.lat, b.lng), 1);
    const company_same = canon(a.company) === b.company;
    held.push({
      id: a.id,
      company_from: a.company, company_to: b.company,
      // Same company (after renames) AND the same home base: the only rows where the rate
      // change is a like-for-like change for one crew. Everything else is a re-used id.
      company_same, stayed: company_same && miles <= SAME_BASE_MILES,
      rate_from: a.rate, rate_to: b.rate, rate_delta,
      rate_pct_delta: a.rate ? round((rate_delta / a.rate) * 100) : null,
      rank_from: a.rank, rank_to: b.rank, rank_delta: b.rank - a.rank,
      color_from: a.color, color_to: b.color,
      zone_from: a.hucc_code, zone_to: b.hucc_code, zone_moved: a.hucc_code !== b.hucc_code,
      zone_name_from: a.hucc_name, zone_name_to: b.hucc_name,
      // "Moved" = the dispatch location actually changed, judged by DISTANCE. Comparing the
      // address strings flagged 192 crews whose address only changed punctuation between
      // years ("Gilman Rd." → "Gilman Rd") at the identical coordinates: 649 "moves" shown
      // where 457 crews really moved, plus 192 zero-length move lines on the map.
      ddp_from: a.ddl, ddp_to: b.ddl,
      ddp_moved: round(haversine(a.lat, a.lng, b.lat, b.lng), 1) > 0,
      miles_moved: round(haversine(a.lat, a.lng, b.lat, b.lng), 1),
      // FY2026 (current) position — where the delta map layer plots this crew.
      lat: b.lat, lng: b.lng, lat_from: a.lat, lng_from: a.lng,
    });
  }

  const entered = to.filter((c) => !fromById.has(c.id)).map(crewLite);   // FY2026-only
  const exited = from.filter((c) => !toById.has(c.id)).map(crewLite);    // FY2025-only

  // The whole field's ladder, and the rate at or below / above which a crew is in the
  // field's cheapest / priciest quarter that year (ties count as in).
  const fieldFrom = from.map((c) => c.rate).sort((x, y) => x - y);
  const fieldTo = to.map((c) => c.rate).sort((x, y) => x - y);
  const fieldLadder = FIELD_POINTS.map(([label, p]) => {
    const f = round(quantile(fieldFrom, p)), t = round(quantile(fieldTo, p));
    return { label, p, from: f, to: t, delta: round(t - f) };
  });
  const cut = { cheapFrom: quantile(fieldFrom, 0.25), cheapTo: quantile(fieldTo, 0.25), priceyFrom: quantile(fieldFrom, 0.75), priceyTo: quantile(fieldTo, 0.75) };

  // Company rollup, unified by the id-derived alias (2025 company -> 2026 name).
  const cAgg = new Map();
  const cGet = (k) => {
    if (!cAgg.has(k)) cAgg.set(k, { company: k, from: 0, to: 0, held: 0, entered: 0, exited: 0, deltas: [],
      ratesFrom: [], ratesTo: [], idAbs: [], namesFrom: new Set(), cheapFrom: 0, cheapTo: 0, priceyFrom: 0, priceyTo: 0 });
    return cAgg.get(k);
  };
  for (const c of from) {
    const g = cGet(canon(c.company)); g.from++; if (!toById.has(c.id)) g.exited++;
    g.ratesFrom.push(c.rate); g.namesFrom.add(c.company);
    if (c.rate <= cut.cheapFrom) g.cheapFrom++;
    if (c.rate >= cut.priceyFrom) g.priceyFrom++;
  }
  for (const c of to) {
    const g = cGet(c.company); g.to++;
    g.ratesTo.push(c.rate);
    if (c.rate <= cut.cheapTo) g.cheapTo++;
    if (c.rate >= cut.priceyTo) g.priceyTo++;
    const a = fromById.get(c.id);
    if (a) {
      g.held++; g.deltas.push(c.rate - a.rate);
      if (canon(a.company) === c.company) g.idAbs.push(Math.abs(c.rate - a.rate));   // ids the company kept
    } else g.entered++;
  }
  const dOf = (lf, lt, k) => (lf && lt ? round(lt[k] - lf[k]) : null);
  const companyRollup = [...cAgg.values()].map((r) => {
    const lf = ladderStats(r.ratesFrom), lt = ladderStats(r.ratesTo);
    const gap = lf && lt ? ladderGap(lf.rates, lt.rates) : null;
    const idMean = r.idAbs.length ? round(mean(r.idAbs)) : null;
    return {
      company: r.company, names_from: [...r.namesFrom], count_from: r.from, count_to: r.to, count_delta: r.to - r.from,
      held: r.held, entered: r.entered, exited: r.exited,
      median_rate_delta: median(r.deltas),            // BY CREW ID — kept for reference only
      // ---- rate ladder: the like-for-like company comparison ----
      ladder_from: lf, ladder_to: lt,
      // Average rate per crew over EVERY crew the company fields that year, whichever id each
      // carries (2026-12-18 review: ids interchange, so a per-id change says nothing about a
      // company; "assess all the crews from the company year over year").
      mean_from: lf ? round(mean(lf.rates)) : null, mean_to: lt ? round(mean(lt.rates)) : null,
      d_mean: lf && lt ? round(mean(lt.rates) - mean(lf.rates)) : null,
      d_min: dOf(lf, lt, 'min'), d_low: dOf(lf, lt, 'low'), d_median: dOf(lf, lt, 'median'),
      d_high: dOf(lf, lt, 'high'), d_max: dOf(lf, lt, 'max'), d_spread: dOf(lf, lt, 'spread'),
      // crews at or below the field's 25th-percentile rate / at or above its 75th, each year
      cheap_from: r.cheapFrom, cheap_to: r.cheapTo, pricey_from: r.priceyFrom, pricey_to: r.priceyTo,
      // How far the by-id reading is from the ladder: ids the company kept moved `id_mean_abs`
      // on average, while its ladder moved `ladder_gap`. A by-id figure at least twice the
      // ladder's (and at least $1) means the company re-issued its ids across its rates.
      id_held: r.idAbs.length, id_mean_abs: idMean, ladder_gap: gap,
      reshuffled: r.idAbs.length >= 2 && idMean != null && gap != null && idMean >= 1 && idMean >= 2 * gap,
    };
  }).sort((a, b) => b.count_to - a.count_to || a.company.localeCompare(b.company));

  // Zone rollup by hucc_code: delta of the zone's MEDIAN rate + crew counts.
  const zAgg = new Map();
  const zGet = (code, name) => {
    if (!zAgg.has(code)) zAgg.set(code, { hucc_code: code, hucc_name: name, from: [], to: [] });
    const g = zAgg.get(code); if (name && !g.hucc_name) g.hucc_name = name; return g;
  };
  for (const c of from) zGet(c.hucc_code, c.hucc_name).from.push(c.rate);
  for (const c of to) zGet(c.hucc_code, c.hucc_name).to.push(c.rate);
  const zoneRollup = [...zAgg.values()].map((z) => {
    const mFrom = median(z.from), mTo = median(z.to);
    return {
      hucc_code: z.hucc_code, hucc_name: z.hucc_name,
      count_from: z.from.length, count_to: z.to.length, count_delta: z.to.length - z.from.length,
      median_rate_from: mFrom, median_rate_to: mTo,
      median_rate_delta: (mFrom != null && mTo != null) ? round(mTo - mFrom) : null,
    };
  }).sort((a, b) => a.hucc_code.localeCompare(b.hucc_code));

  const stayed = held.filter((h) => h.stayed).length;
  return {
    counts: { from: from.length, to: to.length, held: held.length, entered: entered.length, exited: exited.length,
      stayed, reassigned: held.length - stayed },
    held, entered, exited, alias, companyRollup, zoneRollup, fieldLadder,
  };
}
