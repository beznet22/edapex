-- 2026_12_05_admission_number_unique.sql
--
-- Makes `admission_no` a real identifier: one pupil per number, per school.
--
-- WHY: `admission_no` is the number written on the register, the report card and the receipt. Until
-- now it was only ever displayed, so a duplicate was harmless. The admission page mints numbers and a
-- clerk searches by them, at which point a shared number is two children the clerk cannot tell apart —
-- and nothing in the database currently objects.
--
-- WHY `(school_id, admission_no)` AND NOT JUST `admission_no`: admission numbers are per-school. A
-- second school legitimately starts its own sequence at 1.
--
-- NULLS: one pupil currently has no admission number. MySQL exempts NULLs from UNIQUE, so that row is
-- unaffected and unnamed pupils remain possible.
--
-- PRECONDITION: verified on dev 2026-12-01 — 0 duplicate `(school_id, admission_no)` pairs across 900
-- pupils (1 NULL). The guard below re-checks at apply time. If production has duplicates this migration
-- does NOT apply the index; it reports them instead, so a dirty production copy is diagnosed rather
-- than left with a half-applied migration.
--
-- ALGORITHM=INPLACE, LOCK=NONE: adding a secondary index does not rebuild the table, so writes stay
-- available. On 900 rows it is momentary regardless.
--
-- COST: if the index cannot be created the statement fails and nothing is recorded, so re-running after
-- cleaning the duplicates works normally.
--
-- Run:    mysql -h HOST -u USER -p DBNAME < scripts/sql/2026_12_05_admission_number_unique.sql
-- Revert: ALTER TABLE sm_students DROP INDEX uniq_admission_no_per_school;

SET @has_index := (
  SELECT COUNT(*) FROM information_schema.STATISTICS
   WHERE TABLE_SCHEMA = DATABASE()
     AND TABLE_NAME   = 'sm_students'
     AND INDEX_NAME   = 'uniq_admission_no_per_school'
);

SET @dup_count := IF(
  @has_index = 0,
  (
    SELECT COUNT(*) FROM (
      SELECT school_id, admission_no
        FROM sm_students
       WHERE admission_no IS NOT NULL
       GROUP BY school_id, admission_no
      HAVING COUNT(*) > 1
    ) dupes
  ),
  0
);

SET @ddl := IF(
  @has_index = 0 AND @dup_count = 0,
  'ALTER TABLE `sm_students`
     ADD UNIQUE KEY `uniq_admission_no_per_school` (`school_id`, `admission_no`),
     ALGORITHM=INPLACE, LOCK=NONE',
  'DO 0'
);

PREPARE stmt FROM @ddl;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- Ledger entry, guarded so a re-run adds nothing.
INSERT INTO migrations (migration, batch)
SELECT '2026_12_05_admission_number_unique',
       COALESCE((SELECT MAX(batch) FROM migrations), 0) + 1
  FROM DUAL
 WHERE NOT EXISTS (
   SELECT 1 FROM migrations WHERE migration = '2026_12_05_admission_number_unique'
 );

-- Post-verify. Order matters for Adminer, which shows only the LAST result set of a submission:
--
--   * the duplicate report is FIRST, so on a blocked run you still see it in the Messages area,
--   * the index check is LAST, so on a successful run you see the key that was created.
--
-- A bare "empty result" in Adminer after running this means success, not silence.
SELECT school_id, admission_no, COUNT(*) AS copies,
       GROUP_CONCAT(id ORDER BY id) AS student_ids,
       GROUP_CONCAT(full_name ORDER BY id SEPARATOR ' | ') AS names
  FROM sm_students
 WHERE admission_no IS NOT NULL
 GROUP BY school_id, admission_no
HAVING COUNT(*) > 1
 ORDER BY copies DESC;

SELECT @dup_count AS duplicates_blocking;

SELECT INDEX_NAME, COLUMN_NAME, NON_UNIQUE
  FROM information_schema.STATISTICS
 WHERE TABLE_SCHEMA = DATABASE()
   AND TABLE_NAME   = 'sm_students'
   AND INDEX_NAME   = 'uniq_admission_no_per_school';
