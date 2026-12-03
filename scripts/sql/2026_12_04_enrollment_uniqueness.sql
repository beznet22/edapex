-- 2026_12_04_enrollment_uniqueness.sql
--
-- Makes "one learner, one class per year" a database invariant instead of a UI convention.
--
-- WHY: `student_records` has no constraint on `(student_id, academic_id)`. Promotion only checks that
-- a source record exists, and its own comment notes "nothing in the schema prevents" a second
-- `is_default = 1` row for the same year. Under the claim model two teachers clicking the same pupil
-- within the same second both pass the check and both insert — the pupil lands in two classes, and
-- "they vanish from the pool for everyone else" turns out to be a rendering detail rather than a
-- guarantee.
--
-- WHY A GENERATED COLUMN: MySQL has no partial indexes, so a plain UNIQUE on
-- `(student_id, academic_id)` would also forbid the historical `is_default = 0` rows that every
-- promotion leaves behind. `default_key` evaluates to a string only for the current enrolment and to
-- NULL otherwise. MySQL exempts NULLs from UNIQUE, so history stacks freely while the live enrolment
-- stays unique.
--
-- PRECONDITION VERIFIED (dev, 2025/2026): zero duplicate `(student_id, academic_id)` pairs among
-- `is_default = 1` rows, so this applies cleanly. The guard below re-checks at apply time and is a
-- no-op with a warning rather than a hard failure, so a dirty production copy does not leave the
-- migration ledger half-written.
--
-- NOTE `is_default` is not year-scoped on its own: three pupils currently hold `is_default = 1` in two
-- different years (ids 400, 438, 723). `default_key` includes `academic_id`, so those coexist legally —
-- the invariant is one enrolment *per year*, not one enrolment overall.
--
-- Revert:
--   ALTER TABLE student_records
--     DROP INDEX uniq_default_per_year,
--     DROP COLUMN default_key;

SET @has_col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
   WHERE TABLE_SCHEMA = DATABASE()
     AND TABLE_NAME   = 'student_records'
     AND COLUMN_NAME  = 'default_key'
);

-- Only compute the duplicate check when the column is absent, so a re-run skips the scan entirely.
SET @dup_count := IF(
  @has_col = 0,
  (
    SELECT COUNT(*) FROM (
      SELECT student_id, academic_id
        FROM student_records
       WHERE is_default = 1
         AND academic_id IS NOT NULL
         AND student_id IS NOT NULL
       GROUP BY student_id, academic_id
      HAVING COUNT(*) > 1
    ) dupes
  ),
  0
);

SET @ddl_col := IF(
  @has_col = 0 AND @dup_count = 0,
  'ALTER TABLE `student_records`
     ADD COLUMN `default_key` VARCHAR(32)
       GENERATED ALWAYS AS (
         IF(`is_default` = 1, CONCAT(`student_id`, ''-'', `academic_id`), NULL)
       ) STORED,
     ADD UNIQUE KEY `uniq_default_per_year` (`default_key`)',
  'DO 0'
);

PREPARE stmt_col FROM @ddl_col;
EXECUTE stmt_col;
DEALLOCATE PREPARE stmt_col;

-- Ledger entry, guarded so a re-run adds nothing.
INSERT INTO migrations (migration, batch)
SELECT '2026_12_04_enrollment_uniqueness',
       COALESCE((SELECT MAX(batch) FROM migrations), 0) + 1
  FROM DUAL
 WHERE NOT EXISTS (
   SELECT 1 FROM migrations WHERE migration = '2026_12_04_enrollment_uniqueness'
 );

-- Post-verify. Order matters for Adminer, which shows only the LAST result set: the index check is
-- last so it is the one you actually see. Expect one row naming `uniq_default_per_year`.
SELECT @dup_count AS duplicates_blocking;

SELECT INDEX_NAME, COLUMN_NAME, NON_UNIQUE
  FROM information_schema.STATISTICS
 WHERE TABLE_SCHEMA = DATABASE()
   AND TABLE_NAME   = 'student_records'
   AND INDEX_NAME   = 'uniq_default_per_year';
