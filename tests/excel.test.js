import test from 'node:test';
import assert from 'node:assert/strict';
import ExcelJS from 'exceljs';
import { buildWorkbook, exportFileName, normalizeItems } from '../server/excel.js';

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

async function readBack(buffer) {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buffer);
  return wb;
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

test('workbook contains scanned products, parsed GS1 columns and quantities', async () => {
  const wb = buildWorkbook(sample, { timeZone: 'Asia/Kolkata' });
  const sheet = wb.getWorksheet('Scanned Products');
  assert.ok(sheet);

  const header = sheet.getRow(1).values;
  assert.deepEqual(header.slice(1, 9), [
    'Sr No',
    'Scanned Barcode Data',
    'Symbology',
    'Product Code (GTIN)',
    'Batch / Lot',
    'Expiry Date',
    'Serial',
    'Quantity',
  ]);

  // Row 2 = first product (GS1 batch barcode)
  assert.equal(sheet.getRow(2).getCell(2).value, '01095011015300031725033110AB-123');
  assert.equal(sheet.getRow(2).getCell(3).value, 'CODE_128');
  assert.equal(sheet.getRow(2).getCell(4).value, '09501101530003');
  assert.equal(sheet.getRow(2).getCell(5).value, 'AB-123');
  assert.equal(sheet.getRow(2).getCell(6).value, '2025-03-31');
  assert.equal(sheet.getRow(2).getCell(8).value, 3);

  // QR row keeps raw payload and quantity
  assert.equal(sheet.getRow(3).getCell(2).value, 'https://example.com/p/42');
  assert.equal(sheet.getRow(3).getCell(8).value, 1);

  // Retail EAN row gets a normalized GTIN
  assert.equal(sheet.getRow(4).getCell(4).value, '04006381333931');
  assert.equal(sheet.getRow(4).getCell(8).value, 5);

  // Totals row
  const totalRow = sheet.getRow(5);
  assert.equal(totalRow.getCell(1).value, 'TOTAL');
  assert.equal(totalRow.getCell(8).value, 9);

  // Summary sheet carries totals too
  const summary = wb.getWorksheet('Summary');
  const values = {};
  summary.eachRow((row) => {
    values[row.getCell(1).value] = row.getCell(2).value;
  });
  assert.equal(values['Unique Product Codes'], 3);
  assert.equal(values['Total Scanned Quantity'], 9);
});

test('workbook survives xlsx serialisation round-trip', async () => {
  const buffer = await buildWorkbook(sample, { timeZone: 'UTC' }).xlsx.writeBuffer();
  const reopened = await readBack(Buffer.from(buffer));
  const sheet = reopened.getWorksheet('Scanned Products');
  assert.equal(sheet.getRow(4).getCell(8).value, 5);
  assert.equal(reopened.worksheets.length, 2);
});

test('export file name is timestamped .xlsx', () => {
  const name = exportFileName(new Date(2026, 0, 5, 9, 7));
  assert.match(name, /^Scanned-Products-20260105-0907\.xlsx$/);
});
