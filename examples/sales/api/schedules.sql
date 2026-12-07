-- 担当者ごとの予定（訪問・作業・社内・出張・休み）。1 行 = 1 つの予定。予定表のタイル（dashboards/schedule.dash.json）が、
-- 出している期間の最初の日を from に、最後の日の次の日を until に入れて読む（‹ 今日 › と 1週・2週・月で変わる）。
-- 人の表から LEFT JOIN するので、期間に予定のない人も 1 行（開始が NULL）で出る。課は空ならすべて。
-- 担当者ID と版は、予定表から足す・直す・消す（actions/schedule_*.sql）ときに使う（予定表には出さない）。
-- param: from date label=期間（から） default=today hidden
-- param: until date label=期間（の次の日） default=today+7 hidden
-- param: section text label=課 optional values=sections
SELECT st.name AS 担当者, st.id AS 担当者ID, st.section AS 課, s.id AS 予定ID, s.version AS 版, s.kind AS 種類, s.title AS 行き先,
       s.starts_at AS 開始, s.ends_at AS 終了, c.name AS 顧客, s.note AS メモ
  FROM staff st
  LEFT JOIN schedules s ON s.staff_id = st.id AND s.starts_at < :until AND s.ends_at >= :from
  LEFT JOIN customers c ON c.id = s.customer_id
 WHERE (:section IS NULL OR st.section = :section)
 ORDER BY st.sort_order, s.starts_at
