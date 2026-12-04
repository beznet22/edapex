-- 2026_12_01_sm_classes_progression.sql
--
-- Adds three nullable INT columns to `sm_classes` so the year-bootstrap pipeline can decide
-- where a pupil goes next without a side table:
--
--   sort_order     position within its category      (LOWER BASIC 1/2/3 -> 1/2/3)
--   `rank`         absolute ladder position 1..N     (see src/lib/server/people/class-ladder.ts)
--   next_class_id  explicit promotion target; NULL = terminal (graduate), or unresolved
--
-- WHY COLUMNS AND NOT A TABLE: `promoteStudent` already owns the per-pupil transaction, so it can
-- read the target straight off the class row it already has. A side table would mean a second join
-- and a second source of truth that could drift from `academic_id`.
--
-- `rank` is a MySQL 8 keyword (window function), so it is backticked everywhere below.
--
-- SEEDING IS NOT DONE HERE. `next_class_id` must point at a class in the *same* `academic_id`, and
-- every academic year owns its own class rows. The seed is applied per year by the application
-- (`buildLadderEdges`), which resolves successors against that year's own rows. Running a bulk
-- UPDATE here would risk pointing 2026/2027 classes at 2025/2026 ids.
--
-- PORTABLE BY DESIGN: information_schema guard + PREPARE, which behaves identically on MySQL 8.0
-- and MariaDB. Verified against the dev server (MySQL 8.0).
--
-- ALGORITHM=INSTANT: three nullable INTs appended last = metadata-only change on MySQL 8.
--
-- BLAST RADIUS: sm_classes is 22 rows total (11 in academic 1, 11 in academic 4). Nothing in the
-- codebase reads these columns until the bootstrap ships, so no existing query plan or reader
-- changes.
--
-- Run:    mysql -h HOST -u USER -p DBNAME < scripts/sql/2026_12_01_sm_classes_progression.sql
-- Revert: ALTER TABLE sm_classes DROP COLUMN next_class_id, DROP COLUMN sort_order, DROP COLUMN rank;

SET @has_sort_order := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
   WHERE TABLE_SCHEMA = DATABASE()
     AND TABLE_NAME   = 'sm_classes'
     AND COLUMN_NAME  = 'sort_order'
);

SET @ddl_sort_order := IF(
  @has_sort_order = 0,
  'ALTER TABLE sm_classes ADD COLUMN sort_order INT NULL, ALGORITHM=INSTANT',
  'DO 0'
);

PREPARE stmt_sort_order FROM @ddl_sort_order;
EXECUTE stmt_sort_order;
DEALLOCATE PREPARE stmt_sort_order;

SET @has_rank := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
   WHERE TABLE_SCHEMA = DATABASE()
     AND TABLE_NAME   = 'sm_classes'
     AND COLUMN_NAME  = 'rank'
);

SET @ddl_rank := IF(
  @has_rank = 0,
  'ALTER TABLE sm_classes ADD COLUMN `rank` INT NULL, ALGORITHM=INSTANT',
  'DO 0'
);

PREPARE stmt_rank FROM @ddl_rank;
EXECUTE stmt_rank;
DEALLOCATE PREPARE stmt_rank;

SET @has_next_class := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
   WHERE TABLE_SCHEMA = DATABASE()
     AND TABLE_NAME   = 'sm_classes'
     AND COLUMN_NAME  = 'next_class_id'
);

SET @ddl_next_class := IF(
  @has_next_class = 0,
  'ALTER TABLE sm_classes ADD COLUMN next_class_id INT NULL, ALGORITHM=INSTANT',
  'DO 0'
);

PREPARE stmt_next_class FROM @ddl_next_class;
EXECUTE stmt_next_class;
DEALLOCATE PREPARE stmt_next_class;

-- Ledger entry. Guarded so re-runs add nothing.
--
-- NOTE the `FROM DUAL` + scalar subquery form: writing this as
--   INSERT ... SELECT 'x', MAX(batch)+1 FROM migrations WHERE NOT EXISTS (...)
-- is WRONG — an aggregate without GROUP BY always yields one row, so the guard filters every row
-- out but the aggregate still returns a row (MAX of the empty set is NULL) and the insert happens
-- anyway, silently writing batch 1. Same reasoning as 2026_11_24_teacher_remarks_metadata.sql.
INSERT INTO migrations (migration, batch)
SELECT '2026_12_01_sm_classes_progression',
       COALESCE((SELECT MAX(batch) FROM migrations), 0) + 1
  FROM DUAL
 WHERE NOT EXISTS (
   SELECT 1 FROM migrations WHERE migration = '2026_12_01_sm_classes_progression'
 );

-- Post-verify. Order matters for Adminer, which shows only the LAST result set of a submission: the
-- column check is last so it is the one you actually see. Expect exactly three rows.
SELECT COUNT(*) AS sm_classes_rows FROM sm_classes;

SELECT COLUMN_NAME, COLUMN_TYPE, IS_NULLABLE
  FROM information_schema.COLUMNS
 WHERE TABLE_SCHEMA = DATABASE()
   AND TABLE_NAME   = 'sm_classes'
   AND COLUMN_NAME IN ('sort_order', 'rank', 'next_class_id')
 ORDER BY COLUMN_NAME;
