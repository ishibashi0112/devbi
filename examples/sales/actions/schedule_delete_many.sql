-- 選んだ予定をまとめて消す（「この期間の予定」で行の左のチェックで選び、上の「まとめて消す」）。
-- param: ids integer[] hidden
-- roles: 予定の入力
-- expect: 1+
DELETE FROM schedules WHERE id IN (:ids)
