export type DatasetId = 'ecommerce_orders' | 'bay_area_trips' | 'saas_telemetry';

export type ColumnKind = 'number' | 'string' | 'boolean' | 'date';

export type ChartMode = 'bar' | 'line' | 'area' | 'scatter' | 'heatmap';

export interface ColumnSparklineStats {
  kind: ColumnKind;
  bins: number[]; // normalized 0..1 bar heights
  min?: number;
  max?: number;
  mean?: number;
  nullCount: number;
  distinctCount: number;
  distinctCapped: boolean;
  summaryLabel: string;
}

export interface ResultColumnMeta {
  name: string;
  duckType: string;
  kind: ColumnKind;
  stats: ColumnSparklineStats;
}

export interface QueryResultFrame {
  sql: string;
  columns: ResultColumnMeta[];
  /** Column-major storage: columnData[colIndex][rowIndex] */
  columnData: (number | string | boolean | null)[][];
  rowCount: number;
  executionMs: number;
  executedAtIso: string;
}

export interface QueryTemplate {
  id: string;
  datasetId: DatasetId;
  title: string;
  badge: string;
  description: string;
  sql: string;
  recommendedChart: ChartMode;
  xColumn?: string;
  yColumns?: string[];
  matrixColumn?: string;
}

export interface SyntheticDatasetSpec {
  id: DatasetId;
  tableName: string;
  title: string;
  shortTitle: string;
  subtitle: string;
  rowCount: number;
  accentColor: string;
  defaultTemplateId: string;
}

export interface SchemaColumnInfo {
  name: string;
  type: string;
  kind: ColumnKind;
}

export interface SchemaTableInfo {
  tableName: string;
  rowCount: number;
  source: 'preloaded' | 'uploaded';
  formatBadge: string;
  loadMs?: number;
  columns: SchemaColumnInfo[];
}

export interface SortState {
  columnIndex: number;
  direction: 'ascending' | 'descending';
}

export interface ChartConfig {
  mode: ChartMode;
  xColumn: string;
  yColumn: string;
  secondaryYColumn: string;
  matrixColumn: string;
  valueColumn: string;
}
