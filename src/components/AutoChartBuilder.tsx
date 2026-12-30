import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  BarChart3,
  Camera,
  Grid,
  ScatterChart,
  TrendingUp,
} from 'lucide-react';
import type { ChartConfig, ChartMode, QueryResultFrame } from '../types/workbench';
import { triggerFileDownload } from '../utils/exportData';

interface AutoChartBuilderProps {
  frame: QueryResultFrame;
  preferredMode?: ChartMode;
  preferredX?: string;
  preferredY?: string[];
  preferredMatrix?: string;
  expanded: boolean;
}

interface HitRegion {
  id: string;
  title: string;
  rows: { label: string; value: string; color: string }[];
  cx: number;
  cy: number;
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

const SERIES_COLORS = {
  teal: '#14b8a6',
  tealBright: '#2dd4bf',
  indigo: '#6366f1',
  indigoBright: '#818cf8',
  amber: '#d97706',
  amberBright: '#f59e0b',
};

function formatMetric(n: number): string {
  if (!Number.isFinite(n)) return '0';
  const abs = Math.abs(n);
  if (abs >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (abs >= 10_000) return `${(n / 1_000).toFixed(1)}k`;
  if (Number.isInteger(n)) return n.toLocaleString('en-US');
  return n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function interpolateHeatmapColor(t: number) {
  // Deep slate -> Teal (#14b8a6) -> Indigo (#6366f1) -> Warm Amber (#f59e0b)
  const clamped = Math.max(0, Math.min(1, t));
  const stops: [number, number, number][] = [
    [17, 27, 45], // 0.0 cool deep slate
    [20, 184, 166], // 0.42 teal
    [99, 102, 241], // 0.72 indigo
    [245, 158, 11], // 1.0 amber
  ];
  const scaled = clamped * (stops.length - 1);
  const idx = Math.min(stops.length - 2, Math.floor(scaled));
  const frac = scaled - idx;
  const c0 = stops[idx];
  const c1 = stops[idx + 1];
  const r = Math.round(c0[0] + (c1[0] - c0[0]) * frac);
  const g = Math.round(c0[1] + (c1[1] - c0[1]) * frac);
  const b = Math.round(c0[2] + (c1[2] - c0[2]) * frac);
  // Mid-tone cells need a dark label backing to maintain 4.5:1 contrast.
  const linear = (channel: number) => {
    const c = channel / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  const luminance = 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
  return {
    background: `rgb(${r}, ${g}, ${b})`,
    foreground: luminance >= 0.193 ? '#080c13' : '#f8fafc',
    needsBacking: luminance > 0.17 && luminance < 0.193,
  };
}

export function deriveDefaultChartConfig(
  frame: QueryResultFrame,
  preferredMode?: ChartMode,
  preferredX?: string,
  preferredY?: string[],
  preferredMatrix?: string,
): ChartConfig {
  const cols = frame.columns;
  const numericCols = cols.filter((c) => c.kind === 'number');
  const dimCols = cols.filter((c) => c.kind !== 'number');

  const findCol = (name?: string) => (name && cols.some((c) => c.name === name) ? name : undefined);

  const mode: ChartMode = preferredMode ?? (dimCols.length >= 2 && frame.rowCount <= 120 ? 'bar' : 'bar');

  const defaultX =
    findCol(preferredX) ??
    (mode === 'scatter'
      ? numericCols[0]?.name ?? cols[0]?.name ?? ''
      : dimCols[0]?.name ?? cols[0]?.name ?? '');

  const availableY = numericCols.filter((c) => c.name !== defaultX);
  const defaultY =
    findCol(preferredY?.[0]) ?? availableY[0]?.name ?? numericCols[0]?.name ?? cols[1]?.name ?? cols[0]?.name ?? '';

  const defaultSecondaryY =
    findCol(preferredY?.[1]) ??
    (mode !== 'scatter' && mode !== 'heatmap'
      ? availableY.find((c) => c.name !== defaultY)?.name ?? ''
      : '');

  const defaultMatrix =
    findCol(preferredMatrix) ??
    dimCols.find((c) => c.name !== defaultX)?.name ??
    cols.find((c) => c.name !== defaultX && c.name !== defaultY)?.name ??
    defaultX;

  return {
    mode,
    xColumn: defaultX,
    yColumn: defaultY,
    secondaryYColumn: defaultSecondaryY,
    matrixColumn: defaultMatrix,
    valueColumn: defaultY,
  };
}

export const AutoChartBuilder: React.FC<AutoChartBuilderProps> = ({
  frame,
  preferredMode,
  preferredX,
  preferredY,
  preferredMatrix,
  expanded,
}) => {
  const stageRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const hitRegionsRef = useRef<HitRegion[]>([]);

  const [config, setConfig] = useState<ChartConfig>(() =>
    deriveDefaultChartConfig(frame, preferredMode, preferredX, preferredY, preferredMatrix),
  );
  const [stageSize, setStageSize] = useState<{ width: number; height: number }>({
    width: 900,
    height: expanded ? 394 : 234,
  });
  const [hoveredHit, setHoveredHit] = useState<HitRegion | null>(null);

  useEffect(() => {
    setConfig(deriveDefaultChartConfig(frame, preferredMode, preferredX, preferredY, preferredMatrix));
    setHoveredHit(null);
  }, [frame, preferredMode, preferredX, preferredY, preferredMatrix]);

  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const syncSize = () => {
      const rect = el.getBoundingClientRect();
      if (rect.width > 40 && rect.height > 40) {
        setStageSize({
          width: Math.floor(rect.width - 20),
          height: Math.floor(rect.height - 14),
        });
      }
    };
    syncSize();
    if (typeof ResizeObserver !== 'undefined') {
      const obs = new ResizeObserver(syncSize);
      obs.observe(el);
      return () => obs.disconnect();
    }
  }, [expanded]);

  const numericColumns = useMemo(
    () => frame.columns.filter((c) => c.kind === 'number'),
    [frame.columns],
  );

  const drawChartOnCanvas = useCallback(
    (
      targetCanvas: HTMLCanvasElement,
      width: number,
      height: number,
      dpr: number,
      includeExportHeader: boolean,
    ): HitRegion[] => {
      const headerOffset = includeExportHeader ? 38 : 0;
      const totalH = height + headerOffset;
      targetCanvas.width = Math.max(1, Math.floor(width * dpr));
      targetCanvas.height = Math.max(1, Math.floor(totalH * dpr));

      const ctx = targetCanvas.getContext('2d');
      if (!ctx) return [];
      ctx.save();
      ctx.scale(dpr, dpr);

      // Background
      ctx.fillStyle = '#0b101a';
      ctx.fillRect(0, 0, width, totalH);

      if (includeExportHeader) {
        ctx.fillStyle = '#111827';
        ctx.fillRect(0, 0, width, 34);
        ctx.fillStyle = '#f1f5f9';
        ctx.font = '700 12px "Inter", system-ui, sans-serif';
        ctx.fillText(
          `QueryForge • ${config.mode.toUpperCase()} (${frame.rowCount.toLocaleString('en-US')} rows • ${frame.executionMs} ms)`,
          14,
          21,
        );
        ctx.fillStyle = '#2dd4bf';
        ctx.font = '600 12px "JetBrains Mono", monospace';
        ctx.textAlign = 'right';
        ctx.fillText('query-forge.erviclabs.com', width - 14, 21);
        ctx.textAlign = 'left';
      }

      const hits: HitRegion[] = [];
      if (frame.rowCount === 0 || frame.columns.length === 0) {
        ctx.fillStyle = '#94a3b8';
        ctx.font = '500 12px "JetBrains Mono", monospace';
        ctx.textAlign = 'center';
        ctx.fillText('Run a SQL query with numeric columns to render charts.', width / 2, headerOffset + height / 2, width - 24);
        ctx.restore();
        return hits;
      }

      const colIndexByName = (name: string) => frame.columns.findIndex((c) => c.name === name);

      // --- COHORT / HEATMAP RENDERER ---
      if (config.mode === 'heatmap') {
        const rowColIdx = Math.max(0, colIndexByName(config.matrixColumn));
        const xColIdx = Math.max(0, colIndexByName(config.xColumn));
        const valColIdx = Math.max(0, colIndexByName(config.valueColumn || config.yColumn));

        const rowLabels: string[] = [];
        const colLabels: string[] = [];
        const cellSums = new Map<string, { sum: number; count: number }>();

        const stride = frame.rowCount > 25_000 ? Math.ceil(frame.rowCount / 25_000) : 1;
        for (let r = 0; r < frame.rowCount; r += stride) {
          const rKey = String(frame.columnData[rowColIdx]?.[r] ?? 'NULL');
          const cKey = String(frame.columnData[xColIdx]?.[r] ?? 'NULL');
          const rawVal = Number(frame.columnData[valColIdx]?.[r] ?? 0);
          if (!Number.isFinite(rawVal)) continue;

          if (!rowLabels.includes(rKey) && rowLabels.length < 14) rowLabels.push(rKey);
          if (!colLabels.includes(cKey) && colLabels.length < 16) colLabels.push(cKey);
          const key = `${rKey}:::${cKey}`;
          const prev = cellSums.get(key);
          if (prev) {
            prev.sum += rawVal;
            prev.count += 1;
          } else {
            cellSums.set(key, { sum: rawVal, count: 1 });
          }
        }

        const padLeft = Math.min(138, Math.max(82, width * 0.18));
        const padRight = 18;
        const padTop = headerOffset + 26;
        const padBottom = 34;
        const plotW = Math.max(60, width - padLeft - padRight);
        const plotH = Math.max(60, height - 26 - padBottom);

        let minV = Infinity;
        let maxV = -Infinity;
        const matrixValues = new Map<string, number>();

        for (const rKey of rowLabels) {
          for (const cKey of colLabels) {
            const k = `${rKey}:::${cKey}`;
            const entry = cellSums.get(k);
            if (entry) {
              const avgOrVal = entry.count === 1 ? entry.sum : entry.sum / entry.count;
              matrixValues.set(k, avgOrVal);
              if (avgOrVal < minV) minV = avgOrVal;
              if (avgOrVal > maxV) maxV = avgOrVal;
            }
          }
        }
        if (!Number.isFinite(minV)) {
          minV = 0;
          maxV = 1;
        }

        const cellW = plotW / Math.max(1, colLabels.length);
        const cellH = plotH / Math.max(1, rowLabels.length);

        // Legend bar top right
        ctx.font = '600 12px "JetBrains Mono", monospace';
        ctx.fillStyle = '#94a3b8';
        ctx.fillText(
          `${frame.columns[rowColIdx]?.name} × ${frame.columns[xColIdx]?.name} → ${frame.columns[valColIdx]?.name}`,
          12,
          headerOffset + 16,
          width - 24,
        );

        for (let ri = 0; ri < rowLabels.length; ri++) {
          const rLabel = rowLabels[ri];
          const cy = padTop + ri * cellH;
          ctx.fillStyle = '#cbd5e1';
          ctx.font = '500 12px "JetBrains Mono", monospace';
          ctx.textAlign = 'right';
          if (ri % Math.ceil(16 / cellH) === 0) ctx.fillText(rLabel.slice(0, 17), padLeft - 8, cy + cellH / 2 + 3.5, padLeft - 12);

          for (let ci = 0; ci < colLabels.length; ci++) {
            const cLabel = colLabels[ci];
            const cx = padLeft + ci * cellW;
            const k = `${rLabel}:::${cLabel}`;
            const v = matrixValues.get(k);
            const norm = v === undefined ? 0 : maxV === minV ? 0.65 : (v - minV) / (maxV - minV);

            const colors = interpolateHeatmapColor(norm);
            ctx.fillStyle = v === undefined ? '#111827' : colors.background;
            ctx.fillRect(cx + 1.5, cy + 1.5, Math.max(2, cellW - 3), Math.max(2, cellH - 3));

            if (v !== undefined && cellW >= 46 && cellH >= 20) {
              ctx.font = '700 12px "JetBrains Mono", monospace';
              ctx.textAlign = 'center';
              const metric = formatMetric(v);
              const centerX = cx + cellW / 2;
              const centerY = cy + cellH / 2;
              if (colors.needsBacking) {
                const labelWidth = Math.min(cellW - 4, ctx.measureText(metric).width + 4);
                ctx.fillStyle = '#080c13';
                ctx.fillRect(centerX - labelWidth / 2, centerY - 8, labelWidth, 16);
              }
              ctx.fillStyle = colors.foreground;
              ctx.fillText(metric, centerX, centerY + 3.5, cellW - 6);
            }

            if (v !== undefined) {
              hits.push({
                id: k,
                title: `${rLabel} • ${cLabel}`,
                rows: [
                  {
                    label: frame.columns[valColIdx]?.name ?? 'value',
                    value: formatMetric(v),
                    color: SERIES_COLORS.tealBright,
                  },
                ],
                cx: cx + cellW / 2,
                cy: cy + cellH / 2,
                x0: cx,
                y0: cy,
                x1: cx + cellW,
                y1: cy + cellH,
              });
            }
          }
        }

        // X column labels
        ctx.fillStyle = '#94a3b8';
        ctx.font = '500 12px "JetBrains Mono", monospace';
        ctx.textAlign = 'center';
        const columnStride = Math.max(1, Math.ceil(76 / cellW));
        for (let ci = 0; ci < colLabels.length; ci += columnStride) {
          const cx = padLeft + ci * cellW + cellW / 2;
          const label = colLabels[ci].slice(0, 10);
          ctx.fillText(label, Math.min(cx, width - 40), padTop + plotH + 16, columnStride * cellW - 4);
        }

        ctx.restore();
        return hits;
      }

      // --- SCATTER PLOT RENDERER ---
      if (config.mode === 'scatter') {
        const xIdx = Math.max(0, colIndexByName(config.xColumn));
        const yIdx = Math.max(0, colIndexByName(config.yColumn));
        const labelIdx = frame.columns.findIndex((c) => c.kind === 'string');

        const maxPoints = 1600;
        const stride = Math.max(1, Math.ceil(frame.rowCount / maxPoints));
        const pts: { x: number; y: number; label: string }[] = [];

        let minX = Infinity;
        let maxX = -Infinity;
        let minY = Infinity;
        let maxY = -Infinity;

        for (let r = 0; r < frame.rowCount; r += stride) {
          const xv = Number(frame.columnData[xIdx]?.[r]);
          const yv = Number(frame.columnData[yIdx]?.[r]);
          if (!Number.isFinite(xv) || !Number.isFinite(yv)) continue;
          if (xv < minX) minX = xv;
          if (xv > maxX) maxX = xv;
          if (yv < minY) minY = yv;
          if (yv > maxY) maxY = yv;
          const lbl =
            labelIdx >= 0
              ? String(frame.columnData[labelIdx][r] ?? `Row ${r + 1}`)
              : `Row #${r + 1}`;
          pts.push({ x: xv, y: yv, label: lbl });
        }

        const padLeft = 58;
        const padRight = 34;
        const padTop = headerOffset + 24;
        const padBottom = 32;
        const plotW = Math.max(60, width - padLeft - padRight);
        const plotH = Math.max(60, height - 24 - padBottom);

        if (pts.length === 0) {
          ctx.fillStyle = '#94a3b8';
          ctx.font = '500 12px "JetBrains Mono", monospace';
          ctx.fillText('Select numeric X and Y columns for scatter view.', padLeft, padTop + 40, plotW);
          ctx.restore();
          return hits;
        }

        const spanX = maxX - minX || 1;
        const spanY = maxY - minY || 1;

        // Gridlines
        ctx.strokeStyle = 'rgba(51, 65, 85, 0.45)';
        ctx.lineWidth = 1;
        ctx.font = '500 12px "JetBrains Mono", monospace';
        ctx.fillStyle = '#94a3b8';
        for (let g = 0; g <= 4; g++) {
          const frac = g / 4;
          const gy = padTop + plotH - frac * plotH;
          ctx.beginPath();
          ctx.moveTo(padLeft, gy);
          ctx.lineTo(padLeft + plotW, gy);
          ctx.stroke();
          ctx.textAlign = 'right';
          ctx.fillText(formatMetric(minY + frac * spanY), padLeft - 7, gy + 3);
        }

        ctx.textAlign = 'left';
        ctx.fillStyle = '#94a3b8';
        ctx.fillText(
          `${frame.columns[xIdx]?.name} vs ${frame.columns[yIdx]?.name} (${pts.length.toLocaleString('en-US')} pts)`,
          padLeft,
          headerOffset + 15,
          plotW,
        );

        for (let i = 0; i < pts.length; i++) {
          const p = pts[i];
          const px = padLeft + ((p.x - minX) / spanX) * plotW;
          const py = padTop + plotH - ((p.y - minY) / spanY) * plotH;

          ctx.beginPath();
          ctx.arc(px, py, pts.length > 400 ? 2.6 : 4.2, 0, Math.PI * 2);
          ctx.fillStyle = i % 3 === 0 ? 'rgba(45, 212, 191, 0.78)' : 'rgba(129, 140, 248, 0.72)';
          ctx.fill();

          hits.push({
            id: `pt-${i}`,
            title: p.label,
            rows: [
              {
                label: frame.columns[xIdx]?.name ?? 'X',
                value: formatMetric(p.x),
                color: SERIES_COLORS.tealBright,
              },
              {
                label: frame.columns[yIdx]?.name ?? 'Y',
                value: formatMetric(p.y),
                color: SERIES_COLORS.indigoBright,
              },
            ],
            cx: px,
            cy: py,
            x0: px - 7,
            y0: py - 7,
            x1: px + 7,
            y1: py + 7,
          });
        }

        // X min/max axis labels
        ctx.fillStyle = '#94a3b8';
        ctx.textAlign = 'left';
        ctx.fillText(formatMetric(minX), padLeft, padTop + plotH + 18);
        ctx.textAlign = 'right';
        ctx.fillText(formatMetric(maxX), padLeft + plotW, padTop + plotH + 18);

        ctx.restore();
        return hits;
      }

      // --- BAR / LINE / AREA SERIES RENDERER ---
      const xIdx = Math.max(0, colIndexByName(config.xColumn));
      const y1Idx = Math.max(0, colIndexByName(config.yColumn));
      const y2Idx = config.secondaryYColumn ? colIndexByName(config.secondaryYColumn) : -1;

      // Aggregate or sample up to 42 X categories so even a 100k raw stream plots cleanly!
      const maxBuckets = 36;
      const bucketMap = new Map<string, { y1: number; y2: number; count: number }>();
      const stride = frame.rowCount > 40_000 ? Math.ceil(frame.rowCount / 40_000) : 1;

      for (let r = 0; r < frame.rowCount; r += stride) {
        const key = String(frame.columnData[xIdx]?.[r] ?? 'NULL');
        const v1 = Number(frame.columnData[y1Idx]?.[r] ?? 0);
        const v2 = y2Idx >= 0 ? Number(frame.columnData[y2Idx]?.[r] ?? 0) : 0;
        const existing = bucketMap.get(key);
        if (existing) {
          existing.y1 += Number.isFinite(v1) ? v1 : 0;
          existing.y2 += Number.isFinite(v2) ? v2 : 0;
          existing.count += 1;
        } else if (bucketMap.size < maxBuckets) {
          bucketMap.set(key, {
            y1: Number.isFinite(v1) ? v1 : 0,
            y2: Number.isFinite(v2) ? v2 : 0,
            count: 1,
          });
        }
      }

      const labels = Array.from(bucketMap.keys());
      const isPreAggregated = frame.rowCount <= maxBuckets;
      const y1Series = labels.map((k) => {
        const b = bucketMap.get(k)!;
        return isPreAggregated ? b.y1 : b.y1 / b.count;
      });
      const y2Series =
        y2Idx >= 0
          ? labels.map((k) => {
              const b = bucketMap.get(k)!;
              return isPreAggregated ? b.y2 : b.y2 / b.count;
            })
          : [];

      let maxVal = 0;
      let minVal = 0;
      for (const v of y1Series) {
        if (v > maxVal) maxVal = v;
        if (v < minVal) minVal = v;
      }
      for (const v of y2Series) {
        if (v > maxVal) maxVal = v;
        if (v < minVal) minVal = v;
      }
      if (maxVal === minVal) maxVal = minVal + 1;

      const padLeft = 60;
      const padRight = 34;
      const padTop = headerOffset + 26;
      const padBottom = 34;
      const plotW = Math.max(60, width - padLeft - padRight);
      const plotH = Math.max(60, height - 26 - padBottom);
      const span = maxVal - minVal;
      const valueToY = (v: number) => padTop + plotH - ((v - minVal) / span) * plotH;

      // Legend header
      ctx.font = '600 12px "JetBrains Mono", monospace';
      ctx.fillStyle = SERIES_COLORS.tealBright;
      ctx.fillRect(padLeft, headerOffset + 8, 9, 9);
      ctx.fillStyle = '#cbd5e1';
      const y1Name = frame.columns[y1Idx]?.name ?? 'Series 1';
      const legendWidth = plotW / (y2Idx >= 0 ? 2 : 1);
      ctx.fillText(y1Name, padLeft + 14, headerOffset + 16, legendWidth - 20);

      if (y2Idx >= 0) {
        const leg2X = padLeft + legendWidth;
        ctx.fillStyle = SERIES_COLORS.indigoBright;
        ctx.fillRect(leg2X, headerOffset + 8, 9, 9);
        ctx.fillStyle = '#cbd5e1';
        ctx.fillText(frame.columns[y2Idx]?.name ?? 'Series 2', leg2X + 14, headerOffset + 16, legendWidth - 20);
      }

      // Horizontal gridlines
      ctx.strokeStyle = 'rgba(51, 65, 85, 0.45)';
      ctx.lineWidth = 1;
      ctx.font = '500 12px "JetBrains Mono", monospace';
      for (let g = 0; g <= 4; g++) {
        const frac = g / 4;
        const val = minVal + frac * span;
        const gy = valueToY(val);
        ctx.beginPath();
        ctx.moveTo(padLeft, gy);
        ctx.lineTo(padLeft + plotW, gy);
        ctx.stroke();

        ctx.fillStyle = '#94a3b8';
        ctx.textAlign = 'right';
        ctx.fillText(formatMetric(val), padLeft - 8, gy + 3);
      }

      const n = Math.max(1, labels.length);
      const stepW = plotW / n;

      if (config.mode === 'bar') {
        const groupCount = y2Idx >= 0 ? 2 : 1;
        const groupPad = Math.max(3, stepW * 0.22);
        const barW = Math.max(3, (stepW - groupPad) / groupCount);
        const baseZeroY = valueToY(Math.max(0, minVal));

        for (let i = 0; i < labels.length; i++) {
          const groupX = padLeft + i * stepW + groupPad / 2;
          const v1 = y1Series[i];
          const top1 = Math.min(baseZeroY, valueToY(v1));
          const h1 = Math.max(2, Math.abs(baseZeroY - valueToY(v1)));

          const grad1 = ctx.createLinearGradient(0, top1, 0, top1 + h1);
          grad1.addColorStop(0, SERIES_COLORS.tealBright);
          grad1.addColorStop(1, '#0f766e');
          ctx.fillStyle = grad1;
          ctx.fillRect(groupX, top1, Math.max(2, barW - 1.5), h1);

          const tooltipRows = [
            { label: y1Name, value: formatMetric(v1), color: SERIES_COLORS.tealBright },
          ];

          if (y2Idx >= 0) {
            const v2 = y2Series[i];
            const top2 = Math.min(baseZeroY, valueToY(v2));
            const h2 = Math.max(2, Math.abs(baseZeroY - valueToY(v2)));
            const grad2 = ctx.createLinearGradient(0, top2, 0, top2 + h2);
            grad2.addColorStop(0, SERIES_COLORS.indigoBright);
            grad2.addColorStop(1, '#4338ca');
            ctx.fillStyle = grad2;
            ctx.fillRect(groupX + barW, top2, Math.max(2, barW - 1.5), h2);
            tooltipRows.push({
              label: frame.columns[y2Idx]?.name ?? 'Series 2',
              value: formatMetric(v2),
              color: SERIES_COLORS.indigoBright,
            });
          }

          hits.push({
            id: `bar-${i}`,
            title: labels[i],
            rows: tooltipRows,
            cx: padLeft + i * stepW + stepW / 2,
            cy: top1,
            x0: padLeft + i * stepW,
            y0: padTop,
            x1: padLeft + (i + 1) * stepW,
            y1: padTop + plotH,
          });
        }
      } else {
        // LINE or AREA
        const drawLineOrAreaSeries = (
          values: number[],
          strokeColor: string,
          fillTop: string,
          isArea: boolean,
        ) => {
          if (values.length === 0) return;
          const coords = values.map((v, idx) => ({
            x: padLeft + (values.length === 1 ? plotW / 2 : (idx / (values.length - 1)) * plotW),
            y: valueToY(v),
          }));

          if (isArea) {
            const grad = ctx.createLinearGradient(0, padTop, 0, padTop + plotH);
            grad.addColorStop(0, fillTop);
            grad.addColorStop(1, 'rgba(14, 20, 32, 0.02)');
            ctx.beginPath();
            ctx.moveTo(coords[0].x, padTop + plotH);
            for (const pt of coords) ctx.lineTo(pt.x, pt.y);
            ctx.lineTo(coords[coords.length - 1].x, padTop + plotH);
            ctx.closePath();
            ctx.fillStyle = grad;
            ctx.fill();
          }

          ctx.beginPath();
          coords.forEach((pt, idx) => {
            if (idx === 0) ctx.moveTo(pt.x, pt.y);
            else ctx.lineTo(pt.x, pt.y);
          });
          ctx.strokeStyle = strokeColor;
          ctx.lineWidth = 2.25;
          ctx.stroke();

          if (coords.length <= 40) {
            for (const pt of coords) {
              ctx.beginPath();
              ctx.arc(pt.x, pt.y, 3.2, 0, Math.PI * 2);
              ctx.fillStyle = '#0b101a';
              ctx.fill();
              ctx.strokeStyle = strokeColor;
              ctx.lineWidth = 2;
              ctx.stroke();
            }
          }
        };

        if (y2Idx >= 0) {
          drawLineOrAreaSeries(
            y2Series,
            SERIES_COLORS.indigoBright,
            'rgba(99, 102, 241, 0.30)',
            config.mode === 'area',
          );
        }
        drawLineOrAreaSeries(
          y1Series,
          SERIES_COLORS.tealBright,
          'rgba(20, 184, 166, 0.34)',
          config.mode === 'area',
        );

        for (let i = 0; i < labels.length; i++) {
          const px =
            padLeft + (labels.length === 1 ? plotW / 2 : (i / (labels.length - 1)) * plotW);
          const py = valueToY(y1Series[i]);
          const halfBand = labels.length === 1 ? plotW / 2 : plotW / (labels.length - 1) / 2;
          const rows = [
            { label: y1Name, value: formatMetric(y1Series[i]), color: SERIES_COLORS.tealBright },
          ];
          if (y2Idx >= 0) {
            rows.push({
              label: frame.columns[y2Idx]?.name ?? 'Series 2',
              value: formatMetric(y2Series[i]),
              color: SERIES_COLORS.indigoBright,
            });
          }
          hits.push({
            id: `pt-${i}`,
            title: labels[i],
            rows,
            cx: px,
            cy: py,
            x0: px - halfBand,
            y0: padTop,
            x1: px + halfBand,
            y1: padTop + plotH,
          });
        }
      }

      // X axis labels with collision-free stride
      const maxXLabels = Math.max(3, Math.floor(plotW / 76));
      const labelStride = Math.max(1, Math.ceil(labels.length / maxXLabels));
      ctx.fillStyle = '#94a3b8';
      ctx.font = '500 12px "JetBrains Mono", monospace';
      ctx.textAlign = 'center';
      for (let i = 0; i < labels.length; i += labelStride) {
        const lx =
          config.mode === 'bar'
            ? padLeft + i * stepW + stepW / 2
            : padLeft + (labels.length === 1 ? plotW / 2 : (i / (labels.length - 1)) * plotW);
        ctx.fillText(labels[i].slice(0, 13), lx, padTop + plotH + 17, 64);
      }

      ctx.restore();
      return hits;
    },
    [config, frame],
  );

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const dpr = typeof window !== 'undefined' ? Math.min(2.5, window.devicePixelRatio || 1) : 1;
    hitRegionsRef.current = drawChartOnCanvas(
      canvas,
      stageSize.width,
      stageSize.height,
      dpr,
      false,
    );
  }, [drawChartOnCanvas, stageSize]);

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const mx = e.clientX - rect.left;
    const my = e.clientY - rect.top;
    const hits = hitRegionsRef.current;

    if (config.mode === 'scatter') {
      let closest: HitRegion | null = null;
      let bestDist = 18 * 18;
      for (const h of hits) {
        const dx = mx - h.cx;
        const dy = my - h.cy;
        const d2 = dx * dx + dy * dy;
        if (d2 <= bestDist) {
          bestDist = d2;
          closest = h;
        }
      }
      setHoveredHit(closest);
      return;
    }

    const found = hits.find((h) => mx >= h.x0 && mx <= h.x1 && my >= h.y0 && my <= h.y1) ?? null;
    setHoveredHit(found);
  };

  const handleExportPng = () => {
    const exportCanvas = document.createElement('canvas');
    const exportW = Math.max(920, stageSize.width);
    const exportH = Math.max(360, stageSize.height);
    drawChartOnCanvas(exportCanvas, exportW, exportH, 2, true);
    exportCanvas.toBlob((blob) => {
      if (blob) {
        triggerFileDownload(blob, `queryforge-${config.mode}-chart.png`, 'image/png');
      }
    }, 'image/png');
  };

  const modes: { id: ChartMode; label: string; icon: React.ReactNode }[] = [
    { id: 'bar', label: 'Bar', icon: <BarChart3 size={13} aria-hidden="true" /> },
    { id: 'line', label: 'Line', icon: <TrendingUp size={13} aria-hidden="true" /> },
    { id: 'area', label: 'Area', icon: <Activity size={13} aria-hidden="true" /> },
    { id: 'scatter', label: 'Scatter', icon: <ScatterChart size={13} aria-hidden="true" /> },
    { id: 'heatmap', label: 'Heatmap', icon: <Grid size={13} aria-hidden="true" /> },
  ];

  return (
    <section className="qf-card" aria-label="Instant auto-chart builder">
      <div className="qf-chart-header">
        <div className="qf-segmented" role="tablist" aria-label="Chart visualization type">
          {modes.map((m) => (
            <button
              key={m.id}
              type="button"
              role="tab"
              aria-selected={config.mode === m.id}
              className="qf-seg-btn"
              data-active={config.mode === m.id ? 'true' : 'false'}
              data-testid={`chart-mode-${m.id}`}
              onClick={() => {
                setHoveredHit(null);
                setConfig((prev) => {
                  if (m.id === 'scatter') {
                    const num0 = numericColumns[0]?.name ?? prev.xColumn;
                    const num1 =
                      numericColumns.find((c) => c.name !== num0)?.name ??
                      numericColumns[0]?.name ??
                      prev.yColumn;
                    return { ...prev, mode: m.id, xColumn: num0, yColumn: num1 };
                  }
                  return { ...prev, mode: m.id };
                });
              }}
            >
              {m.icon}
              {m.label}
            </button>
          ))}
        </div>

        <div className="qf-chart-controls">
          {config.mode === 'heatmap' ? (
            <>
              <label className="qf-field-inline">
                Row
                <select
                  className="qf-select"
                  aria-label="Heatmap row dimension"
                  value={config.matrixColumn}
                  onChange={(e) => setConfig((p) => ({ ...p, matrixColumn: e.target.value }))}
                >
                  {frame.columns.map((c) => (
                    <option key={c.name} value={c.name}>
                      {c.name}
                    </option>
                  ))}
                </select>
              </label>
              <label className="qf-field-inline">
                Col
                <select
                  className="qf-select"
                  aria-label="Heatmap column dimension"
                  value={config.xColumn}
                  onChange={(e) => setConfig((p) => ({ ...p, xColumn: e.target.value }))}
                >
                  {frame.columns.map((c) => (
                    <option key={c.name} value={c.name}>
                      {c.name}
                    </option>
                  ))}
                </select>
              </label>
              <label className="qf-field-inline">
                Metric
                <select
                  className="qf-select"
                  aria-label="Heatmap value metric"
                  value={config.valueColumn || config.yColumn}
                  onChange={(e) =>
                    setConfig((p) => ({ ...p, valueColumn: e.target.value, yColumn: e.target.value }))
                  }
                >
                  {(numericColumns.length > 0 ? numericColumns : frame.columns).map((c) => (
                    <option key={c.name} value={c.name}>
                      {c.name}
                    </option>
                  ))}
                </select>
              </label>
            </>
          ) : (
            <>
              <label className="qf-field-inline">
                X
                <select
                  className="qf-select"
                  aria-label="Chart X axis column"
                  value={config.xColumn}
                  onChange={(e) => setConfig((p) => ({ ...p, xColumn: e.target.value }))}
                >
                  {frame.columns.map((c) => (
                    <option key={c.name} value={c.name}>
                      {c.name}
                    </option>
                  ))}
                </select>
              </label>
              <label className="qf-field-inline">
                Y
                <select
                  className="qf-select"
                  aria-label="Chart Y axis column"
                  value={config.yColumn}
                  onChange={(e) => setConfig((p) => ({ ...p, yColumn: e.target.value }))}
                >
                  {(numericColumns.length > 0 ? numericColumns : frame.columns).map((c) => (
                    <option key={c.name} value={c.name}>
                      {c.name}
                    </option>
                  ))}
                </select>
              </label>
              {config.mode !== 'scatter' && numericColumns.length > 1 && (
                <label className="qf-field-inline">
                  Compare
                  <select
                    className="qf-select"
                    aria-label="Secondary comparison series"
                    value={config.secondaryYColumn}
                    onChange={(e) => setConfig((p) => ({ ...p, secondaryYColumn: e.target.value }))}
                  >
                    <option value="">None</option>
                    {numericColumns
                      .filter((c) => c.name !== config.yColumn)
                      .map((c) => (
                        <option key={c.name} value={c.name}>
                          {c.name}
                        </option>
                      ))}
                  </select>
                </label>
              )}
            </>
          )}

          <button
            type="button"
            className="qf-btn-ghost"
            data-testid="export-chart-png"
            onClick={handleExportPng}
          >
            <Camera size={13} aria-hidden="true" />
            Export PNG
          </button>
        </div>
      </div>

      <div
        ref={stageRef}
        className="qf-chart-stage"
        data-expanded={expanded ? 'true' : 'false'}
        data-testid="chart-stage"
      >
        <canvas
          ref={canvasRef}
          className="qf-chart-canvas"
          data-testid="auto-chart-canvas"
          data-chart-mode={config.mode}
          onPointerMove={handlePointerMove}
          onPointerLeave={() => setHoveredHit(null)}
        />

        {hoveredHit && (
          <div
            className="qf-chart-tooltip"
            data-testid="chart-tooltip"
            style={{
              left: `${Math.min(Math.max(12, hoveredHit.cx + 14), Math.max(12, stageSize.width - 195))}px`,
              top: `${Math.min(Math.max(10, hoveredHit.cy - 18), Math.max(10, stageSize.height - 86))}px`,
            }}
          >
            <div className="qf-tooltip-title">{hoveredHit.title}</div>
            {hoveredHit.rows.map((r) => (
              <div key={r.label} className="qf-tooltip-row">
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                  <span
                    style={{
                      width: 7,
                      height: 7,
                      borderRadius: 2,
                      background: r.color,
                      display: 'inline-block',
                    }}
                  />
                  {r.label}
                </span>
                <span className="qf-tooltip-val">{r.value}</span>
              </div>
            ))}
          </div>
        )}
      </div>
    </section>
  );
};
