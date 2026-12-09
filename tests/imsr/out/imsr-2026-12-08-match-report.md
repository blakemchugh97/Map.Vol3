# IMSR ↔ incident-layer match — 2026-12-08

- IMSR source: `tests/imsr/out/imsr-2026-12-08-extracted.json`
- Layer source: `tests/imsr/incident_layer/wfigs-usa-wildfires-snapshot-2026-12-08.json` (263 records)
- **Extracted IMSR rows are UNVERIFIED; this measures record MATCHING, not parser or value correctness.**

## Match summary
- IMSR incidents compared: **2**
- Match rate (exact+strong+weak): **100.0%**
- EXACT **2** · STRONG **0** · WEAK **0** · AMBIGUOUS **0** · NO_MATCH **0**
- Layer records with no IMSR match: **261** (expected — IMSR lists only large incidents)

## Per-incident result

| IMSR incident | tier | matched layer (UFI) | score | signals |
|---|---|---|---|---|
| OK-OKS/Hemlock Branch 1 | **EXACT** | 2026-OKOKS-261283 | 1.0 | name=EX,unit=Y,st=Y,yr=Y |
| OK-OSA/Apperson | **EXACT** | 2026-OKOSA-003271 | 1.0 | name=EX,unit=Y,st=Y,yr=Y |

## Largest layer incidents with NO IMSR match (sample)
- 2026-CALPF-002475 — Plaskett (CA, 29993 ac)
- 2026-KYDBF-260340 — RED - Left Fork RX (KY, 2241 ac)
- 2026-FLFLS-260601105 — BEE HAVEN (2) (24-06) (FL, 2060 ac)
- 2026-IDSCF-260197 — Bartlett Creek RX (ID, 2000 ac)
- 2026-MTBRF-000340 — Nature Grove (MT, 1422 ac)
- 2026-TXBRR-000438 — BRR FY27 Bermuda Triangle RX (TX, 1297 ac)
- 2026-TXBRR-000444 — BRR FY 27 Butterfly RX (TX, 1094 ac)
- 2026-TXBBR-000422 — BBR FY 27 Hunter RX (TX, 1016 ac)
- 2026-MTCES-266405 — Roe 2 (MT, 978 ac)
- 2026-NHWMF-000182 — Wild River (NH, 821 ac)
