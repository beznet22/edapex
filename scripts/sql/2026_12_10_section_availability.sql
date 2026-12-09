-- 2026_12_10_section_availability.sql
--
-- Aligns the class/section pairings with the sections the school is actually running, **active year
-- only**. Two corrections, both requested:
--
--   1. `UPPER BASIC 7` gains B and C automatically when the year is created (the UPPER BASIC step
--      writes A–C unconditionally), but only A is running. Deactivate the B and C *pairings*.
--   2. `MIDDLE BASIC 5` is running C, but the class was created with A and B only, so C never
--      appeared in any class picker.
--
-- PAIRINGS ONLY. `sm_sections` rows are shared between classes — after
-- 2026_12_08_upper_basic_section_repair every class uses the same A/B/C rows — so deactivating a
-- section row would hide that section for *every* class in the year. Only `sm_class_sections` is
-- touched.
--
-- Reversible: `active_status` flips back to 1 to restore a section.
--
-- BLAST RADIUS (measured): prod 2 pairings deactivated + 1 created; staging and dev the same where
-- those classes exist. Row-level updates, no DDL, no deletes, no pupil moved.
--
-- Run:    mysql -h HOST -u USER -p DBNAME < scripts/sql/2026_12_10_section_availability.sql
-- Revert: UPDATE sm_class_sections SET active_status = 1 WHERE ... the preview names each row.

-- ── ADMINER ───────────────────────────────────────────────────────────────────────────────────────
-- Run the PREVIEW on its own first:
--
--   SELECT cl.class_name, s.section_name, cs.active_status
--     FROM sm_class_sections cs
--     JOIN sm_classes cl ON cl.id = cs.class_id
--     JOIN sm_sections  s  ON s.id = cs.section_id
--    WHERE cs.academic_id = (SELECT id FROM sm_academic_years WHERE active_status = 1 LIMIT 1)
--      AND cl.class_name IN ('UPPER BASIC 7','MIDDLE BASIC 5')
--    ORDER BY cl.class_name, s.section_name;
--
-- ────

-- ── 1. Deactivate UPPER BASIC 7's B and C pairings (A stays) ─────────────────────────────────────
UPDATE sm_class_sections cs
  JOIN sm_classes cl ON cl.id = cs.class_id
  JOIN sm_sections  s ON s.id = cs.section_id
   SET cs.active_status = 0
 WHERE cs.academic_id = (SELECT id FROM sm_academic_years WHERE active_status = 1 LIMIT 1)
   AND cl.class_name = 'UPPER BASIC 7'
   AND UPPER(TRIM(s.section_name)) IN ('B', 'C')
   AND cs.active_status = 1;

-- ── 2. Give MIDDLE BASIC 5 its C section ─────────────────────────────────────────────────────────
--
-- The section row itself is the year's shared `C` — reused, never duplicated. That is the same rule
-- `createClass` follows; duplicating it is what produced the invisible-class bug repaired by
-- 2026_12_08_upper_basic_section_repair.sql.
INSERT INTO sm_class_sections (active_status, class_id, section_id, school_id, academic_id)
SELECT 1, cl.id, s.id, cl.school_id, cl.academic_id
  FROM sm_classes cl
  JOIN sm_sections s
    ON s.academic_id = cl.academic_id
   AND s.school_id   = cl.school_id
   AND UPPER(TRIM(s.section_name)) = 'C'
   AND s.active_status = 1
 WHERE cl.class_name = 'MIDDLE BASIC 5'
   AND cl.active_status = 1
   AND cl.academic_id = (SELECT id FROM sm_academic_years WHERE active_status = 1 LIMIT 1)
   AND NOT EXISTS (
     SELECT 1 FROM sm_class_sections cs
      WHERE cs.class_id = cl.id AND cs.section_id = s.id AND cs.academic_id = cl.academic_id
   );

-- Ledger entry, guarded so a re-run adds nothing.
INSERT INTO migrations (migration, batch)
SELECT '2026_12_10_section_availability',
       COALESCE((SELECT MAX(batch) FROM migrations), 0) + 1
  FROM DUAL
 WHERE NOT EXISTS (
   SELECT 1 FROM migrations WHERE migration = '2026_12_10_section_availability'
 );

-- Post-verify: the pairings as a picker would see them. Expect UPPER BASIC 7 with A only, and
-- MIDDLE BASIC 5 with A, B and C.
SELECT cl.class_name, GROUP_CONCAT(s.section_name ORDER BY s.section_name) AS active_sections
  FROM sm_class_sections cs
  JOIN sm_classes cl ON cl.id = cs.class_id
  JOIN sm_sections  s ON s.id = cs.section_id
 WHERE cs.academic_id = (SELECT id FROM sm_academic_years WHERE active_status = 1 LIMIT 1)
   AND cs.active_status = 1
   AND s.active_status = 1
   AND cl.class_name IN ('UPPER BASIC 7', 'MIDDLE BASIC 5')
 GROUP BY cl.class_name
 ORDER BY cl.class_name;
