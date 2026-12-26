import { createRequire } from 'node:module';
import type { Table } from 'apache-arrow';
import type { LowLevelDuckDB } from './duckdbRuntime';

const require = createRequire(import.meta.url);

export async function createNodeLowLevelDuckDB(): Promise<LowLevelDuckDB> {
  const duckdbNode = require('@duckdb/duckdb-wasm/dist/duckdb-node-blocking.cjs');
  const bundles = {
    mvp: {
      mainModule: require.resolve('@duckdb/duckdb-wasm/dist/duckdb-mvp.wasm'),
      mainWorker: require.resolve('@duckdb/duckdb-wasm/dist/duckdb-node-mvp.worker.cjs'),
    },
    eh: {
      mainModule: require.resolve('@duckdb/duckdb-wasm/dist/duckdb-eh.wasm'),
      mainWorker: require.resolve('@duckdb/duckdb-wasm/dist/duckdb-node-eh.worker.cjs'),
    },
  };

  const logger = new duckdbNode.VoidLogger();
  const db = await duckdbNode.createDuckDB(bundles, logger, duckdbNode.NODE_RUNTIME);
  await db.instantiate();
  const conn = db.connect();

  return {
    engineLabel: 'DuckDB-WASM 1.29 (Node Test Runtime)',
    async insertArrowIpc(tableName: string, ipcStream: Uint8Array): Promise<void> {
      conn.query(`DROP TABLE IF EXISTS "${tableName}"`);
      conn.insertArrowFromIPCStream(ipcStream, { name: tableName, create: true });
    },
    async queryArrow(sql: string): Promise<Table> {
      return conn.query(sql) as Table;
    },
    async registerFileBuffer(virtualName: string, bytes: Uint8Array): Promise<void> {
      db.registerFileBuffer(virtualName, bytes);
    },
    async copyFileToBuffer(virtualName: string): Promise<Uint8Array> {
      return db.copyFileToBuffer(virtualName);
    },
    async dropFile(virtualName: string): Promise<void> {
      db.dropFile(virtualName);
    },
    async close(): Promise<void> {
      conn.close();
    },
  };
}
