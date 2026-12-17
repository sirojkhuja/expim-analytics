'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const ROOT = path.join(__dirname, '..');
const DEFAULT_FILE = path.join(ROOT, 'data', 'expim.db');

function openDb(file = process.env.EXPIM_DB || DEFAULT_FILE) {
  const db = new DatabaseSync(file);
  db.exec('PRAGMA foreign_keys = ON');
  db.exec(fs.readFileSync(path.join(ROOT, 'db', 'schema.sql'), 'utf8'));
  return db;
}

// Runs fn inside one transaction: everything or nothing is written
function tx(db, fn) {
  db.exec('BEGIN');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

function readSql(name) {
  return fs.readFileSync(path.join(ROOT, 'sql', name), 'utf8');
}

module.exports = { openDb, tx, readSql, ROOT };
