'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { seededDb, read, RUB } = require('./helpers');
const { importPayload } = require('../src/integrations/import');
const { dashboard } = require('../src/reports');

test('loading the same marketplace data twice does not double it', () => {
  const db = seededDb();
  const first = importPayload(db, 'wb', read('data/mock/wb.json'));
  const after1 = dashboard(db).totals;
  const second = importPayload(db, 'wb', read('data/mock/wb.json'));
  const after2 = dashboard(db).totals;

  assert.equal(first.inserted, 2); // a sale and its return
  assert.equal(second.inserted, 0);
  assert.equal(second.unchanged, 2);
  assert.deepEqual(after2, after1);
});

test('a back-dated correction from the marketplace updates the stored operation', () => {
  const db = seededDb();
  importPayload(db, 'ozon', read('data/mock/ozon.json'));
  const before = dashboard(db).totals.revenue;

  const corrected = read('data/mock/ozon.json');
  corrected.result.postings[0].products[0].price = '1100.00';
  const stats = importPayload(db, 'ozon', corrected);

  assert.equal(stats.updated, 1);
  assert.equal(dashboard(db).totals.revenue, before - 150 * RUB);
});

test('an unknown marketplace product id is reported, not guessed', () => {
  const db = seededDb();
  const rows = read('data/mock/wb.json').slice(0, 1).map((r) => ({ ...r, nmId: 99999, srid: 'x' }));
  const stats = importPayload(db, 'wb', rows);
  assert.deepEqual(stats.unmapped, ['99999']);
  assert.equal(stats.inserted, 0);
});
