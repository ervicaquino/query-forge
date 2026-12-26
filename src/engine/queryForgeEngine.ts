import { tableFromArrays, tableToIPC, type Table } from 'apache-arrow';
import { parquetReadObjects } from 'hyparquet';
import { compressors } from 'hyparquet-compressors';
import { parquetWriteBuffer, type ColumnSource } from 'hyparquet-writer';
import {
  buildSyntheticArrowDataset,
  SYNTHETIC_DATASETS,
  SYNTHETIC_ROW_COUNT,
} from '../data/syntheticDatasets';
import type {
  DatasetId,
  QueryResultFrame,
  ResultColumnMeta,
  SchemaColumnInfo,
  SchemaTableInfo,
} from '../types/workbench';
import { computeColumnSparkline, inferColumnKind } from '../utils/columnStats';
import type { LowLevelDuckDB } from './duckdbRuntime';

interface TableOriginRecord {
  source: 'preloaded' | 'uploaded';
  formatBadge: string;
  loadMs: number;
}

export function sanitizeSqlIdentifier(rawName: string): string {
  const withoutExt = rawName.replace(/\.(csv|tsv|parquet|pq|json|jsonl|ndjson)$/i, '');
  const cleaned = withoutExt
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, '_')
    .replace(/^_+|_+$/g, '');
  if (!cleaned) return 'uploaded_dataset';
  return /^[0-9]/.test(cleaned) ? `tbl_${cleaned}` : cleaned;
}

function normalizeArrowScalar(val: unknown, duckType: string): number | string | boolean | null {
  if (val === null || val === undefined) return null;
  if (typeof val === 'number') {
    return Number.isNaN(val) ? null : val;
  }
  if (typeof val === 'boolean') return val;
  if (typeof val === 'string') return val;
  if (typeof val === 'bigint') {
    if (val >= BigInt(Number.MIN_SAFE_INTEGER) && val <= BigInt(Number.MAX_SAFE_INTEGER)) {
      return Number(val);
    }
    return val.toString();
  }
  if (val instanceof Date) {
    return duckType.toUpperCase().includes('DATE') && !duckType.toUpperCase().includes('TIME')
      ? val.toISOString().slice(0, 10)
      : val.toISOString();
  }
  if (duckType.toUpperCase().includes('DECIMAL') || duckType.toUpperCase().includes('NUMERIC')) {
    const parsed = Number(String(val));
    return Number.isFinite(parsed) ? parsed : String(val);
  }
  return String(val);
}

function buildArrowIpcFromRecords(records: Record<string, unknown>[]): Uint8Array {
  if (records.length === 0) {
    const emptyTbl = tableFromArrays({ empty_col: new Array<string>(0) });
    return tableToIPC(emptyTbl, 'stream');
  }

  const keys = Object.keys(records[0]);
  const colArrays: Record<string, unknown> = {};
  const n = records.length;

  for (const key of keys) {
    let sample: unknown = null;
    for (let i = 0; i < n; i++) {
      const v = records[i][key];
      if (v !== null && v !== undefined) {
        sample = v;
        break;
      }
    }

    if (typeof sample === 'number' || typeof sample === 'bigint') {
      const arr = new Array<number | null>(n);
      for (let i = 0; i < n; i++) {
        const raw = records[i][key];
        arr[i] = raw === null || raw === undefined ? null : Number(raw);
      }
      colArrays[key] = arr;
    } else if (typeof sample === 'boolean') {
      const arr = new Array<boolean | null>(n);
      for (let i = 0; i < n; i++) {
        const raw = records[i][key];
        arr[i] = raw === null || raw === undefined ? null : Boolean(raw);
      }
      colArrays[key] = arr;
    } else {
      const arr = new Array<string | null>(n);
      for (let i = 0; i < n; i++) {
        const raw = records[i][key];
        arr[i] =
          raw === null || raw === undefined
            ? null
            : raw instanceof Date
              ? raw.toISOString()
              : String(raw);
      }
      colArrays[key] = arr;
    }
  }

  const arrowTbl = tableFromArrays(colArrays as Record<string, readonly unknown[]>);
  return tableToIPC(arrowTbl, 'stream');
}

export function arrowTableToResultFrame(
  arrowTable: Table,
  sql: string,
  executionMs: number,
  columnTypesOverride?: Map<string, string>,
): QueryResultFrame {
  const fields = arrowTable.schema.fields;
  const colCount = fields.length;
  const rowCount = arrowTable.numRows;

  const columnData: (number | string | boolean | null)[][] = new Array(colCount);
  const columns: ResultColumnMeta[] = new Array(colCount);

  for (let c = 0; c < colCount; c++) {
    const field = fields[c];
    const duckType = columnTypesOverride?.get(field.name) ?? String(field.type);
    const vec = arrowTable.getChildAt(c);
    const colArr = new Array<number | string | boolean | null>(rowCount);

    if (vec) {
      for (let r = 0; r < rowCount; r++) {
        colArr[r] = normalizeArrowScalar(vec.get(r), duckType);
      }
    } else {
      colArr.fill(null);
    }

    let firstNonNull: unknown = undefined;
    for (let r = 0; r < rowCount; r++) {
      if (colArr[r] !== null) {
        firstNonNull = colArr[r];
        break;
      }
    }

    const kind = inferColumnKind(duckType, firstNonNull);
    const stats = computeColumnSparkline(colArr, kind);

    columnData[c] = colArr;
    columns[c] = {
      name: field.name,
      duckType,
      kind,
      stats,
    };
  }

  return {
    sql,
    columns,
    columnData,
    rowCount,
    executionMs: Number(executionMs.toFixed(2)),
    executedAtIso: new Date().toISOString(),
  };
}

export class QueryForgeWorkbenchEngine {
  private readonly db: LowLevelDuckDB;
  private readonly tableOrigins = new Map<string, TableOriginRecord>();

  constructor(db: LowLevelDuckDB) {
    this.db = db;
  }

  get engineLabel(): string {
    return this.db.engineLabel;
  }

  async loadSyntheticDataset(
    id: DatasetId,
    rowCount = SYNTHETIC_ROW_COUNT,
  ): Promise<{ tableName: string; rowCount: number; loadMs: number }> {
    const t0 = performance.now();
    const generated = buildSyntheticArrowDataset(id, rowCount);
    await this.db.insertArrowIpc(generated.spec.tableName, generated.ipcStream);
    const loadMs = Number((performance.now() - t0).toFixed(1));

    this.tableOrigins.set(generated.spec.tableName, {
      source: 'preloaded',
      formatBadge: 'ARROW 100K',
      loadMs,
    });

    return {
      tableName: generated.spec.tableName,
      rowCount,
      loadMs,
    };
  }

  async preloadAllSyntheticDatasets(
    rowCount = SYNTHETIC_ROW_COUNT,
  ): Promise<{ totalRows: number; totalLoadMs: number }> {
    const t0 = performance.now();
    let totalRows = 0;
    for (const spec of SYNTHETIC_DATASETS) {
      const res = await this.loadSyntheticDataset(spec.id, rowCount);
      totalRows += res.rowCount;
    }
    return {
      totalRows,
      totalLoadMs: Number((performance.now() - t0).toFixed(1)),
    };
  }

  async executeQuery(sql: string): Promise<QueryResultFrame> {
    const trimmed = sql.trim();
    if (!trimmed) {
      throw new Error('Enter a SQL statement to execute.');
    }

    const t0 = performance.now();
    const arrowTable = await this.db.queryArrow(trimmed);
    const rawExecMs = performance.now() - t0;

    return arrowTableToResultFrame(arrowTable, trimmed, rawExecMs);
  }

  async importUserFile(
    fileName: string,
    bytes: Uint8Array,
  ): Promise<{ tableName: string; rowCount: number; formatBadge: string; loadMs: number }> {
    const lower = fileName.toLowerCase();
    const tableName = sanitizeSqlIdentifier(fileName);
    const t0 = performance.now();

    // 100% offline zero-network Apache Parquet decoder (supports Snappy, Zstd, Gzip, LZ4, Brotli)
    if (lower.endsWith('.parquet') || lower.endsWith('.pq')) {
      const exactBuffer = bytes.buffer.slice(
        bytes.byteOffset,
        bytes.byteOffset + bytes.byteLength,
      ) as ArrayBuffer;
      const rows = await parquetReadObjects({
        file: exactBuffer,
        compressors,
      });
      const ipc = buildArrowIpcFromRecords(rows);
      await this.db.insertArrowIpc(tableName, ipc);

      const loadMs = Number((performance.now() - t0).toFixed(1));
      this.tableOrigins.set(tableName, {
        source: 'uploaded',
        formatBadge: 'PARQUET',
        loadMs,
      });

      return { tableName, rowCount: rows.length, formatBadge: 'PARQUET', loadMs };
    }

    const virtualFile = `__upload_${Date.now()}_${fileName.replace(/[^a-zA-Z0-9._-]/g, '_')}`;

    let readerExpr: string;
    let formatBadge: string;
    if (lower.endsWith('.json') || lower.endsWith('.jsonl') || lower.endsWith('.ndjson')) {
      readerExpr = `read_json_auto('${virtualFile}')`;
      formatBadge = 'JSON';
    } else if (lower.endsWith('.csv') || lower.endsWith('.tsv') || lower.endsWith('.txt')) {
      readerExpr = `read_csv_auto('${virtualFile}', header=true)`;
      formatBadge = lower.endsWith('.tsv') ? 'TSV' : 'CSV';
    } else {
      throw new Error(
        `Unsupported file extension in "${fileName}". Drop a .csv, .parquet, or .json file.`,
      );
    }

    await this.db.registerFileBuffer(virtualFile, bytes);
    try {
      await this.db.queryArrow(
        `CREATE OR REPLACE TABLE "${tableName}" AS SELECT * FROM ${readerExpr}`,
      );
    } finally {
      await this.db.dropFile(virtualFile).catch(() => undefined);
    }

    const countArrow = await this.db.queryArrow(
      `SELECT COUNT(*)::INT AS cnt FROM "${tableName}"`,
    );
    const rowCount = Number(countArrow.getChildAt(0)?.get(0) ?? 0);
    const loadMs = Number((performance.now() - t0).toFixed(1));

    this.tableOrigins.set(tableName, {
      source: 'uploaded',
      formatBadge,
      loadMs,
    });

    return { tableName, rowCount, formatBadge, loadMs };
  }

  async exportQueryToParquet(sql: string): Promise<Uint8Array> {
    const cleaned = sql.trim().replace(/;+\s*$/, '');
    const frame = await this.executeQuery(cleaned);

    const columnData: ColumnSource[] = frame.columns.map((col, idx) => {
      const colValues = frame.columnData[idx];
      if (col.kind === 'number') {
        const allIntegers = colValues.every(
          (v) => v === null || (typeof v === 'number' && Number.isInteger(v) && Math.abs(v) < 2_147_483_647),
        );
        return {
          name: col.name,
          data: colValues as (number | null)[],
          type: allIntegers ? 'INT32' : 'DOUBLE',
          nullable: true,
        };
      }
      if (col.kind === 'boolean') {
        return {
          name: col.name,
          data: colValues as (boolean | null)[],
          type: 'BOOLEAN',
          nullable: true,
        };
      }
      return {
        name: col.name,
        data: colValues.map((v) => (v === null || v === undefined ? null : String(v))),
        type: 'STRING',
        nullable: true,
      };
    });

    const ab = parquetWriteBuffer({
      columnData,
      codec: 'SNAPPY',
    });
    return new Uint8Array(ab);
  }

  async getSchemaCatalog(): Promise<SchemaTableInfo[]> {
    const tablesArrow = await this.db.queryArrow(
      `SELECT table_name
       FROM information_schema.tables
       WHERE table_schema = 'main' AND table_type = 'BASE TABLE'
       ORDER BY table_name`,
    );

    const nameVec = tablesArrow.getChildAt(0);
    const names: string[] = [];
    if (nameVec) {
      for (let i = 0; i < tablesArrow.numRows; i++) {
        const val = nameVec.get(i);
        if (val) names.push(String(val));
      }
    }

    const preloadedOrder = SYNTHETIC_DATASETS.map((d) => d.tableName);
    names.sort((a, b) => {
      const ia = preloadedOrder.indexOf(a);
      const ib = preloadedOrder.indexOf(b);
      if (ia !== -1 && ib !== -1) return ia - ib;
      if (ia !== -1) return -1;
      if (ib !== -1) return 1;
      return a.localeCompare(b);
    });

    const catalog: SchemaTableInfo[] = [];
    for (const tableName of names) {
      const countArrow = await this.db.queryArrow(
        `SELECT COUNT(*)::INT AS cnt FROM "${tableName}"`,
      );
      const rowCount = Number(countArrow.getChildAt(0)?.get(0) ?? 0);

      const descArrow = await this.db.queryArrow(`DESCRIBE "${tableName}"`);
      const colNameVec = descArrow.getChildAt(0);
      const colTypeVec = descArrow.getChildAt(1);
      const columns: SchemaColumnInfo[] = [];

      for (let r = 0; r < descArrow.numRows; r++) {
        const colName = String(colNameVec?.get(r) ?? '');
        const colType = String(colTypeVec?.get(r) ?? 'VARCHAR');
        columns.push({
          name: colName,
          type: colType,
          kind: inferColumnKind(colType),
        });
      }

      const origin = this.tableOrigins.get(tableName);
      catalog.push({
        tableName,
        rowCount,
        source: origin?.source ?? 'uploaded',
        formatBadge: origin?.formatBadge ?? 'TABLE',
        loadMs: origin?.loadMs,
        columns,
      });
    }

    return catalog;
  }

  async close(): Promise<void> {
    await this.db.close();
  }
}
