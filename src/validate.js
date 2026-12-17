'use strict';
// Input checks shared by the API, the seed and the importers. Money in: rubles; money out: kopecks.

class InputError extends Error {
  constructor(message) {
    super(message);
    this.status = 400;
  }
}

function date(value, field = 'Дата') {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || Number.isNaN(Date.parse(value))) {
    throw new InputError(`${field}: нужна дата в формате ГГГГ-ММ-ДД`);
  }
  return value;
}

function qty(value, field = 'Количество') {
  const n = Number(value);
  if (!Number.isInteger(n) || n <= 0) throw new InputError(`${field}: нужно целое число больше нуля`);
  return n;
}

// "1 500", "1500.50", 1500 -> kopecks
function rubles(value, field = 'Сумма', { allowZero = true } = {}) {
  const n = Number(String(value ?? '').replace(/\s/g, '').replace(',', '.'));
  if (!Number.isFinite(n) || n < 0 || (!allowZero && n === 0)) throw new InputError(`${field}: нужна сумма в рублях`);
  return Math.round(n * 100);
}

function text(value, field) {
  const s = String(value ?? '').trim();
  if (!s) throw new InputError(`${field}: обязательное поле`);
  return s;
}

module.exports = { InputError, date, qty, rubles, text };
