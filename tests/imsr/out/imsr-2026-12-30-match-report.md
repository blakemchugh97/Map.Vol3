# IMSR ↔ incident-layer match — 2026-12-30

- IMSR source: `tests/imsr/out/imsr-2026-12-30-extracted.json`
- Layer source: `tests/imsr/incident_layer/wfigs-usa-wildfires-snapshot-2026-12-30.json` (224 records)
- **Extracted IMSR rows are UNVERIFIED; this measures record MATCHING, not parser or value correctness.**

## Match summary
- IMSR incidents compared: **3**
- Match rate (exact+strong+weak): **100.0%**
- EXACT **3** · STRONG **0** · WEAK **0** · AMBIGUOUS **0** · NO_MATCH **0**
- Layer records with no IMSR match: **221** (expected — IMSR lists only large incidents)

## Per-incident result

| IMSR incident | tier | matched layer (UFI) | score | signals |
|---|---|---|---|---|
| OK-OMA/Spring Hollow | **EXACT** | 2026-OKOMA-003353 | 1.0 | name=EX,unit=Y,st=Y,yr=Y |
| TX-TXF/Cove | **EXACT** | 2026-TXTXF-000455 | 1.0 | name=EX,unit=Y,st=Y,yr=Y |
| HI-HAWX/Kona | **EXACT** | 2026-HIHAWX-26031889 | 1.0 | name=EX,unit=Y,st=Y,yr=Y |

## Largest layer incidents with NO IMSR match (sample)
- 2026-MSMNF-000723 — Range 47 (MS, 2378.77 ac)
- 2026-FLFLS-260601105 — BEE HAVEN (2) (24-06) (FL, 2060 ac)
- 2026-MTFHA-000179 — Bras (MT, 1688 ac)
- 2026-TXTXS-2610510 — Rx Newton 0510 (TX, 939 ac)
- 2026-AZCRD-001093 — Marsh 2 (AZ, 908 ac)
- 2026-IDSWS-001366 — RX UPPER SHIRTS (ID, 800 ac)
- 2026-CORGF-001975 — RX - Spruce Stewardship Sub 1 (CO, 774 ac)
- 2026-CORGF-001976 — RX - Spruce 2 (CO, 579 ac)
- 2026-MSMNF-000713 — Red Hill (MS, 519 ac)
- 2026-ORBUD-002762 — Frazier 98 RX (OR, 486 ac)
