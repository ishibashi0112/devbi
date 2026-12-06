-- 予定を消す（「この期間の予定」の行の「消す」）。読んだときの版（version）のままのときだけ。
-- param: id integer hidden
-- param: version integer hidden
-- roles: 予定の入力
-- expect: 1
DELETE FROM schedules WHERE id = :id AND version = :version
