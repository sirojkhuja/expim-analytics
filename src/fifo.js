'use strict';
// Pure FIFO, no database: takes operations, returns which stock layers each sale used.
// A stock layer is a purchase (its own price) or a return (back at the cost it was sold at).
// Inside one day: purchases first, then returns, then sales — goods received that day can be sold that day.

const ORDER = { purchase: 0, return: 1, sale: 2 };

function computeFifo({ purchases = [], sales = [], returns = [] }) {
  const events = [
    ...purchases.map((row) => ({ type: 'purchase', row })),
    ...returns.map((row) => ({ type: 'return', row })),
    ...sales.map((row) => ({ type: 'sale', row })),
  ].sort((a, b) => a.row.date.localeCompare(b.row.date) || ORDER[a.type] - ORDER[b.type] || a.row.id - b.row.id);

  const queues = new Map();
  const queue = (productId) => {
    if (!queues.has(productId)) queues.set(productId, []);
    return queues.get(productId);
  };
  const saleById = new Map(sales.map((s) => [s.id, s]));
  const soldCost = new Map(); // sale id -> { qty, cost } actually taken from stock

  const allocations = [];
  const returnCosts = [];
  const shortages = [];

  for (const { type, row } of events) {
    if (type === 'purchase') {
      queue(row.product_id).push({ purchase_id: row.id, return_id: null, date: row.date, qty: row.qty, unit_cost: row.unit_cost });
    } else if (type === 'sale') {
      const layers = queue(row.product_id);
      let need = row.qty;
      let cost = 0;
      while (need > 0 && layers.length) {
        const layer = layers[0];
        const take = Math.min(need, layer.qty);
        allocations.push({ sale_id: row.id, purchase_id: layer.purchase_id, return_id: layer.return_id, qty: take, unit_cost: layer.unit_cost });
        cost += take * layer.unit_cost;
        layer.qty -= take;
        need -= take;
        if (layer.qty === 0) layers.shift();
      }
      if (need > 0) shortages.push({ sale_id: row.id, missing_qty: need });
      soldCost.set(row.id, { qty: row.qty - need, cost });
    } else {
      const sale = saleById.get(row.sale_id);
      const sold = soldCost.get(row.sale_id);
      // A returned unit goes back to stock at the average cost of the sale it came from
      const unitCost = sold && sold.qty ? Math.round(sold.cost / sold.qty) : 0;
      returnCosts.push({ return_id: row.id, unit_cost: unitCost });
      queue(sale.product_id).push({ purchase_id: null, return_id: row.id, date: row.date, qty: row.qty, unit_cost: unitCost });
    }
  }

  const layers = [];
  for (const [product_id, q] of queues) for (const l of q) layers.push({ product_id, ...l });
  return { allocations, returnCosts, shortages, layers };
}

module.exports = { computeFifo };
