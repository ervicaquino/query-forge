import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  buildSyntheticArrowDataset,
  QUERY_TEMPLATES,
  SYNTHETIC_DATASETS,
  SYNTHETIC_ROW_COUNT,
} from '../../src/data/syntheticDatasets';
import { createNodeLowLevelDuckDB } from '../../src/engine/nodeDuckdbRuntime';
import {
  QueryForgeWorkbenchEngine,
  sanitizeSqlIdentifier,
} from '../../src/engine/queryForgeEngine';
import { serializeResultToCsv, serializeResultToJson } from '../../src/utils/exportData';

describe('QueryForge deterministic 100k-row synthetic datasets', () => {
  it('generates 100,000 deterministic rows per dataset in well under 1 second', () => {
    for (const spec of SYNTHETIC_DATASETS) {
      const runA = buildSyntheticArrowDataset(spec.id, SYNTHETIC_ROW_COUNT);
      const runB = buildSyntheticArrowDataset(spec.id, SYNTHETIC_ROW_COUNT);

      expect(runA.arrowTable.numRows).toBe(100_000);
      expect(runA.generationMs).toBeLessThan(900);

      // Verify strict determinism across runs
      const col0A = runA.arrowTable.getChildAt(0);
      const col0B = runB.arrowTable.getChildAt(0);
      const lastColIdx = runA.arrowTable.numCols - 1;
      const colLastA = runA.arrowTable.getChildAt(lastColIdx);
      const colLastB = runB.arrowTable.getChildAt(lastColIdx);

      expect(col0A?.get(0)).toEqual(col0B?.get(0));
      expect(col0A?.get(99_999)).toEqual(col0B?.get(99_999));
      expect(colLastA?.get(42_424)).toEqual(colLastB?.get(42_424));
    }
  });

  it('never uses Mustard Room yellow #f7bd3e anywhere in styles or components', () => {
    const filesToCheck = [
      'index.html',
      'public/favicon.svg',
      'src/styles/workbench.css',
      'src/data/syntheticDatasets.ts',
      'src/components/AutoChartBuilder.tsx',
      'src/components/VirtualizedDataGrid.tsx',
    ];
    for (const rel of filesToCheck) {
      const text = readFileSync(resolve(process.cwd(), rel), 'utf8').toLowerCase();
      expect(text).not.toContain('#f7bd3e');
    }
  });
});

describe('QueryForge DuckDB-WASM SQL execution, file imports & CSV/JSON export', () => {
  let engine: QueryForgeWorkbenchEngine;

  beforeAll(async () => {
    const lowLevel = await createNodeLowLevelDuckDB();
    engine = new QueryForgeWorkbenchEngine(lowLevel);
    await engine.preloadAllSyntheticDatasets(SYNTHETIC_ROW_COUNT);
  });

  afterAll(async () => {
    await engine.close();
  });

  it('mounts all three 100,000-row datasets in the schema inspector catalog', async () => {
    const catalog = await engine.getSchemaCatalog();
    expect(catalog.map((t) => t.tableName)).toEqual([
      'ecommerce_orders',
      'bay_area_trips',
      'saas_telemetry',
    ]);
    for (const table of catalog) {
      expect(table.rowCount).toBe(100_000);
      expect(table.columns.length).toBeGreaterThanOrEqual(10);
    }
  });

  it('executes CTEs, window functions (LAG / OVER), GROUP BY, and QUANTILE_CONT percentiles across 100k rows', async () => {
    for (const tpl of QUERY_TEMPLATES) {
      const frame = await engine.executeQuery(tpl.sql);
      expect(frame.rowCount).toBeGreaterThan(0);
      expect(frame.columns.length).toBeGreaterThanOrEqual(3);
      expect(frame.executionMs).toBeGreaterThanOrEqual(0);
      // Verify sparkline stats were computed for every column
      for (const col of frame.columns) {
        expect(col.stats.bins.length).toBeGreaterThan(0);
      }
    }
  });

  it('imports user CSV, JSON, and binary Apache Parquet files into queryable DuckDB tables', async () => {
    expect(sanitizeSqlIdentifier('2026 Q4 Revenue!.CSV')).toBe('tbl_2026_q4_revenue');

    // CSV import
    const csvPayload = new TextEncoder().encode(
      'account,mrr,note\n"Acme, Inc.",1450.5,"Quoted ""VIP"" tier"\n"Orbit Labs",890.0,"Standard"\n',
    );
    const csvImport = await engine.importUserFile('customer_mrr.csv', csvPayload);
    expect(csvImport.tableName).toBe('customer_mrr');
    expect(csvImport.rowCount).toBe(2);
    expect(csvImport.formatBadge).toBe('CSV');

    const csvResult = await engine.executeQuery(
      'SELECT account, ROUND(SUM(mrr), 2) AS total_mrr FROM customer_mrr GROUP BY account ORDER BY total_mrr DESC',
    );
    expect(csvResult.rowCount).toBe(2);
    expect(csvResult.columnData[0][0]).toBe('Acme, Inc.');
    expect(csvResult.columnData[1][0]).toBe(1450.5);

    // JSON import
    const jsonPayload = new TextEncoder().encode(
      JSON.stringify([
        { service: 'edge-router', p99_ms: 14.2, healthy: true },
        { service: 'auth-gateway', p99_ms: 21.8, healthy: true },
      ]),
    );
    const jsonImport = await engine.importUserFile('edge-metrics.json', jsonPayload);
    expect(jsonImport.tableName).toBe('edge_metrics');
    expect(jsonImport.rowCount).toBe(2);

    // Binary Parquet export + import roundtrip
    const parquetBytes = await engine.exportQueryToParquet(
      'SELECT region, COUNT(*)::INT AS orders FROM ecommerce_orders GROUP BY region ORDER BY orders DESC',
    );
    expect(parquetBytes.byteLength).toBeGreaterThan(100);
    // Apache Parquet magic header "PAR1"
    expect(new TextDecoder().decode(parquetBytes.subarray(0, 4))).toBe('PAR1');

    const pqImport = await engine.importUserFile('regional_rollup.parquet', parquetBytes);
    expect(pqImport.formatBadge).toBe('PARQUET');
    expect(pqImport.rowCount).toBe(4);
  });

  it('exports RFC 4180 compliant CSV and structured JSON respecting filtered/sorted row index views', async () => {
    const frame = await engine.executeQuery('SELECT account, mrr, note FROM customer_mrr ORDER BY mrr DESC');
    const csv = serializeResultToCsv(frame);
    const lines = csv.split('\n');

    expect(lines[0]).toBe('account,mrr,note');
    expect(lines[1]).toBe('"Acme, Inc.",1450.5,"Quoted ""VIP"" tier"');
    expect(lines[2]).toBe('Orbit Labs,890,Standard');

    // Reversed index view
    const reversedCsv = serializeResultToCsv(frame, new Int32Array([1, 0]));
    expect(reversedCsv.split('\n')[1]).toBe('Orbit Labs,890,Standard');

    const json = JSON.parse(serializeResultToJson(frame)) as Array<Record<string, unknown>>;
    expect(json).toHaveLength(2);
    expect(json[0]).toEqual({
      account: 'Acme, Inc.',
      mrr: 1450.5,
      note: 'Quoted "VIP" tier',
    });
  });
});
