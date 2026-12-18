import test from 'node:test';
import assert from 'node:assert/strict';
import { buildWorkbook, exportFileName, normalizeItems } from '../server/excel.js';
import { readXml, readSharedStrings, cellValue } from './xlsx-helpers.js';

const sample = [
  {
    code: '01095011015300031725033110AB-123',
    format: 'CODE_128',
    quantity: 3,
    firstAt: '2026-01-05T08:15:00.000Z',
    lastAt: '2026-01-05T08:20:00.000Z',
  },
  {
    code: 'https://example.com/p/42',
    format: 'QR_CODE',
    quantity: 1,
    firstAt: '2026-01-05T08:16:30.000Z',
    lastAt: '2026-01-05T08:16:30.000Z',
  },
  {
    code: '4006381333931',
    format: 'EAN_13',
    quantity: 5,
    firstAt: '2026-01-05T08:17:00.000Z',
    lastAt: '2026-01-05T08:17:20.000Z',
  },
];

function parts(buffer) {
  const sheet1 = readXml(buffer, 'xl/worksheets/sheet1.xml');
  const sheet2 = readXml(buffer, 'xl/worksheets/sheet2.xml');
  const strings = readSharedStrings(buffer);
  return { sheet1, sheet2, strings };
}

test('normalizeItems merges duplicate codes and keeps quantity', () => {
  const items = normalizeItems([
    { code: 'ABC123', format: 'QR_CODE', quantity: 2 },
    { code: 'ABC123', format: 'QR_CODE', quantity: 3 },
    { code: '  ', format: 'QR_CODE', quantity: 1 },
    { code: 'XYZ', format: 'CODE_128', quantity: -4 },
  ]);
  assert.equal(items.length, 2);
  assert.equal(items[0].quantity, 5);
  assert.equal(items[1].quantity, 1);
  assert.equal(items[1].format, 'CODE_128');
});

test('workbook contains scanned products, parsed GS1 columns and quantities', () => {
  const { buffer, totalQuantity } = buildWorkbook(sample, { timeZone: 'Asia/Kolkata' });
  assert.equal(totalQuantity, 9);
  const { sheet1, sheet2, strings } = parts(buffer);

  assert.deepEqual(
    ['A1', 'B1', 'C1', 'D1', 'E1', 'F1', 'G1', 'H1'].map((ref) => cellValue(sheet1, strings, ref)),
    [
      'Sr No',
      'Scanned Barcode Data',
      'Symbology',
      'Product Code (GTIN)',
      'Batch / Lot',
      'Expiry Date',
      'Serial',
      'Quantity',
    ],
  );

  // Row 2 = GS1 batch barcode
  assert.equal(cellValue(sheet1, strings, 'B2'), '01095011015300031725033110AB-123');
  assert.equal(cellValue(sheet1, strings, 'C2'), 'CODE_128');
  assert.equal(cellValue(sheet1, strings, 'D2'), '09501101530003');
  assert.equal(cellValue(sheet1, strings, 'E2'), 'AB-123');
  assert.equal(cellValue(sheet1, strings, 'F2'), '2025-03-31');
  assert.equal(cellValue(sheet1, strings, 'H2'), 3);

  // QR row keeps raw payload and quantity
  assert.equal(cellValue(sheet1, strings, 'B3'), 'https://example.com/p/42');
  assert.equal(cellValue(sheet1, strings, 'H3'), 1);

  // Retail EAN row gets a normalized GTIN
  assert.equal(cellValue(sheet1, strings, 'D4'), '04006381333931');
  assert.equal(cellValue(sheet1, strings, 'H4'), 5);

  // Totals row
  assert.equal(cellValue(sheet1, strings, 'A5'), 'TOTAL');
  assert.equal(cellValue(sheet1, strings, 'H5'), 9);

  // Summary sheet carries totals too
  const summary = {};
  for (let r = 2; r <= 8; r += 1) {
    const key = cellValue(sheet2, strings, `A${r}`);
    if (key) summary[key] = cellValue(sheet2, strings, `B${r}`);
  }
  assert.equal(summary['Unique Product Codes'], 3);
  assert.equal(summary['Total Scanned Quantity'], 9);
});

test('workbook package is a valid xlsx zip with expected parts', () => {
  const { buffer } = buildWorkbook(sample, { timeZone: 'UTC' });
  // ZIP local file header signature "PK\x03\x04"
  assert.equal(buffer[0], 0x50);
  assert.equal(buffer[1], 0x4b);
  const files = ['xl/workbook.xml', 'xl/styles.xml', 'xl/sharedStrings.xml'];
  for (const path of files) assert.ok(readXml(buffer, path).length > 0, path);
  assert.match(readXml(buffer, 'xl/workbook.xml'), /name="Scanned Products"/);
  assert.match(readXml(buffer, 'xl/workbook.xml'), /name="Summary"/);
});

test('export file name is timestamped .xlsx', () => {
  const name = exportFileName(new Date(2026, 0, 5, 9, 7));
  assert.match(name, /^Scanned-Products-20260105-0907\.xlsx$/);
});
