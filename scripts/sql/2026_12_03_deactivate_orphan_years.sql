-- 2026_12_03_deactivate_orphan_years.sql
--
-- Clears `active_status` on academic years that have **no classes**.
--
-- WHY: an academic year with no class rows cannot hold a pupil. Leaving it flagged active makes the
-- date-based resolver in `BaseRepository.findActiveAcademicYear` fall through to "the newest year
-- flagged active", which can return a year that has nothing in it. Three years were flagged active
-- at once (2024/2025, 2023/2024, 2025/2026); only some of them had structure.
--
-- WHAT THIS DOES NOT DO: it never deletes a year row, and never touches `sm_students`. Deleting an
-- academic year is catastrophic here — `sm_students.academic_id` is ON DELETE CASCADE, so removing a
-- year removes every pupil enrolled in it. This only flips a status flag, which is reversible.
--
-- SCOPE: an empty year is a leftover from a create attempt that was abandoned or rolled back. It is
-- flagged inactive so the active-year resolver skips it. If a year legitimately exists without
-- classes (e.g. created ahead of its structure), re-running the New year wizard will populate it and
-- this script will not touch it again once it has classes.
--
-- Run:    mysql -h HOST -u USER -p DBNAME < scripts/sql/2026_12_03_deactivate_orphan_years.sql
-- Revert: UPDATE sm_academic_years SET active_status = 1 WHERE id IN (…);

-- ── ADMINER ───────────────────────────────────────────────────────────────────────────────────────
-- This is the ONLY migration here that changes data rather than adding structure, and Adminer shows
-- only the LAST result set — so the "which years are about to change" report below is NOT visible if
-- you paste the file and press Execute.
--
-- Run the preview on its own FIRST, as its own submission, and read it:
--
--   SELECT y.id, y.title, y.active_status
--     FROM sm_academic_years y
--    WHERE y.active_status = 1
--      AND NOT EXISTS (SELECT 1 FROM sm_classes c WHERE c.academic_id = y.id)
--    ORDER BY y.id;
--
-- Only then paste the whole file. Anything this changes is reversible — see Revert — but you should
-- know what it was before you change it.
--
-- ────

-- Report first: which years are about to be affected.
SELECT y.id, y.title, y.active_status
  FROM sm_academic_years y
 WHERE y.active_status = 1
   AND NOT EXISTS (SELECT 1 FROM sm_classes c WHERE c.academic_id = y.id)
 ORDER BY y.id;

UPDATE sm_academic_years y
   SET y.active_status = 0
 WHERE y.active_status = 1
   AND NOT EXISTS (SELECT 1 FROM sm_classes c WHERE c.academic_id = y.id);

-- Ledger entry. `FROM DUAL` + scalar subquery rather than `INSERT … SELECT … FROM migrations`:
-- an aggregate without GROUP BY always yields one row, so the guard would filter it out but MAX of
-- the empty set is still a row and the insert would happen anyway.
INSERT INTO migrations (migration, batch)
SELECT '2026_12_03_deactivate_orphan_years',
       COALESCE((SELECT MAX(batch) FROM migrations), 0) + 1
  FROM DUAL
 WHERE NOT EXISTS (
   SELECT 1 FROM migrations WHERE migration = '2026_12_03_deactivate_orphan_years'
 );

-- Post-verify: expect exactly one active year, and that it has classes.
SELECT y.id, y.title, y.active_status,
       (SELECT COUNT(*) FROM sm_classes c WHERE c.academic_id = y.id) AS classes
  FROM sm_academic_years y
 WHERE y.active_status = 1
 ORDER BY y.id;
