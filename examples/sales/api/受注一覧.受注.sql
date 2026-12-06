-- 「受注一覧」（SSRS）のデータセット 受注。
-- param: 開始日 date label=受注日（から） default=2025-04-01
-- param: 終了日 date label=受注日（まで） default=today
-- param: 地域 text[] default=all values=受注一覧.地域一覧
SELECT o.order_date AS 受注日, o.order_no AS 受注番号, c.region AS 地域, c.name AS 顧客, p.name AS 商品,
       l.qty AS 数量, l.unit_price AS 単価, l.qty * l.unit_price AS 金額
  FROM orders o
  JOIN order_lines l ON l.order_no = o.order_no
  JOIN customers c ON c.id = o.customer_id
  JOIN products p ON p.id = l.product_id
 WHERE o.order_date >= :開始日
   AND o.order_date <= :終了日
   AND c.region IN (:地域)
 ORDER BY o.order_date, o.order_no, l.line_no
