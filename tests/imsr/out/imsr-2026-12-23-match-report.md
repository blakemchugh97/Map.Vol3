# IMSR ↔ incident-layer match — 2026-12-23

- IMSR source: `tests/imsr/out/imsr-2026-12-23-extracted.json`
- Layer source: `tests/imsr/incident_layer/wfigs-usa-wildfires-snapshot-2026-12-23.json` (208 records)
- **Extracted IMSR rows are UNVERIFIED; this measures record MATCHING, not parser or value correctness.**

## Match summary
- IMSR incidents compared: **3**
- Match rate (exact+strong+weak): **33.3%**
- EXACT **1** · STRONG **0** · WEAK **0** · AMBIGUOUS **0** · NO_MATCH **2**
- Layer records with no IMSR match: **207** (expected — IMSR lists only large incidents)

## Top failure / ambiguity reasons
- 2× — no name/unit signal in layer

## Per-incident result

| IMSR incident | tier | matched layer (UFI) | score | signals |
|---|---|---|---|---|
| AZ-CRD/Marsh 2 | **EXACT** | 2026-AZCRD-001093 | 1.0 | name=EX,unit=Y,st=Y,yr=Y |
| WV-WVS/Carbon | **NO_MATCH** | — | 0.0 | — |
| WV-WVS/Gauley Mine Seam | **NO_MATCH** | — | 0.0 | — |

## Largest layer incidents with NO IMSR match (sample)
- 2026-FLFLS-260601105 — BEE HAVEN (2) (24-06) (FL, 2060 ac)
- 2026-MTFHA-000179 — Bras (MT, 1688 ac)
- 2026-TXHGR-000422 — BBR FY 27 Hunter RX (TX, 1016 ac)
- 2026-TXTXS-2610510 — Rx Newton 0510 (TX, 939 ac)
- 2026-MTLNF-260581 — RX D7 Second Skinny Landings (MT, 837 ac)
- 2026-NHWMF-000182 — Wild River (NH, 821 ac)
- 2026-IDSWS-001366 — RX UPPER SHIRTS (ID, 800 ac)
- 2026-CORGF-001975 — RX - Spruce Stewardship Sub 1 (CO, 774 ac)
- 2026-COGMF-000315 — Bald Piles Rx (CO, 700 ac)
- 2026-CORGF-001966 — RX - Race Piles (CO, 687 ac)
