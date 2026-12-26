import type { ColumnKind, ColumnSparklineStats } from '../types/workbench';

export function inferColumnKind(duckType: string, sampleValue?: unknown): ColumnKind {
  const upper = duckType.toUpperCase();
  if (
    upper.includes('INT') ||
    upper.includes('DOUBLE') ||
    upper.includes('FLOAT') ||
    upper.includes('DECIMAL') ||
    upper.includes('NUMERIC') ||
    upper.includes('REAL') ||
    upper.includes('HUGEINT')
  ) {
    return 'number';
  }
  if (upper.includes('BOOL')) {
    return 'boolean';
  }
  if (upper.includes('DATE') || upper.includes('TIME')) {
    return 'date';
  }
  if (typeof sampleValue === 'number') return 'number';
  if (typeof sampleValue === 'boolean') return 'boolean';
  return 'string';
}

function formatCompactNumber(n: number): string {
  if (!Number.isFinite(n)) return '—';
  const abs = Math.abs(n);
  if (abs >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (abs >= 10_000) return `${(n / 1_000).toFixed(1)}k`;
  if (Number.isInteger(n)) return n.toLocaleString('en-US');
  return n.toFixed(2);
}

export function computeColumnSparkline(
  values: (number | string | boolean | null)[],
  kind: ColumnKind,
  binCount = 14,
): ColumnSparklineStats {
  const len = values.length;
  if (len === 0) {
    return {
      kind,
      bins: [],
      nullCount: 0,
      distinctCount: 0,
      distinctCapped: false,
      summaryLabel: 'empty',
    };
  }

  if (kind === 'number') {
    let min = Infinity;
    let max = -Infinity;
    let sum = 0;
    let validCount = 0;
    let nullCount = 0;
    const distinctSet = new Set<number>();
    let distinctCapped = false;

    for (let i = 0; i < len; i++) {
      const v = values[i];
      if (v === null || v === undefined || typeof v !== 'number' || Number.isNaN(v)) {
        nullCount++;
        continue;
      }
      if (v < min) min = v;
      if (v > max) max = v;
      sum += v;
      validCount++;
      if (!distinctCapped) {
        distinctSet.add(v);
        if (distinctSet.size >= 5000) {
          distinctCapped = true;
        }
      }
    }

    if (validCount === 0) {
      return {
        kind,
        bins: new Array(binCount).fill(0),
        nullCount,
        distinctCount: 0,
        distinctCapped: false,
        summaryLabel: 'all null',
      };
    }

    const rawBins = new Array<number>(binCount).fill(0);
    const span = max - min;
    if (span === 0) {
      rawBins[Math.floor(binCount / 2)] = validCount;
    } else {
      const scale = (binCount - 1e-9) / span;
      for (let i = 0; i < len; i++) {
        const v = values[i];
        if (typeof v === 'number' && !Number.isNaN(v)) {
          const idx = Math.min(binCount - 1, Math.max(0, Math.floor((v - min) * scale)));
          rawBins[idx]++;
        }
      }
    }

    let peak = 0;
    for (let b = 0; b < binCount; b++) {
      if (rawBins[b] > peak) peak = rawBins[b];
    }
    const bins = peak > 0 ? rawBins.map((c) => Number((c / peak).toFixed(3))) : rawBins;
    const mean = sum / validCount;

    return {
      kind,
      bins,
      min,
      max,
      mean,
      nullCount,
      distinctCount: distinctSet.size,
      distinctCapped,
      summaryLabel: `${formatCompactNumber(min)} .. ${formatCompactNumber(max)}`,
    };
  }

  // Categorical / string / boolean / date frequency sparkline
  let nullCount = 0;
  const counts = new Map<string, number>();
  let distinctCapped = false;

  for (let i = 0; i < len; i++) {
    const v = values[i];
    if (v === null || v === undefined) {
      nullCount++;
      continue;
    }
    const key = String(v);
    const existing = counts.get(key);
    if (existing !== undefined) {
      counts.set(key, existing + 1);
    } else if (counts.size < 4096) {
      counts.set(key, 1);
    } else {
      distinctCapped = true;
    }
  }

  const sortedFreqs = Array.from(counts.values())
    .sort((a, b) => b - a)
    .slice(0, Math.min(binCount, 10));
  const peak = sortedFreqs[0] ?? 0;
  const bins = peak > 0 ? sortedFreqs.map((c) => Number((c / peak).toFixed(3))) : [];
  const distinctLabel = distinctCapped ? `${counts.size.toLocaleString('en-US')}+` : `${counts.size}`;

  return {
    kind,
    bins,
    nullCount,
    distinctCount: counts.size,
    distinctCapped,
    summaryLabel: kind === 'boolean' ? `${counts.get('true') ?? 0} true` : `${distinctLabel} uniq`,
  };
}
