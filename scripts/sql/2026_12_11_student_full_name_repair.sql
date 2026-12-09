-- 2026_12_11_student_full_name_repair.sql
--
-- Restores the display name of three pupils whose `full_name` holds **another child's name**.
--
-- WHY: the Students list displays and searches `full_name`. Three rows carry a name that belongs to
-- no pupil in the database, so those children cannot be found by name at all. MERCY MANASSEH
-- TORKWASE (admission 991) was reported as "missing" — she was there the whole time, enrolled in
-- DAYCARE A with 20 result rows, filed under `DIVINE MESUGHSHATER AONDCHETMBER`.
--
-- Their `first_name` and `last_name` are correct; only `full_name` is wrong. Nothing else is touched:
-- roster, results, photo, parent and login are all attached to the right id and stay that way.
--
-- HOW THE WRONG VALUES GOT THERE: an import paired `first_name`/`last_name` from one row with
-- `full_name` from another. There is no code path in the application that writes `full_name`
-- independently of the name parts, so this is a one-off data defect, not a live bug.
--
-- VALUES: `900` was given explicitly by the school — "MERCY MANASSEH TORKWASE", surname first, which
-- is **not** `first_name || last_name`. The other two follow the table's own convention
-- (`PURITY ABIOJO` + `VICTOR` → `PURITY ABIOJO VICTOR`).
--
-- NOT INCLUDED: id 56 (admission 80), `VELARIE IORGYER ERDOO` → `DELIGHT  AIGBOO UGBOJI`. The school
-- asked for it to be left alone: unlike these three, it is not possible to tell from the data whether
-- the name parts or the `full_name` is the wrong one.
--
-- BLAST RADIUS: 3 rows, one column, on `sm_students`. No DDL, no deletes, no other table.
--
-- PRECONDITION: none. Each statement is guarded on the current (wrong) value, so a re-run is a no-op
-- and a row that has since been corrected by hand is not overwritten.
--
-- Run:    mysql -h HOST -u USER -p DBNAME < scripts/sql/2026_12_11_student_full_name_repair.sql
-- Revert: the preview prints every `from → to`; set the `from` back by hand if ever needed.

-- ── ADMINER ───────────────────────────────────────────────────────────────────────────────────────
-- Run the PREVIEW on its own first:
--
--   SELECT id, admission_no, first_name, last_name, full_name FROM sm_students WHERE id IN (900,903,924);
--
-- ────

-- Preview: what each row holds now. Read this before the UPDATE below.
SELECT id, admission_no, first_name, last_name, full_name
  FROM sm_students
 WHERE id IN (900, 903, 924)
 ORDER BY id;

-- 1. MERCY MANASSEH TORKWASE — the name the school asked for.
UPDATE sm_students
   SET full_name = 'MERCY MANASSEH TORKWASE'
 WHERE id = 900
   AND full_name = 'DIVINE MESUGHSHATER AONDCHETMBER';

-- 2. ASHER LUSHAN KINGS — `first_name` + `last_name`, the table's convention.
UPDATE sm_students
   SET full_name = CONCAT(TRIM(first_name), ' ', TRIM(last_name))
 WHERE id = 903
   AND full_name = 'ARIELLE ONSTE OKPO';

-- 3. ARIELLE ONOTSE OBELE — same rule.
UPDATE sm_students
   SET full_name = CONCAT(TRIM(first_name), ' ', TRIM(last_name))
 WHERE id = 924
   AND full_name = 'DOOFANTER ARUKAH IORNENGE';

-- Ledger entry, guarded so a re-run adds nothing.
INSERT INTO migrations (migration, batch)
SELECT '2026_12_11_student_full_name_repair',
       COALESCE((SELECT MAX(batch) FROM migrations), 0) + 1
  FROM DUAL
 WHERE NOT EXISTS (
   SELECT 1 FROM migrations WHERE migration = '2026_12_11_student_full_name_repair'
 );

-- Post-verify. `foreign names remaining` must be 0 for these three; `left alone` must still be 1
-- (admission 80, which the school asked us not to touch).
SELECT 'foreign names remaining' AS check_name, COUNT(*) AS value
  FROM sm_students
 WHERE id IN (900, 903, 924)
   AND INSTR(UPPER(full_name), UPPER(SUBSTRING_INDEX(TRIM(last_name), ' ', 1))) = 0
   AND INSTR(UPPER(full_name), UPPER(SUBSTRING_INDEX(TRIM(first_name), ' ', 1))) = 0

UNION ALL
SELECT 'admission 80 left alone', COUNT(*)
  FROM sm_students
 WHERE id = 56
   AND full_name = 'DELIGHT  AIGBOO UGBOJI'

UNION ALL
SELECT 'MERCY findable by name', COUNT(*)
  FROM sm_students
 WHERE admission_no = 991
   AND UPPER(full_name) LIKE '%MERCY%';
