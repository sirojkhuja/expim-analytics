'use strict';
// Status board: turns the dashboard figures into a verdict and a short list of signals
// a director can read in seconds. Pure: input is the dashboard object, no database.
// Levels: 'bad' (act now), 'warn' (look at it), 'good' (going well). Bad first, at most MAX.

const MAX = 5;
const COST_SHARE_WARN = 0.2;  // marketplace costs above 20 % of its revenue
const STOCK_LOW_DAYS = 7;     // stock runs out within a week at the current pace
const STOCK_SLOW_DAYS = 60;   // stock would last more than two months

const rub = (k) => (k < 0 ? '−' : '') + (Math.abs(k) / 100).toLocaleString('ru-RU', { maximumFractionDigits: 2 }) + '\u00a0₽';
const pct = (m) => Math.abs(m * 100).toLocaleString('ru-RU', { minimumFractionDigits: 1, maximumFractionDigits: 1 }) + ' %';
const dm = (d) => d.slice(8, 10) + '.' + d.slice(5, 7);
const days = (from, to) => Math.round((Date.parse(to) - Date.parse(from)) / 864e5) + 1;
const costShare = (m) => (m.revenue > 0 ? m.expenses / m.revenue : null);

function verdict(d) {
  const t = d.totals;
  const p = d.previous.totals;
  const span = `${dm(d.period.from)}–${dm(d.period.to)}`;
  if (!t.revenue && !t.expenses) return { level: 'warn', title: `За ${span} продаж не было`, detail: `В остатках — ${rub(t.stock_value)}` };
  const hasPrev = Boolean(p.revenue || p.expenses || p.cogs);
  let trend = 'прошлый период не с чем сравнить';
  if (hasPrev && p.profit) {
    const change = (t.profit - p.profit) / Math.abs(p.profit);
    trend = `${change >= 0 ? '▲' : '▼'} ${pct(change)} к ${dm(d.previous.from)}–${dm(d.previous.to)}`;
  }
  const margin = t.margin == null ? '' : `маржа ${pct(t.margin)} · `;
  if (t.profit > 0) return { level: 'good', title: `Бизнес в плюсе: заработали ${rub(t.profit)} за ${span}`, detail: margin + trend };
  if (t.profit < 0) return { level: 'bad', title: `Бизнес в минусе: убыток ${rub(t.profit)} за ${span}`, detail: margin + trend };
  return { level: 'warn', title: `Бизнес в ноль за ${span}`, detail: margin + trend };
}

function signals(d) {
  const out = [];
  const mps = d.byMarketplace.filter((m) => m.revenue > 0);
  const others = (m) => mps.filter((x) => x.marketplace !== m.marketplace && costShare(x) != null)
    .map((x) => `у ${x.label} — ${pct(costShare(x))}`).join(', ');

  // 🔴 marketplaces and products that lose money
  for (const m of d.byMarketplace.filter((x) => x.profit < 0)) {
    const share = costShare(m);
    out.push({
      level: 'bad',
      title: `${m.label} работает в минус: ${rub(m.profit)}`,
      detail: share == null ? 'Расходы есть, выручки нет' : `Расходы съедают ${pct(share)} выручки${others(m) ? ` (${others(m)})` : ''}`,
      link: { metric: 'profit', marketplace: m.marketplace },
    });
  }
  for (const p of d.byProduct.filter((x) => x.profit < 0)) {
    out.push({ level: 'bad', title: `${p.label} приносит убыток: ${rub(p.profit)}`, detail: `Выручка ${rub(p.revenue)}, себестоимость ${rub(p.cogs)}, расходы ${rub(p.expenses)}`, link: { metric: 'profit', product_id: p.product_id } });
  }
  // 🔴 sales the stock did not cover: cost is understated until the purchase is entered
  if (d.shortages.length) {
    out.push({ level: 'bad', title: `${d.shortages.length} ${d.shortages.length === 1 ? 'продажа' : 'продаж'} без закупки на складе`, detail: 'Себестоимость занижена, пока закупка не внесена', link: { metric: 'cogs' } });
  }

  // 🟡 expensive marketplaces that still make a profit
  for (const m of mps.filter((x) => x.profit >= 0 && costShare(x) > COST_SHARE_WARN)) {
    out.push({ level: 'warn', title: `Расходы ${m.label} — ${pct(costShare(m))} выручки`, detail: 'Комиссия, логистика и реклама вместе', link: { metric: 'expenses', marketplace: m.marketplace } });
  }
  // 🟡 returns in the period
  const rets = d.operations.returns;
  if (rets.length) {
    const sum = rets.reduce((s, r) => s + r.qty * r.unit_price, 0);
    const what = [...new Set(rets.map((r) => `${r.product}, ${r.marketplace}`))].join('; ');
    out.push({ level: 'warn', title: `${rets.length} ${rets.length === 1 ? 'возврат' : 'возврата'} на ${rub(sum)}`, detail: what, link: { metric: 'revenue' } });
  }
  // 🟡 stock: running out soon, or not selling
  const span = days(d.period.from, d.period.to);
  for (const s of d.stock.filter((x) => x.qty > 0)) {
    const sold = (d.byProduct.find((p) => p.product_id === s.product_id) || {}).units || 0;
    const perDay = sold / span;
    if (perDay <= 0) {
      out.push({ level: 'warn', title: `${s.label} не продавался за период`, detail: `На складе ${s.qty} шт. на ${rub(s.value)}`, link: { metric: 'stock', product_id: s.product_id } });
      continue;
    }
    const left = s.qty / perDay;
    if (left < STOCK_LOW_DAYS) out.push({ level: 'warn', title: `${s.label} закончится примерно через ${Math.max(1, Math.round(left))} дн.`, detail: `Осталось ${s.qty} шт., продаётся ~${perDay.toLocaleString('ru-RU', { maximumFractionDigits: 1 })} шт. в день`, link: { metric: 'stock', product_id: s.product_id } });
    else if (left > STOCK_SLOW_DAYS) out.push({ level: 'warn', title: `${s.label} залежался: запаса на ${Math.round(left)} дн.`, detail: `На складе ${rub(s.value)}`, link: { metric: 'stock', product_id: s.product_id } });
  }

  // 🟢 what goes well
  const best = d.byProduct.find((p) => p.profit > 0);
  if (best) out.push({ level: 'good', title: `Лучший товар — ${best.label}: ${rub(best.profit)} прибыли`, detail: `Маржа ${pct(best.margin)}`, link: { metric: 'profit', product_id: best.product_id } });
  if (mps.length && mps.every((m) => m.profit > 0)) out.push({ level: 'good', title: 'Все площадки прибыльны', detail: mps.map((m) => `${m.label}: ${rub(m.profit)}`).join(', '), link: { metric: 'profit' } });

  const order = { bad: 0, warn: 1, good: 2 };
  const sorted = out.sort((a, b) => order[a.level] - order[b.level]);
  return { verdict: verdict(d), signals: sorted.slice(0, MAX), hidden: Math.max(0, sorted.length - MAX) };
}

module.exports = { signals, COST_SHARE_WARN, STOCK_LOW_DAYS, STOCK_SLOW_DAYS };
