import React, { useRef, useState } from 'react';
import { ChevronDown, ChevronRight, Database, FileSpreadsheet, Table2, Upload } from 'lucide-react';
import type { SchemaTableInfo } from '../types/workbench';

interface SchemaSidebarProps {
  catalog: SchemaTableInfo[];
  isBusy: boolean;
  mobileOpen: boolean;
  onUploadFile: (file: File) => Promise<void>;
  onDemoParquetRoundtrip: () => Promise<void>;
  onSelectTableQuery: (tableName: string) => void;
  onInsertToken: (token: string) => void;
}

export const SchemaSidebar: React.FC<SchemaSidebarProps> = ({
  catalog,
  isBusy,
  mobileOpen,
  onUploadFile,
  onDemoParquetRoundtrip,
  onSelectTableQuery,
  onInsertToken,
}) => {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [expandedTables, setExpandedTables] = useState<Record<string, boolean>>({
    ecommerce_orders: true,
    bay_area_trips: false,
    saas_telemetry: false,
  });

  const toggleTable = (name: string) => {
    setExpandedTables((prev) => ({ ...prev, [name]: !prev[name] }));
  };

  const handleFiles = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    const file = files[0];
    await onUploadFile(file);
    setExpandedTables((prev) => ({ ...prev, [file.name.replace(/\.[^.]+$/, '').toLowerCase()]: true }));
  };

  const totalRows = catalog.reduce((acc, t) => acc + t.rowCount, 0);

  return (
    <aside
      className="qf-sidebar"
      data-mobile-open={mobileOpen ? 'true' : 'false'}
      aria-label="Dataset importer and schema inspector"
    >
      <input
        ref={fileInputRef}
        type="file"
        accept=".csv,.tsv,.json,.jsonl,.ndjson,.parquet,.pq"
        className="sr-only"
        data-testid="file-upload-input"
        onChange={(e) => {
          void handleFiles(e.target.files);
          e.currentTarget.value = '';
        }}
      />

      <div
        role="button"
        tabIndex={0}
        className="qf-dropzone"
        data-dragging={isDragging ? 'true' : 'false'}
        data-testid="file-dropzone"
        onClick={() => fileInputRef.current?.click()}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            fileInputRef.current?.click();
          }
        }}
        onDragOver={(e) => {
          e.preventDefault();
          setIsDragging(true);
        }}
        onDragLeave={() => setIsDragging(false)}
        onDrop={(e) => {
          e.preventDefault();
          setIsDragging(false);
          void handleFiles(e.dataTransfer.files);
        }}
      >
        <Upload size={18} color="#2dd4bf" aria-hidden="true" />
        <div className="qf-dropzone-title">Drop CSV, Parquet, or JSON</div>
        <div className="qf-dropzone-hint">Zero-upload local DuckDB ingestion</div>
      </div>

      <div className="qf-sidebar-actions">
        <button
          type="button"
          className="qf-btn-ghost"
          style={{ flex: 1 }}
          disabled={isBusy}
          onClick={() => fileInputRef.current?.click()}
        >
          <FileSpreadsheet size={13} aria-hidden="true" />
          Browse File
        </button>
        <button
          type="button"
          className="qf-btn-ghost"
          style={{ flex: 1 }}
          disabled={isBusy}
          data-testid="demo-parquet-btn"
          title="Generate a binary Apache Parquet file in-memory and mount it as a live table"
          onClick={() => void onDemoParquetRoundtrip()}
        >
          <Database size={13} aria-hidden="true" />
          Parquet Demo
        </button>
      </div>

      <div className="qf-section-heading">
        <span>Schema Inspector</span>
        <span className="tabular">{totalRows.toLocaleString('en-US')} rows</span>
      </div>

      <div className="qf-schema-list" data-testid="schema-catalog">
        {catalog.map((tbl) => {
          const isOpen = Boolean(expandedTables[tbl.tableName]);
          return (
            <div key={tbl.tableName} className="qf-schema-card" data-testid={`schema-table-${tbl.tableName}`}>
              <button
                type="button"
                className="qf-schema-header"
                aria-expanded={isOpen}
                onClick={() => toggleTable(tbl.tableName)}
              >
                <span style={{ display: 'flex', alignItems: 'center', gap: 5, minWidth: 0 }}>
                  {isOpen ? (
                    <ChevronDown size={13} color="#94a3b8" aria-hidden="true" />
                  ) : (
                    <ChevronRight size={13} color="#94a3b8" aria-hidden="true" />
                  )}
                  <Table2 size={13} color="#14b8a6" aria-hidden="true" />
                  <span className="qf-schema-table-name">{tbl.tableName}</span>
                </span>
                <span className="qf-schema-meta">
                  <span>{(tbl.rowCount / 1000 >= 10 ? `${(tbl.rowCount / 1000).toFixed(0)}k` : tbl.rowCount.toLocaleString('en-US'))}</span>
                </span>
              </button>

              {isOpen && (
                <div className="qf-schema-cols">
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      padding: '2px 6px 4px',
                      fontSize: '10px',
                      color: '#94a3b8',
                      fontFamily: 'var(--font-mono)',
                    }}
                  >
                    <span>
                      {tbl.formatBadge} • {tbl.rowCount.toLocaleString('en-US')} rows
                    </span>
                    {tbl.loadMs !== undefined && <span className="tabular">{tbl.loadMs} ms</span>}
                  </div>

                  {tbl.columns.map((col) => (
                    <button
                      key={col.name}
                      type="button"
                      className="qf-schema-col-row"
                      title={`Insert ${col.name} (${col.type}) into SQL editor`}
                      onClick={() => onInsertToken(col.name)}
                    >
                      <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {col.name}
                      </span>
                      <span className="qf-col-type">{col.type}</span>
                    </button>
                  ))}

                  <button
                    type="button"
                    className="qf-btn-ghost qf-schema-quickquery"
                    data-testid={`query-table-${tbl.tableName}`}
                    onClick={() => onSelectTableQuery(tbl.tableName)}
                  >
                    Query {tbl.rowCount.toLocaleString('en-US')} Rows →
                  </button>
                </div>
              )}
            </div>
          );
        })}
      </div>
    </aside>
  );
};
