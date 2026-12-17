'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { openDb, ROOT } = require('../src/db');
const { loadSeed } = require('../src/ledger');

const read = (file) => JSON.parse(fs.readFileSync(path.join(ROOT, file), 'utf8'));

// A fresh in-memory database with the task's test data
function seededDb() {
  const db = openDb(':memory:');
  loadSeed(db, read('data/seed.json'));
  return db;
}

const RUB = 100; // amounts are stored in kopecks

module.exports = { seededDb, read, RUB };
