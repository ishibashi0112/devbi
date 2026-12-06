-- 予定を 1 つ足す（dashboards/schedule.dash.json の「予定を足す」）。だれが足したかは、ログインした人（:user.id）。
-- param: staff integer label=担当者 values=staff
-- param: kind text label=種類 values=schedule_kinds
-- param: title text label=行き先 max=100
-- param: starts_at datetime label=開始
-- param: ends_at datetime label=終了
-- param: note text label=メモ optional max=200
-- roles: 予定の入力
INSERT INTO schedules (staff_id, kind, title, starts_at, ends_at, note, version, updated_by, updated_at)
VALUES (:staff, :kind, :title, :starts_at, :ends_at, :note, 0, :user.id, CURRENT_TIMESTAMP)
