# QueryForge

**QueryForge** (`https://query-forge.erviclabs.com`) is a lightning-fast, 100% browser-native SQL & BI Analytics Workbench powered by **DuckDB-WASM** and **Apache Arrow**. It slices, aggregates, visualizes, and exports 100,000+ row CSV, Parquet, and JSON datasets directly in the browser with **zero backend** and **zero external network calls**.

## Highlights

- **Self-Hosted Cloudflare-Pages-Safe DuckDB-WASM Engine**: Uses `@duckdb/duckdb-wasm` in a dedicated Web Worker with local gzip-packed `.wasm.bin` bundles (`< 8 MiB` per file, well under Cloudflare Pages' 25 MiB static asset limit) decompressed in-browser via native `DecompressionStream('gzip')`.
- **300,000 Preloaded Synthetic Rows in `< 200 ms`**: Deterministically generates three 100,000-row Arrow IPC datasets on boot with Mulberry32 PRNG:
  1. `ecommerce_orders` — *E-Commerce Revenue & Churn* (100,000 orders across regions, product categories, and signup cohorts)
  2. `bay_area_trips` — *Bay Area Transit & Ride Demand* (100,000 multimodal trips with bimodal AM/PM commute surges)
  3. `saas_telemetry` — *SaaS Usage Telemetry* (100,000 edge PoP API events with realistic tail latencies)
- **Zero-Upload Local File Ingestion**: Drag-and-drop or browse local `.csv`, `.tsv`, `.json`, `.jsonl`, or binary `.parquet` files to mount them immediately as queryable DuckDB tables.
- **Live SQL Terminal + One-Click Query Templates**: Run arbitrary DuckDB SQL (`CTE`s, `GROUP BY`, `LAG()` / rolling `OVER` window functions, `QUANTILE_CONT` percentiles, cross-table `JOIN`s) with live millisecond execution telemetry and an interactive Schema Inspector sidebar.
- **Virtualized 100k-Row Data Grid**: 60 fps virtualized scrolling across 100,000+ rows using columnar storage and `Int32Array` index permutations, accessible column sorting, instant multi-column quick filter, inline SVG column distribution sparklines, and 1-click **CSV**, **JSON**, and **Parquet** export.
- **Instant HiDPI Auto-Chart Builder**: Toggle between **Bar**, **Line**, **Area**, **Scatter**, and **Cohort / Heatmap** visualizations from any query result with interactive hover tooltips and 2× Retina **PNG** export.

## Local Development & Verification

```bash
npm install
npm run dev          # Start local Vite dev server
npm run typecheck    # TypeScript strict check
npm test             # Run Vitest unit tests (dataset generation, DuckDB SQL, file imports, CSV/JSON export)
npm run build        # Prepare compressed DuckDB-WASM assets & build production bundle
npm run test:e2e     # Run Playwright verification at 1280×800 desktop & 390×844 mobile
```
