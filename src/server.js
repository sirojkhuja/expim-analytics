'use strict';
// HTTP server: JSON API + the static dashboard. No dependencies beyond Node itself.
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { openDb, ROOT } = require('./db');
const ledger = require('./ledger');
const reports = require('./reports');
const { importPayload } = require('./integrations/import');
const { date } = require('./validate');

const PORT = Number(process.env.PORT || 3000);
const PUBLIC = path.join(ROOT, 'public');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8' };
const readJson = (file) => JSON.parse(fs.readFileSync(path.join(ROOT, file), 'utf8'));

const db = openDb();
if (!db.prepare('SELECT COUNT(*) AS n FROM marketplaces').get().n) ledger.loadSeed(db, readJson('data/seed.json'));

const routes = {
  'GET /api/dashboard': (q) => reports.dashboard(db, q),
  'GET /api/explain': (q) => reports.explain(db, q),
  'GET /api/stock': (q) => reports.stockAt(db, q.date ? date(q.date) : reports.bounds(db).max),
  'GET /api/meta': () => ({
    products: db.prepare('SELECT id, name FROM products ORDER BY name').all(),
    marketplaces: db.prepare('SELECT code, name FROM marketplaces ORDER BY name').all(),
    sync: db.prepare('SELECT * FROM sync_state').all(),
  }),
  'POST /api/purchases': (_, body) => ledger.addPurchase(db, body),
  'POST /api/sales': (_, body) => ledger.addSale(db, body),
  'POST /api/returns': (_, body) => ledger.addReturn(db, body),
  'POST /api/expenses': (_, body) => ledger.addExpense(db, body),
  'POST /api/reset': () => (ledger.loadSeed(db, readJson('data/seed.json')), { ok: true }),
  // Demo of the integration layer: loads the mocked Ozon and WB answers (safe to press twice)
  'POST /api/import-demo': () => ({
    ozon: importPayload(db, 'ozon', readJson('data/mock/ozon.json')),
    wb: importPayload(db, 'wb', readJson('data/mock/wb.json')),
  }),
};

function send(res, status, body, type = 'application/json; charset=utf-8') {
  res.writeHead(status, { 'Content-Type': type });
  res.end(type.startsWith('application/json') ? JSON.stringify(body) : body);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', (c) => { data += c; if (data.length > 1e6) req.destroy(); });
    req.on('end', () => { try { resolve(data ? JSON.parse(data) : {}); } catch { reject(Object.assign(new Error('Некорректный JSON'), { status: 400 })); } });
    req.on('error', reject);
  });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const route = routes[`${req.method} ${url.pathname}`];
  try {
    if (route) {
      const body = req.method === 'POST' ? await readBody(req) : null;
      return send(res, 200, route(Object.fromEntries(url.searchParams), body));
    }
    const file = path.normalize(path.join(PUBLIC, url.pathname === '/' ? 'index.html' : url.pathname));
    if (req.method === 'GET' && file.startsWith(PUBLIC) && fs.existsSync(file) && fs.statSync(file).isFile()) {
      return send(res, 200, fs.readFileSync(file), TYPES[path.extname(file)] || 'application/octet-stream');
    }
    send(res, 404, { error: 'Не найдено' });
  } catch (err) {
    send(res, err.status || 500, { error: err.status ? err.message : 'Внутренняя ошибка' });
    if (!err.status) console.error(err);
  }
});

server.listen(PORT, () => console.log(`EXPIM: http://localhost:${PORT}`));
