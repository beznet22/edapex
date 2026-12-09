-- 2026_12_11_student_name_repair.sql
--
-- Restores `full_name` for two pupils where it disagrees with the name the school sees and uses.
--
-- WHY: `full_name` is a stored copy of `first_name || last_name`, printed by the report card and
-- searched by every list in the app. `updateStudent` used to write the parts without deriving it, so
-- a rename left the old value in place:
--
--   id 847 · adm 925 · profile shows "MSENDOO SHAKPANDE", report printed "MSENDO SHAKPANDE"
--
-- One row in this file is a different defect with the same symptom — id 900 · adm 991, whose
-- `full_name` held another child's name entirely, so no search could find her.
--
-- INCLUDED (both confirmed by the school):
--   847 / admission  925  →  MSENDOO SHAKPANDE   (first + last; matches the profile)
--   900 / admission  991  →  MERCY MANASSEH TORKWASE  (given explicitly; surname first, which is
--                            NOT first + last, so it is written as a literal)
--
-- DELIBERATELY EXCLUDED — held pending a check against the school register:
--   903 / admission  994  `full_name` is a misspelling of the pupil at admission 990, one row away
--   924 / admission 1019  `full_name` is assembled from names that belong to other pupils
--   56  / admission   80  the school asked for it to be left alone
--
-- BLAST RADIUS: 2 rows, one column, on `sm_students`. No DDL, no deletes, no other table.
--
-- PRECONDITION: none. Each statement is guarded on the current (wrong) value, so a re-run is a no-op
-- and a row corrected by hand meanwhile is not overwritten.
--
-- Run:    mysql -h HOST -u USER -p DBNAME < scripts/sql/2026_12_11_student_name_repair.sql
-- Revert: the preview prints every `from → to`; set the `from` back by hand if ever needed.

-- Preview: what each row holds now. Read this before the UPDATEs below.
SELECT id, admission_no, first_name, last_name, full_name,
       CONCAT(first_name, ' ', last_name) AS profile_shows
  FROM sm_students
 WHERE id IN (847, 900)
 ORDER BY id;

-- 1. MSENDOO SHAKPANDE — the profile and the report must print the same name.
UPDATE sm_students
   SET full_name = CONCAT(TRIM(first_name), ' ', TRIM(last_name))
 WHERE id = 847
   AND full_name = 'MSENDO SHAKPANDE';

-- 2. MERCY MANASSEH TORKWASE — written as a literal because the school wants the surname first,
--    which is not `first_name || last_name` for this pupil.
UPDATE sm_students
   SET full_name = 'MERCY MANASSEH TORKWASE'
 WHERE id = 900
   AND full_name = 'DIVINE MESUGHSHATER AONDCHETMBER';

-- Ledger entry, guarded so a re-run adds nothing.
INSERT INTO migrations (migration, batch)
SELECT '2026_12_11_student_name_repair',
       COALESCE((SELECT MAX(batch) FROM migrations), 0) + 1
  FROM DUAL
 WHERE NOT EXISTS (
   SELECT 1 FROM migrations WHERE migration = '2026_12_11_student_name_repair'
 );

-- Post-verify. All three counts are expected values, not zero.
SELECT 'MSENDOO report name matches profile' AS check_name, COUNT(*) AS value
  FROM sm_students
 WHERE id = 847 AND full_name = CONCAT(first_name, ' ', last_name)

UNION ALL
SELECT 'MERCY findable by name', COUNT(*)
  FROM sm_students
 WHERE admission_no = 991 AND UPPER(full_name) LIKE '%MERCY%'

UNION ALL
SELECT 'held rows untouched (adm 994, 1019)', COUNT(*)
  FROM sm_students
 WHERE id IN (903, 924)
   AND full_name IN ('ARIELLE ONSTE OKPO', 'DOOFANTER ARUKAH IORNENGE');
