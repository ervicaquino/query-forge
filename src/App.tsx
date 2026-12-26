import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Clock,
  Columns3,
  Database,
  Layers,
  LayoutGrid,
  Play,
  Sparkles,
  Terminal,
} from 'lucide-react';
import { AutoChartBuilder } from './components/AutoChartBuilder';
import { SchemaSidebar } from './components/SchemaSidebar';
import { VirtualizedDataGrid } from './components/VirtualizedDataGrid';
import {
  QUERY_TEMPLATES,
  SYNTHETIC_DATASETS,
} from './data/syntheticDatasets';
import { createBrowserLowLevelDuckDB } from './engine/duckdbRuntime';
import { QueryForgeWorkbenchEngine } from './engine/queryForgeEngine';
import type {
  ChartMode,
  DatasetId,
  QueryResultFrame,
  QueryTemplate,
  SchemaTableInfo,
} from './types/workbench';
import { triggerFileDownload } from './utils/exportData';

type WorkspaceViewMode = 'split' | 'grid' | 'chart';

export const App: React.FC = () => {
  const engineRef = useRef<QueryForgeWorkbenchEngine | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  const defaultTemplate = QUERY_TEMPLATES[0];

  const [activeDatasetId, setActiveDatasetId] = useState<DatasetId>('ecommerce_orders');
  const [activeTemplateId, setActiveTemplateId] = useState<string>(defaultTemplate.id);
  const [sqlText, setSqlText] = useState<string>(defaultTemplate.sql);

  const [bootStatus, setBootStatus] = useState<'booting' | 'ready' | 'error'>('booting');
  const [bootSummary, setBootSummary] = useState<string>('Initializing DuckDB-WASM...');
  const [isRunningQuery, setIsRunningQuery] = useState<boolean>(false);
  const [queryError, setQueryError] = useState<string | null>(null);

  const [catalog, setCatalog] = useState<SchemaTableInfo[]>([]);
  const [resultFrame, setResultFrame] = useState<QueryResultFrame | null>(null);
  const [chartHints, setChartHints] = useState<{
    mode?: ChartMode;
    x?: string;
    y?: string[];
    matrix?: string;
  }>({
    mode: defaultTemplate.recommendedChart,
    x: defaultTemplate.xColumn,
    y: defaultTemplate.yColumns,
    matrix: defaultTemplate.matrixColumn,
  });

  const [viewMode, setViewMode] = useState<WorkspaceViewMode>('split');
  const [mobileSchemaOpen, setMobileSchemaOpen] = useState<boolean>(false);

  const runSqlStatement = useCallback(
    async (
      sqlToRun: string,
      hints?: { mode?: ChartMode; x?: string; y?: string[]; matrix?: string },
    ) => {
      const engine = engineRef.current;
      if (!engine) return;
      setIsRunningQuery(true);
      setQueryError(null);
      try {
        const frame = await engine.executeQuery(sqlToRun);
        if (hints) {
          setChartHints(hints);
        } else {
          setChartHints({});
        }
        setResultFrame(frame);
        // If query mutated tables (CREATE / DROP / ALTER), refresh schema catalog
        if (/^\s*(CREATE|DROP|ALTER|INSERT)\b/i.test(sqlToRun)) {
          const updated = await engine.getSchemaCatalog();
          setCatalog(updated);
        }
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        setQueryError(message);
      } finally {
        setIsRunningQuery(false);
      }
    },
    [],
  );

  useEffect(() => {
    let cancelled = false;

    const boot = async () => {
      const t0 = performance.now();
      try {
        const lowLevel = await createBrowserLowLevelDuckDB();
        if (cancelled) {
          await lowLevel.close();
          return;
        }
        const engine = new QueryForgeWorkbenchEngine(lowLevel);
        engineRef.current = engine;

        const preloadStats = await engine.preloadAllSyntheticDatasets();
        const schema = await engine.getSchemaCatalog();
        const initialFrame = await engine.executeQuery(defaultTemplate.sql);

        if (cancelled) return;

        const totalBootMs = Math.round(performance.now() - t0);
        setCatalog(schema);
        setResultFrame(initialFrame);
        setBootSummary(
          `${(preloadStats.totalRows / 1000).toFixed(0)}k rows • ${preloadStats.totalLoadMs} ms gen • ${totalBootMs} ms boot`,
        );
        setBootStatus('ready');
      } catch (err) {
        if (cancelled) return;
        const msg = err instanceof Error ? err.message : String(err);
        setQueryError(`Engine initialization error: ${msg}`);
        setBootStatus('error');
      }
    };

    void boot();

    return () => {
      cancelled = true;
      const current = engineRef.current;
      engineRef.current = null;
      if (current) {
        void current.close();
      }
    };
  }, [defaultTemplate.sql]);

  const datasetTemplates = useMemo(
    () => QUERY_TEMPLATES.filter((t) => t.datasetId === activeDatasetId),
    [activeDatasetId],
  );

  const handleSelectDataset = async (datasetId: DatasetId) => {
    setActiveDatasetId(datasetId);
    const spec = SYNTHETIC_DATASETS.find((d) => d.id === datasetId);
    const tpl =
      QUERY_TEMPLATES.find((t) => t.id === spec?.defaultTemplateId) ??
      QUERY_TEMPLATES.find((t) => t.datasetId === datasetId);
    if (tpl) {
      await handleApplyTemplate(tpl);
    }
  };

  const handleApplyTemplate = async (tpl: QueryTemplate) => {
    setActiveDatasetId(tpl.datasetId);
    setActiveTemplateId(tpl.id);
    setSqlText(tpl.sql);
    await runSqlStatement(tpl.sql, {
      mode: tpl.recommendedChart,
      x: tpl.xColumn,
      y: tpl.yColumns,
      matrix: tpl.matrixColumn,
    });
  };

  const handleSelectTableQuery = async (tableName: string) => {
    const sql = `SELECT * FROM "${tableName}";`;
    setActiveTemplateId('');
    setSqlText(sql);
    setMobileSchemaOpen(false);
    await runSqlStatement(sql, { mode: 'bar' });
  };

  const handleInsertToken = (token: string) => {
    const el = textareaRef.current;
    if (!el) {
      setSqlText((prev) => `${prev} ${token}`);
      return;
    }
    const start = el.selectionStart ?? sqlText.length;
    const end = el.selectionEnd ?? sqlText.length;
    const next = `${sqlText.slice(0, start)}${token}${sqlText.slice(end)}`;
    setSqlText(next);
    requestAnimationFrame(() => {
      el.focus();
      const pos = start + token.length;
      el.setSelectionRange(pos, pos);
    });
  };

  const handleUploadFile = async (file: File) => {
    const engine = engineRef.current;
    if (!engine) return;
    setIsRunningQuery(true);
    setQueryError(null);
    try {
      const buffer = new Uint8Array(await file.arrayBuffer());
      const imported = await engine.importUserFile(file.name, buffer);
      const schema = await engine.getSchemaCatalog();
      setCatalog(schema);
      const previewSql = `SELECT * FROM "${imported.tableName}";`;
      setActiveTemplateId('');
      setSqlText(previewSql);
      const frame = await engine.executeQuery(previewSql);
      setChartHints({ mode: 'bar' });
      setResultFrame(frame);
      setMobileSchemaOpen(false);
    } catch (err) {
      setQueryError(err instanceof Error ? err.message : String(err));
    } finally {
      setIsRunningQuery(false);
    }
  };

  const handleDemoParquetRoundtrip = async () => {
    const engine = engineRef.current;
    if (!engine) return;
    setIsRunningQuery(true);
    setQueryError(null);
    try {
      const parquetBytes = await engine.exportQueryToParquet(
        `SELECT region, category, COUNT(*)::INT AS orders, ROUND(SUM(net_revenue), 2) AS net_revenue_usd
         FROM ecommerce_orders
         GROUP BY region, category
         ORDER BY net_revenue_usd DESC`,
      );
      const imported = await engine.importUserFile('parquet_revenue_cube.parquet', parquetBytes);
      const schema = await engine.getSchemaCatalog();
      setCatalog(schema);
      const previewSql = `SELECT * FROM "${imported.tableName}" ORDER BY net_revenue_usd DESC;`;
      setActiveTemplateId('');
      setSqlText(previewSql);
      const frame = await engine.executeQuery(previewSql);
      setChartHints({
        mode: 'heatmap',
        matrix: 'category',
        x: 'region',
        y: ['net_revenue_usd'],
      });
      setResultFrame(frame);
    } catch (err) {
      setQueryError(err instanceof Error ? err.message : String(err));
    } finally {
      setIsRunningQuery(false);
    }
  };

  const handleExportParquet = async () => {
    const engine = engineRef.current;
    if (!engine || !resultFrame) return;
    try {
      const bytes = await engine.exportQueryToParquet(resultFrame.sql);
      const copy = new Uint8Array(bytes.byteLength);
      copy.set(bytes);
      triggerFileDownload(
        new Blob([copy], { type: 'application/octet-stream' }),
        `queryforge-export-${Date.now()}.parquet`,
        'application/octet-stream',
      );
    } catch (err) {
      setQueryError(err instanceof Error ? err.message : String(err));
    }
  };

  const lineCount = useMemo(() => Math.max(5, sqlText.split('\n').length), [sqlText]);

  return (
    <div className="qf-shell">
      <header className="qf-topbar">
        <div className="qf-topbar-left">
          <a
            href="https://erviclabs.com"
            className="qf-backlink"
            data-testid="ervic-labs-link"
          >
            ← Ervic Labs
          </a>

          <div className="qf-brand">
            <span className="qf-brand-mark" aria-hidden="true">
              <Terminal size={15} />
            </span>
            <div className="qf-brand-text">
              <span className="qf-brand-title">QueryForge</span>
              <span className="qf-brand-sub">DUCKDB-WASM // SQL &amp; BI ANALYTICS WORKBENCH</span>
            </div>
          </div>
        </div>

        <nav className="qf-dataset-strip" aria-label="Preloaded 100,000-row datasets">
          {SYNTHETIC_DATASETS.map((ds) => (
            <button
              key={ds.id}
              type="button"
              className="qf-dataset-pill"
              data-active={activeDatasetId === ds.id ? 'true' : 'false'}
              data-testid={`dataset-pill-${ds.id}`}
              onClick={() => void handleSelectDataset(ds.id)}
            >
              <span
                className="qf-pill-dot"
                style={{ background: ds.accentColor }}
                aria-hidden="true"
              />
              {ds.shortTitle}
            </button>
          ))}
        </nav>

        <div className="qf-topbar-right">
          <button
            type="button"
            className="qf-btn-ghost qf-mobile-schema-btn"
            data-testid="mobile-schema-toggle"
            aria-expanded={mobileSchemaOpen}
            onClick={() => setMobileSchemaOpen((o) => !o)}
          >
            <Database size={13} aria-hidden="true" />
            Schema ({catalog.length})
          </button>

          <div className="qf-engine-badge" data-testid="engine-status-badge">
            <span className="qf-engine-pulse" aria-hidden="true" />
            <span>DuckDB-WASM</span>
            <span className="qf-engine-detail">• {bootSummary}</span>
          </div>
        </div>
      </header>

      <div className="qf-workbench">
        <SchemaSidebar
          catalog={catalog}
          isBusy={bootStatus === 'booting' || isRunningQuery}
          mobileOpen={mobileSchemaOpen}
          onUploadFile={handleUploadFile}
          onDemoParquetRoundtrip={handleDemoParquetRoundtrip}
          onSelectTableQuery={(tbl) => void handleSelectTableQuery(tbl)}
          onInsertToken={handleInsertToken}
        />

        <main className="qf-main">
          {/* SQL Editor + Query Templates Card */}
          <section className="qf-card" aria-label="Live SQL Editor and Query Templates">
            <div className="qf-editor-header">
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <Sparkles size={14} color="#2dd4bf" aria-hidden="true" />
                <span style={{ fontWeight: 700, fontSize: 12.5 }}>SQL Query Terminal</span>
                <button
                  type="button"
                  className="qf-btn-ghost"
                  data-testid="stream-100k-btn"
                  disabled={bootStatus !== 'ready' || isRunningQuery}
                  onClick={() => void handleSelectTableQuery(activeDatasetId)}
                >
                  <Layers size={12} aria-hidden="true" />
                  Stream All 100,000 Rows
                </button>
              </div>

              <div className="qf-exec-telemetry">
                {resultFrame && (
                  <>
                    <span className="qf-metric-pill tabular" data-testid="execution-ms-readout">
                      <Clock size={12} color="#2dd4bf" aria-hidden="true" />
                      <strong>{resultFrame.executionMs.toFixed(2)} ms</strong>
                    </span>
                    <span className="qf-metric-pill tabular" data-testid="result-dimensions-pill">
                      <strong>{resultFrame.rowCount.toLocaleString('en-US')}</strong> rows ×{' '}
                      {resultFrame.columns.length} cols
                    </span>
                  </>
                )}

                <button
                  type="button"
                  className="qf-btn-primary"
                  data-testid="run-sql-btn"
                  disabled={bootStatus !== 'ready' || isRunningQuery}
                  onClick={() => void runSqlStatement(sqlText)}
                >
                  <Play size={13} fill="currentColor" aria-hidden="true" />
                  {isRunningQuery ? 'Executing...' : 'Run SQL (⌘↵)'}
                </button>
              </div>
            </div>

            <div className="qf-template-bar" role="toolbar" aria-label="One-click SQL templates">
              {datasetTemplates.map((tpl) => (
                <button
                  key={tpl.id}
                  type="button"
                  className="qf-template-chip"
                  data-active={activeTemplateId === tpl.id ? 'true' : 'false'}
                  data-testid={`template-${tpl.id}`}
                  title={tpl.description}
                  onClick={() => void handleApplyTemplate(tpl)}
                >
                  <span>{tpl.title}</span>
                  <span className="qf-template-badge">{tpl.badge}</span>
                </button>
              ))}
            </div>

            {queryError && (
              <div role="alert" className="qf-error-banner" data-testid="sql-error-banner">
                {queryError}
              </div>
            )}

            <div className="qf-editor-body">
              <div className="qf-line-gutter" aria-hidden="true">
                {Array.from({ length: lineCount }, (_, idx) => (
                  <div key={idx + 1}>{idx + 1}</div>
                ))}
              </div>
              <textarea
                ref={textareaRef}
                className="qf-sql-textarea"
                aria-label="SQL statement editor"
                data-testid="sql-editor-textarea"
                spellCheck={false}
                autoCapitalize="off"
                autoCorrect="off"
                value={sqlText}
                onChange={(e) => setSqlText(e.target.value)}
                onKeyDown={(e) => {
                  if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                    e.preventDefault();
                    void runSqlStatement(sqlText);
                  }
                }}
              />
            </div>
          </section>

          {/* Workspace Output Mode Toggle */}
          <div className="qf-view-bar">
            <div className="qf-segmented" role="group" aria-label="Output workspace layout">
              <button
                type="button"
                className="qf-seg-btn"
                data-active={viewMode === 'split' ? 'true' : 'false'}
                onClick={() => setViewMode('split')}
              >
                <LayoutGrid size={12} aria-hidden="true" />
                Split Workbench
              </button>
              <button
                type="button"
                className="qf-seg-btn"
                data-active={viewMode === 'grid' ? 'true' : 'false'}
                onClick={() => setViewMode('grid')}
              >
                <Columns3 size={12} aria-hidden="true" />
                100k Grid Focus
              </button>
              <button
                type="button"
                className="qf-seg-btn"
                data-active={viewMode === 'chart' ? 'true' : 'false'}
                onClick={() => setViewMode('chart')}
              >
                <Sparkles size={12} aria-hidden="true" />
                Chart Focus
              </button>
            </div>

            <span
              style={{
                fontFamily: 'var(--font-mono)',
                fontSize: 11,
                color: '#94a3b8',
              }}
              className="tabular"
            >
              100% In-Browser Execution • Zero Backend Calls
            </span>
          </div>

          {resultFrame ? (
            <>
              {(viewMode === 'split' || viewMode === 'chart') && (
                <AutoChartBuilder
                  frame={resultFrame}
                  preferredMode={chartHints.mode}
                  preferredX={chartHints.x}
                  preferredY={chartHints.y}
                  preferredMatrix={chartHints.matrix}
                  expanded={viewMode === 'chart'}
                />
              )}

              {(viewMode === 'split' || viewMode === 'grid') && (
                <VirtualizedDataGrid
                  frame={resultFrame}
                  expanded={viewMode === 'grid'}
                  onExportParquet={handleExportParquet}
                />
              )}
            </>
          ) : (
            <section
              className="qf-card"
              style={{
                padding: '48px 20px',
                textAlign: 'center',
                color: '#94a3b8',
                fontFamily: 'var(--font-mono)',
              }}
            >
              {bootStatus === 'booting'
                ? 'Booting local DuckDB-WASM engine and generating 300,000 synthetic rows...'
                : 'Execute a SQL query above to inspect results.'}
            </section>
          )}
        </main>
      </div>
    </div>
  );
};
