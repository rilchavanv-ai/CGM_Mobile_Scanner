import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../server/index.js';
import { readXml, readSharedStrings, cellValue } from './xlsx-helpers.js';

const items = [
  { code: 'QR-PRODUCT-001', format: 'QR_CODE', quantity: 4, lastAt: new Date().toISOString() },
  {
    code: '(01)09501101530003(10)LOT7',
    format: 'CODE_128',
    quantity: 2,
    lastAt: new Date().toISOString(),
  },
];

async function startServer() {
  const app = createApp();
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const { port } = server.address();
  return { server, baseUrl: `http://127.0.0.1:${port}` };
}

test('POST /api/export returns a downloadable Excel file with quantities', async () => {
  const { server, baseUrl } = await startServer();
  try {
    const response = await fetch(`${baseUrl}/api/export`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ items, timeZone: 'Asia/Kolkata' }),
    });
    assert.equal(response.status, 200);
    assert.equal(
      response.headers.get('content-type'),
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    );
    assert.match(
      response.headers.get('content-disposition') || '',
      /attachment; filename="Scanned-Products-.*\.xlsx"/,
    );
    assert.equal(response.headers.get('x-export-rows'), '2');

    const buffer = Buffer.from(await response.arrayBuffer());
    const sheet1 = readXml(buffer, 'xl/worksheets/sheet1.xml');
    const strings = readSharedStrings(buffer);
    assert.equal(cellValue(sheet1, strings, 'B2'), 'QR-PRODUCT-001');
    assert.equal(cellValue(sheet1, strings, 'H2'), 4);
    assert.equal(cellValue(sheet1, strings, 'E3'), 'LOT7');
    assert.equal(cellValue(sheet1, strings, 'H4'), 6);
  } finally {
    server.close();
  }
});

test('POST /api/export rejects an empty scan list', async () => {
  const { server, baseUrl } = await startServer();
  try {
    const response = await fetch(`${baseUrl}/api/export`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ items: [] }),
    });
    assert.equal(response.status, 400);
    const body = await response.json();
    assert.match(body.error, /No scanned products/i);
  } finally {
    server.close();
  }
});

test('health endpoint responds', async () => {
  const { server, baseUrl } = await startServer();
  try {
    const response = await fetch(`${baseUrl}/api/health`);
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.ok, true);
  } finally {
    server.close();
  }
});

test('SPA fallback serves the app shell for the root route', async () => {
  const { server, baseUrl } = await startServer();
  try {
    const response = await fetch(`${baseUrl}/`);
    assert.equal(response.status, 200);
    const html = await response.text();
    assert.match(html, /<div id="root">/);
  } finally {
    server.close();
  }
});
