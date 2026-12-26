import type { QueryResultFrame } from '../types/workbench';

function escapeCsvCell(value: number | string | boolean | null | undefined): string {
  if (value === null || value === undefined) return '';
  const text = String(value);
  if (text.includes(',') || text.includes('"') || text.includes('\n') || text.includes('\r')) {
    return `"${text.replace(/"/g, '""')}"`;
  }
  return text;
}

export function serializeResultToCsv(
  frame: QueryResultFrame,
  rowIndices?: ArrayLike<number>,
): string {
  const colCount = frame.columns.length;
  const header = frame.columns.map((c) => escapeCsvCell(c.name)).join(',');
  const totalRows = rowIndices ? rowIndices.length : frame.rowCount;
  const lines = new Array<string>(totalRows + 1);
  lines[0] = header;

  for (let r = 0; r < totalRows; r++) {
    const actualRow = rowIndices ? rowIndices[r] : r;
    const cells = new Array<string>(colCount);
    for (let c = 0; c < colCount; c++) {
      cells[c] = escapeCsvCell(frame.columnData[c][actualRow]);
    }
    lines[r + 1] = cells.join(',');
  }

  return lines.join('\n');
}

export function serializeResultToJson(
  frame: QueryResultFrame,
  rowIndices?: ArrayLike<number>,
): string {
  const colCount = frame.columns.length;
  const totalRows = rowIndices ? rowIndices.length : frame.rowCount;
  const records = new Array<Record<string, number | string | boolean | null>>(totalRows);

  for (let r = 0; r < totalRows; r++) {
    const actualRow = rowIndices ? rowIndices[r] : r;
    const obj: Record<string, number | string | boolean | null> = {};
    for (let c = 0; c < colCount; c++) {
      obj[frame.columns[c].name] = frame.columnData[c][actualRow];
    }
    records[r] = obj;
  }

  return JSON.stringify(records, null, 2);
}

export function triggerFileDownload(
  content: BlobPart,
  filename: string,
  mimeType: string,
): void {
  const blob = content instanceof Blob ? content : new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}
