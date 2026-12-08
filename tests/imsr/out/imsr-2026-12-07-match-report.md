# IMSR ↔ incident-layer match — 2026-12-07

- IMSR source: `tests/imsr/out/imsr-2026-12-07-extracted.json`
- Layer source: `tests/imsr/incident_layer/wfigs-usa-wildfires-snapshot-2026-12-07.json` (220 records)
- **Extracted IMSR rows are UNVERIFIED; this measures record MATCHING, not parser or value correctness.**

## Match summary
- IMSR incidents compared: **1**
- Match rate (exact+strong+weak): **100.0%**
- EXACT **1** · STRONG **0** · WEAK **0** · AMBIGUOUS **0** · NO_MATCH **0**
- Layer records with no IMSR match: **219** (expected — IMSR lists only large incidents)

## Per-incident result

| IMSR incident | tier | matched layer (UFI) | score | signals |
|---|---|---|---|---|
| OK-OSA/Apperson | **EXACT** | 2026-OKOSA-003271 | 1.0 | name=EX,unit=Y,st=Y,yr=Y |

## Largest layer incidents with NO IMSR match (sample)
- 2026-MTFNF-000393 — Camp Creek (MT, 9725 ac)
- 2026-WAOWF-260699 — KING (WA, 3427 ac)
- 2026-KYDBF-260340 — RED - Left Fork RX (KY, 2241 ac)
- 2026-VAVAF-260136 — White Oak Flat (VA, 2237 ac)
- 2026-FLFLS-260601105 — BEE HAVEN (2) (24-06) (FL, 2060 ac)
- 2026-IDSCF-260197 — Bartlett Creek RX (ID, 2000 ac)
- 2026-VAVAF-260139 — Little Ridge (VA, 1507 ac)
- 2026-MTBRF-000340 — Nature Grove (MT, 1422 ac)
- 2026-TXBRR-000438 — BRR FY27 Bermuda Triangle RX (TX, 1297 ac)
- 2026-WIWIS-RX3541 — rx-Scuppernong South (WI, 1126.3 ac)
