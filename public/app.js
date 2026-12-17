'use strict';
// Dashboard: reads /api/dashboard, opens /api/explain for any figure, posts new operations.
const $ = (sel) => document.querySelector(sel);
const state = { from: null, to: null, bounds: null, tab: 'sales', formOpen: false, meta: null, data: null, opener: null };

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
// A real minus sign, so a loss reads as a loss and not as a dash
const rub = (k) => (k < 0 ? '−' : '') + (Math.abs(k) / 100).toLocaleString('ru-RU', { maximumFractionDigits: 2 }) + ' ₽';
// Always one decimal, so "4,0 %" sits next to "4,4 %"
const pct = (m) => (m == null ? '—' : (m < 0 ? '−' : '') + Math.abs(m * 100).toLocaleString('ru-RU', { minimumFractionDigits: 1, maximumFractionDigits: 1 }) + ' %');
const dm = (d) => d.slice(8, 10) + '.' + d.slice(5, 7);
const tone = (v) => (v > 0 ? 'pos' : v < 0 ? 'neg' : 'zero');
const KIND = { commission: 'Комиссия', logistics: 'Логистика', ads: 'Реклама', other: 'Прочее' };
const calm = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const phone = () => window.matchMedia('(max-width: 600px)').matches;

async function api(path, body) {
  const res = await fetch(path, body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {});
  const json = await res.json();
  if (!res.ok) throw new Error(json.error || 'Ошибка');
  return json;
}

function toast(text) {
  const t = $('#toast');
  t.textContent = text;
  t.classList.add('show');
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => t.classList.remove('show'), 3500);
}

// ---- table cells ----
// Every cell carries its column name, so a table can turn into cards on a phone.
// On a phone a row shows only its title and its "key" cells; tapping the title shows the rest.

const attrs = (o) => Object.entries(o).filter(([, v]) => v != null && v !== '').map(([k, v]) => `data-${k}="${esc(v)}"`).join(' ');
const td = (label, html, cls = '') => `<td class="${cls}" data-label="${esc(label)}">${html}</td>`;
const num = (label, html, key = false) => td(label, html, 'n' + (key ? ' key' : ''));
const title = (label, html) => td(label, html, 'title');
// A clickable figure: opens its breakdown (mouse, Enter or Space)
const fig = (label, amount, metric, keys = {}, { cls = '', key = false, extra = '' } = {}) =>
  `<td class="n click ${cls} ${key ? 'key' : ''}" tabindex="0" role="button" data-label="${esc(label)}" ${attrs({ metric, ...keys })}>${rub(amount)}${extra}</td>`;
const head = (cols) => `<tr class="head">${cols.map(([t, n]) => `<th class="${n ? 'n' : ''}">${t}</th>`).join('')}</tr>`;
const emptyRow = (text) => `<tr class="empty-row"><td class="muted">${text}</td></tr>`;

// ---- load and render ----

async function load() {
  const q = new URLSearchParams();
  if (state.from) q.set('from', state.from);
  if (state.to) q.set('to', state.to);
  const [data, meta] = await Promise.all([api('/api/dashboard?' + q), api('/api/meta')]);
  Object.assign(state, { data, meta, from: data.period.from, to: data.period.to, bounds: data.period.bounds });
  $('#period').from.value = state.from;
  $('#period').to.value = state.to;
  markPreset();
  render();
}

function markPreset() {
  const b = state.bounds;
  const week = new Date(Date.parse(b.max) - 6 * 864e5).toISOString().slice(0, 10);
  const active = state.to !== b.max ? null : state.from === b.min ? 'all' : state.from === week ? '7' : null;
  document.querySelectorAll('#period [data-preset]').forEach((el) => {
    el.classList.toggle('on', el.dataset.preset === active);
    el.setAttribute('aria-pressed', String(el.dataset.preset === active));
  });
}

function render() {
  const d = state.data;
  renderSummary(d);
  renderKpis(d);
  renderChart(d.daily);
  $('#by-product').innerHTML = pnlTable(d.byProduct, 'Товар', (r) => ({ product_id: r.product_id }), d.totals);
  $('#by-mp').innerHTML = pnlTable(d.byMarketplace, 'Площадка', (r) => ({ marketplace: r.marketplace }), d.totals);
  renderExpenses(d);
  renderStock(d);
  renderOps();
  // the entrance animation plays once; later updates only roll the numbers
  if (document.body.classList.contains('first')) setTimeout(() => document.body.classList.remove('first'), 1200);
}

function renderSummary(d) {
  const t = d.totals;
  const best = d.byProduct.find((r) => r.profit > 0);
  const losers = [...d.byMarketplace, ...d.byProduct].filter((r) => r.profit < 0);
  const topCost = d.expensesByKind[0];
  const topMp = topCost && [...topCost.byMarketplace].sort((a, b) => b.amount - a.amount)[0];
  $('#summary').innerHTML = t.revenue || t.expenses
    ? `С ${dm(d.period.from)} по ${dm(d.period.to)} компания ${t.profit < 0 ? 'потеряла' : 'заработала'} <b>${rub(Math.abs(t.profit))}</b> ${t.profit < 0 ? '' : 'прибыли '}при выручке <b>${rub(t.revenue)}</b> (маржа ${pct(t.margin)}).`
      // the problem first: anything that loses money
      + (losers.length ? ` <b class="neg">В минусе: ${losers.map((r) => `${esc(r.label)} (${rub(r.profit)})`).join(', ')}.</b>` : '')
      + (best ? ` Больше всего прибыли — <b>${esc(best.label)}</b> (${rub(best.profit)}).` : '')
      + (topCost && topCost.total ? ` Крупнейший расход — ${topCost.label.toLowerCase()} (${rub(topCost.total)}${topMp && topMp.amount ? ', из них ' + esc(topMp.label) + ' — ' + rub(topMp.amount) : ''}).` : '')
      + ` В остатках — <b>${rub(t.stock_value)}</b>.`
    : `С ${dm(d.period.from)} по ${dm(d.period.to)} продаж не было. В остатках — <b>${rub(t.stock_value)}</b>.`;
  $('#alerts').innerHTML = d.shortages.map((s) =>
    `<div class="alert">⚠ Продажа ${dm(s.date)} (${esc(s.product)}, ${esc(s.marketplace)}): не хватает ${s.missing_qty} шт. в закупках — себестоимость занижена, пока закупка не внесена.</div>`).join('');
}

// ---- KPI cards: profit leads, every card compares with the previous period of the same length ----

// good: 'up' (more is better), 'down' (less is better) or null (neither)
function delta(cur, prev, good, { points = false } = {}) {
  if (prev == null || cur == null) return '';
  if (!points && prev === 0) return cur === 0 ? '' : '<span class="delta muted">новое</span>';
  const diff = points ? (cur - prev) * 100 : ((cur - prev) / Math.abs(prev)) * 100;
  if (Math.abs(diff) < 0.05) return '<span class="delta muted">= без изменений</span>';
  const up = diff > 0;
  const cls = good == null ? 'muted' : (up === (good === 'up') ? 'good' : 'bad');
  const text = Math.abs(diff).toLocaleString('ru-RU', { maximumFractionDigits: 1 }) + (points ? ' п.п.' : ' %');
  return `<span class="delta ${cls}">${up ? '▲' : '▼'} ${text}</span>`;
}

function renderKpis(d) {
  const t = d.totals;
  const p = d.previous.totals;
  const vs = `к ${dm(d.previous.from)}–${dm(d.previous.to)}`;
  // nothing to compare with: say it once on the profit card instead of "новое" on every card
  const noPrev = !p.revenue && !p.expenses && !p.cogs;
  const dl = (...args) => (noPrev ? '' : delta(...args));
  const more = '<span class="more" aria-hidden="true">подробнее →</span>';
  const card = (label, key, value, hint, deltaHtml) =>
    `<button class="kpi" data-metric="${key}"><div class="label">${label}</div><div class="value" data-key="${key}">${value}</div>
      <div class="hint">${deltaHtml} ${hint}</div>${more}</button>`;
  $('#kpis').innerHTML =
    `<button class="kpi hero hero-${tone(t.profit)}" data-metric="profit">
      <div class="label">Прибыль</div>
      <div class="value" data-key="profit">${rub(t.profit)}</div>
      <div class="hero-row"><span>маржа <b>${pct(t.margin)}</b> ${dl(t.margin, p.margin, 'up', { points: true })}</span>
        <span>${noPrev ? '<span class="muted">нет данных для сравнения</span>' : `${delta(t.profit, p.profit, 'up')} <span class="muted">${vs}</span>`}</span></div>
      <div class="hint">выручка − себестоимость − расходы</div>${more}</button>`
    + card('Выручка', 'revenue', rub(t.revenue), `${t.units} шт.`, dl(t.revenue, p.revenue, 'up'))
    + card('Себестоимость', 'cogs', rub(t.cogs), 'по FIFO, по ценам партий', dl(t.cogs, p.cogs, null))
    + card('Расходы', 'expenses', rub(t.expenses), 'комиссия, логистика, реклама', dl(t.expenses, p.expenses, 'down'))
    + card('Деньги в остатках', 'stock', rub(t.stock_value), `${t.stock_qty} шт. на ${dm(d.period.to)}`, dl(t.stock_value, p.stock_value, null));
  countUpKpis(t);
}

// KPI numbers roll from their previous value to the new one
function countUpKpis(t) {
  const next = { revenue: t.revenue, cogs: t.cogs, expenses: t.expenses, profit: t.profit, stock: t.stock_value };
  const prev = state.prevKpi || Object.fromEntries(Object.keys(next).map((k) => [k, 0]));
  state.prevKpi = next;
  if (calm()) return;
  const start = performance.now();
  const els = [...document.querySelectorAll('#kpis .value')];
  const frame = (now) => {
    const p = Math.min(1, (now - start) / 700);
    const e = 1 - Math.pow(1 - p, 3);
    for (const el of els) {
      const k = el.dataset.key;
      const v = prev[k] + (next[k] - prev[k]) * e;
      // whole rubles while rolling; the exact value lands on the last frame
      el.textContent = rub(p < 1 ? Math.round(v / 100) * 100 : next[k]);
    }
    if (p < 1) requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
}

// ---- tables ----

function pnlTable(rows, name, keyOf, totals) {
  if (!rows.length) return emptyRow('Продаж за период нет');
  const maxProfit = Math.max(...rows.map((r) => Math.abs(r.profit)), 1);
  const body = rows.map((r) => {
    const k = keyOf(r);
    const w = Math.round((Math.abs(r.profit) / maxProfit) * 100);
    // a thin meter under the profit figure; too small to see is not drawn
    const meter = w >= 2 ? `<i class="meter ${tone(r.profit)}" style="width:${w}%"></i>` : '';
    return `<tr>${title(name, esc(r.label))}${num('Шт.', r.units)}${fig('Выручка', r.revenue, 'revenue', k)}${fig('Себестоимость', r.cogs, 'cogs', k)}${fig('Расходы', r.expenses, 'expenses', k)}
      ${fig('Прибыль', r.profit, 'profit', k, { cls: 'profit-cell ' + tone(r.profit), key: true, extra: meter })}
      ${num('Маржа', pct(r.margin), true)}</tr>`;
  }).join('');
  return head([[name], ['Шт.', 1], ['Выручка', 1], ['Себестоимость', 1], ['Расходы', 1], ['Прибыль', 1], ['Маржа', 1]]) + body
    + `<tr class="total">${title('', 'Итого')}${num('Шт.', totals.units)}${num('Выручка', rub(totals.revenue))}${num('Себестоимость', rub(totals.cogs))}${num('Расходы', rub(totals.expenses))}${num('Прибыль', rub(totals.profit), true)}${num('Маржа', pct(totals.margin), true)}</tr>`;
}

// Costs are judged by their share of that marketplace's revenue: a small sum can be the worst problem
function renderExpenses(d) {
  const mps = d.byMarketplace;
  const share = (amount, m) => (m.revenue > 0 ? amount / m.revenue : null);
  const cells = d.expensesByKind.filter((k) => k.total).map((k) => ({
    k,
    byMp: mps.map((m) => {
      const amount = (k.byMarketplace.find((x) => x.marketplace === m.marketplace) || {}).amount || 0;
      return { m, amount, share: share(amount, m) };
    }),
  }));
  const worst = Math.max(...cells.flatMap((c) => c.byMp.map((x) => x.share || 0)), 0);
  const rows = cells.map(({ k, byMp }) => `<tr>${title('Вид', k.label)}${byMp.map((x) =>
    fig(x.m.label, x.amount, 'expenses', { kind: k.kind, marketplace: x.m.marketplace }, {
      cls: x.share && x.share === worst ? 'top-cost' : '',
      extra: x.share != null && x.amount ? `<small class="share">${pct(x.share)} выручки</small>` : '',
    })).join('')}${fig('Всего', k.total, 'expenses', { kind: k.kind }, { key: true })}${num('% выручки', pct(d.totals.revenue ? k.total / d.totals.revenue : null), true)}</tr>`).join('');
  $('#expenses').innerHTML = rows
    ? head([['Вид'], ...mps.map((m) => [esc(m.label), 1]), ['Всего', 1], ['% выручки', 1]]) + rows
      + `<tr class="note"><td colspan="${mps.length + 3}" class="muted">Под суммой — доля от выручки этой площадки. Красным — самая высокая доля.</td></tr>`
    : emptyRow('Расходов за период нет');
}

function renderStock(d) {
  $('#stock-date').textContent = 'на ' + dm(d.period.to);
  const items = d.stock.filter((s) => s.qty > 0);
  if (!items.length) { $('#stock').innerHTML = emptyRow('Остатков нет'); return; }
  const rows = items.map((s) => `<tr>${title('Товар', esc(s.label))}${num('Шт.', s.qty)}${fig('Стоимость', s.value, 'stock', { product_id: s.product_id }, { key: true })}
    ${td('Партии (FIFO)', s.layers.map((l) => `${l.qty} × ${rub(l.unit_cost)}${l.source === 'возврат' ? ' (возврат)' : ' от ' + dm(l.date)}`).join(', '), 'muted')}</tr>`).join('');
  $('#stock').innerHTML = head([['Товар'], ['Шт.', 1], ['Стоимость', 1], ['Партии (FIFO)']]) + rows
    + `<tr class="total">${title('', 'Итого')}${num('Шт.', d.totals.stock_qty)}${num('Стоимость', rub(d.totals.stock_value), true)}<td></td></tr>`;
}

// ---- daily chart: revenue and profit side by side, drawn at the real width ----

function renderChart(days) {
  const box = $('#chart');
  if (!days.length || days.every((d) => !d.revenue && !d.profit)) {
    box.innerHTML = '<div class="empty-chart">Продаж за период нет</div>';
    return;
  }
  const W = Math.max(300, box.clientWidth || 1000);
  const H = W < 600 ? 210 : 250;
  const top = 20, bottom = 26, side = 4;
  const max = Math.max(...days.map((d) => Math.max(d.revenue, d.profit)), 1);
  const min = Math.min(...days.map((d) => Math.min(d.profit, d.revenue)), 0);
  const labelRoom = min < 0 ? 16 : 0; // space under the axis for loss labels
  const y = (v) => top + ((max - v) / (max - min)) * (H - top - bottom - labelRoom);
  const step = (W - side * 2) / days.length;
  const group = Math.min(step * 0.8, 72);
  const bw = (group - 2) / 2; // two bars with a 2px gap
  const every = Math.ceil(days.length / Math.max(1, Math.floor(W / 56)));
  const showValues = bw >= 22;
  const short = (k) => { const r = k / 100; return (r < 0 ? '−' : '') + (Math.abs(r) >= 100000 ? Math.round(Math.abs(r) / 1000).toLocaleString('ru-RU') + ' тыс' : Math.round(Math.abs(r)).toLocaleString('ru-RU')); };
  const y0 = y(0);
  const bar = (cls, x, v) => `<rect class="${cls}${v < 0 ? ' down' : ''}" x="${x}" y="${Math.min(y(v), y0)}" width="${bw}" height="${Math.max(Math.abs(y0 - y(v)), v ? 1 : 0)}" rx="3"/>`;
  const label = (x, v) => (showValues && v ? `<text class="val" x="${x + bw / 2}" y="${v < 0 ? y(v) + 13 : y(v) - 5}">${short(v)}</text>` : '');
  const bars = days.map((d, i) => {
    const x = side + i * step + (step - group) / 2;
    const xp = x + bw + 2;
    const tip = `${dm(d.date)}: выручка ${rub(d.revenue)}, себестоимость ${rub(d.cogs)}, расходы ${rub(d.expenses)}, ${d.profit < 0 ? 'убыток' : 'прибыль'} ${rub(d.profit)}`;
    return `<g class="day-bar" style="--i:${i}" tabindex="0" role="button" aria-label="${tip}" data-metric="profit" data-from="${d.date}" data-to="${d.date}">
      <rect class="hit" x="${side + i * step}" y="0" width="${step}" height="${H}"/>
      ${bar('rev', x, d.revenue)}${bar(d.profit < 0 ? 'neg' : 'pro', xp, d.profit)}
      ${label(x, d.revenue)}${label(xp, d.profit)}
      ${i % every === 0 ? `<text class="day" x="${x + group / 2}" y="${H - 8}">${dm(d.date)}</text>` : ''}
      <title>${tip}</title></g>`;
  }).join('');
  // losses also get a hatch, so they never depend on red vs green alone
  box.innerHTML = `<svg width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="group" aria-label="Выручка и прибыль по дням">
    <defs><pattern id="hatch" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
      <rect class="hatch-bg" width="6" height="6"/><line class="hatch-line" x1="0" y1="0" x2="0" y2="6"/></pattern></defs>
    <line class="axis" x1="0" x2="${W}" y1="${y0}" y2="${y0}"/>${bars}</svg>`;
}

let resizeTimer;
window.addEventListener('resize', () => {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => state.data && renderChart(state.data.daily), 150);
});

// ---- operations: list + add form (folded until asked for) ----

const field = (label, html, cls = '') => `<label class="${cls}">${label}${html}</label>`;
const productSelect = ({ allowNew = false, optional = false } = {}) => `<select name="product" ${optional ? '' : 'required'}>
  ${optional ? '<option value="">— без товара —</option>' : '<option value="" disabled selected>Выберите товар</option>'}
  ${state.meta.products.map((p) => `<option value="${esc(p.name)}">${esc(p.name)}</option>`).join('')}
  ${allowNew ? '<option value="__new__">+ Новый товар…</option>' : ''}</select>`;
const mpSelect = () => `<select name="marketplace">${state.meta.marketplaces.map((m) => `<option value="${m.code}">${esc(m.name)}</option>`).join('')}</select>`;
const dateField = () => field('Дата', `<input type="date" name="date" value="${state.to}" required>`);
const money = (name, required = false) => `<input name="${name}" inputmode="decimal" placeholder="0" ${required ? 'required' : ''}>`;
const qtyField = () => field('Кол-во, шт.', '<input type="number" name="qty" min="1" step="1" required>');

const FORMS = {
  purchases: () => dateField() + field('Товар', productSelect({ allowNew: true }))
    + field('Название нового товара', '<input name="new_name" placeholder="например, Товар В">', 'new-name hidden')
    + qtyField() + field('Цена закупки, ₽', money('unit_cost', true)),
  sales: () => dateField() + field('Площадка', mpSelect()) + field('Товар', productSelect())
    + qtyField() + field('Цена за шт., ₽', money('unit_price', true))
    + field('Комиссия, ₽', money('commission')) + field('Логистика, ₽', money('logistics')) + field('Реклама, ₽', money('ads')),
  returns: () => {
    const open = state.data.operations.sales.filter((s) => s.qty > s.returned);
    if (!open.length) return '<p class="muted">За выбранный период нет продаж, которые можно вернуть.</p>';
    return dateField() + field('Продажа', `<select name="sale_id">${open.map((s) =>
      `<option value="${s.id}">${dm(s.date)} · ${esc(s.marketplace)} · ${esc(s.product)} · можно вернуть ${s.qty - s.returned} шт.</option>`).join('')}</select>`) + qtyField();
  },
  expenses: () => dateField() + field('Площадка', mpSelect())
    + field('Вид', `<select name="kind">${Object.entries(KIND).map(([k, v]) => `<option value="${k}">${v}</option>`).join('')}</select>`)
    + field('Товар', productSelect({ optional: true })) + field('Сумма, ₽', money('amount', true)),
};
const ADD_LABEL = { purchases: 'Добавить закупку', sales: 'Добавить продажу', returns: 'Оформить возврат', expenses: 'Добавить расход' };

function renderOps() {
  const ops = state.data.operations;
  if (!state.formOpen) {
    $('#op-form').innerHTML = `<button class="add-toggle ghost" id="add-open">+ ${ADD_LABEL[state.tab]}</button>`;
  } else {
    const formBody = FORMS[state.tab]();
    const hasFields = formBody.includes('<label');
    $('#op-form').innerHTML = `<form class="op-form" id="add" novalidate>${formBody}
      ${hasFields ? `<button>${ADD_LABEL[state.tab]}</button>` : ''}<button type="button" class="ghost" id="add-close">Отмена</button>
      ${state.tab === 'sales' ? '<p class="avail muted" id="avail"></p>' : ''}
      <p class="form-error" id="form-error" role="alert"></p></form>`;
  }
  const tables = {
    purchases: [[['Дата'], ['Товар'], ['Шт.', 1], ['Цена', 1], ['Сумма', 1]],
      ops.purchases.map((p) => `<tr>${td('Дата', dm(p.date), 'key')}${title('Товар', esc(p.product))}${num('Шт.', p.qty)}${num('Цена', rub(p.unit_cost))}${num('Сумма', rub(p.total), true)}</tr>`)],
    sales: [[['Дата'], ['Площадка'], ['Товар'], ['Шт.', 1], ['Цена', 1], ['Выручка', 1], ['Себестоимость', 1], ['Расходы', 1], ['Прибыль', 1]],
      ops.sales.map((s) => {
        const profit = s.total - s.cogs - s.expenses;
        return `<tr>${td('Дата', dm(s.date), 'key')}${td('Площадка', esc(s.marketplace))}${title('Товар', esc(s.product) + (s.returned ? ` <span class="tag">возврат ${s.returned}</span>` : ''))}${num('Шт.', s.qty)}${num('Цена', rub(s.unit_price))}${num('Выручка', rub(s.total))}${num('Себестоимость', rub(s.cogs))}${num('Расходы', rub(s.expenses))}${td('Прибыль', rub(profit), 'n key ' + tone(profit))}</tr>`;
      })],
    returns: [[['Дата'], ['Площадка'], ['Товар'], ['Шт.', 1], ['Сумма возврата', 1], ['Вернулось на склад по', 1]],
      ops.returns.map((r) => `<tr>${td('Дата', dm(r.date), 'key')}${td('Площадка', esc(r.marketplace))}${title('Товар', esc(r.product))}${num('Шт.', r.qty)}${num('Сумма возврата', rub(r.qty * r.unit_price), true)}${num('На склад по', rub(r.unit_cost || 0))}</tr>`)],
    expenses: [[['Дата'], ['Площадка'], ['Товар'], ['Вид'], ['Сумма', 1]],
      ops.expenses.map((e) => `<tr>${td('Дата', dm(e.date), 'key')}${td('Площадка', esc(e.marketplace))}${td('Товар', esc(e.product || '—'))}${title('Вид', KIND[e.kind])}${num('Сумма', rub(e.amount), true)}</tr>`)],
  };
  const [cols, rows] = tables[state.tab];
  $('#ops').innerHTML = rows.length ? head(cols) + rows.join('') : emptyRow('Операций за период нет');
}

function setForm(open) {
  state.formOpen = open;
  renderOps();
  const first = $('#add select, #add input');
  if (open && first) first.focus();
  else if (!open) $('#add-open').focus();
}

// What a sale on this date can take: shown next to the form, and the quantity is capped by it
async function updateAvailability(form) {
  const out = $('#avail');
  if (!out) return;
  const name = form.product.value;
  if (!name || !form.date.value) { out.textContent = ''; return; }
  try {
    const stock = await api('/api/stock?date=' + form.date.value);
    const row = stock.find((s) => s.label === name);
    const qty = row ? row.qty : 0;
    out.textContent = `В наличии на ${dm(form.date.value)}: ${qty} шт.`;
    out.classList.toggle('warn', qty === 0);
    form.qty.max = Math.max(qty, 1);
  } catch (e) {
    out.textContent = '';
  }
}

document.addEventListener('change', (ev) => {
  const form = ev.target.form;
  if (!form || form.id !== 'add') return;
  if (ev.target.name === 'product' && state.tab === 'purchases') {
    const isNew = ev.target.value === '__new__';
    form.querySelector('.new-name').classList.toggle('hidden', !isNew);
    if (isNew) form.new_name.focus();
  }
  if (state.tab === 'sales' && (ev.target.name === 'product' || ev.target.name === 'date')) updateAvailability(form);
});
document.addEventListener('input', (ev) => {
  if (ev.target.form && ev.target.form.id === 'add') $('#form-error').textContent = '';
});

document.addEventListener('submit', async (ev) => {
  if (ev.target.id !== 'add') return;
  ev.preventDefault();
  const form = ev.target;
  const err = $('#form-error');
  const missing = [...form.querySelectorAll('[required]')].find((el) => !el.value);
  if (missing) {
    err.textContent = `Заполните поле «${missing.closest('label').firstChild.textContent.trim()}»`;
    missing.focus();
    return;
  }
  const body = Object.fromEntries(new FormData(form));
  if (body.product === '__new__') {
    if (!body.new_name || !body.new_name.trim()) { err.textContent = 'Введите название нового товара'; form.new_name.focus(); return; }
    body.product = body.new_name;
    body.new_product = true;
  }
  delete body.new_name;
  const button = form.querySelector('button');
  button.disabled = true;
  try {
    await api('/api/' + state.tab, body);
    // widen the period if the new operation falls outside it, so the change is visible
    if (body.date < state.from) state.from = body.date;
    if (body.date > state.to) state.to = body.date;
    state.formOpen = false;
    await load();
    toast('Сохранено, показатели пересчитаны');
  } catch (e) {
    err.textContent = e.message;
    button.disabled = false;
  }
});

// ---- breakdown drawer ----

async function openExplain(ds, opener) {
  const q = new URLSearchParams({ metric: ds.metric, from: ds.from || state.from, to: ds.to || state.to });
  for (const k of ['product_id', 'marketplace', 'kind']) if (ds[k]) q.set(k, ds[k]);
  const e = await api('/api/explain?' + q);
  const names = { revenue: 'Выручка', cogs: 'Себестоимость', expenses: 'Расходы', profit: 'Прибыль', margin: 'Маржинальность', stock: 'Деньги в остатках' };
  const scope = [ds.product_id && state.meta.products.find((p) => String(p.id) === ds.product_id)?.name,
    ds.marketplace && state.meta.marketplaces.find((m) => m.code === ds.marketplace)?.name, ds.kind && KIND[ds.kind]].filter(Boolean).join(' · ');
  $('#drawer-title').textContent = `${names[e.metric]}${scope ? ' — ' + scope : ''}`;
  const isProfit = e.metric === 'profit' || e.metric === 'margin';
  const revenue = e.sections[0].total;
  // the answer first: the equation, then the operations behind it
  const equation = isProfit
    ? `${rub(revenue)} − ${rub(Math.abs(e.sections[1].total))} − ${rub(Math.abs(e.sections[2].total))} = <b>${rub(e.total)}</b>
       <div class="muted">выручка − себестоимость − расходы · маржа ${pct(revenue ? e.total / revenue : null)}</div>`
    : `Итого <b>${rub(e.total)}</b> <span class="muted">· операций: ${e.sections.reduce((n, s) => n + s.lines.length, 0)}</span>`;
  const period = e.period.from === e.period.to ? dm(e.period.from) : `${dm(e.period.from)}–${dm(e.period.to)}`;
  $('#drawer-body').innerHTML = `<p class="muted">Период ${period}</p><div class="equation">${equation}</div>`
    + e.sections.map((s) => `<h4>${s.title} — ${rub(Math.abs(s.total))}</h4><table class="nums">${s.lines.map((l) =>
      `<tr><td>${dm(l.date)}</td><td>${esc(l.label)}</td><td class="muted formula">${esc(l.formula)}</td><td class="n">${rub(l.amount)}</td></tr>`).join('') || '<tr><td class="muted">нет операций</td></tr>'}</table>`).join('')
    + `<div class="grand"><span>Итого</span><span>${rub(e.total)}</span></div>`;
  state.opener = opener;
  $('#drawer').classList.add('open');
  $('#scrim').classList.add('show');
  $('#drawer-body').classList.remove('enter');
  void $('#drawer-body').offsetWidth;
  $('#drawer-body').classList.add('enter');
  $('#drawer-close').focus();
}

function closeDrawer() {
  if (!$('#drawer').classList.contains('open')) return;
  $('#drawer').classList.remove('open');
  $('#scrim').classList.remove('show');
  if (state.opener && document.contains(state.opener)) state.opener.focus();
}

// ---- events ----

document.addEventListener('click', (ev) => {
  if (ev.target.closest('#add-open')) return setForm(true);
  if (ev.target.closest('#add-close')) return setForm(false);
  // phone: tapping a row's title shows its other columns
  const rowTitle = ev.target.closest('table.stack td.title');
  if (rowTitle && phone()) return rowTitle.parentElement.classList.toggle('open');
  const el = ev.target.closest('[data-metric]');
  if (el) openExplain(el.dataset, el).catch((e) => toast(e.message));
});
document.addEventListener('keydown', (ev) => {
  if (ev.key === 'Escape') return closeDrawer();
  const el = ev.target.closest && ev.target.closest('[data-metric]');
  if (el && el.tagName !== 'BUTTON' && (ev.key === 'Enter' || ev.key === ' ')) {
    ev.preventDefault();
    openExplain(el.dataset, el).catch((e) => toast(e.message));
  }
});
$('#drawer-close').onclick = closeDrawer;
$('#scrim').onclick = closeDrawer;

$('#period').addEventListener('change', (ev) => {
  state.from = ev.currentTarget.from.value;
  state.to = ev.currentTarget.to.value;
  load().catch((e) => toast(e.message));
});
$('#period').addEventListener('click', (ev) => {
  const p = ev.target.dataset.preset;
  if (!p) return;
  state.to = state.bounds.max;
  state.from = p === 'all' ? state.bounds.min : new Date(Date.parse(state.bounds.max) - (Number(p) - 1) * 864e5).toISOString().slice(0, 10);
  load().catch((e) => toast(e.message));
});

$('#tabs').addEventListener('click', (ev) => {
  const tab = ev.target.dataset.tab;
  if (!tab) return;
  state.tab = tab;
  state.formOpen = false;
  document.querySelectorAll('#tabs button').forEach((b) => b.classList.toggle('on', b.dataset.tab === tab));
  renderOps();
  for (const el of [$('#op-form'), $('#ops')]) {
    el.classList.remove('enter');
    void el.offsetWidth;
    el.classList.add('enter');
  }
});

// Demo controls live in a menu; resetting asks first, because it deletes what the user added
$('#reset').onclick = async () => {
  $('#demo').open = false;
  if (!confirm('Удалить все добавленные операции и вернуть тестовые данные из задания?')) return;
  await api('/api/reset', {});
  state.from = state.to = null;
  await load();
  toast('Загружены тестовые данные из задания');
};
$('#import').onclick = async () => {
  $('#demo').open = false;
  try {
    const r = await api('/api/import-demo', {});
    state.from = state.to = null;
    await load();
    const s = (x) => `добавлено ${x.inserted}, обновлено ${x.updated}, без изменений ${x.unchanged}`;
    toast(`Ozon: ${s(r.ozon)}. Wildberries: ${s(r.wb)}.`);
  } catch (e) {
    toast(e.message);
  }
};
document.addEventListener('click', (ev) => {
  if (!ev.target.closest('#demo')) $('#demo').open = false;
});

load().catch((e) => toast(e.message));
