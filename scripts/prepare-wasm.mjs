import { copyFileSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';

const __dirname = dirname(fileURLToPath(import.meta.url));
const rootDir = resolve(__dirname, '..');
const distSrc = resolve(rootDir, 'node_modules/@duckdb/duckdb-wasm/dist');
const outDir = resolve(rootDir, 'public/duckdb');

mkdirSync(outDir, { recursive: true });

const artifacts = [
  {
    wasmSrc: 'duckdb-eh.wasm',
    wasmOut: 'duckdb-eh.wasm.bin',
    workerSrc: 'duckdb-browser-eh.worker.js',
    workerOut: 'duckdb-browser-eh.worker.js',
  },
  {
    wasmSrc: 'duckdb-mvp.wasm',
    wasmOut: 'duckdb-mvp.wasm.bin',
    workerSrc: 'duckdb-browser-mvp.worker.js',
    workerOut: 'duckdb-browser-mvp.worker.js',
  },
];

for (const item of artifacts) {
  const workerDest = resolve(outDir, item.workerOut);
  const wasmDest = resolve(outDir, item.wasmOut);

  copyFileSync(resolve(distSrc, item.workerSrc), workerDest);

  if (!existsSync(wasmDest)) {
    const raw = readFileSync(resolve(distSrc, item.wasmSrc));
    const compressed = gzipSync(raw, { level: 6 });
    writeFileSync(wasmDest, compressed);
  }

  const sizeMb = (statSync(wasmDest).size / (1024 * 1024)).toFixed(2);
  if (statSync(wasmDest).size >= 25 * 1024 * 1024) {
    throw new Error(`${item.wasmOut} exceeds Cloudflare Pages 25 MiB limit (${sizeMb} MiB)`);
  }
  console.log(`[prepare-wasm] Ready: ${item.wasmOut} (${sizeMb} MiB) + ${item.workerOut}`);
}
