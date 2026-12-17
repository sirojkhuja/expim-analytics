'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { seededDb, read } = require('./helpers');
const { dashboard } = require('../src/reports');
const { importPayload } = require('../src/integrations/import');

// Russian number format uses a no-break space as the thousands separator, hence \s in the patterns
test('task data: the business is in profit and the best product is named', () => {
  const { verdict, signals } = dashboard(seededDb()).status;
  assert.equal(verdict.level, 'good');
  assert.match(verdict.title, /Бизнес в плюсе: заработали 1\s610\s₽/);
  assert.ok(signals.some((s) => s.level === 'good' && /Лучший товар — Товар А/.test(s.title)));
  assert.ok(!signals.some((s) => s.level === 'bad'), 'nothing loses money in the task data');
});

test('after the marketplace import: Wildberries in the red comes first, with its cost share', () => {
  const db = seededDb();
  importPayload(db, 'ozon', read('data/mock/ozon.json'));
  importPayload(db, 'wb', read('data/mock/wb.json'));
  const { signals } = dashboard(db).status;
  assert.equal(signals[0].level, 'bad');
  assert.match(signals[0].title, /Wildberries работает в минус: −10\s₽/);
  assert.match(signals[0].detail, /34,0 % выручки \(у Ozon — 20,0 %\)/);
  assert.ok(signals.some((s) => /1 возврат на 1\s500\s₽/.test(s.title)));
});

test('signals are sorted bad, then warn, then good, and capped at five', () => {
  const db = seededDb();
  importPayload(db, 'wb', read('data/mock/wb.json'));
  const { signals } = dashboard(db).status;
  const rank = { bad: 0, warn: 1, good: 2 };
  assert.ok(signals.length <= 5);
  for (let i = 1; i < signals.length; i++) assert.ok(rank[signals[i - 1].level] <= rank[signals[i].level]);
});

test('an empty period says there were no sales', () => {
  const { verdict } = dashboard(seededDb(), { from: '2026-12-01', to: '2026-12-02' }).status;
  assert.equal(verdict.level, 'warn');
  assert.match(verdict.title, /продаж не было/);
});
