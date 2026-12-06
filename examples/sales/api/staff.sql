-- 担当者の一覧（actions/schedule_add.sql・schedule_edit.sql の担当者の候補。1 列目が値、2 列目が見出し）。
SELECT id AS 担当者ID, name AS 担当者 FROM staff ORDER BY sort_order
