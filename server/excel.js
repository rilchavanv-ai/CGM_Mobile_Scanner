import ExcelJS from 'exceljs';
import { describeScan, normalizeGtin } from '../src/gs1.js';

const MAX_ITEMS = 5000;
const MAX_TEXT = 400;

function clip(value, max = MAX_TEXT) {
  if (value == null) return '';
  const text = String(value).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, ' ').trim();
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

function toPositiveInt(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n < 1) return 1;
  return Math.min(Math.round(n), 1_000_000);
}

function formatTime(value, timeZone) {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return clip(value);
  try {
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone: timeZone || 'UTC',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    }).formatToParts(date);
    const map = Object.fromEntries(parts.map((p) => [p.type, p.value]));
    return `${map.day}-${map.month}-${map.year} ${map.hour}:${map.minute}:${map.second}`;
  } catch {
    return date.toISOString().replace('T', ' ').slice(0, 19);
  }
}

/**
 * Sanitises and de-duplicates client-submitted scan rows.
 */
export function normalizeItems(rawItems) {
  if (!Array.isArray(rawItems)) return [];
  const seen = new Map();
  for (const raw of rawItems.slice(0, MAX_ITEMS)) {
    if (!raw || typeof raw !== 'object') continue;
    const code = clip(raw.code, 512);
    if (!code) continue;
    const format = clip(raw.format, 40).toUpperCase() || 'UNKNOWN';
    const info = describeScan(code, format);
    const quantity = toPositiveInt(raw.quantity);
    const existing = seen.get(code);
    if (existing) {
      existing.quantity += quantity;
      if (raw.lastAt && (!existing.lastAt || raw.lastAt > existing.lastAt)) existing.lastAt = raw.lastAt;
      continue;
    }
    seen.set(code, {
      code,
      format,
      quantity,
      gtin: info?.gtin || normalizeGtin(code) || '',
      batch: info?.batch || '',
      expiry: info?.expiry || '',
      serial: info?.serial || '',
      label: clip(raw.label || '', 120),
      firstAt: raw.firstAt || raw.lastAt || new Date().toISOString(),
      lastAt: raw.lastAt || raw.firstAt || new Date().toISOString(),
    });
  }
  return [...seen.values()];
}

/**
 * Builds the "Scanned Products" Excel workbook.
 * @param {Array} items normalised scan rows
 * @param {{ timeZone?: string, operator?: string }} [meta]
 */
export function buildWorkbook(items, meta = {}) {
  const rows = normalizeItems(items);
  const timeZone = meta.timeZone || 'UTC';
  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'CGM Mobile Scanner';
  workbook.created = new Date();

  const sheet = workbook.addWorksheet('Scanned Products', {
    views: [{ state: 'frozen', ySplit: 1 }],
  });

  sheet.columns = [
    { header: 'Sr No', key: 'sr', width: 8 },
    { header: 'Scanned Barcode Data', key: 'code', width: 34 },
    { header: 'Symbology', key: 'format', width: 16 },
    { header: 'Product Code (GTIN)', key: 'gtin', width: 22 },
    { header: 'Batch / Lot', key: 'batch', width: 18 },
    { header: 'Expiry Date', key: 'expiry', width: 14 },
    { header: 'Serial', key: 'serial', width: 18 },
    { header: 'Quantity', key: 'quantity', width: 12 },
    { header: 'First Scanned', key: 'firstAt', width: 22 },
    { header: 'Last Scanned', key: 'lastAt', width: 22 },
  ];

  const header = sheet.getRow(1);
  header.font = { bold: true, size: 12, color: { argb: 'FFFFFFFF' } };
  header.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF0F7B3E' } };
  header.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
  header.height = 24;

  rows.forEach((item, index) => {
    const row = sheet.addRow({
      sr: index + 1,
      code: item.code,
      format: item.format,
      gtin: item.gtin || '',
      batch: item.batch || '',
      expiry: item.expiry || '',
      serial: item.serial || '',
      quantity: item.quantity,
      firstAt: formatTime(item.firstAt, timeZone),
      lastAt: formatTime(item.lastAt, timeZone),
    });
    row.alignment = { vertical: 'middle' };
    row.getCell('quantity').alignment = { horizontal: 'center', vertical: 'middle' };
    row.getCell('quantity').font = { bold: true };
    row.getCell('sr').alignment = { horizontal: 'center', vertical: 'middle' };
    if (index % 2 === 1) {
      row.eachCell((cell) => {
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF3F8F4' } };
      });
    }
  });

  sheet.autoFilter = { from: 'A1', to: `J${Math.max(rows.length + 1, 1)}` };

  // Totals row
  const totalRow = sheet.addRow({});
  totalRow.getCell('sr').value = 'TOTAL';
  totalRow.getCell('sr').font = { bold: true };
  totalRow.getCell('code').value = `${rows.length} unique product code(s)`;
  totalRow.getCell('code').font = { bold: true };
  totalRow.getCell('quantity').value = rows.reduce((sum, item) => sum + item.quantity, 0);
  totalRow.getCell('quantity').font = { bold: true, color: { argb: 'FF0F7B3E' } };
  totalRow.getCell('quantity').alignment = { horizontal: 'center' };
  totalRow.eachCell((cell) => {
    cell.border = { top: { style: 'thin', color: { argb: 'FF0F7B3E' } } };
  });

  const summary = workbook.addWorksheet('Summary');
  summary.columns = [
    { header: 'Field', key: 'field', width: 30 },
    { header: 'Value', key: 'value', width: 44 },
  ];
  const summaryHeader = summary.getRow(1);
  summaryHeader.font = { bold: true, color: { argb: 'FFFFFFFF' } };
  summaryHeader.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF0F7B3E' } };
  const totalQty = rows.reduce((sum, item) => sum + item.quantity, 0);
  const totalScans = rows.reduce((sum, item) => sum + item.quantity, 0);
  const summaryRows = [
    ['Report', 'Scanned Products & Quantity Report'],
    ['Generated By', 'CGM Mobile Scanner'],
    ['Generated At', formatTime(new Date().toISOString(), timeZone)],
    ['Time Zone', timeZone],
    ['Unique Product Codes', rows.length],
    ['Total Scanned Quantity', totalQty],
    ['Total Scan Events', totalScans],
  ];
  if (meta.operator) summaryRows.push(['Operator', clip(meta.operator, 80)]);
  for (const [field, value] of summaryRows) {
    const row = summary.addRow({ field, value });
    row.getCell('field').font = { bold: true };
  }

  return workbook;
}

export function exportFileName(date = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  const stamp = `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(
    date.getHours(),
  )}${pad(date.getMinutes())}`;
  return `Scanned-Products-${stamp}.xlsx`;
}
