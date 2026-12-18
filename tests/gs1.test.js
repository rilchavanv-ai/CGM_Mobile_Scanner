import test from 'node:test';
import assert from 'node:assert/strict';
import { describeScan, normalizeGtin, parseGs1 } from '../src/gs1.js';

test('parses GS1 human-readable format', () => {
  const res = parseGs1('(01)09501101530003(17)250331(10)AB-123');
  assert.ok(res);
  assert.equal(res.gtin, '09501101530003');
  assert.equal(res.expiry, '2025-03-31');
  assert.equal(res.batch, 'AB-123');
  assert.equal(res.fields.length, 3);
});

test('parses GS1-128 raw element string with FNC1 separators', () => {
  const raw = `01${'09501101530003'}17${'250331'}10AB-123${String.fromCharCode(29)}21SER-9988`;
  const res = parseGs1(raw, { format: 'CODE_128' });
  assert.ok(res);
  assert.equal(res.gtin, '09501101530003');
  assert.equal(res.expiry, '2025-03-31');
  assert.equal(res.batch, 'AB-123');
  assert.equal(res.serial, 'SER-9988');
});

test('handles GS1 expiry day 00 as last day of month', () => {
  const res = parseGs1('(01)09501101530003(17)260200');
  assert.ok(res);
  assert.equal(res.expiry, '2026-02-28');
});

test('returns null for plain QR text payloads', () => {
  assert.equal(parseGs1('https://example.com/product/123', { format: 'QR_CODE' }), null);
  assert.equal(parseGs1('HELLO WORLD', { format: 'CODE_128' }), null);
  assert.equal(parseGs1('', { format: 'QR_CODE' }), null);
});

test('normalizes GTIN-13 to GTIN-14', () => {
  assert.equal(normalizeGtin('4006381333931'), '04006381333931');
  assert.equal(normalizeGtin('40063813339311'), '40063813339311');
  assert.equal(normalizeGtin('abc'), null);
});

test('retail EAN-13 scan produces a GTIN product code', () => {
  const info = describeScan('4006381333931', 'EAN_13');
  assert.ok(info);
  assert.equal(info.isGs1, false);
  assert.equal(info.gtin, '04006381333931');
});

test('description is null for plain text QR', () => {
  assert.equal(describeScan('SCAN-COUNT-TEST', 'QR_CODE'), null);
});
