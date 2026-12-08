-- 2026_12_08_upper_basic_section_repair.sql
--
-- Repairs class/section pairings whose offerings hang off a **different section row with the same
-- name** — the duplicate-section bug from the New year wizard's UPPER BASIC 7 step.
--
-- WHY: `createUpperBasic` inserted fresh `sm_sections` rows for A/B/C instead of reusing the ones the
-- clone had just created. On a year that already had A/B/C, that produced two section rows per name:
--
--     sm_sections  8='A'  9='B' 10='C'   ← the canonical rows every other class is paired with
--     sm_sections 11='A' 12='B' 13='C'   ← created by the UPPER BASIC step
--
-- The class was paired with 11/12/13 (`sm_class_sections`) while its offerings were written against
-- 8/9/10 (`sm_assign_subjects`). Everything that keys on the *pair* — `getClassSections` for the
-- onboarding picker, timetable, attendance, marks — therefore saw a class with no subjects and
-- silently dropped it. The class existed but was unusable.
--
-- WHAT THIS DOES:
--   1. Repoints `sm_class_sections.section_id` onto the same-named section that actually holds that
--      class's offerings.
--   2. Deletes section rows that are now unreferenced *and* duplicate a name in the same year.
--
-- HOW IT IDENTIFIES A BROKEN PAIRING — deliberately narrow, so it cannot touch a healthy row:
--   the class's section has ZERO active offerings, AND another section in the same academic year
--   with the SAME name has offerings for that SAME class. Both conditions are required.
--
-- BLAST RADIUS (dev): 3 rows in `sm_class_sections`, 3 rows in `sm_sections`. No locks beyond row
-- level. `sm_assign_subjects` is not modified — the offerings are the correct side of the mismatch.
--
-- NO PUPIL IS MOVED: `student_records.section_id` was verified to reference none of the duplicate
-- rows on dev. The post-verify below re-checks that and reports if it is ever untrue.
--
-- PRECONDITION: none; on a database without the bug every statement matches zero rows.
--
-- Run:    mysql -h HOST -u USER -p DBNAME < scripts/sql/2026_12_08_upper_basic_section_repair.sql
-- Revert: the original pairings are printed by the first report — repoint by hand if ever needed.
--         Deleted section rows cannot be restored, but they held no references.

-- ── ADMINER ───────────────────────────────────────────────────────────────────────────────────────
-- Run the PREVIEW on its own first and read it, then paste the whole file. Adminer shows only the
-- last result set, so the preview inside the file is not the one you will see.
--
--   SELECT cs.class_id, cl.class_name, s.section_name,
--          s.id AS broken_section_id, COUNT(a.id) AS offerings_on_broken_section
--     FROM sm_class_sections cs
--     JOIN sm_sections  s  ON s.id  = cs.section_id
--     JOIN sm_classes   cl ON cl.id = cs.class_id
--     LEFT JOIN sm_assign_subjects a
--            ON a.class_id = cs.class_id AND a.section_id = cs.section_id
--           AND a.academic_id = cs.academic_id AND a.active_status = 1
--    GROUP BY cs.id
--   HAVING offerings_on_broken_section = 0;
--
-- ────

-- Work table. Deterministic mapping: exactly one target per class_section row, chosen as the lowest
-- same-named sibling id so a re-run cannot pick differently.
DROP TEMPORARY TABLE IF EXISTS tmp_section_repair;
CREATE TEMPORARY TABLE tmp_section_repair (
  cs_id         INT PRIMARY KEY,
  class_id      INT NOT NULL,
  from_section  INT NOT NULL,
  to_section    INT NOT NULL
);

INSERT INTO tmp_section_repair (cs_id, class_id, from_section, to_section)
SELECT broken.cs_id, broken.class_id, broken.from_section, MIN(good.id)
  FROM (
    SELECT cs.id AS cs_id, cs.class_id, cs.academic_id, cs.section_id AS from_section,
           s.section_name
      FROM sm_class_sections cs
      JOIN sm_sections s ON s.id = cs.section_id
     WHERE cs.active_status = 1
       AND NOT EXISTS (
         SELECT 1 FROM sm_assign_subjects a
          WHERE a.class_id    = cs.class_id
            AND a.section_id  = cs.section_id
            AND a.academic_id = cs.academic_id
            AND a.active_status = 1
       )
  ) AS broken
  JOIN sm_sections good
    ON good.academic_id  = broken.academic_id
   AND good.section_name = broken.section_name
   AND good.id          <> broken.from_section
   AND good.active_status = 1
 WHERE EXISTS (
   SELECT 1 FROM sm_assign_subjects a2
    WHERE a2.class_id    = broken.class_id
      AND a2.section_id  = good.id
      AND a2.academic_id = broken.academic_id
      AND a2.active_status = 1
 )
 GROUP BY broken.cs_id, broken.class_id, broken.from_section;

-- Report: what is about to move. Expect the affected classes only.
SELECT r.class_id, cl.class_name, s.section_name,
       r.from_section, r.to_section
  FROM tmp_section_repair r
  JOIN sm_sections s  ON s.id  = r.from_section
  JOIN sm_classes  cl ON cl.id = r.class_id
 ORDER BY r.class_id, s.section_name;

-- 1. Repoint the pairing onto the section that holds the offerings.
UPDATE sm_class_sections cs
  JOIN tmp_section_repair r ON r.cs_id = cs.id
   SET cs.section_id = r.to_section;

-- 2. Remove ONLY the sections this script just orphaned.
--
--    Scoped to `from_section` in the work table, not "any empty duplicate". An earlier draft matched
--    every unreferenced same-named section in the database and swept 18 unrelated empty rows from an
--    older year — rows that are somebody else's cleanup, not this bug's. A repair should reclaim
--    exactly what it broke and nothing more.
--
--    Still guarded: the row must be truly unreferenced on all four sides. Any reference keeps it.
DELETE s
  FROM sm_sections s
  JOIN tmp_section_repair r ON r.from_section = s.id
 WHERE s.active_status = 1
   AND NOT EXISTS (SELECT 1 FROM sm_class_sections cs WHERE cs.section_id = s.id)
   AND NOT EXISTS (SELECT 1 FROM sm_assign_subjects a WHERE a.section_id = s.id)
   AND NOT EXISTS (SELECT 1 FROM student_records st WHERE st.section_id = s.id);

DROP TEMPORARY TABLE IF EXISTS tmp_section_repair;

-- Ledger entry, guarded so a re-run adds nothing.
INSERT INTO migrations (migration, batch)
SELECT '2026_12_08_upper_basic_section_repair',
       COALESCE((SELECT MAX(batch) FROM migrations), 0) + 1
  FROM DUAL
 WHERE NOT EXISTS (
   SELECT 1 FROM migrations WHERE migration = '2026_12_08_upper_basic_section_repair'
 );

-- Post-verify.
--
-- The first two must be 0 for the repaired classes. The third is **not** expected to reach 0: dev
-- already had 40 pupils on pairings with no offerings before this script ran, from other causes, and
-- this repair does not address them. What matters is that the number did not go UP. Run the same
-- query before applying and compare — a repair that increases it has made things worse.
SELECT 'repaired class still has no offerings' AS check_name, COUNT(*) AS value
  FROM (
    SELECT cs.id
      FROM sm_class_sections cs
      JOIN sm_classes cl ON cl.id = cs.class_id
     WHERE cs.active_status = 1
       AND cl.class_name = 'UPPER BASIC 7'
       AND NOT EXISTS (
         SELECT 1 FROM sm_assign_subjects a
          WHERE a.class_id = cs.class_id AND a.section_id = cs.section_id
            AND a.academic_id = cs.academic_id AND a.active_status = 1
       )
  ) broken

UNION ALL
SELECT 'leftover duplicate section names per year', COUNT(*)
  FROM (
    SELECT academic_id, section_name
      FROM sm_sections
     WHERE active_status = 1
     GROUP BY academic_id, section_name
    HAVING COUNT(*) > 1
  ) dup

UNION ALL
SELECT 'pupils on a section with no offerings  [must not increase]', COUNT(*)
  FROM student_records st
 WHERE st.active_status = 1
   AND NOT EXISTS (
     SELECT 1 FROM sm_assign_subjects a
      WHERE a.class_id = st.class_id AND a.section_id = st.section_id
        AND a.academic_id = st.academic_id AND a.active_status = 1
   );
