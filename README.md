# QueryForge

**Live demo:** https://query-forge.erviclabs.com · Part of [Ervic Labs](https://erviclabs.com)

QueryForge is a SQL and BI workbench that runs entirely in the browser. [DuckDB-WASM](https://duckdb.org/docs/api/wasm/overview) executes the queries inside a Web Worker, and results come back as Apache Arrow tables. You can query three built-in synthetic datasets of 100,000 rows each, or load your own CSV, TSV, JSON, JSONL, or Parquet files. Files are read locally and never uploaded. The app has no backend.

## How it works

**Self-hosted DuckDB-WASM.** `scripts/prepare-wasm.mjs` copies the DuckDB `mvp` and `eh` WASM builds and their workers from `node_modules` into `public/duckdb/`, and gzip-compresses each `.wasm` into a `.wasm.bin` file. The script fails the build if a compressed file reaches Cloudflare Pages' 25 MiB per-file limit. At startup, `src/engine/duckdbRuntime.ts` picks a bundle with `selectBundle`, fetches the compressed binary from the same origin, decompresses it with the browser's `DecompressionStream('gzip')`, and starts DuckDB in a worker. Nothing is loaded from a CDN.

**Data in.** The built-in datasets (`ecommerce_orders`, `bay_area_trips`, `saas_telemetry`) are generated with a seeded Mulberry32 PRNG and stored in typed arrays, so every load produces the same rows. They are inserted into DuckDB as Arrow IPC streams. User files are registered as in-memory DuckDB file buffers. Parquet import and Parquet export use `hyparquet`, `hyparquet-compressors`, and `hyparquet-writer`.

**Querying.** The SQL editor runs DuckDB SQL, including CTEs, joins, window functions, and `QUANTILE_CONT`, and reports how long each query took. A schema sidebar lists the tables and columns and inserts column names into the editor.

**Results.** `VirtualizedDataGrid` renders only the rows in view, so a 100,000-row result scrolls without putting every row in the DOM. It supports column sorting, a quick filter across columns, inline distribution sparklines, and CSV, JSON, and Parquet export of the current sorted and filtered view. `AutoChartBuilder` draws bar, line, area, scatter, and heatmap charts on canvas and exports them as PNG.

**Content Security Policy.** DuckDB-WASM needs `'unsafe-eval'` to start, so the production CSP in `public/_headers` allows it, along with the Cloudflare Web Analytics beacon. Everything else is restricted to the same origin.

## Code map

| Path | Role |
| --- | --- |
| `src/engine/duckdbRuntime.ts` | Browser runtime: bundle selection, gzip decompression, worker startup, Arrow I/O |
| `src/engine/nodeDuckdbRuntime.ts` | Node runtime so the engine can be unit-tested outside a browser |
| `src/engine/queryForgeEngine.ts` | Dataset mounting, SQL execution, file import, export |
| `src/data/syntheticDatasets.ts` | Seeded generators for the three 100,000-row datasets |
| `src/components/VirtualizedDataGrid.tsx` | Windowed results grid, sorting, filtering, export |
| `src/components/AutoChartBuilder.tsx` | Canvas charts and PNG export |
| `src/components/SchemaSidebar.tsx` | Table and column inspector |
| `scripts/prepare-wasm.mjs` | Copies and gzip-compresses the DuckDB-WASM assets |

Stack: Vite, React 18, TypeScript, `@duckdb/duckdb-wasm` 1.29, Apache Arrow 17, hyparquet.

## Local development

```bash
npm ci
npm run dev          # prepares the DuckDB-WASM assets, then starts Vite
npm run typecheck    # tsc --noEmit
npm test             # Vitest: dataset generation, SQL execution, CSV/JSON/Parquet import, export
npm run build        # typecheck, prepare WASM assets, production build to dist/
npm run test:e2e     # Playwright at 1280×800 and 390×844 (needs: npx playwright install chromium)
```

CI (`.github/workflows/ci.yml`) runs typecheck, unit tests, the build, and the Playwright suite on pushes and pull requests.

## Deploy

Static hosting on Cloudflare Pages: build command `npm run build`, output directory `dist`. No environment variables or bindings are needed.
