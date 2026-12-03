-- 2026_12_06_admission_counter.sql
--
-- A monotonic per-school admission number counter, so a number is never issued twice.
--
-- WHY NOT `MAX(admission_no) + 1`: that derives the next number from the pupils themselves, which
-- breaks when a pupil is **deleted**. Remove the child holding 1044 for a data-entry mistake and the
-- next admission is also 1044 — two children in the school's history share a number, and only one of
-- them still exists. An admission number is a permanent identifier; it cannot be reclaimed.
--
-- WHY A TABLE: no column on an existing table can express "the last number issued". The number has to
-- live somewhere that is not derived from the rows it identifies, because the whole failure is that
-- those rows are the wrong source. One row per school is the smallest thing that works.
--
-- NOT A DUPLICATE OF THE UNIQUE INDEX: 2026_12_05 stops two pupils sharing a number *now*. This stops a
-- number being *reissued* after a deletion. Neither implies the other.
--
-- CONCURRENCY: `getNextAdmissionNo` reads this row `FOR UPDATE` inside the admission transaction, so
-- two concurrent admissions serialize on it. If the admission rolls back, the counter rolls back with
-- it — the number is simply not consumed, which is correct.
--
-- SEEDING: on first use the application seeds `last_no` from `MAX(admission_no)` for that school, so
-- numbering continues from where the school already is. It is NOT seeded here: `MAX()` at migration
-- time would be stale by the time admission runs, and a wrong seed is worse than no seed.
--
-- Run:    mysql -h HOST -u USER -p DBNAME < scripts/sql/2026_12_06_admission_counter.sql
-- Revert: DROP TABLE sm_admission_counters;

SET @has_table := (
  SELECT COUNT(*) FROM information_schema.TABLES
   WHERE TABLE_SCHEMA = DATABASE()
     AND TABLE_NAME   = 'sm_admission_counters'
);

SET @ddl := IF(
  @has_table = 0,
  'CREATE TABLE `sm_admission_counters` (
     `school_id`  INT NOT NULL,
     `last_no`    INT NOT NULL,
     `updated_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
     PRIMARY KEY (`school_id`)
   ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4',
  'DO 0'
);

PREPARE stmt FROM @ddl;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- Ledger entry, guarded so a re-run adds nothing.
INSERT INTO migrations (migration, batch)
SELECT '2026_12_06_admission_counter',
       COALESCE((SELECT MAX(batch) FROM migrations), 0) + 1
  FROM DUAL
 WHERE NOT EXISTS (
   SELECT 1 FROM migrations WHERE migration = '2026_12_06_admission_counter'
 );

-- Post-verify. Order matters for Adminer, which shows only the LAST result set: the table check is
-- last so it is the one you see. Expect one row, `sm_admission_counters`.
SELECT COUNT(*) AS counter_rows FROM sm_admission_counters;

SELECT TABLE_NAME FROM information_schema.TABLES
 WHERE TABLE_SCHEMA = DATABASE()
   AND TABLE_NAME   = 'sm_admission_counters';
