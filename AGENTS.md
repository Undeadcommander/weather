# Skylens (Weather) — Project Agent Guide

Multi-source weather comparison web app built with esbuild + vanilla JS/Canvas/CSS. Ships both a local Node server (`npm run dev`) and a static GitHub Pages build (`npm run build:pages`, deployed from `master` via `.github/workflows/pages.yml`).

## Commands & Verification
- `npm test` — Node unit tests (`tests/*.test.js`).
- `npm run test:e2e` — Playwright dashboard suite (`tests/dashboard.spec.js`, Axe contrast checks). Supports `PLAYWRIGHT_PORT` (default `4190`) and auto-detects Playwright Chromium or Windows Edge (`SKYLENS_BROWSER` optional).
- `npm run test:pages` — Rebuilds `dist/pages` (`npm run build:pages`) and runs `tests/pages.spec.js`.
- `npm run test:live` — Live provider probe (`scripts/check-live.mjs`). Run `npm run build` first: it imports the built server from `dist/`.
- `npm run dev` — Builds `dist/` and starts local server (`PORT`, default `3000`).

## Project Gotchas
- **Static Pages allowlist:** If you add or rename any asset loaded by `dist/pages`, update the `FILES` allowlist in `tests/pages.spec.js` and run `npm run test:pages` before pushing.
- **Provider caching / ToS:** Respect MET Norway `Expires` headers (do not bypass via forced refresh cache-busting) and keep Open-Meteo calls client-side to avoid shared-egress rate limits.
- **Visual & motion QA:** Always verify weather icons at **1x 20px badge size**, theme transitions, and desktop/mobile layout alignment using the `playwright` MCP before reporting done.
- **Default branch & parallel runs:** Default branch is `master` (not `main`). Worktrees isolate `test-results/` and working files, but share OS ports—set `PLAYWRIGHT_PORT` when running `npm run test:e2e` in parallel. (`npm run test:pages` intercepts `http://127.0.0.1:4191` in-memory via `page.route` without binding a port, so separate worktrees can run it concurrently.)
