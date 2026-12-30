import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ChartColumn,
  Columns3,
  Database,
  Layers,
  LayoutGrid,
  Play,
  CodeXml,
  LockKeyhole,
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

const datasetLabels: Record<DatasetId, string> = {
  ecommerce_orders: 'E-commerce',
  bay_area_trips: 'Transit',
  saas_telemetry: 'SaaS',
};

const sampleLabels: Record<string, string> = {
  'ecom-monthly-growth': 'Monthly revenue growth',
  'ecom-cohort-heatmap': 'Churn by cohort and region',
  'ecom-category-percentiles': 'Revenue percentiles',
  'ecom-raw-100k': 'All orders',
  'transit-hourly-commute': 'Hourly commute volume',
  'transit-zone-heatmap': 'Demand by zone and mode',
  'transit-distance-scatter': 'Distance vs. fare',
  'saas-latency-percentiles': 'Latency percentiles',
  'saas-daily-moving-avg': 'Daily throughput',
  'saas-pop-tier-heatmap': 'Latency by plan tier',
};

type WorkspaceViewMode = 'split' | 'grid' | 'chart';

export const App: React.FC = () => {
  const engineRef = useRef<QueryForgeWorkbenchEngine | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  const defaultTemplate = QUERY_TEMPLATES[0];

  const [activeDatasetId, setActiveDatasetId] = useState<DatasetId>('ecommerce_orders');
  const [activeTemplateId, setActiveTemplateId] = useState<string>(defaultTemplate.id);
  const [sqlText, setSqlText] = useState<string>(defaultTemplate.sql);

  const [bootStatus, setBootStatus] = useState<'booting' | 'ready' | 'error'>('booting');
  const gutterRef = useRef<HTMLDivElement>(null);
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
      try {
        const lowLevel = await createBrowserLowLevelDuckDB();
        if (cancelled) {
          await lowLevel.close();
          return;
        }
        const engine = new QueryForgeWorkbenchEngine(lowLevel);
        engineRef.current = engine;

        await engine.preloadAllSyntheticDatasets();
        const schema = await engine.getSchemaCatalog();
        const initialFrame = await engine.executeQuery(defaultTemplate.sql);

        if (cancelled) return;

        setCatalog(schema);
        setResultFrame(initialFrame);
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
    setMobileSchemaOpen(false);
    setActiveTemplateId('');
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
        <div className="qf-brand">
          <Terminal size={24} aria-hidden="true" />
          QueryForge
        </div>
        <span className="qf-local"><LockKeyhole size={16} /> Files stay in your browser</span>
        <a href="https://erviclabs.com" className="qf-backlink" data-testid="ervic-labs-link">
          ← Ervic Labs
        </a>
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
          <nav className="qf-dataset-strip" aria-label="Sample datasets">
            {SYNTHETIC_DATASETS.map((ds) => (
              <button
                key={ds.id}
                type="button"
                aria-pressed={activeDatasetId === ds.id}
                data-testid={`dataset-pill-${ds.id}`}
                disabled={bootStatus !== 'ready' || isRunningQuery}
                onClick={() => void handleSelectDataset(ds.id)}
              >
                {datasetLabels[ds.id]}
              </button>
            ))}
          </nav>

          <section className="qf-card" aria-label="SQL editor">
            <div className="qf-editor-header">
              <h1><CodeXml aria-hidden="true" size={20} /> SQL editor</h1>
              <select
                aria-label="Sample queries"
                className="qf-select qf-samples"
                data-testid="samples"
                disabled={bootStatus !== 'ready' || isRunningQuery}
                value={activeTemplateId}
                onChange={(event) => {
                  const sample = datasetTemplates.find(tpl => tpl.id === event.target.value);
                  if (sample) void handleApplyTemplate(sample);
                }}
              >
                <option value="" disabled>Sample queries</option>
                {datasetTemplates.map(tpl => (
                  <option key={tpl.id} value={tpl.id}>{sampleLabels[tpl.id] ?? tpl.title}</option>
                ))}
              </select>
              <button
                type="button"
                className="qf-btn-primary"
                data-testid="run-sql-btn"
                disabled={bootStatus !== 'ready' || isRunningQuery}
                onClick={() => void runSqlStatement(sqlText)}
              >
                <Play size={16} fill="currentColor" aria-hidden="true" />
                {isRunningQuery ? 'Running…' : 'Run SQL'}
              </button>
            </div>

            {queryError && (
              <div role="alert" className="qf-error-banner" data-testid="sql-error-banner">
                {queryError}
              </div>
            )}

            <div className="qf-editor-body">
              <div ref={gutterRef} className="qf-line-gutter" aria-hidden="true">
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

                onScroll={(e) => {
                  if (gutterRef.current) gutterRef.current.scrollTop = e.currentTarget.scrollTop;
                }}
                onChange={(e) => {
                  setActiveTemplateId('');
                  setSqlText(e.target.value);
                }}
                onKeyDown={(e) => {
                  if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                    e.preventDefault();
                    void runSqlStatement(sqlText);
                  }
                }}
              />
            </div>
          </section>

          <div className="qf-editor-footer">
            <button
              type="button"
              className="qf-btn-ghost"
              data-testid="stream-100k-btn"
              disabled={bootStatus !== 'ready' || isRunningQuery}
              onClick={() => void handleSelectTableQuery(activeDatasetId)}
            >
              <Layers size={16} aria-hidden="true" />
              View all 100,000 rows
            </button>
            <span className="qf-local"><LockKeyhole size={16} /> Files stay in your browser</span>
          </div>

          <div className="qf-view-bar">
            <div className="qf-status" role="status">
              <h2>{queryError && resultFrame ? 'Previous results' : 'Results'}</h2>
              {resultFrame && (
                <span className="tabular" data-testid="execution-ms-readout">
                  {resultFrame.rowCount.toLocaleString('en-US')} {resultFrame.rowCount === 1 ? 'row' : 'rows'} ·{' '}
                  {resultFrame.columns.length} {resultFrame.columns.length === 1 ? 'column' : 'columns'} ·{' '}
                  {resultFrame.executionMs.toFixed(2)} ms
                </span>
              )}
            </div>
            <div className="qf-segmented" role="group" aria-label="Output workspace layout">
              <button
                type="button"
                className="qf-seg-btn"
                aria-pressed={viewMode === 'split' ? 'true' : 'false'}
                onClick={() => setViewMode('split')}
              >
                <LayoutGrid size={16} aria-hidden="true" />
                Both
              </button>
              <button
                type="button"
                className="qf-seg-btn"
                aria-pressed={viewMode === 'grid' ? 'true' : 'false'}
                onClick={() => setViewMode('grid')}
              >
                <Columns3 size={16} aria-hidden="true" />
                Table
              </button>
              <button
                type="button"
                className="qf-seg-btn"
                aria-pressed={viewMode === 'chart' ? 'true' : 'false'}
                onClick={() => setViewMode('chart')}
              >
                <ChartColumn size={16} aria-hidden="true" />
                Chart
              </button>
            </div>
          </div>

          {resultFrame ? (
            <>
              {(viewMode === 'split' || viewMode === 'grid') && (
                <VirtualizedDataGrid
                  frame={resultFrame}
                  expanded={viewMode === 'grid'}
                  onExportParquet={handleExportParquet}
                />
              )}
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
                ? 'Loading sample data…'
                : 'Execute a SQL query above to inspect results.'}
            </section>
          )}
        </main>
      </div>
    </div>
  );
};
