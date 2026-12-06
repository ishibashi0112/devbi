-- 「受注明細」（SSRS）のデータセット 明細。
-- param: 受注番号 text
SELECT l.line_no AS 行番号, o.order_date AS 受注日, c.name AS 顧客, p.category AS 商品分類, p.name AS 商品,
       l.qty AS 数量, l.unit_price AS 単価, l.qty * l.unit_price AS 金額
  FROM orders o
  JOIN order_lines l ON l.order_no = o.order_no
  JOIN customers c ON c.id = o.customer_id
  JOIN products p ON p.id = l.product_id
 WHERE o.order_no = :受注番号
 ORDER BY l.line_no
