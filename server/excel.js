import { zipSync, strToU8 } from 'fflate';
import { describeScan, normalizeGtin } from '../src/gs1.js';

const MAX_ITEMS = 5000;
const MAX_TEXT = 400;
const MAX_QUANTITY = 1_000_000;

function clip(value, max = MAX_TEXT) {
  if (value == null) return '';
  const text = String(value)
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, ' ')
    .trim();
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

function toPositiveInt(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n < 1) return 1;
  return Math.min(Math.round(n), MAX_QUANTITY);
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

/** Escapes text for XML content and attribute values. */
function esc(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
    .replace(/[\r\n\t]+/g, ' ');
}

function colName(index) {
  let n = index + 1;
  let name = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    name = String.fromCharCode(65 + rem) + name;
    n = Math.floor((n - 1) / 26);
  }
  return name;
}

/**
 * Sanitises and de-duplicates client-submitted scan rows.
 * Duplicate codes are merged and their quantities summed.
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
      existing.quantity = Math.min(MAX_QUANTITY, existing.quantity + quantity);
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
      firstAt: raw.firstAt || raw.lastAt || new Date().toISOString(),
      lastAt: raw.lastAt || raw.firstAt || new Date().toISOString(),
    });
  }
  return [...seen.values()];
}

/** Collects shared strings so text cells share one table (keeps the file small). */
function createSharedStrings() {
  const list = [];
  const index = new Map();
  return {
    add(value) {
      const text = String(value ?? '');
      if (index.has(text)) return index.get(text);
      const id = list.length;
      list.push(text);
      index.set(text, id);
      return id;
    },
    toXml() {
      const items = list.map((text) => `<si><t xml:space="preserve">${esc(text)}</t></si>`).join('');
      return (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
        `<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="${list.length}" uniqueCount="${list.length}">${items}</sst>`
      );
    },
  };
}

function textCell(ref, value, style, strings) {
  return `<c r="${ref}" t="s" s="${style}"><v>${strings.add(value)}</v></c>`;
}

function numberCell(ref, value, style) {
  const n = Number.isFinite(Number(value)) ? Number(value) : 0;
  return `<c r="${ref}" s="${style}"><v>${n}</v></c>`;
}

const CONTENT_TYPES =
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
  '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
  '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
  '<Default Extension="xml" ContentType="application/xml"/>' +
  '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
  '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>' +
  '<Override PartName="/xl/worksheets/sheet2.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>' +
  '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>' +
  '<Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/>' +
  '<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>' +
  '<Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/>' +
  '</Types>';

const ROOT_RELS =
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
  '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
  '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>' +
  '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>' +
  '<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties" Target="docProps/app.xml"/>' +
  '</Relationships>';

const WORKBOOK_XML =
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
  '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
  '<sheets>' +
  '<sheet name="Scanned Products" sheetId="1" r:id="rId1"/>' +
  '<sheet name="Summary" sheetId="2" r:id="rId2"/>' +
  '</sheets>' +
  '</workbook>';

const WORKBOOK_RELS =
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
  '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
  '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>' +
  '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/>' +
  '<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>' +
  '<Relationship Id="rId4" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings" Target="sharedStrings.xml"/>' +
  '</Relationships>';

// Cell styles (indices into cellXfs below):
// 0 default, 1 header, 2 body text, 3 body centered, 4 bold quantity,
// 5 striped text, 6 striped centered, 7 striped bold quantity,
// 8 total label, 9 total quantity.
const STYLES_XML =
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
  '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
  '<fonts count="4">' +
  '<font><sz val="11"/><name val="Calibri"/></font>' +
  '<font><b/><sz val="12"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font>' +
  '<font><b/><sz val="11"/><name val="Calibri"/></font>' +
  '<font><b/><sz val="11"/><color rgb="FF0F7B3E"/><name val="Calibri"/></font>' +
  '</fonts>' +
  '<fills count="5">' +
  '<fill><patternFill patternType="none"/></fill>' +
  '<fill><patternFill patternType="gray125"/></fill>' +
  '<fill><patternFill patternType="solid"><fgColor rgb="FF0F7B3E"/><bgColor indexed="64"/></patternFill></fill>' +
  '<fill><patternFill patternType="solid"><fgColor rgb="FFF3F8F4"/><bgColor indexed="64"/></patternFill></fill>' +
  '<fill><patternFill patternType="solid"><fgColor rgb="FFDDF3E6"/><bgColor indexed="64"/></patternFill></fill>' +
  '</fills>' +
  '<borders count="2">' +
  '<border><left/><right/><top/><bottom/><diagonal/></border>' +
  '<border>' +
  '<left style="thin"><color rgb="FFC9DED2"/></left>' +
  '<right style="thin"><color rgb="FFC9DED2"/></right>' +
  '<top style="thin"><color rgb="FFC9DED2"/></top>' +
  '<bottom style="thin"><color rgb="FFC9DED2"/></bottom>' +
  '<diagonal/></border>' +
  '</borders>' +
  '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
  '<cellXfs count="10">' +
  '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>' +
  '<xf numFmtId="0" fontId="1" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center" wrapText="1"/></xf>' +
  '<xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyBorder="1" applyAlignment="1"><alignment vertical="center" wrapText="1"/></xf>' +
  '<xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf>' +
  '<xf numFmtId="0" fontId="2" fillId="0" borderId="1" xfId="0" applyFont="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf>' +
  '<xf numFmtId="0" fontId="0" fillId="3" borderId="1" xfId="0" applyFill="1" applyBorder="1" applyAlignment="1"><alignment vertical="center" wrapText="1"/></xf>' +
  '<xf numFmtId="0" fontId="0" fillId="3" borderId="1" xfId="0" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf>' +
  '<xf numFmtId="0" fontId="2" fillId="3" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf>' +
  '<xf numFmtId="0" fontId="2" fillId="4" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment vertical="center"/></xf>' +
  '<xf numFmtId="0" fontId="3" fillId="4" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf>' +
  '</cellXfs>' +
  '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>' +
  '</styleSheet>';

function sheetXml({ widths, rows, freezeHeader, autoFilter, tabSelected }) {
  const cols = widths
    .map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`)
    .join('');
  const lastCol = colName(widths.length - 1);
  const lastRow = Math.max(rows.length, 1);
  const pane = freezeHeader
    ? '<pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/>' +
      '<selection pane="bottomLeft" activeCell="A2" sqref="A2"/>'
    : `<selection activeCell="A1" sqref="A1"/>`;
  return (
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
    `<dimension ref="A1:${lastCol}${lastRow}"/>` +
    `<sheetViews><sheetView workbookViewId="0"${tabSelected ? ' tabSelected="1"' : ''}>${pane}</sheetView></sheetViews>` +
    '<sheetFormatPr defaultRowHeight="18"/>' +
    `<cols>${cols}</cols>` +
    `<sheetData>${rows.join('')}</sheetData>` +
    (autoFilter ? `<autoFilter ref="A1:${lastCol}${lastRow}"/>` : '') +
    '<pageMargins left="0.5" right="0.5" top="0.6" bottom="0.6" header="0.3" footer="0.3"/>' +
    '</worksheet>'
  );
}

/**
 * Builds the Scanned Products workbook (as .xlsx bytes) from normalised scan rows.
 * @param {Array} items normalised scan rows
 * @param {{ timeZone?: string, operator?: string }} [meta]
 * @returns {{ buffer: Uint8Array, rows: Array, totalQuantity: number }}
 */
export function buildWorkbook(items, meta = {}) {
  const rows = normalizeItems(items);
  const timeZone = meta.timeZone || 'UTC';
  const strings = createSharedStrings();
  const totalQuantity = rows.reduce((sum, item) => sum + item.quantity, 0);

  const headers = [
    'Sr No',
    'Scanned Barcode Data',
    'Symbology',
    'Product Code (GTIN)',
    'Batch / Lot',
    'Expiry Date',
    'Serial',
    'Quantity',
    'First Scanned',
    'Last Scanned',
  ];
  const widths = [8, 34, 16, 22, 18, 14, 18, 12, 22, 22];

  const sheetRows = [];
  sheetRows.push(
    `<row r="1" ht="26" customHeight="1">${headers
      .map((h, i) => textCell(`${colName(i)}1`, h, 1, strings))
      .join('')}</row>`,
  );

  rows.forEach((item, index) => {
    const r = index + 2;
    const striped = index % 2 === 1;
    const textStyle = striped ? 5 : 2;
    const centerStyle = striped ? 6 : 3;
    const qtyStyle = striped ? 7 : 4;
    sheetRows.push(
      `<row r="${r}">` +
        numberCell(`A${r}`, index + 1, centerStyle) +
        textCell(`B${r}`, item.code, textStyle, strings) +
        textCell(`C${r}`, item.format, centerStyle, strings) +
        textCell(`D${r}`, item.gtin || '', centerStyle, strings) +
        textCell(`E${r}`, item.batch || '', centerStyle, strings) +
        textCell(`F${r}`, item.expiry || '', centerStyle, strings) +
        textCell(`G${r}`, item.serial || '', centerStyle, strings) +
        numberCell(`H${r}`, item.quantity, qtyStyle) +
        textCell(`I${r}`, formatTime(item.firstAt, timeZone), centerStyle, strings) +
        textCell(`J${r}`, formatTime(item.lastAt, timeZone), centerStyle, strings) +
        '</row>',
    );
  });

  const totalRowNumber = rows.length + 2;
  sheetRows.push(
    `<row r="${totalRowNumber}">` +
      textCell(`A${totalRowNumber}`, 'TOTAL', 8, strings) +
      textCell(`B${totalRowNumber}`, `${rows.length} unique product code(s)`, 8, strings) +
      textCell(`C${totalRowNumber}`, '', 8, strings) +
      textCell(`D${totalRowNumber}`, '', 8, strings) +
      textCell(`E${totalRowNumber}`, '', 8, strings) +
      textCell(`F${totalRowNumber}`, '', 8, strings) +
      textCell(`G${totalRowNumber}`, '', 8, strings) +
      numberCell(`H${totalRowNumber}`, totalQuantity, 9) +
      textCell(`I${totalRowNumber}`, '', 8, strings) +
      textCell(`J${totalRowNumber}`, '', 8, strings) +
      '</row>',
  );

  const sheet1 = sheetXml({
    widths,
    rows: sheetRows,
    freezeHeader: true,
    autoFilter: true,
    tabSelected: true,
  });

  // ---- Summary sheet ----
  const summaryRowsData = [
    ['Report', 'Scanned Products & Quantity Report'],
    ['Generated By', 'CGM Mobile Scanner'],
    ['Generated At', formatTime(new Date().toISOString(), timeZone)],
    ['Time Zone', timeZone],
    ['Unique Product Codes', rows.length],
    ['Total Scanned Quantity', totalQuantity],
    ['Total Scan Events', totalQuantity],
  ];
  if (meta.operator) summaryRowsData.push(['Operator', clip(meta.operator, 80)]);

  const summaryRows = [];
  summaryRows.push(
    `<row r="1" ht="24" customHeight="1">${textCell('A1', 'Field', 1, strings)}${textCell(
      'B1',
      'Value',
      1,
      strings,
    )}</row>`,
  );
  summaryRowsData.forEach(([field, value], index) => {
    const r = index + 2;
    const labelCell = textCell(`A${r}`, field, 8, strings);
    const valueCell =
      typeof value === 'number' ? numberCell(`B${r}`, value, 9) : textCell(`B${r}`, value, 2, strings);
    summaryRows.push(`<row r="${r}">${labelCell}${valueCell}</row>`);
  });
  const sheet2 = sheetXml({ widths: [30, 44], rows: summaryRows, freezeHeader: true });

  const coreXml =
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" ' +
    'xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" ' +
    'xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">' +
    '<dc:creator>CGM Mobile Scanner</dc:creator>' +
    '<cp:lastModifiedBy>CGM Mobile Scanner</cp:lastModifiedBy>' +
    `<dcterms:created xsi:type="dcterms:W3CDTF">${new Date().toISOString().replace(/\.\d+Z$/, 'Z')}</dcterms:created>` +
    '</cp:coreProperties>';

  const appXml =
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties">' +
    '<Application>CGM Mobile Scanner</Application>' +
    '</Properties>';

  const files = {
    '[Content_Types].xml': strToU8(CONTENT_TYPES),
    '_rels/.rels': strToU8(ROOT_RELS),
    'docProps/core.xml': strToU8(coreXml),
    'docProps/app.xml': strToU8(appXml),
    'xl/workbook.xml': strToU8(WORKBOOK_XML),
    'xl/_rels/workbook.xml.rels': strToU8(WORKBOOK_RELS),
    'xl/styles.xml': strToU8(STYLES_XML),
    'xl/sharedStrings.xml': strToU8(strings.toXml()),
    'xl/worksheets/sheet1.xml': strToU8(sheet1),
    'xl/worksheets/sheet2.xml': strToU8(sheet2),
  };

  const zipped = zipSync(files, { level: 6, mtime: new Date() });
  return { buffer: zipped, rows, totalQuantity };
}

export function exportFileName(date = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  const stamp = `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(
    date.getHours(),
  )}${pad(date.getMinutes())}`;
  return `Scanned-Products-${stamp}.xlsx`;
}
