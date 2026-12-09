-- 2026_12_09_student_category_from_class.sql
--
-- Sets each pupil's `student_category_id` from the class they are in, **for the active year only**.
--
-- WHY: the marks scanner reads its mark scheme from the pupil's category
-- (`TITLES_BY_CATEGORY[category]` in `scan-mapper.ts`, fed by `student_category_id`). Promotion moved
-- a pupil's class and section and never touched the category, so every promoted pupil kept the
-- previous year's value forever. When the two disagree the scanner applies the wrong columns:
--
--   GRADE K pupil on NURSERY   → CA1, CA2, REPORT stripped (they exist only in GRADEK)
--   LOWER BASIC 1 pupil on GRADEK → MTA stripped, CA rejected in favour of CA1/CA2
--   CRECHE pupil on DAYCARE    → *every* column stripped, because TITLES_BY_CATEGORY.DAYCARE is empty
--
-- The code fix (`promoteStudent` / `demoteStudent` / `transferEnrollment` now call
-- `categoryForClass`) stops it recurring. This repairs what already drifted.
--
-- SCOPE — ACTIVE YEAR ONLY, by request. The historical years hold the same drift (753 rows in
-- 2024/2025 and 681 in 2025/2026 on production) but nobody is scanning them, and a repair that
-- touches records nobody is reading is risk without benefit. Run this again per year if that changes.
--
-- BLAST RADIUS (measured, active year):
--   prod     45 pupils of 123   staging 123 of 278   dev 46 of 49
--   Three same-class pairs per environment, plus one row with no category at all. Column update on
--   `sm_students`, row-level locks, no DDL. `student_records` is not modified.
--
-- WHAT THIS DOES NOT DO: it does not delete or move anyone, and it does not touch a class name it
-- cannot map. `GRADE 1`..`GRADE 6`, `KINDERGARTEN`, `PREPARATORY` (legacy year) have no category
-- mapping, so any pupil in them keeps whatever they have. Guessing there would silently change which
-- columns a paper is allowed to have.
--
-- PRECONDITION: none; the temp table simply selects nothing when the data already agrees.
--
-- Run:    mysql -h HOST -u USER -p DBNAME < scripts/sql/2026_12_09_student_category_from_class.sql
-- Revert: the preview prints every `from → to`; set them back by hand if ever needed.

-- ── ADMINER ───────────────────────────────────────────────────────────────────────────────────────
-- Run the PREVIEW on its own first and read it — Adminer shows only the last result set, so the copy
-- inside this file is not the one you will see:
--
--   SELECT s.admission_no, s.full_name, cl.class_name,
--          COALESCE(cat.category_name, '(none)') AS has, ...
--
-- ────

-- Work table: exactly which pupils change and to what. Deterministic, so a re-run is a no-op.
DROP TEMPORARY TABLE IF EXISTS tmp_category_fix;
CREATE TEMPORARY TABLE tmp_category_fix (
  student_id     INT PRIMARY KEY,
  admission_no   VARCHAR(64) NULL,
  full_name      VARCHAR(255) NULL,
  class_name     VARCHAR(255) NULL,
  has_category   VARCHAR(64) NULL,
  want_category  VARCHAR(64) NOT NULL,
  want_id        INT NOT NULL
);

INSERT INTO tmp_category_fix
SELECT t.student_id, t.admission_no, t.full_name, t.class_name, t.has_category,
       t.want_category, cat.id AS want_id
  FROM (
    SELECT s.id AS student_id, s.admission_no, s.full_name,
           REPLACE(UPPER(TRIM(cl.class_name)), '  ', ' ') AS class_name,
           stored.category_name AS has_category,
           CASE
             WHEN REPLACE(UPPER(TRIM(cl.class_name)),'  ',' ') = 'DAYCARE' THEN 'DAYCARE'
             WHEN REPLACE(UPPER(TRIM(cl.class_name)),'  ',' ') = 'CRECHE' THEN 'NURSERY'
             WHEN REPLACE(UPPER(TRIM(cl.class_name)),'  ',' ') IN ('NURSERY 1','NURSERY 2') THEN 'NURSERY'
             WHEN REPLACE(UPPER(TRIM(cl.class_name)),'  ',' ') = 'GRADE K' THEN 'GRADEK'
             WHEN REPLACE(UPPER(TRIM(cl.class_name)),'  ',' ') IN ('LOWER BASIC 1','LOWER BASIC 2','LOWER BASIC 3') THEN 'LOWERBASIC'
             WHEN REPLACE(UPPER(TRIM(cl.class_name)),'  ',' ') IN ('MIDDLE BASIC 4','MIDDLE BASIC 5','MIDDLE BASIC 6') THEN 'MIDDLEBASIC'
             WHEN REPLACE(UPPER(TRIM(cl.class_name)),'  ',' ') = 'UPPER BASIC 7' THEN 'UPPERBASIC'
             ELSE NULL
           END AS want_category
      FROM student_records sr
      JOIN sm_students s ON s.id = sr.student_id
      JOIN sm_classes cl ON cl.id = sr.class_id
      LEFT JOIN sm_student_categories stored ON stored.id = s.student_category_id
     WHERE sr.academic_id = (SELECT id FROM sm_academic_years WHERE active_status = 1 LIMIT 1)
       AND sr.active_status = 1
  ) t
  JOIN sm_student_categories cat ON cat.category_name = t.want_category
 WHERE t.has_category IS NULL OR t.has_category <> t.want_category;

-- Report: every pupil about to change. Read this before the UPDATE runs.
SELECT admission_no, full_name, class_name, has_category, want_category
  FROM tmp_category_fix
 ORDER BY class_name, admission_no;

UPDATE sm_students s
  JOIN tmp_category_fix f ON f.student_id = s.id
   SET s.student_category_id = f.want_id;

DROP TEMPORARY TABLE IF EXISTS tmp_category_fix;

-- Ledger entry, guarded so a re-run adds nothing.
INSERT INTO migrations (migration, batch)
SELECT '2026_12_09_student_category_from_class',
       COALESCE((SELECT MAX(batch) FROM migrations), 0) + 1
  FROM DUAL
 WHERE NOT EXISTS (
   SELECT 1 FROM migrations WHERE migration = '2026_12_09_student_category_from_class'
 );

-- Post-verify. `mapped drift` must be 0. `unmapped class rows` is expected to be 0 in every year the
-- ladder covers and is reported so a surprise is visible rather than silent.
SELECT 'mapped drift remaining' AS check_name, COUNT(*) AS value
  FROM student_records sr
  JOIN sm_students s ON s.id = sr.student_id
  JOIN sm_classes cl ON cl.id = sr.class_id
  LEFT JOIN sm_student_categories cat ON cat.id = s.student_category_id
 WHERE sr.academic_id = (SELECT id FROM sm_academic_years WHERE active_status = 1 LIMIT 1)
   AND sr.active_status = 1
   AND CASE
         WHEN REPLACE(UPPER(TRIM(cl.class_name)),'  ',' ') = 'DAYCARE' THEN 'DAYCARE'
         WHEN REPLACE(UPPER(TRIM(cl.class_name)),'  ',' ') = 'CRECHE' THEN 'NURSERY'
         WHEN REPLACE(UPPER(TRIM(cl.class_name)),'  ',' ') IN ('NURSERY 1','NURSERY 2') THEN 'NURSERY'
         WHEN REPLACE(UPPER(TRIM(cl.class_name)),'  ',' ') = 'GRADE K' THEN 'GRADEK'
         WHEN REPLACE(UPPER(TRIM(cl.class_name)),'  ',' ') IN ('LOWER BASIC 1','LOWER BASIC 2','LOWER BASIC 3') THEN 'LOWERBASIC'
         WHEN REPLACE(UPPER(TRIM(cl.class_name)),'  ',' ') IN ('MIDDLE BASIC 4','MIDDLE BASIC 5','MIDDLE BASIC 6') THEN 'MIDDLEBASIC'
         WHEN REPLACE(UPPER(TRIM(cl.class_name)),'  ',' ') = 'UPPER BASIC 7' THEN 'UPPERBASIC'
         ELSE NULL
       END IS NOT NULL
   AND (cat.category_name IS NULL OR cat.category_name <> CASE
         WHEN REPLACE(UPPER(TRIM(cl.class_name)),'  ',' ') = 'DAYCARE' THEN 'DAYCARE'
         WHEN REPLACE(UPPER(TRIM(cl.class_name)),'  ',' ') = 'CRECHE' THEN 'NURSERY'
         WHEN REPLACE(UPPER(TRIM(cl.class_name)),'  ',' ') IN ('NURSERY 1','NURSERY 2') THEN 'NURSERY'
         WHEN REPLACE(UPPER(TRIM(cl.class_name)),'  ',' ') = 'GRADE K' THEN 'GRADEK'
         WHEN REPLACE(UPPER(TRIM(cl.class_name)),'  ',' ') IN ('LOWER BASIC 1','LOWER BASIC 2','LOWER BASIC 3') THEN 'LOWERBASIC'
         WHEN REPLACE(UPPER(TRIM(cl.class_name)),'  ',' ') IN ('MIDDLE BASIC 4','MIDDLE BASIC 5','MIDDLE BASIC 6') THEN 'MIDDLEBASIC'
         WHEN REPLACE(UPPER(TRIM(cl.class_name)),'  ',' ') = 'UPPER BASIC 7' THEN 'UPPERBASIC'
         ELSE NULL
       END)

UNION ALL
SELECT 'unmapped class rows (left alone)', COUNT(*)
  FROM student_records sr
  JOIN sm_classes cl ON cl.id = sr.class_id
 WHERE sr.academic_id = (SELECT id FROM sm_academic_years WHERE active_status = 1 LIMIT 1)
   AND sr.active_status = 1
   AND CASE
         WHEN REPLACE(UPPER(TRIM(cl.class_name)),'  ',' ') IN (
           'DAYCARE','CRECHE','NURSERY 1','NURSERY 2','GRADE K',
           'LOWER BASIC 1','LOWER BASIC 2','LOWER BASIC 3',
           'MIDDLE BASIC 4','MIDDLE BASIC 5','MIDDLE BASIC 6','UPPER BASIC 7'
         ) THEN 1 ELSE NULL
       END IS NULL;
