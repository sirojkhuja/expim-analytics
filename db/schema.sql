-- EXPIM: товарный учёт и управленческая аналитика (прототип, SQLite)
-- Деньги хранятся в копейках (INTEGER), даты — 'YYYY-MM-DD'.

CREATE TABLE IF NOT EXISTS marketplaces (
  code TEXT PRIMARY KEY,                  -- 'ozon', 'wb'
  name TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS products (
  id   INTEGER PRIMARY KEY,
  name TEXT NOT NULL UNIQUE
);

-- Один товар — разные идентификаторы на разных площадках
CREATE TABLE IF NOT EXISTS product_listings (
  marketplace  TEXT NOT NULL REFERENCES marketplaces(code),
  external_sku TEXT NOT NULL,             -- offer_id у Ozon, nmId у WB
  product_id   INTEGER NOT NULL REFERENCES products(id),
  PRIMARY KEY (marketplace, external_sku)
);

-- Поступления (партии). Каждая партия — слой FIFO со своей ценой
CREATE TABLE IF NOT EXISTS purchases (
  id         INTEGER PRIMARY KEY,
  product_id INTEGER NOT NULL REFERENCES products(id),
  date       TEXT NOT NULL,
  qty        INTEGER NOT NULL CHECK (qty > 0),
  unit_cost  INTEGER NOT NULL CHECK (unit_cost >= 0),
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS sales (
  id          INTEGER PRIMARY KEY,
  marketplace TEXT NOT NULL REFERENCES marketplaces(code),
  external_id TEXT,                       -- id операции на площадке: ключ идемпотентного импорта
  product_id  INTEGER NOT NULL REFERENCES products(id),
  date        TEXT NOT NULL,
  qty         INTEGER NOT NULL CHECK (qty > 0),
  unit_price  INTEGER NOT NULL CHECK (unit_price >= 0),
  updated_at  TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (marketplace, external_id)
);

CREATE TABLE IF NOT EXISTS returns (
  id          INTEGER PRIMARY KEY,
  sale_id     INTEGER NOT NULL REFERENCES sales(id) ON DELETE CASCADE,
  external_id TEXT,
  date        TEXT NOT NULL,
  qty         INTEGER NOT NULL CHECK (qty > 0),
  unit_cost   INTEGER,                    -- заполняет пересчёт FIFO: себестоимость, по которой товар вернулся на склад
  UNIQUE (sale_id, external_id)
);

CREATE TABLE IF NOT EXISTS expenses (
  id          INTEGER PRIMARY KEY,
  marketplace TEXT NOT NULL REFERENCES marketplaces(code),
  external_id TEXT,
  product_id  INTEGER REFERENCES products(id),
  sale_id     INTEGER REFERENCES sales(id) ON DELETE CASCADE,   -- NULL для расходов, не привязанных к продаже
  date        TEXT NOT NULL,
  kind        TEXT NOT NULL CHECK (kind IN ('commission', 'logistics', 'ads', 'other')),
  amount      INTEGER NOT NULL CHECK (amount >= 0),
  UNIQUE (marketplace, external_id)
);

-- Производные таблицы: целиком строятся пересчётом FIFO, руками не правятся
CREATE TABLE IF NOT EXISTS fifo_allocations (
  id          INTEGER PRIMARY KEY,
  sale_id     INTEGER NOT NULL REFERENCES sales(id) ON DELETE CASCADE,
  purchase_id INTEGER REFERENCES purchases(id) ON DELETE CASCADE,  -- слой из поступления
  return_id   INTEGER REFERENCES returns(id) ON DELETE CASCADE,    -- или слой из возврата
  qty         INTEGER NOT NULL CHECK (qty > 0),
  unit_cost   INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS shortages (
  sale_id     INTEGER PRIMARY KEY REFERENCES sales(id) ON DELETE CASCADE,
  missing_qty INTEGER NOT NULL
);

-- Где остановилась синхронизация с площадкой (для инкрементальной загрузки)
CREATE TABLE IF NOT EXISTS sync_state (
  marketplace    TEXT PRIMARY KEY REFERENCES marketplaces(code),
  last_change_at TEXT,
  last_run_at    TEXT
);

CREATE INDEX IF NOT EXISTS ix_sales_date        ON sales (date);
CREATE INDEX IF NOT EXISTS ix_sales_product     ON sales (product_id, date);
CREATE INDEX IF NOT EXISTS ix_purchases_product ON purchases (product_id, date);
CREATE INDEX IF NOT EXISTS ix_returns_date      ON returns (date);
CREATE INDEX IF NOT EXISTS ix_expenses_date     ON expenses (date);
CREATE INDEX IF NOT EXISTS ix_alloc_sale        ON fifo_allocations (sale_id);
