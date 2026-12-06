-- 予定を直す（「この期間の予定」の行の「直す」）。読んだときの版（version）のままのときだけ。ほかの人が先に
-- 直していれば 0 行になり、-- expect: 1 で取り消して「読み直してください」と出す。
-- param: id integer hidden
-- param: version integer hidden
-- param: staff integer label=担当者 values=staff
-- param: kind text label=種類 values=schedule_kinds
-- param: title text label=行き先 max=100
-- param: starts_at datetime label=開始
-- param: ends_at datetime label=終了
-- param: note text label=メモ optional max=200
-- roles: 予定の入力
-- expect: 1
UPDATE schedules
   SET staff_id = :staff, kind = :kind, title = :title, starts_at = :starts_at, ends_at = :ends_at, note = :note,
       version = version + 1, updated_by = :user.id, updated_at = CURRENT_TIMESTAMP
 WHERE id = :id AND version = :version
