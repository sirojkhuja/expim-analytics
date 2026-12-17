'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { computeFifo } = require('../src/fifo');
const { seededDb, RUB } = require('./helpers');
const { dashboard, explain } = require('../src/reports');
const { addPurchase, addSale, addReturn } = require('../src/ledger');

// Hand calculation for the task's data:
//   05.12 Ozon А 2 шт: 1×800 (партия 01.12) + 1×1000 (партия 03.12) = 1800
//   06.12 WB   А 1 шт: 1×1000                                         = 1000
//   07.12 Ozon Б 2 шт: 2×600                                          = 1200   → себестоимость 4000
//   выручка 3000 + 1500 + 2400 = 6900; расходы 550 + 300 + 440 = 1290; прибыль 1610; маржа 23,3 %
//   остатки: А 1×1000 + Б 3×600 = 2800

test('FIFO and P&L on the task data match the hand calculation', () => {
  const d = dashboard(seededDb());
  assert.equal(d.totals.revenue, 6900 * RUB);
  assert.equal(d.totals.cogs, 4000 * RUB);
  assert.equal(d.totals.expenses, 1290 * RUB);
  assert.equal(d.totals.profit, 1610 * RUB);
  assert.equal(Math.round(d.totals.margin * 1000) / 10, 23.3);

  const a = d.byProduct.find((p) => p.label === 'Товар А');
  assert.deepEqual([a.revenue, a.cogs, a.expenses, a.profit], [4500, 2800, 850, 850].map((x) => x * RUB));
  const ozon = d.byMarketplace.find((m) => m.marketplace === 'ozon');
  assert.equal(ozon.profit, 1410 * RUB);
});

test('stock value is what is left of the FIFO layers', () => {
  const d = dashboard(seededDb());
  assert.equal(d.totals.stock_value, 2800 * RUB);
  const a = d.stock.find((s) => s.label === 'Товар А');
  assert.deepEqual(a.layers.map((l) => [l.qty, l.unit_cost]), [[1, 1000 * RUB]]);
});

test('every figure is the sum of its breakdown lines', () => {
  const db = seededDb();
  const d = dashboard(db);
  for (const metric of ['revenue', 'cogs', 'expenses', 'profit', 'stock']) {
    const key = metric === 'stock' ? 'stock_value' : metric;
    assert.equal(explain(db, { metric }).total, d.totals[key], metric);
  }
});

test('the daily chart adds up to the period totals', () => {
  const d = dashboard(seededDb());
  assert.equal(d.daily.length, 7); // 01.12 .. 07.12, empty days included
  for (const f of ['revenue', 'cogs', 'expenses', 'profit']) assert.equal(d.daily.reduce((s, x) => s + x[f], 0), d.totals[f], f);
  assert.equal(d.daily.find((x) => x.date === '2026-12-05').revenue, 3000 * RUB);
});

test('the previous period has the same length and ends the day before', () => {
  const db = seededDb();
  const d = dashboard(db, { from: '2026-12-06', to: '2026-12-07' });
  assert.deepEqual([d.previous.from, d.previous.to], ['2026-12-04', '2026-12-05']);
  assert.equal(d.previous.totals.revenue, 3000 * RUB); // only the 05.12 sale
});

test('a typo in a product name finds the product instead of creating a second one', () => {
  const db = seededDb();
  assert.throws(() => addPurchase(db, { date: '2026-12-08', product: 'Товар В', qty: 1, unit_cost: 100 }), /не найден/);
  assert.throws(() => addPurchase(db, { date: '2026-12-08', product: 'товар  а', qty: 1, unit_cost: 100, new_product: true }), /уже есть/);
  addPurchase(db, { date: '2026-12-08', product: ' товар  а ', qty: 1, unit_cost: 100 });
  addPurchase(db, { date: '2026-12-08', product: 'Товар В', qty: 1, unit_cost: 100, new_product: true });
  assert.deepEqual(db.prepare('SELECT name FROM products ORDER BY name').all().map((p) => p.name), ['Товар А', 'Товар Б', 'Товар В']);
});

test('a back-dated purchase re-prices the sales after it', () => {
  const db = seededDb();
  addPurchase(db, { date: '2026-11-30', product: 'Товар А', qty: 1, unit_cost: 500 });
  const d = dashboard(db);
  // 05.12: 1×500 + 1×800; 06.12: 1×1000; Б unchanged 1200
  assert.equal(d.totals.cogs, (1300 + 1000 + 1200) * RUB);
  assert.equal(d.stock.find((s) => s.label === 'Товар А').value, 2 * 1000 * RUB);
});

test('a sale without stock is refused and nothing is written', () => {
  const db = seededDb();
  assert.throws(() => addSale(db, { date: '2026-12-08', marketplace: 'wb', product: 'Товар А', qty: 5, unit_price: 1500 }), /Недостаточно остатка/);
  assert.equal(dashboard(db).totals.revenue, 6900 * RUB);
});

test('a return takes back revenue and puts the goods back at their sold cost', () => {
  const db = seededDb();
  const sale = db.prepare("SELECT id FROM sales WHERE marketplace = 'ozon' AND date = '2026-12-05'").get();
  addReturn(db, { sale_id: sale.id, date: '2026-12-08', qty: 1 });
  const d = dashboard(db);
  assert.equal(d.totals.revenue, (6900 - 1500) * RUB);
  assert.equal(d.totals.cogs, (4000 - 900) * RUB); // the sale's average cost was 1800 / 2
  assert.equal(d.totals.stock_value, (2800 + 900) * RUB);
});

test('the period filter counts only operations inside it', () => {
  const d = dashboard(seededDb(), { from: '2026-12-06', to: '2026-12-31' });
  assert.equal(d.totals.revenue, (1500 + 2400) * RUB);
  assert.equal(d.totals.cogs, (1000 + 1200) * RUB);
});

test('goods received and sold on the same day: the purchase is used first', () => {
  const r = computeFifo({
    purchases: [{ id: 1, product_id: 1, date: '2026-12-01', qty: 1, unit_cost: 100 }],
    sales: [{ id: 1, product_id: 1, date: '2026-12-01', qty: 1 }],
  });
  assert.deepEqual(r.shortages, []);
  assert.equal(r.allocations[0].unit_cost, 100);
});
