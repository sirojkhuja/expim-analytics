'use strict';
// Dashboard: reads /api/dashboard, opens /api/explain for any figure, posts new operations.
const $ = (sel) => document.querySelector(sel);
const state = { from: null, to: null, bounds: null, tab: 'sales', meta: null, data: null };

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const rub = (k) => (k / 100).toLocaleString('ru-RU', { maximumFractionDigits: 2 }) + ' ₽';
const pct = (m) => (m == null ? '—' : (m * 100).toLocaleString('ru-RU', { maximumFractionDigits: 1 }) + ' %');
const dm = (d) => d.slice(8, 10) + '.' + d.slice(5, 7);
const KIND = { commission: 'Комиссия', logistics: 'Логистика', ads: 'Реклама', other: 'Прочее' };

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

// A clickable figure: opens its breakdown
function fig(amount, metric, extra = {}, fmt = rub) {
  const attrs = Object.entries({ metric, ...extra }).map(([k, v]) => `data-${k}="${esc(v)}"`).join(' ');
  return `<td class="n click" ${attrs}>${fmt(amount)}</td>`;
}

async function load() {
  const q = new URLSearchParams();
  if (state.from) q.set('from', state.from);
  if (state.to) q.set('to', state.to);
  const [data, meta] = await Promise.all([api('/api/dashboard?' + q), api('/api/meta')]);
  state.data = data;
  state.meta = meta;
  state.from = data.period.from;
  state.to = data.period.to;
  state.bounds = data.period.bounds;
  $('#period').from.value = state.from;
  $('#period').to.value = state.to;
  render();
}

function render() {
  const d = state.data;
  const t = d.totals;
  const best = d.byProduct[0];
  const topCost = d.expensesByKind[0];
  const topMp = topCost && [...topCost.byMarketplace].sort((a, b) => b.amount - a.amount)[0];
  $('#summary').innerHTML = t.revenue || t.expenses
    ? `С ${dm(d.period.from)} по ${dm(d.period.to)} компания заработала <b>${rub(t.profit)}</b> прибыли с <b>${rub(t.revenue)}</b> выручки (маржа ${pct(t.margin)}).`
      + (best ? ` Больше всего прибыли — <b>${esc(best.label)}</b> (${rub(best.profit)}).` : '')
      + (topCost && topCost.total ? ` Крупнейший расход — ${topCost.label.toLowerCase()} (${rub(topCost.total)}${topMp && topMp.amount ? ', из них ' + esc(topMp.label) + ' — ' + rub(topMp.amount) : ''}).` : '')
      + ` В остатках — <b>${rub(t.stock_value)}</b>.`
    : 'За выбранный период операций нет.';

  $('#alerts').innerHTML = d.shortages.map((s) =>
    `<div class="alert">⚠ Продажа ${dm(s.date)} (${esc(s.product)}, ${esc(s.marketplace)}): не хватает ${s.missing_qty} шт. в поступлениях — себестоимость занижена, пока поступление не внесено.</div>`).join('');

  const kpi = (label, value, metric, hint = '', cls = '') =>
    `<button class="kpi ${cls}" data-metric="${metric}"><div class="label">${label}</div><div class="value" data-key="${metric}">${value}</div><div class="hint">${hint}</div></button>`;
  $('#kpis').innerHTML = [
    kpi('Выручка', rub(t.revenue), 'revenue', `${t.units} шт. продано`),
    kpi('Себестоимость (FIFO)', rub(t.cogs), 'cogs', 'по ценам партий'),
    kpi('Расходы площадок', rub(t.expenses), 'expenses', 'комиссия, логистика, реклама'),
    kpi('Прибыль', rub(t.profit), 'profit', 'выручка − себест. − расходы', t.profit >= 0 ? 'profit' : 'loss'),
    kpi('Маржинальность', pct(t.margin), 'margin', 'прибыль / выручка'),
    kpi('Деньги в остатках', rub(t.stock_value), 'stock', `${t.stock_qty} шт. на ${dm(d.period.to)}`),
  ].join('');

  $('#by-product').innerHTML = pnlTable(d.byProduct, 'Товар', (r) => ({ product_id: r.product_id }), t);
  $('#by-mp').innerHTML = pnlTable(d.byMarketplace, 'Площадка', (r) => ({ marketplace: r.marketplace }), t);
  renderChart(d.daily);
  renderExpenses(d);
  renderStock(d);
  renderOps();
  countUpKpis(t);
  document.querySelectorAll('main .card, #summary, #alerts').forEach(replay);
}

// ---- motion ----

const calm = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

// Restarts the fade-in animation of an element that was just re-rendered
function replay(el) {
  el.classList.remove('enter');
  void el.offsetWidth;
  el.classList.add('enter');
}

// KPI numbers roll from their previous value to the new one
function countUpKpis(t) {
  const next = { revenue: t.revenue, cogs: t.cogs, expenses: t.expenses, profit: t.profit, margin: t.margin ?? 0, stock: t.stock_value };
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
      if (k === 'margin' && t.margin == null) continue;
      const v = prev[k] + (next[k] - prev[k]) * e;
      // whole rubles while rolling; the exact value lands on the last frame
      el.textContent = k === 'margin' ? pct(v) : rub(p < 1 ? Math.round(v / 100) * 100 : next[k]);
    }
    if (p < 1) requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
}

function pnlTable(rows, title, keyOf, totals) {
  if (!rows.length) return '<tr><td class="muted">Нет данных за период</td></tr>';
  const maxProfit = Math.max(...rows.map((r) => Math.abs(r.profit)), 1);
  const body = rows.map((r) => {
    const k = keyOf(r);
    const w = Math.round((Math.abs(r.profit) / maxProfit) * 100);
    return `<tr><td>${esc(r.label)}</td><td class="n">${r.units}</td>${fig(r.revenue, 'revenue', k)}${fig(r.cogs, 'cogs', k)}${fig(r.expenses, 'expenses', k)}
      <td class="n bar click ${r.profit >= 0 ? 'pos' : 'neg'}" data-metric="profit" ${Object.entries(k).map(([a, b]) => `data-${a}="${esc(b)}"`).join(' ')}><i style="width:${w}%"></i><span>${rub(r.profit)}</span></td>
      <td class="n">${pct(r.margin)}</td></tr>`;
  }).join('');
  return `<tr><th>${title}</th><th class="n">Шт.</th><th class="n">Выручка</th><th class="n">Себест.</th><th class="n">Расходы</th><th class="n">Прибыль</th><th class="n">Маржа</th></tr>${body}
    <tr class="total"><td>Итого</td><td class="n">${totals.units}</td><td class="n">${rub(totals.revenue)}</td><td class="n">${rub(totals.cogs)}</td><td class="n">${rub(totals.expenses)}</td><td class="n">${rub(totals.profit)}</td><td class="n">${pct(totals.margin)}</td></tr>`;
}

// Inline SVG bars: revenue (wide, light) with profit (narrow, inside) for every day
function renderChart(days) {
  if (!days.length) { $('#chart').innerHTML = ''; return; }
  const W = 1000, H = 240, top = 22, bottom = 26, left = 8, right = 8;
  const max = Math.max(...days.map((d) => Math.max(d.revenue, d.profit)), 1);
  const min = Math.min(...days.map((d) => d.profit), 0);
  const y = (v) => top + ((max - v) / (max - min)) * (H - top - bottom);
  const step = (W - left - right) / days.length;
  const bw = Math.min(step * 0.7, 60);
  const every = Math.ceil(days.length / 15); // keep date labels readable on long periods
  const short = (k) => { const r = k / 100; return Math.abs(r) >= 100000 ? Math.round(r / 1000).toLocaleString('ru-RU') + ' тыс' : Math.round(r).toLocaleString('ru-RU'); };
  const bars = days.map((d, i) => {
    const x = left + i * step + (step - bw) / 2;
    const y0 = y(0);
    const rev = `<rect class="rev" x="${x}" y="${Math.min(y(d.revenue), y0)}" width="${bw}" height="${Math.abs(y0 - y(d.revenue))}" rx="3"/>`;
    const pw = bw * 0.45;
    const pro = `<rect class="${d.profit < 0 ? 'neg down' : 'pro'}" x="${x + (bw - pw) / 2}" y="${Math.min(y(d.profit), y0)}" width="${pw}" height="${Math.abs(y0 - y(d.profit))}" rx="2"/>`;
    const label = i % every === 0 ? `<text class="day" x="${x + bw / 2}" y="${H - 8}">${dm(d.date)}</text>` : '';
    const value = d.revenue ? `<text class="val" x="${x + bw / 2}" y="${Math.min(y(d.revenue), y0) - 6}">${short(d.revenue)}</text>` : '';
    return `<g class="day-bar" style="--i:${i}" data-metric="profit" data-from="${d.date}" data-to="${d.date}">
      <rect class="hit" x="${left + i * step}" y="0" width="${step}" height="${H}"/>${rev}${pro}${value}${label}
      <title>${dm(d.date)}: выручка ${rub(d.revenue)}, себестоимость ${rub(d.cogs)}, расходы ${rub(d.expenses)}, прибыль ${rub(d.profit)}</title></g>`;
  }).join('');
  $('#chart').innerHTML = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Выручка и прибыль по дням">
    <line class="axis" x1="0" x2="${W}" y1="${y(0)}" y2="${y(0)}"/>${bars}</svg>`;
}

function renderExpenses(d) {
  const mps = d.byMarketplace;
  const all = d.expensesByKind.flatMap((k) => k.byMarketplace.map((m) => m.amount));
  const max = Math.max(...all, 0);
  const rows = d.expensesByKind.filter((k) => k.total).map((k) => `<tr><td>${k.label}</td>${
    mps.map((m) => {
      const a = (k.byMarketplace.find((x) => x.marketplace === m.marketplace) || {}).amount || 0;
      return `<td class="n click ${a && a === max ? 'top-cost' : ''}" data-metric="expenses" data-kind="${k.kind}" data-marketplace="${m.marketplace}">${rub(a)}</td>`;
    }).join('')}${fig(k.total, 'expenses', { kind: k.kind })}<td class="n">${pct(d.totals.revenue ? k.total / d.totals.revenue : null)}</td></tr>`).join('');
  $('#expenses').innerHTML = rows
    ? `<tr><th>Вид</th>${mps.map((m) => `<th class="n">${esc(m.label)}</th>`).join('')}<th class="n">Всего</th><th class="n">% выручки</th></tr>${rows}`
    : '<tr><td class="muted">Нет расходов за период</td></tr>';
}

function renderStock(d) {
  $('#stock-date').textContent = 'на ' + dm(d.period.to);
  const rows = d.stock.map((s) => `<tr><td>${esc(s.label)}</td><td class="n">${s.qty}</td>${fig(s.value, 'stock', { product_id: s.product_id })}
    <td class="muted">${s.layers.map((l) => `${l.qty} × ${rub(l.unit_cost)}${l.source === 'возврат' ? ' (возврат)' : ' от ' + dm(l.date)}`).join(', ') || '—'}</td></tr>`).join('');
  $('#stock').innerHTML = `<tr><th>Товар</th><th class="n">Шт.</th><th class="n">Стоимость</th><th>Партии (FIFO)</th></tr>${rows}
    <tr class="total"><td>Итого</td><td class="n">${d.totals.stock_qty}</td><td class="n">${rub(d.totals.stock_value)}</td><td></td></tr>`;
}

// ---- operations: list + add form ----

const productOptions = () => state.meta.products.map((p) => `<option value="${esc(p.name)}">`).join('');
const mpSelect = () => `<select name="marketplace">${state.meta.marketplaces.map((m) => `<option value="${m.code}">${esc(m.name)}</option>`).join('')}</select>`;
const field = (label, html) => `<label>${label}${html}</label>`;
const today = () => state.to || new Date().toISOString().slice(0, 10);

const FORMS = {
  purchases: () => field('Дата', `<input type="date" name="date" value="${today()}" required>`)
    + field('Товар', `<input name="product" list="plist" required placeholder="новый или существующий">`)
    + field('Кол-во', '<input type="number" name="qty" min="1" step="1" required>')
    + field('Цена закупки, ₽', '<input name="unit_cost" required inputmode="decimal">'),
  sales: () => field('Дата', `<input type="date" name="date" value="${today()}" required>`) + field('Площадка', mpSelect())
    + field('Товар', '<input name="product" list="plist" required>')
    + field('Кол-во', '<input type="number" name="qty" min="1" step="1" required>')
    + field('Цена, ₽', '<input name="unit_price" required inputmode="decimal">')
    + field('Комиссия, ₽', '<input name="commission" inputmode="decimal">')
    + field('Логистика, ₽', '<input name="logistics" inputmode="decimal">')
    + field('Реклама, ₽', '<input name="ads" inputmode="decimal">'),
  returns: () => field('Дата', `<input type="date" name="date" value="${today()}" required>`)
    + field('Продажа', `<select name="sale_id">${state.data.operations.sales.map((s) => `<option value="${s.id}">${dm(s.date)} · ${esc(s.marketplace)} · ${esc(s.product)} · ${s.qty - s.returned} шт.</option>`).join('')}</select>`)
    + field('Кол-во', '<input type="number" name="qty" min="1" step="1" required>'),
  expenses: () => field('Дата', `<input type="date" name="date" value="${today()}" required>`) + field('Площадка', mpSelect())
    + field('Вид', `<select name="kind">${Object.entries(KIND).map(([k, v]) => `<option value="${k}">${v}</option>`).join('')}</select>`)
    + field('Товар (необяз.)', '<input name="product" list="plist">')
    + field('Сумма, ₽', '<input name="amount" required inputmode="decimal">'),
};
const ADD_LABEL = { purchases: 'Добавить поступление', sales: 'Добавить продажу', returns: 'Оформить возврат', expenses: 'Добавить расход' };

function renderOps() {
  const ops = state.data.operations;
  $('#op-form').innerHTML = `<form class="op-form" id="add">${FORMS[state.tab]()}<button>${ADD_LABEL[state.tab]}</button></form><datalist id="plist">${productOptions()}</datalist>`;
  const tables = {
    purchases: ['<th>Дата</th><th>Товар</th><th class="n">Шт.</th><th class="n">Цена</th><th class="n">Сумма</th>',
      ops.purchases.map((p) => `<tr><td>${dm(p.date)}</td><td>${esc(p.product)}</td><td class="n">${p.qty}</td><td class="n">${rub(p.unit_cost)}</td><td class="n">${rub(p.total)}</td></tr>`)],
    sales: ['<th>Дата</th><th>Площадка</th><th>Товар</th><th class="n">Шт.</th><th class="n">Цена</th><th class="n">Выручка</th><th class="n">Себест. FIFO</th><th class="n">Расходы</th><th class="n">Прибыль</th>',
      ops.sales.map((s) => `<tr><td>${dm(s.date)}</td><td>${esc(s.marketplace)}</td><td>${esc(s.product)}${s.returned ? ` <span class="tag">возврат ${s.returned}</span>` : ''}</td><td class="n">${s.qty}</td><td class="n">${rub(s.unit_price)}</td><td class="n">${rub(s.total)}</td><td class="n">${rub(s.cogs)}</td><td class="n">${rub(s.expenses)}</td><td class="n">${rub(s.total - s.cogs - s.expenses)}</td></tr>`)],
    returns: ['<th>Дата</th><th>Площадка</th><th>Товар</th><th class="n">Шт.</th><th class="n">Сумма возврата</th><th class="n">Вернулось на склад по</th>',
      ops.returns.map((r) => `<tr><td>${dm(r.date)}</td><td>${esc(r.marketplace)}</td><td>${esc(r.product)}</td><td class="n">${r.qty}</td><td class="n">${rub(r.qty * r.unit_price)}</td><td class="n">${rub(r.unit_cost || 0)}</td></tr>`)],
    expenses: ['<th>Дата</th><th>Площадка</th><th>Товар</th><th>Вид</th><th class="n">Сумма</th>',
      ops.expenses.map((e) => `<tr><td>${dm(e.date)}</td><td>${esc(e.marketplace)}</td><td>${esc(e.product || '—')}</td><td>${KIND[e.kind]}</td><td class="n">${rub(e.amount)}</td></tr>`)],
  };
  const [head, rows] = tables[state.tab];
  $('#ops').innerHTML = `<tr>${head}</tr>${rows.join('') || '<tr><td class="muted" colspan="9">Нет операций за период</td></tr>'}`;
}

// ---- breakdown drawer ----

async function openExplain(ds) {
  const q = new URLSearchParams({ metric: ds.metric, from: ds.from || state.from, to: ds.to || state.to });
  for (const k of ['product_id', 'marketplace', 'kind']) if (ds[k]) q.set(k, ds[k]);
  const e = await api('/api/explain?' + q);
  const names = { revenue: 'Выручка', cogs: 'Себестоимость по FIFO', expenses: 'Расходы', profit: 'Прибыль', margin: 'Маржинальность', stock: 'Деньги в остатках' };
  const scope = [ds.product_id && state.meta.products.find((p) => String(p.id) === ds.product_id)?.name,
    ds.marketplace && state.meta.marketplaces.find((m) => m.code === ds.marketplace)?.name, ds.kind && KIND[ds.kind]].filter(Boolean).join(' · ');
  $('#drawer-title').textContent = `${names[e.metric]}${scope ? ' — ' + scope : ''}`;
  let grand = `<div class="grand"><span>Итого</span><span>${rub(e.total)}</span></div>`;
  if (e.metric === 'margin') {
    const revenue = e.sections[0].total;
    grand += `<div class="grand"><span>Маржа = ${rub(e.total)} / ${rub(revenue)}</span><span>${pct(revenue ? e.total / revenue : null)}</span></div>`;
  }
  $('#drawer-body').innerHTML = `<p class="muted">Период ${dm(e.period.from)}–${dm(e.period.to)}. Из каких операций сложилась цифра:</p>`
    + e.sections.map((s) => `<h4>${s.title} — ${rub(Math.abs(s.total))}</h4><table class="nums">${s.lines.map((l) =>
      `<tr><td>${dm(l.date)}</td><td>${esc(l.label)}</td><td class="muted">${esc(l.formula)}</td><td class="n">${rub(l.amount)}</td></tr>`).join('') || '<tr><td class="muted">нет операций</td></tr>'}</table>`).join('')
    + grand;
  openDrawer();
}

// ---- events ----

document.addEventListener('click', (ev) => {
  const el = ev.target.closest('[data-metric]');
  if (el) openExplain(el.dataset).catch((e) => toast(e.message));
});
function openDrawer() {
  $('#drawer').classList.add('open');
  $('#scrim').classList.add('show');
  replay($('#drawer-body'));
}
function closeDrawer() {
  $('#drawer').classList.remove('open');
  $('#scrim').classList.remove('show');
}
$('#drawer-close').onclick = closeDrawer;
$('#scrim').onclick = closeDrawer;
document.addEventListener('keydown', (ev) => { if (ev.key === 'Escape') closeDrawer(); });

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
  document.querySelectorAll('#tabs button').forEach((b) => b.classList.toggle('on', b.dataset.tab === tab));
  renderOps();
  replay($('#op-form'));
  replay($('#ops'));
});

document.addEventListener('submit', async (ev) => {
  if (ev.target.id !== 'add') return;
  ev.preventDefault();
  const body = Object.fromEntries(new FormData(ev.target));
  try {
    await api('/api/' + state.tab, body);
    // widen the period if the new operation falls outside it, so the change is visible
    if (body.date < state.from) state.from = body.date;
    if (body.date > state.to) state.to = body.date;
    await load();
    toast('Сохранено, показатели пересчитаны');
  } catch (e) {
    toast(e.message);
  }
});

$('#reset').onclick = async () => {
  await api('/api/reset', {});
  state.from = state.to = null;
  await load();
  toast('Загружены тестовые данные из задания');
};
$('#import').onclick = async () => {
  try {
    const r = await api('/api/import-demo', {});
    state.from = state.to = null;
    await load();
    const s = (x) => `+${x.inserted} новых, ${x.updated} обновлено, ${x.unchanged} без изменений`;
    toast(`Ozon: ${s(r.ozon)}; WB: ${s(r.wb)}`);
  } catch (e) {
    toast(e.message);
  }
};

load().catch((e) => toast(e.message));
