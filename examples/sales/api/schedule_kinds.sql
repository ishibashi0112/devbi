-- 予定の種類（actions/schedule_add.sql・schedule_edit.sql の種類の候補）。今ある予定の種類を、多い順に。
-- 本物のデータベースでは、種類の表から読みます。
SELECT kind AS 種類 FROM schedules GROUP BY kind ORDER BY COUNT(*) DESC
