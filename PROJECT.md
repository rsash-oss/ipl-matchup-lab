# Project: ipl-matchup-lab

## Objectives
A lightweight, no-build-step single-page web app for IPL ball-by-ball analytics. The browser loads DuckDB-WASM and queries the TigZig `ball_by_ball_ipl.parquet` file directly over HTTPS (Range requests, CORS), answering five analyses client-side (Batter vs Bowler, Phase Splits, Season Trends, Batter vs Team, Bowler vs Team) with tables + Chart.js charts. A Node static server (`server.js`) serves the files locally; `docs/` serves GitHub Pages. No backend API, no database server, no API key.

## Current Phase
Released — Option A (DuckDB-WASM, Petite-Vue frontend).

## Tech Stack
- DuckDB-WASM `@1.29.0` (MVP bundle, jsDelivr CDN)
- Petite-Vue `0.4.1` (jsDelivr CDN)
- Pico.css `2` (jsDelivr CDN)
- Chart.js `4.4.3` (jsDelivr CDN)
- Node `http` static server (`server.js`)
- `node:test` test runner

## Repository URL
https://github.com/rsash-oss/ipl-matchup-lab

## Open Blockers
None.
