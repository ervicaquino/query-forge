import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowDown, ArrowUp, ArrowUpDown, Download, Search, X } from 'lucide-react';
import type { QueryResultFrame, ResultColumnMeta, SortState } from '../types/workbench';
import {
  serializeResultToCsv,
  serializeResultToJson,
  triggerFileDownload,
} from '../utils/exportData';

interface VirtualizedDataGridProps {
  frame: QueryResultFrame;
  expanded: boolean;
  onExportParquet?: () => Promise<void>;
}

const ROW_HEIGHT = 32;
const OVERSCAN_ROWS = 12;

const textCollator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

function formatCellValue(val: number | string | boolean | null, col: ResultColumnMeta): string {
  if (val === null || val === undefined) return 'NULL';
  if (typeof val === 'boolean') return val ? 'true' : 'false';
  if (typeof val === 'number') {
    if (Number.isInteger(val)) {
      // Keep IDs or years without commas when named *_id or year, format metrics cleanly with commas
      const lower = col.name.toLowerCase();
      if (lower.endsWith('_id') || lower === 'id' || lower.includes('hour') || lower.includes('status')) {
        return String(val);
      }
      return val.toLocaleString('en-US');
    }
    return val.toLocaleString('en-US', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 3,
    });
  }
  return String(val);
}

const ColumnSparklineSvg: React.FC<{ col: ResultColumnMeta }> = ({ col }) => {
  const { bins, kind, summaryLabel } = col.stats;
  const barColor = kind === 'number' ? '#14b8a6' : kind === 'boolean' ? '#f59e0b' : '#818cf8';
  const count = Math.max(bins.length, 1);
  const width = 144;
  const height = 18;
  const step = width / count;

  return (
    <div className="qf-sparkline-box" aria-hidden="true">
      <svg width="100%" height={height} viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none">
        {bins.map((norm, i) => {
          const barH = Math.max(norm > 0 ? 2 : 0, Math.round(norm * (height - 2)));
          return (
            <rect
              key={i}
              x={i * step + 0.8}
              y={height - barH}
              width={Math.max(1.5, step - 1.6)}
              height={barH}
              rx={1}
              fill={barColor}
              fillOpacity={0.82}
            />
          );
        })}
      </svg>
      <div className="qf-sparkline-meta tabular">
        <span>{col.duckType.split('(')[0]}</span>
        <span>{summaryLabel}</span>
      </div>
    </div>
  );
};

export const VirtualizedDataGrid: React.FC<VirtualizedDataGridProps> = ({
  frame,
  expanded,
  onExportParquet,
}) => {
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [viewportHeight, setViewportHeight] = useState(expanded ? 510 : 336);
  const [searchQuery, setSearchQuery] = useState('');
  const [sortState, setSortState] = useState<SortState | null>(null);
  const [statusAnnouncement, setStatusAnnouncement] = useState('');

  // Reset scroll, sort, and filter on fresh SQL query execution
  useEffect(() => {
    setSortState(null);
    setScrollTop(0);
    if (viewportRef.current) {
      viewportRef.current.scrollTop = 0;
    }
  }, [frame]);

  useEffect(() => {
    const el = viewportRef.current;
    if (!el) return;
    const updateHeight = () => {
      if (el.clientHeight > 0) setViewportHeight(el.clientHeight);
    };
    updateHeight();
    if (typeof ResizeObserver !== 'undefined') {
      const obs = new ResizeObserver(updateHeight);
      obs.observe(el);
      return () => obs.disconnect();
    }
  }, [expanded]);

  // Compute filtered & sorted Int32Array row index permutation without mutating or cloning 100k row objects
  const visibleRowIndices = useMemo(() => {
    const total = frame.rowCount;
    const colCount = frame.columns.length;
    const needle = searchQuery.trim().toLowerCase();

    let filtered: Int32Array;
    if (!needle) {
      filtered = new Int32Array(total);
      for (let i = 0; i < total; i++) filtered[i] = i;
    } else {
      const temp = new Int32Array(total);
      let matched = 0;
      for (let r = 0; r < total; r++) {
        let hit = false;
        for (let c = 0; c < colCount; c++) {
          const val = frame.columnData[c][r];
          if (val !== null && val !== undefined && String(val).toLowerCase().includes(needle)) {
            hit = true;
            break;
          }
        }
        if (hit) {
          temp[matched++] = r;
        }
      }
      filtered = temp.subarray(0, matched);
    }

    if (!sortState || sortState.columnIndex < 0 || sortState.columnIndex >= colCount) {
      return filtered;
    }

    const sorted = new Int32Array(filtered);
    const colIdx = sortState.columnIndex;
    const colMeta = frame.columns[colIdx];
    const values = frame.columnData[colIdx];
    const factor = sortState.direction === 'ascending' ? 1 : -1;

    if (colMeta.kind === 'number') {
      sorted.sort((a, b) => {
        const va = values[a];
        const vb = values[b];
        if (va === vb) return a - b;
        if (va === null || va === undefined) return 1;
        if (vb === null || vb === undefined) return -1;
        return factor * ((va as number) - (vb as number));
      });
    } else {
      sorted.sort((a, b) => {
        const va = values[a];
        const vb = values[b];
        if (va === vb) return a - b;
        if (va === null || va === undefined) return 1;
        if (vb === null || vb === undefined) return -1;
        return factor * textCollator.compare(String(va), String(vb));
      });
    }

    return sorted;
  }, [frame, searchQuery, sortState]);

  const handleSortColumn = (colIndex: number) => {
    const colName = frame.columns[colIndex]?.name ?? 'column';
    setSortState((prev) => {
      const nextDirection: 'ascending' | 'descending' =
        prev && prev.columnIndex === colIndex && prev.direction === 'ascending'
          ? 'descending'
          : 'ascending';
      setStatusAnnouncement(
        `Sorted by ${colName}, ${nextDirection}, ${visibleRowIndices.length.toLocaleString('en-US')} rows`,
      );
      return { columnIndex: colIndex, direction: nextDirection };
    });
  };

  const totalVisible = visibleRowIndices.length;
  const startIndex = Math.max(0, Math.floor(scrollTop / ROW_HEIGHT) - OVERSCAN_ROWS);
  const visibleWindowCount = Math.ceil(viewportHeight / ROW_HEIGHT) + OVERSCAN_ROWS * 2;
  const endIndex = Math.min(totalVisible, startIndex + visibleWindowCount);

  const topSpacerHeight = startIndex * ROW_HEIGHT;
  const bottomSpacerHeight = Math.max(0, (totalVisible - endIndex) * ROW_HEIGHT);

  const handleExportCsv = () => {
    const csv = serializeResultToCsv(frame, visibleRowIndices);
    triggerFileDownload(csv, `queryforge-results-${Date.now()}.csv`, 'text/csv;charset=utf-8');
  };

  const handleExportJson = () => {
    const json = serializeResultToJson(frame, visibleRowIndices);
    triggerFileDownload(json, `queryforge-results-${Date.now()}.json`, 'application/json;charset=utf-8');
  };

  const captionId = 'qf-results-table-caption';

  return (
    <section className="qf-card" aria-label="Virtualized query results data grid">
      <div role="status" aria-live="polite" className="sr-only">
        {statusAnnouncement}
      </div>

      <div className="qf-grid-toolbar">
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', flex: 1, minWidth: 0 }}>
          <div className="qf-search-wrap">
            <Search size={13} color="#94a3b8" aria-hidden="true" />
            <input
              type="search"
              className="qf-search-input"
              placeholder="Quick filter across rows..."
              aria-label="Filter query result rows"
              data-testid="grid-quick-search"
              value={searchQuery}
              onChange={(e) => {
                setSearchQuery(e.target.value);
                setScrollTop(0);
                if (viewportRef.current) viewportRef.current.scrollTop = 0;
              }}
            />
            {searchQuery && (
              <button
                type="button"
                className="qf-btn-ghost"
                style={{ padding: '1px 4px', border: 0 }}
                aria-label="Clear filter"
                onClick={() => setSearchQuery('')}
              >
                <X size={12} />
              </button>
            )}
          </div>

          <span className="qf-metric-pill tabular" data-testid="grid-row-count">
            Showing <strong>{totalVisible.toLocaleString('en-US')}</strong>
            {totalVisible !== frame.rowCount ? ` of ${frame.rowCount.toLocaleString('en-US')}` : ''} rows
            {' • '}
            {frame.columns.length} cols
          </span>
        </div>

        <div className="qf-export-group">
          <button
            type="button"
            className="qf-btn-ghost"
            data-testid="export-csv-btn"
            onClick={handleExportCsv}
          >
            <Download size={13} aria-hidden="true" />
            Export CSV
          </button>
          <button
            type="button"
            className="qf-btn-ghost"
            data-testid="export-json-btn"
            onClick={handleExportJson}
          >
            <Download size={13} aria-hidden="true" />
            Export JSON
          </button>
          {onExportParquet && (
            <button
              type="button"
              className="qf-btn-ghost"
              data-testid="export-parquet-btn"
              onClick={() => void onExportParquet()}
            >
              <Download size={13} aria-hidden="true" />
              Parquet
            </button>
          )}
        </div>
      </div>

      <div
        ref={viewportRef}
        role="region"
        aria-labelledby={captionId}
        tabIndex={0}
        className="qf-grid-viewport"
        data-expanded={expanded ? 'true' : 'false'}
        data-testid="virtualized-grid-viewport"
        onScroll={(e) => setScrollTop(e.currentTarget.scrollTop)}
      >
        <table className="qf-table">
          <caption id={captionId} className="sr-only">
            SQL query result table ({totalVisible.toLocaleString('en-US')} rows)
          </caption>
          <thead>
            <tr>
              <th scope="col" className="qf-th-rownum">
                #
              </th>
              {frame.columns.map((col, colIdx) => {
                const isSorted = sortState?.columnIndex === colIdx;
                const ariaSort = isSorted ? sortState.direction : undefined;
                return (
                  <th
                    key={col.name}
                    scope="col"
                    className="qf-th"
                    data-type={col.kind}
                    {...(ariaSort ? { 'aria-sort': ariaSort } : {})}
                  >
                    <button
                      type="button"
                      className="qf-sort-btn"
                      aria-description="Sortable"
                      data-testid={`sort-col-${col.name}`}
                      onClick={() => handleSortColumn(colIdx)}
                    >
                      <span className="qf-sort-name" title={col.name}>
                        {col.name}
                      </span>
                      <span className="qf-sort-indicator" aria-hidden="true">
                        {isSorted ? (
                          sortState.direction === 'ascending' ? (
                            <ArrowUp size={12} />
                          ) : (
                            <ArrowDown size={12} />
                          )
                        ) : (
                          <ArrowUpDown size={11} />
                        )}
                      </span>
                    </button>
                    <ColumnSparklineSvg col={col} />
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {topSpacerHeight > 0 && (
              <tr aria-hidden="true" style={{ height: `${topSpacerHeight}px` }}>
                <td colSpan={frame.columns.length + 1} style={{ padding: 0, border: 0 }} />
              </tr>
            )}

            {Array.from({ length: Math.max(0, endIndex - startIndex) }, (_, offset) => {
              const virtualIdx = startIndex + offset;
              const actualRowIdx = visibleRowIndices[virtualIdx];
              return (
                <tr key={actualRowIdx} className="qf-tr" data-row-index={virtualIdx + 1}>
                  <td className="qf-td-rownum tabular">{(virtualIdx + 1).toLocaleString('en-US')}</td>
                  {frame.columns.map((col, colIdx) => {
                    const rawVal = frame.columnData[colIdx][actualRowIdx];
                    const isNull = rawVal === null || rawVal === undefined;
                    return (
                      <td
                        key={col.name}
                        className="qf-td tabular"
                        data-kind={col.kind}
                        data-null={isNull ? 'true' : 'false'}
                        title={isNull ? 'NULL' : String(rawVal)}
                      >
                        {typeof rawVal === 'boolean' ? (
                          <span className="qf-bool-pill" data-true={rawVal ? 'true' : 'false'}>
                            {rawVal ? 'true' : 'false'}
                          </span>
                        ) : (
                          formatCellValue(rawVal, col)
                        )}
                      </td>
                    );
                  })}
                </tr>
              );
            })}

            {totalVisible === 0 && (
              <tr>
                <td
                  colSpan={frame.columns.length + 1}
                  style={{
                    padding: '28px 16px',
                    textAlign: 'center',
                    color: '#94a3b8',
                  }}
                >
                  No matching rows found for current query or filter.
                </td>
              </tr>
            )}

            {bottomSpacerHeight > 0 && (
              <tr aria-hidden="true" style={{ height: `${bottomSpacerHeight}px` }}>
                <td colSpan={frame.columns.length + 1} style={{ padding: 0, border: 0 }} />
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </section>
  );
};
