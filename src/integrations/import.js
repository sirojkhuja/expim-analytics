'use strict';
// Idempotent import of marketplace operations. The key is (marketplace, external_id):
// the same operation loaded twice changes nothing; a changed one (a back-dated correction)
// is updated in place, and FIFO is recalculated in the same transaction.
const { tx } = require('../db');
const { recalc } = require('../ledger');

const ADAPTERS = { ozon: require('./ozon'), wb: require('./wb') };

function importPayload(db, marketplace, payload) {
  const adapter = ADAPTERS[marketplace];
  if (!adapter) throw Object.assign(new Error(`Нет адаптера для «${marketplace}»`), { status: 400 });
  const ops = adapter.toOperations(payload);
  const stats = { inserted: 0, updated: 0, unchanged: 0, unmapped: [], shortages: [] };

  tx(db, () => {
    const listing = db.prepare('SELECT product_id FROM product_listings WHERE marketplace = ? AND external_sku = ?');
    const findSale = db.prepare('SELECT id, product_id, date, qty, unit_price FROM sales WHERE marketplace = ? AND external_id = ?');
    const insSale = db.prepare('INSERT INTO sales (marketplace, external_id, product_id, date, qty, unit_price) VALUES (?, ?, ?, ?, ?, ?)');
    const updSale = db.prepare("UPDATE sales SET product_id = ?, date = ?, qty = ?, unit_price = ?, updated_at = datetime('now') WHERE id = ?");
    const findExp = db.prepare('SELECT id, date, amount FROM expenses WHERE marketplace = ? AND external_id = ?');
    const insExp = db.prepare('INSERT INTO expenses (marketplace, external_id, product_id, sale_id, date, kind, amount) VALUES (?, ?, ?, ?, ?, ?, ?)');
    const updExp = db.prepare('UPDATE expenses SET date = ?, amount = ? WHERE id = ?');
    const findRet = db.prepare('SELECT id, date, qty FROM returns WHERE sale_id = ? AND external_id = ?');
    const insRet = db.prepare('INSERT INTO returns (sale_id, external_id, date, qty) VALUES (?, ?, ?, ?)');
    const updRet = db.prepare('UPDATE returns SET date = ?, qty = ? WHERE id = ?');
    const count = (changed, isNew) => { stats[isNew ? 'inserted' : changed ? 'updated' : 'unchanged'] += 1; };

    for (const s of ops.sales) {
      const map = listing.get(marketplace, s.external_sku);
      if (!map) { stats.unmapped.push(s.external_sku); continue; }
      const old = findSale.get(marketplace, s.external_id);
      let saleId;
      if (!old) {
        saleId = Number(insSale.run(marketplace, s.external_id, map.product_id, s.date, s.qty, s.unit_price).lastInsertRowid);
        count(true, true);
      } else {
        saleId = old.id;
        const changed = old.product_id !== map.product_id || old.date !== s.date || old.qty !== s.qty || old.unit_price !== s.unit_price;
        if (changed) updSale.run(map.product_id, s.date, s.qty, s.unit_price, saleId);
        count(changed, false);
      }
      for (const e of s.expenses) {
        const oldExp = findExp.get(marketplace, e.external_id);
        if (!oldExp) insExp.run(marketplace, e.external_id, map.product_id, saleId, s.date, e.kind, e.amount);
        else if (oldExp.amount !== e.amount || oldExp.date !== s.date) updExp.run(s.date, e.amount, oldExp.id);
      }
    }
    for (const r of ops.returns) {
      const sale = findSale.get(marketplace, r.sale_external_id);
      if (!sale) { stats.unmapped.push(`return of ${r.sale_external_id}`); continue; }
      const old = findRet.get(sale.id, r.external_id);
      if (!old) { insRet.run(sale.id, r.external_id, r.date, r.qty); count(true, true); }
      else {
        const changed = old.date !== r.date || old.qty !== r.qty;
        if (changed) updRet.run(r.date, r.qty, old.id);
        count(changed, false);
      }
    }
    stats.shortages = recalc(db).shortages;
    db.prepare(`INSERT INTO sync_state (marketplace, last_change_at, last_run_at) VALUES (?, ?, datetime('now'))
      ON CONFLICT (marketplace) DO UPDATE SET last_change_at = MAX(COALESCE(last_change_at, ''), excluded.last_change_at), last_run_at = excluded.last_run_at`)
      .run(marketplace, ops.lastChangeAt);
  });
  return stats;
}

module.exports = { importPayload, ADAPTERS };
