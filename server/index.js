import express from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildWorkbook, exportFileName, normalizeItems } from './excel.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const distDir = path.resolve(__dirname, '..', 'dist');

/**
 * Creates the Express application serving the API and the built scanner UI.
 */
export function createApp() {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', true);
  app.use(express.json({ limit: '1mb' }));

  app.get('/api/health', (req, res) => {
    res.json({ ok: true, service: 'cgm-mobile-scanner' });
  });

  // Generates the Excel (.xlsx) file from the scanned products and their quantities.
  app.post('/api/export', async (req, res) => {
    try {
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const items = normalizeItems(body.items);
      if (items.length === 0) {
        return res.status(400).json({ error: 'No scanned products to export.' });
      }
      const meta = {
        timeZone: typeof body.timeZone === 'string' ? body.timeZone.slice(0, 60) : 'UTC',
        operator: typeof body.operator === 'string' ? body.operator : '',
      };
      const workbook = buildWorkbook(items, meta);
      const buffer = await workbook.xlsx.writeBuffer();
      const fileName = exportFileName();
      res.setHeader(
        'Content-Type',
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      );
      res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('X-Export-Rows', String(items.length));
      res.setHeader('X-Export-File', fileName);
      res.send(Buffer.from(buffer));
    } catch (error) {
      console.error('[export] failed:', error?.message || error);
      res.status(500).json({ error: 'Unable to generate the Excel file. Please try again.' });
    }
  });

  // Static assets (hashed bundles are cached, HTML is not, so updates land immediately)
  app.use(
    express.static(distDir, {
      index: false,
      setHeaders(res, filePath) {
        if (filePath.endsWith('index.html') || filePath.endsWith('sw.js')) {
          res.setHeader('Cache-Control', 'no-cache');
        } else if (filePath.includes(`${path.sep}assets${path.sep}`)) {
          res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
        }
      },
    }),
  );

  // Single-page app fallback (Express 5 no longer accepts the bare "*" path pattern).
  app.use((req, res, next) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') return next();
    if (req.path.startsWith('/api/')) return next();
    res.setHeader('Cache-Control', 'no-cache');
    return res.sendFile(path.join(distDir, 'index.html'));
  });

  app.use('/api', (req, res) => {
    res.status(404).json({ error: 'Not found' });
  });

  // Body-parser and other middleware errors (e.g. malformed JSON) return JSON, not HTML.
  app.use((err, req, res, next) => {
    if (res.headersSent) return next(err);
    console.error('[server] error:', err?.message || err);
    const status = Number(err?.status) === 400 ? 400 : 500;
    res.status(status).json({
      error: status === 400 ? 'Invalid request body.' : 'Unexpected server error.',
    });
  });

  return app;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const port = Number(process.env.PORT) || 3000;
  const app = createApp();
  app.listen(port, '0.0.0.0', () => {
    console.log(`CGM Mobile Scanner listening on http://0.0.0.0:${port}`);
  });
}
