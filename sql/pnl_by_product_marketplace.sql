-- P&L за период в разрезе «товар × площадка». Отсюда строятся все цифры дашборда:
-- итоги, таблица по товарам и таблица по площадкам (суммированием этих строк).
-- Каждая часть агрегируется отдельно и только потом соединяется: JOIN продаж с расходами
-- и распределениями FIFO до агрегации размножил бы строки и завысил суммы.
-- Параметры: :from, :to — даты 'YYYY-MM-DD' включительно. Деньги в копейках.
WITH
sold AS (
  SELECT marketplace, product_id,
         SUM(qty)              AS units,
         SUM(qty * unit_price) AS revenue
  FROM sales
  WHERE date BETWEEN :from AND :to
  GROUP BY marketplace, product_id
),
cost AS (
  SELECT s.marketplace, s.product_id, SUM(a.qty * a.unit_cost) AS cogs
  FROM fifo_allocations a
  JOIN sales s ON s.id = a.sale_id
  WHERE s.date BETWEEN :from AND :to
  GROUP BY s.marketplace, s.product_id
),
ret AS (
  SELECT s.marketplace, s.product_id,
         SUM(r.qty)                         AS units,
         SUM(r.qty * s.unit_price)          AS revenue,
         SUM(r.qty * COALESCE(r.unit_cost, 0)) AS cogs
  FROM returns r
  JOIN sales s ON s.id = r.sale_id
  WHERE r.date BETWEEN :from AND :to
  GROUP BY s.marketplace, s.product_id
),
exp AS (
  SELECT marketplace, product_id,
         SUM(CASE WHEN kind = 'commission' THEN amount ELSE 0 END) AS commission,
         SUM(CASE WHEN kind = 'logistics'  THEN amount ELSE 0 END) AS logistics,
         SUM(CASE WHEN kind = 'ads'        THEN amount ELSE 0 END) AS ads,
         SUM(CASE WHEN kind = 'other'      THEN amount ELSE 0 END) AS other
  FROM expenses
  WHERE date BETWEEN :from AND :to
  GROUP BY marketplace, product_id
),
keys AS (
  SELECT marketplace, product_id FROM sold
  UNION SELECT marketplace, product_id FROM ret
  UNION SELECT marketplace, product_id FROM exp
),
pnl AS (
  SELECT k.marketplace, k.product_id,
         COALESCE(sold.units, 0)   - COALESCE(ret.units, 0)   AS units,
         COALESCE(sold.revenue, 0) - COALESCE(ret.revenue, 0) AS revenue,
         COALESCE(cost.cogs, 0)    - COALESCE(ret.cogs, 0)    AS cogs,
         COALESCE(exp.commission, 0) AS commission,
         COALESCE(exp.logistics, 0)  AS logistics,
         COALESCE(exp.ads, 0)        AS ads,
         COALESCE(exp.other, 0)      AS other
  FROM keys k
  LEFT JOIN sold ON sold.marketplace = k.marketplace AND sold.product_id IS k.product_id
  LEFT JOIN cost ON cost.marketplace = k.marketplace AND cost.product_id IS k.product_id
  LEFT JOIN ret  ON ret.marketplace  = k.marketplace AND ret.product_id  IS k.product_id
  LEFT JOIN exp  ON exp.marketplace  = k.marketplace AND exp.product_id  IS k.product_id
)
SELECT pnl.*,
       p.name AS product,
       m.name AS marketplace_name,
       commission + logistics + ads + other                   AS expenses,
       revenue - cogs - (commission + logistics + ads + other) AS profit
FROM pnl
JOIN marketplaces m ON m.code = pnl.marketplace
LEFT JOIN products p ON p.id = pnl.product_id
ORDER BY profit DESC;
