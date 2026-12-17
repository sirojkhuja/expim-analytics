'use strict';
// Wildberries adapter: simplified shape of the statistics API /api/v1/supplier/sales.
// saleID starting with "S" is a sale, with "R" a return of the order with the same srid.
// WB withholds its fee from the payout, so priceWithDisc − forPay is booked as commission.
const v = require('../validate');

function toOperations(rows) {
  const ops = { sales: [], returns: [], lastChangeAt: null };
  for (const row of rows) {
    const date = row.date.slice(0, 10);
    if (row.saleID.startsWith('R')) {
      ops.returns.push({ external_id: row.saleID, sale_external_id: row.srid, date, qty: 1 });
    } else {
      const price = v.rubles(row.priceWithDisc);
      const fee = Math.max(0, price - v.rubles(row.forPay));
      ops.sales.push({
        external_id: row.srid,
        external_sku: String(row.nmId),
        date,
        qty: 1, // one WB sales row = one unit
        unit_price: price,
        expenses: fee > 0 ? [{ external_id: `${row.srid}:commission`, kind: 'commission', amount: fee }] : [],
      });
    }
    if (!ops.lastChangeAt || row.lastChangeDate > ops.lastChangeAt) ops.lastChangeAt = row.lastChangeDate;
  }
  return ops;
}

module.exports = { code: 'wb', toOperations };
