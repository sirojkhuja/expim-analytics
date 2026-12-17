'use strict';
// Ozon adapter: turns a posting list (simplified shape of Ozon Seller API /v3/posting/fbs/list
// with financial_data) into the system's own operations. Only this file knows Ozon's field names.
const v = require('../validate');

function toOperations(payload) {
  const ops = { sales: [], returns: [], lastChangeAt: null };
  for (const posting of payload.result.postings) {
    const date = posting.in_process_at.slice(0, 10);
    posting.products.forEach((item, i) => {
      const fin = (posting.financial_data && posting.financial_data.products[i]) || {};
      const services = fin.item_services || {};
      const externalId = `${posting.posting_number}:${item.offer_id}`;
      ops.sales.push({
        external_id: externalId,
        external_sku: item.offer_id,
        date,
        qty: item.quantity,
        unit_price: v.rubles(item.price),
        expenses: [
          { external_id: `${externalId}:commission`, kind: 'commission', amount: v.rubles(fin.commission_amount || 0) },
          { external_id: `${externalId}:logistics`, kind: 'logistics', amount: v.rubles(services.marketplace_service_item_direct_flow_logistic || 0) },
        ].filter((e) => e.amount > 0),
      });
      if (posting.status === 'returned') {
        ops.returns.push({ external_id: `${externalId}:return`, sale_external_id: externalId, date: (posting.returned_at || posting.in_process_at).slice(0, 10), qty: item.quantity });
      }
    });
    const changed = posting.updated_at || posting.in_process_at;
    if (!ops.lastChangeAt || changed > ops.lastChangeAt) ops.lastChangeAt = changed;
  }
  return ops;
}

module.exports = { code: 'ozon', toOperations };
