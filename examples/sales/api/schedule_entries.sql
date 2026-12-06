-- 期間の予定の一覧（dashboards/schedule.dash.json の「この期間の予定」）。1 行 = 1 つの予定。予定表のタイルと同じ
-- from・until・課で読む。行の「直す」「消す」は、予定ID と版（version）をこの行から actions/ の SQL に渡す。
-- param: from date label=期間（から） default=today hidden
-- param: until date label=期間（の次の日） default=today+7 hidden
-- param: section text label=課 optional values=sections
SELECT s.id AS 予定ID, s.version AS 版, s.staff_id AS 担当者ID, st.name AS 担当者, s.kind AS 種類, s.title AS 行き先,
       s.starts_at AS 開始, s.ends_at AS 終了, s.note AS メモ
  FROM schedules s
  JOIN staff st ON st.id = s.staff_id
 WHERE s.starts_at < :until AND s.ends_at >= :from
   AND (:section IS NULL OR st.section = :section)
 ORDER BY s.starts_at, st.sort_order, s.id
