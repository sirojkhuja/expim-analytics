'use strict';
// Writes: purchases, sales, returns, expenses. Every write runs in one transaction with the
// FIFO recalculation, so the stored figures are never out of step with the operations.
const { tx } = require('./db');
const { computeFifo } = require('./fifo');
const v = require('./validate');

const EXPENSE_KINDS = ['commission', 'logistics', 'ads', 'other'];

// Rebuilds the derived tables (fifo_allocations, shortages, returns.unit_cost) from all operations.
// A full rebuild keeps back-dated changes correct; at real volumes it would run per product
// from the earliest changed date (see docs/architecture.md).
function recalc(db) {
  const purchases = db.prepare('SELECT id, product_id, date, qty, unit_cost FROM purchases').all();
  const sales = db.prepare('SELECT id, product_id, date, qty FROM sales').all();
  const returns = db.prepare('SELECT id, sale_id, date, qty FROM returns').all();
  const result = computeFifo({ purchases, sales, returns });

  db.exec('DELETE FROM fifo_allocations; DELETE FROM shortages;');
  const insAlloc = db.prepare('INSERT INTO fifo_allocations (sale_id, purchase_id, return_id, qty, unit_cost) VALUES (?, ?, ?, ?, ?)');
  for (const a of result.allocations) insAlloc.run(a.sale_id, a.purchase_id, a.return_id, a.qty, a.unit_cost);
  const insShort = db.prepare('INSERT INTO shortages (sale_id, missing_qty) VALUES (?, ?)');
  for (const s of result.shortages) insShort.run(s.sale_id, s.missing_qty);
  const updReturn = db.prepare('UPDATE returns SET unit_cost = ? WHERE id = ?');
  for (const r of result.returnCosts) updReturn.run(r.unit_cost, r.return_id);
  return result;
}

function shortageCount(db) {
  return db.prepare('SELECT COUNT(*) AS n FROM shortages').get().n;
}

// A manual entry must not leave any sale without stock; an import may (it is reported instead)
function guardStock(db, before) {
  if (shortageCount(db) > before) {
    throw new v.InputError('Недостаточно остатка: после этой операции часть продаж не покрыта поступлениями');
  }
}

// Product names are compared without case and extra spaces, so a typo like "товар  а"
// finds "Товар А" instead of creating a second product that would split its stock
const nameKey = (s) => s.toLowerCase().replace(/\s+/g, ' ').trim();

function productId(db, name, { create = false } = {}) {
  const clean = name.replace(/\s+/g, ' ').trim();
  const existing = db.prepare('SELECT id, name FROM products').all().find((p) => nameKey(p.name) === nameKey(clean));
  if (existing) {
    if (create && existing.name !== clean) throw new v.InputError(`Такой товар уже есть: «${existing.name}»`);
    return existing.id;
  }
  if (!create) throw new v.InputError(`Товар «${clean}» не найден`);
  return Number(db.prepare('INSERT INTO products (name) VALUES (?)').run(clean).lastInsertRowid);
}

function marketplace(db, code) {
  const row = db.prepare('SELECT code FROM marketplaces WHERE code = ?').get(code);
  if (!row) throw new v.InputError(`Площадка «${code}» не найдена`);
  return row.code;
}

function addPurchase(db, input) {
  const date = v.date(input.date);
  const qty = v.qty(input.qty);
  const unitCost = v.rubles(input.unit_cost, 'Цена закупки');
  const name = v.text(input.product, 'Товар');
  return tx(db, () => {
    // a new product only when asked for explicitly (the form's «+ новый товар»)
    const pid = productId(db, name, { create: input.new_product === true || input.new_product === 'on' });
    const id = Number(db.prepare('INSERT INTO purchases (product_id, date, qty, unit_cost) VALUES (?, ?, ?, ?)').run(pid, date, qty, unitCost).lastInsertRowid);
    recalc(db);
    return { id };
  });
}

function addSale(db, input) {
  const date = v.date(input.date);
  const qty = v.qty(input.qty);
  const unitPrice = v.rubles(input.unit_price, 'Цена продажи');
  const name = v.text(input.product, 'Товар');
  const costs = EXPENSE_KINDS.map((kind) => [kind, v.rubles(input[kind] || 0, `Расход (${kind})`)]);
  return tx(db, () => {
    const mp = marketplace(db, input.marketplace);
    const pid = productId(db, name);
    const before = shortageCount(db);
    const id = Number(db.prepare('INSERT INTO sales (marketplace, external_id, product_id, date, qty, unit_price) VALUES (?, ?, ?, ?, ?, ?)')
      .run(mp, input.external_id ?? null, pid, date, qty, unitPrice).lastInsertRowid);
    const insExp = db.prepare('INSERT INTO expenses (marketplace, product_id, sale_id, date, kind, amount) VALUES (?, ?, ?, ?, ?, ?)');
    for (const [kind, amount] of costs) if (amount > 0) insExp.run(mp, pid, id, date, kind, amount);
    recalc(db);
    guardStock(db, before);
    return { id };
  });
}

function addReturn(db, input) {
  const date = v.date(input.date);
  const qty = v.qty(input.qty);
  const saleId = v.qty(input.sale_id, 'Продажа');
  return tx(db, () => {
    const sale = db.prepare('SELECT id, date, qty FROM sales WHERE id = ?').get(saleId);
    if (!sale) throw new v.InputError('Продажа не найдена');
    if (date < sale.date) throw new v.InputError('Дата возврата раньше даты продажи');
    const returned = db.prepare('SELECT COALESCE(SUM(qty), 0) AS n FROM returns WHERE sale_id = ?').get(saleId).n;
    if (returned + qty > sale.qty) throw new v.InputError(`Можно вернуть не больше ${sale.qty - returned} шт.`);
    const before = shortageCount(db);
    const id = Number(db.prepare('INSERT INTO returns (sale_id, date, qty) VALUES (?, ?, ?)').run(saleId, date, qty).lastInsertRowid);
    recalc(db);
    guardStock(db, before);
    return { id };
  });
}

function addExpense(db, input) {
  const date = v.date(input.date);
  if (!EXPENSE_KINDS.includes(input.kind)) throw new v.InputError('Неизвестный вид расхода');
  const amount = v.rubles(input.amount, 'Сумма', { allowZero: false });
  return tx(db, () => {
    const mp = marketplace(db, input.marketplace);
    const pid = input.product ? productId(db, input.product) : null;
    const id = Number(db.prepare('INSERT INTO expenses (marketplace, product_id, date, kind, amount) VALUES (?, ?, ?, ?, ?)')
      .run(mp, pid, date, input.kind, amount).lastInsertRowid);
    return { id };
  });
}

// Clears everything and loads a seed (rubles, like the task's tables)
function loadSeed(db, seed) {
  tx(db, () => {
    db.exec(`DELETE FROM fifo_allocations; DELETE FROM shortages; DELETE FROM expenses; DELETE FROM returns;
             DELETE FROM sales; DELETE FROM purchases; DELETE FROM product_listings; DELETE FROM products;
             DELETE FROM sync_state; DELETE FROM marketplaces;`);
    const insMp = db.prepare('INSERT INTO marketplaces (code, name) VALUES (?, ?)');
    for (const m of seed.marketplaces) insMp.run(m.code, m.name);
    const insListing = db.prepare('INSERT INTO product_listings (marketplace, external_sku, product_id) VALUES (?, ?, ?)');
    for (const p of seed.products) {
      const pid = productId(db, p.name, { create: true });
      for (const [mp, sku] of Object.entries(p.listings || {})) insListing.run(mp, sku, pid);
    }
  });
  for (const p of seed.purchases) addPurchase(db, p); // products exist already, created above
  for (const s of seed.sales) addSale(db, { ...s, ...s.expenses });
}

module.exports = { recalc, addPurchase, addSale, addReturn, addExpense, loadSeed, productId, EXPENSE_KINDS };
