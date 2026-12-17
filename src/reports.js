'use strict';
// Reads: the dashboard figures and the "where does this number come from" breakdown.
const { readSql } = require('./db');
const { computeFifo } = require('./fifo');
const { signals } = require('./signals');

const PNL_SQL = readSql('pnl_by_product_marketplace.sql');
const KIND_LABEL = { commission: 'Комиссия', logistics: 'Логистика', ads: 'Реклама', other: 'Прочее' };
const MONEY_FIELDS = ['units', 'revenue', 'cogs', 'commission', 'logistics', 'ads', 'other', 'expenses', 'profit'];

function bounds(db) {
  const row = db.prepare(`SELECT MIN(d) AS min, MAX(d) AS max FROM (
    SELECT date AS d FROM purchases UNION ALL SELECT date FROM sales
    UNION ALL SELECT date FROM returns UNION ALL SELECT date FROM expenses)`).get();
  const today = new Date().toISOString().slice(0, 10);
  return { min: row.min || today, max: row.max || today };
}

function period(db, q = {}) {
  const b = bounds(db);
  return { from: q.from || b.min, to: q.to || b.max };
}

function sumRows(rows, key) {
  const out = new Map();
  for (const r of rows) {
    const k = r[key];
    if (!out.has(k)) out.set(k, Object.fromEntries([[key, k], ...MONEY_FIELDS.map((f) => [f, 0])]));
    const acc = out.get(k);
    for (const f of MONEY_FIELDS) acc[f] += r[f];
    acc.label = key === 'product_id' ? r.product : r.marketplace_name;
  }
  return [...out.values()].map(withMargin).sort((a, b) => b.profit - a.profit);
}

function withMargin(r) {
  return { ...r, margin: r.revenue ? r.profit / r.revenue : null };
}

// Stock on a date: FIFO over the operations up to that date; what is left in the queues is the stock
function stockOn(db, date) {
  const purchases = db.prepare('SELECT id, product_id, date, qty, unit_cost FROM purchases WHERE date <= ?').all(date);
  const sales = db.prepare('SELECT id, product_id, date, qty FROM sales WHERE date <= ?').all(date);
  const returns = db.prepare('SELECT id, sale_id, date, qty FROM returns WHERE date <= ?').all(date);
  const { layers } = computeFifo({ purchases, sales, returns });
  const names = new Map(db.prepare('SELECT id, name FROM products').all().map((p) => [p.id, p.name]));
  const byProduct = new Map();
  for (const p of names.keys()) byProduct.set(p, { product_id: p, label: names.get(p), qty: 0, value: 0, layers: [] });
  for (const l of layers) {
    const acc = byProduct.get(l.product_id);
    acc.qty += l.qty;
    acc.value += l.qty * l.unit_cost;
    acc.layers.push({ date: l.date, qty: l.qty, unit_cost: l.unit_cost, source: l.purchase_id ? 'закупка' : 'возврат' });
  }
  return [...byProduct.values()].sort((a, b) => b.value - a.value);
}

const DAY = 864e5;
const iso = (t) => new Date(t).toISOString().slice(0, 10);

function totalsFor(db, from, to) {
  const rows = db.prepare(PNL_SQL).all({ from, to });
  const totals = withMargin(Object.fromEntries(MONEY_FIELDS.map((f) => [f, rows.reduce((s, r) => s + r[f], 0)])));
  const stock = stockOn(db, to);
  totals.stock_value = stock.reduce((s, r) => s + r.value, 0);
  totals.stock_qty = stock.reduce((s, r) => s + r.qty, 0);
  return { rows, totals, stock };
}

// The same number of days right before the period, for the "vs previous period" deltas
function previousPeriod(from, to) {
  const days = Math.round((Date.parse(to) - Date.parse(from)) / DAY) + 1;
  return { from: iso(Date.parse(from) - days * DAY), to: iso(Date.parse(from) - DAY) };
}

function dashboard(db, q = {}) {
  const { from, to } = period(db, q);
  const { rows, totals, stock } = totalsFor(db, from, to);
  const prev = previousPeriod(from, to);
  const previous = { ...prev, totals: totalsFor(db, prev.from, prev.to).totals };

  const expensesByKind = Object.keys(KIND_LABEL).map((kind) => ({
    kind,
    label: KIND_LABEL[kind],
    total: totals[kind],
    byMarketplace: sumRows(rows, 'marketplace').map((m) => ({ marketplace: m.marketplace, label: m.label, amount: m[kind] })),
  })).sort((a, b) => b.total - a.total);

  const shortages = db.prepare(`SELECT sh.sale_id, sh.missing_qty, s.date, s.marketplace, p.name AS product
    FROM shortages sh JOIN sales s ON s.id = sh.sale_id JOIN products p ON p.id = s.product_id ORDER BY s.date`).all();

  const result = {
    period: { from, to, bounds: bounds(db) },
    totals,
    previous,
    byProduct: sumRows(rows, 'product_id'),
    byMarketplace: sumRows(rows, 'marketplace'),
    cells: rows.map(withMargin),
    expensesByKind,
    stock,
    shortages,
    daily: daily(db, from, to),
    operations: operations(db, from, to),
  };
  result.status = signals(result);
  return result;
}

// Day by day: revenue, cost, expenses and profit. Returns count on the day they happen.
// Every day of the period is listed, including days with no operations.
function daily(db, from, to) {
  const days = new Map();
  for (let t = Date.parse(from); t <= Date.parse(to); t += 864e5) {
    const date = new Date(t).toISOString().slice(0, 10);
    days.set(date, { date, revenue: 0, cogs: 0, expenses: 0 });
  }
  const add = (rows, field) => { for (const r of rows) if (days.has(r.date)) days.get(r.date)[field] += r.amount; };
  add(db.prepare('SELECT date, SUM(qty * unit_price) AS amount FROM sales WHERE date BETWEEN ? AND ? GROUP BY date').all(from, to), 'revenue');
  add(db.prepare(`SELECT r.date, -SUM(r.qty * s.unit_price) AS amount FROM returns r JOIN sales s ON s.id = r.sale_id
    WHERE r.date BETWEEN ? AND ? GROUP BY r.date`).all(from, to), 'revenue');
  add(db.prepare(`SELECT s.date, SUM(a.qty * a.unit_cost) AS amount FROM fifo_allocations a JOIN sales s ON s.id = a.sale_id
    WHERE s.date BETWEEN ? AND ? GROUP BY s.date`).all(from, to), 'cogs');
  add(db.prepare('SELECT date, -SUM(qty * COALESCE(unit_cost, 0)) AS amount FROM returns WHERE date BETWEEN ? AND ? GROUP BY date').all(from, to), 'cogs');
  add(db.prepare('SELECT date, SUM(amount) AS amount FROM expenses WHERE date BETWEEN ? AND ? GROUP BY date').all(from, to), 'expenses');
  return [...days.values()].map((d) => ({ ...d, profit: d.revenue - d.cogs - d.expenses }));
}

function operations(db, from, to) {
  return {
    purchases: db.prepare(`SELECT pu.id, pu.date, p.name AS product, pu.qty, pu.unit_cost, pu.qty * pu.unit_cost AS total
      FROM purchases pu JOIN products p ON p.id = pu.product_id WHERE pu.date BETWEEN ? AND ? ORDER BY pu.date, pu.id`).all(from, to),
    sales: db.prepare(`SELECT s.id, s.date, m.name AS marketplace, p.name AS product, s.qty, s.unit_price, s.qty * s.unit_price AS total,
        (SELECT COALESCE(SUM(qty), 0) FROM returns r WHERE r.sale_id = s.id) AS returned,
        (SELECT COALESCE(SUM(a.qty * a.unit_cost), 0) FROM fifo_allocations a WHERE a.sale_id = s.id) AS cogs,
        (SELECT COALESCE(SUM(amount), 0) FROM expenses e WHERE e.sale_id = s.id) AS expenses
      FROM sales s JOIN products p ON p.id = s.product_id JOIN marketplaces m ON m.code = s.marketplace
      WHERE s.date BETWEEN ? AND ? ORDER BY s.date, s.id`).all(from, to),
    returns: db.prepare(`SELECT r.id, r.date, r.sale_id, m.name AS marketplace, p.name AS product, r.qty, s.unit_price, r.unit_cost
      FROM returns r JOIN sales s ON s.id = r.sale_id JOIN products p ON p.id = s.product_id JOIN marketplaces m ON m.code = s.marketplace
      WHERE r.date BETWEEN ? AND ? ORDER BY r.date, r.id`).all(from, to),
    expenses: db.prepare(`SELECT e.id, e.date, m.name AS marketplace, p.name AS product, e.kind, e.amount, e.sale_id
      FROM expenses e JOIN marketplaces m ON m.code = e.marketplace LEFT JOIN products p ON p.id = e.product_id
      WHERE e.date BETWEEN ? AND ? ORDER BY e.date, e.id`).all(from, to),
  };
}

// ---- Breakdown: every figure on the dashboard can be opened down to the operations behind it ----

const rub = (k) => (k / 100).toLocaleString('ru-RU') + '\u00a0₽';
const dm = (d) => d.slice(8, 10) + '.' + d.slice(5, 7);

// node:sqlite refuses named parameters a statement does not use
const noKind = ({ kind, ...rest }) => rest;

function revenueLines(db, filters) {
  const f = noKind(filters);
  const sales = db.prepare(`SELECT s.date, m.name AS mp, p.name AS product, s.qty, s.unit_price FROM sales s
    JOIN products p ON p.id = s.product_id JOIN marketplaces m ON m.code = s.marketplace
    WHERE s.date BETWEEN :from AND :to AND (:pid IS NULL OR s.product_id = :pid) AND (:mp IS NULL OR s.marketplace = :mp)
    ORDER BY s.date, s.id`).all(f);
  const rets = db.prepare(`SELECT r.date, m.name AS mp, p.name AS product, r.qty, s.unit_price, s.date AS sale_date FROM returns r
    JOIN sales s ON s.id = r.sale_id JOIN products p ON p.id = s.product_id JOIN marketplaces m ON m.code = s.marketplace
    WHERE r.date BETWEEN :from AND :to AND (:pid IS NULL OR s.product_id = :pid) AND (:mp IS NULL OR s.marketplace = :mp)
    ORDER BY r.date, r.id`).all(f);
  return [
    ...sales.map((s) => ({ date: s.date, label: `Продажа · ${s.mp} · ${s.product}`, formula: `${s.qty} шт × ${rub(s.unit_price)}`, amount: s.qty * s.unit_price })),
    ...rets.map((r) => ({ date: r.date, label: `Возврат продажи от ${dm(r.sale_date)} · ${r.mp} · ${r.product}`, formula: `−${r.qty} шт × ${rub(r.unit_price)}`, amount: -r.qty * r.unit_price })),
  ];
}

function cogsLines(db, filters) {
  const f = noKind(filters);
  const allocs = db.prepare(`SELECT s.date, m.name AS mp, p.name AS product, a.qty, a.unit_cost,
      pu.date AS layer_date, a.return_id FROM fifo_allocations a
    JOIN sales s ON s.id = a.sale_id JOIN products p ON p.id = s.product_id JOIN marketplaces m ON m.code = s.marketplace
    LEFT JOIN purchases pu ON pu.id = a.purchase_id
    WHERE s.date BETWEEN :from AND :to AND (:pid IS NULL OR s.product_id = :pid) AND (:mp IS NULL OR s.marketplace = :mp)
    ORDER BY s.date, s.id, a.id`).all(f);
  const rets = db.prepare(`SELECT r.date, m.name AS mp, p.name AS product, r.qty, r.unit_cost FROM returns r
    JOIN sales s ON s.id = r.sale_id JOIN products p ON p.id = s.product_id JOIN marketplaces m ON m.code = s.marketplace
    WHERE r.date BETWEEN :from AND :to AND (:pid IS NULL OR s.product_id = :pid) AND (:mp IS NULL OR s.marketplace = :mp)
    ORDER BY r.date, r.id`).all(f);
  return [
    ...allocs.map((a) => ({
      date: a.date,
      label: `Продажа · ${a.mp} · ${a.product} ← ${a.return_id ? 'вернувшийся товар' : 'партия от ' + dm(a.layer_date)}`,
      formula: `${a.qty} шт × ${rub(a.unit_cost)}`,
      amount: a.qty * a.unit_cost,
    })),
    ...rets.map((r) => ({ date: r.date, label: `Возврат на склад · ${r.mp} · ${r.product}`, formula: `−${r.qty} шт × ${rub(r.unit_cost || 0)}`, amount: -r.qty * (r.unit_cost || 0) })),
  ];
}

function expenseLines(db, f) {
  return db.prepare(`SELECT e.date, m.name AS mp, p.name AS product, e.kind, e.amount FROM expenses e
    JOIN marketplaces m ON m.code = e.marketplace LEFT JOIN products p ON p.id = e.product_id
    WHERE e.date BETWEEN :from AND :to AND (:pid IS NULL OR e.product_id = :pid) AND (:mp IS NULL OR e.marketplace = :mp)
      AND (:kind IS NULL OR e.kind = :kind)
    ORDER BY e.date, e.id`).all(f)
    .map((e) => ({ date: e.date, label: `${KIND_LABEL[e.kind]} · ${e.mp} · ${e.product || 'без товара'}`, formula: '', amount: e.amount }));
}

function section(title, lines, sign = 1) {
  return { title, lines, total: sign * lines.reduce((s, l) => s + l.amount, 0) };
}

function explain(db, q = {}) {
  const { from, to } = period(db, q);
  const f = { from, to, pid: q.product_id ? Number(q.product_id) : null, mp: q.marketplace || null, kind: q.kind || null };
  let sections;
  switch (q.metric) {
    case 'revenue': sections = [section('Выручка', revenueLines(db, f))]; break;
    case 'cogs': sections = [section('Себестоимость', cogsLines(db, f))]; break;
    case 'expenses': sections = [section('Расходы', expenseLines(db, f))]; break;
    case 'profit':
    case 'margin':
      sections = [
        section('Выручка', revenueLines(db, f)),
        section('− Себестоимость', cogsLines(db, f), -1),
        section('− Расходы', expenseLines(db, { ...f, kind: null }), -1),
      ];
      break;
    case 'stock': {
      const stock = stockOn(db, to).filter((s) => !f.pid || s.product_id === f.pid);
      const lines = stock.flatMap((s) => s.layers.map((l) => ({
        date: l.date, label: `${s.label} · остаток ${l.source === 'возврат' ? 'вернувшегося товара' : 'партии'}`,
        formula: `${l.qty} шт × ${rub(l.unit_cost)}`, amount: l.qty * l.unit_cost,
      })));
      sections = [section(`Деньги в остатках на ${dm(to)}`, lines)];
      break;
    }
    default:
      throw Object.assign(new Error('Неизвестный показатель'), { status: 400 });
  }
  const total = sections.reduce((s, x) => s + x.total, 0);
  return { metric: q.metric, period: { from, to }, sections, total };
}

// Stock per product on one date: what a new sale on that date can take
function stockAt(db, date) {
  return stockOn(db, date).map(({ product_id, label, qty }) => ({ product_id, label, qty }));
}

module.exports = { dashboard, explain, stockOn, stockAt, bounds, previousPeriod };
