# IMSR ↔ incident-layer match — 2026-12-13

- IMSR source: `tests/imsr/out/imsr-2026-12-13-extracted.json`
- Layer source: `tests/imsr/incident_layer/wfigs-usa-wildfires-snapshot-2026-12-13.json` (238 records)
- **Extracted IMSR rows are UNVERIFIED; this measures record MATCHING, not parser or value correctness.**

## Match summary
- IMSR incidents compared: **1**
- Match rate (exact+strong+weak): **100.0%**
- EXACT **1** · STRONG **0** · WEAK **0** · AMBIGUOUS **0** · NO_MATCH **0**
- Layer records with no IMSR match: **237** (expected — IMSR lists only large incidents)

## Per-incident result

| IMSR incident | tier | matched layer (UFI) | score | signals |
|---|---|---|---|---|
| AZ-CRD/Marsh 2 | **EXACT** | 2026-AZCRD-001093 | 1.0 | name=EX,unit=Y,st=Y,yr=Y |

## Largest layer incidents with NO IMSR match (sample)
- 2026-CALPF-002475 — Plaskett (CA, 29993 ac)
- 2026-TXMCR-000378 — Star Lake (TX, 16412 ac)
- 2026-FLFLS-260601105 — BEE HAVEN (2) (24-06) (FL, 2060 ac)
- 2026-IDSCF-260197 — Bartlett Creek RX (ID, 2000 ac)
- 2026-MTBRF-000340 — Nature Grove (MT, 1422 ac)
- 2026-TXBRR-000438 — BRR FY27 Bermuda Triangle RX (TX, 1297 ac)
- 2026-TXBRR-000444 — BRR FY 27 Butterfly RX (TX, 1094 ac)
- 2026-TXBBR-000422 — BBR FY 27 Hunter RX (TX, 1016 ac)
- 2026-MTCES-266405 — Roe 2 (MT, 978 ac)
- 2026-UTUWF-200860 — Cold Springs RX (UT, 904 ac)
