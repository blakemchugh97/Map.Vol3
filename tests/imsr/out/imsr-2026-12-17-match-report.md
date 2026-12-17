# IMSR ↔ incident-layer match — 2026-12-17

- IMSR source: `tests/imsr/out/imsr-2026-12-17-extracted.json`
- Layer source: `tests/imsr/incident_layer/wfigs-usa-wildfires-snapshot-2026-12-17.json` (372 records)
- **Extracted IMSR rows are UNVERIFIED; this measures record MATCHING, not parser or value correctness.**

## Match summary
- IMSR incidents compared: **2**
- Match rate (exact+strong+weak): **50.0%**
- EXACT **1** · STRONG **0** · WEAK **0** · AMBIGUOUS **0** · NO_MATCH **1**
- Layer records with no IMSR match: **371** (expected — IMSR lists only large incidents)

## Top failure / ambiguity reasons
- 1× — no name/unit signal in layer

## Per-incident result

| IMSR incident | tier | matched layer (UFI) | score | signals |
|---|---|---|---|---|
| AZ-CRD/Marsh 2 | **EXACT** | 2026-AZCRD-001093 | 1.0 | name=EX,unit=Y,st=Y,yr=Y |
| KY-KYS/Rock Springs | **NO_MATCH** | — | 0.0 | — |

## Largest layer incidents with NO IMSR match (sample)
- 2026-NVWID-020620 — McConnell (NV, 33816 ac)
- 2026-CALPF-002475 — Plaskett (CA, 29993 ac)
- 2026-FLFLS-260601105 — BEE HAVEN (2) (24-06) (FL, 2060 ac)
- 2026-TXBRR-000444 — BRR FY 27 Butterfly RX (TX, 1094 ac)
- 2026-TXHGR-000422 — BBR FY 27 Hunter RX (TX, 1016 ac)
- 2026-UTUWF-200860 — Cold Springs RX (UT, 904 ac)
- 2026-MTLNF-260581 — RX D7 Second Skinny Landings (MT, 837 ac)
- 2026-NHWMF-000182 — Wild River (NH, 821 ac)
- 2026-COSJF-000985 — Swiss Roll (CO, 777 ac)
- 2026-ORBUD-002761 — Ruby Springs RX (OR, 747 ac)
