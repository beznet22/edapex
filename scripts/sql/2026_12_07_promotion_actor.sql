-- 2026_12_07_promotion_actor.sql
--
-- Records **which teacher** claimed or transferred a pupil.
--
-- WHY: a claim is instant and silent. The pupil leaves the unclaimed pool and appears on the claimer's
-- roster, and until now nothing recorded who did it. When a teacher reports "that pupil is mine", an
-- admin has no evidence to look at — `sm_student_promotions` has the classes, sections and years, but
-- no actor.
--
-- This column is what makes the transfer feature safe to be permissive. Transfers are allowed from any
-- teacher into a class they teach, with no proof of ownership, because the system cannot prove it —
-- `promoted_by` is how a disputed transfer gets resolved by a person.
--
-- SAME ID SPACE: `teacher_id` holds `sm_staffs.id`, the same identifier as `users.staffId` and
-- `TenantContext.staffId`. Not `users.id` — a staff member and their login are different rows.
--
-- NULLABLE, NO FOREIGN KEY: historical rows have no actor and never will; a FK would also block
-- deleting a staff record that a promotion references, and `sm_staffs` rows do get removed.
--
-- NOTE ON RELEASE: `demoteStudent` currently DELETES the promotion row, so releasing a claim erases
-- this column's value. That is a known, accepted gap — a soft release is a separate change with a
-- wider blast radius (the AI write tools call `demoteStudent` too).
--
-- PRECONDITION: none. An additive nullable column cannot fail on existing data.
--
-- Run:    mysql -h HOST -u USER -p DBNAME < scripts/sql/2026_12_07_promotion_actor.sql
-- Revert: ALTER TABLE sm_student_promotions DROP COLUMN teacher_id;

SET @has_col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
   WHERE TABLE_SCHEMA = DATABASE()
     AND TABLE_NAME   = 'sm_student_promotions'
     AND COLUMN_NAME  = 'teacher_id'
);

SET @ddl := IF(
  @has_col = 0,
  'ALTER TABLE `sm_student_promotions`
     ADD COLUMN `teacher_id` INT NULL,
     ALGORITHM=INSTANT',
  'DO 0'
);

PREPARE stmt FROM @ddl;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- Ledger entry, guarded so a re-run adds nothing.
INSERT INTO migrations (migration, batch)
SELECT '2026_12_07_promotion_actor',
       COALESCE((SELECT MAX(batch) FROM migrations), 0) + 1
  FROM DUAL
 WHERE NOT EXISTS (
   SELECT 1 FROM migrations WHERE migration = '2026_12_07_promotion_actor'
 );

-- Post-verify. Order matters for Adminer, which shows only the LAST result set: the column check is
-- last so it is the one you see. Expect one row, `teacher_id`, nullable.
SELECT COUNT(*) AS promotion_rows FROM sm_student_promotions;

SELECT COLUMN_NAME, COLUMN_TYPE, IS_NULLABLE
  FROM information_schema.COLUMNS
 WHERE TABLE_SCHEMA = DATABASE()
   AND TABLE_NAME   = 'sm_student_promotions'
   AND COLUMN_NAME  = 'teacher_id';
