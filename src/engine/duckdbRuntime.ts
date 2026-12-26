import * as duckdb from '@duckdb/duckdb-wasm';
import type { Table } from 'apache-arrow';

export interface LowLevelDuckDB {
  readonly engineLabel: string;
  insertArrowIpc(tableName: string, ipcStream: Uint8Array): Promise<void>;
  queryArrow(sql: string): Promise<Table>;
  registerFileBuffer(virtualName: string, bytes: Uint8Array): Promise<void>;
  copyFileToBuffer(virtualName: string): Promise<Uint8Array>;
  dropFile(virtualName: string): Promise<void>;
  close(): Promise<void>;
}

async function fetchDecompressedWasmObjectUrl(compressedAssetUrl: string): Promise<string> {
  const response = await fetch(compressedAssetUrl);
  if (!response.ok || !response.body) {
    throw new Error(`Unable to load local DuckDB-WASM binary (${response.status})`);
  }
  const decompressed = response.body.pipeThrough(new DecompressionStream('gzip'));
  const rawBuffer = await new Response(decompressed).arrayBuffer();
  const wasmBlob = new Blob([rawBuffer], { type: 'application/wasm' });
  return URL.createObjectURL(wasmBlob);
}

export async function createBrowserLowLevelDuckDB(): Promise<LowLevelDuckDB> {
  const localBundles: duckdb.DuckDBBundles = {
    mvp: {
      mainModule: '/duckdb/duckdb-mvp.wasm.bin',
      mainWorker: '/duckdb/duckdb-browser-mvp.worker.js',
    },
    eh: {
      mainModule: '/duckdb/duckdb-eh.wasm.bin',
      mainWorker: '/duckdb/duckdb-browser-eh.worker.js',
    },
  };

  const selected = await duckdb.selectBundle(localBundles);
  if (!selected.mainModule || !selected.mainWorker) {
    throw new Error('No compatible local DuckDB-WASM bundle available in this browser.');
  }

  const isEh = selected.mainModule.includes('duckdb-eh');
  const wasmObjectUrl = await fetchDecompressedWasmObjectUrl(selected.mainModule);
  const worker = new Worker(selected.mainWorker);
  const logger = new duckdb.VoidLogger();
  const db = new duckdb.AsyncDuckDB(logger, worker);

  try {
    await db.instantiate(wasmObjectUrl);
  } finally {
    URL.revokeObjectURL(wasmObjectUrl);
  }

  const conn = await db.connect();

  return {
    engineLabel: isEh ? 'DuckDB-WASM 1.29 (EH)' : 'DuckDB-WASM 1.29 (MVP)',
    async insertArrowIpc(tableName: string, ipcStream: Uint8Array): Promise<void> {
      await conn.query(`DROP TABLE IF EXISTS "${tableName}"`);
      await conn.insertArrowFromIPCStream(ipcStream, { name: tableName, create: true });
    },
    async queryArrow(sql: string): Promise<Table> {
      return (await conn.query(sql)) as unknown as Table;
    },
    async registerFileBuffer(virtualName: string, bytes: Uint8Array): Promise<void> {
      await db.registerFileBuffer(virtualName, bytes);
    },
    async copyFileToBuffer(virtualName: string): Promise<Uint8Array> {
      return await db.copyFileToBuffer(virtualName);
    },
    async dropFile(virtualName: string): Promise<void> {
      await db.dropFile(virtualName);
    },
    async close(): Promise<void> {
      await conn.close();
      await db.terminate();
    },
  };
}
