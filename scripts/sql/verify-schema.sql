-- verify-schema.sql
--
-- READ-ONLY. Answers "what does THIS database actually have?" without changing anything.
--
-- Run against production BEFORE applying migrations and again AFTER. The diff between the two runs is
-- the proof the migrations landed — and running it first is what stops you applying DDL purely to find
-- out whether the DDL was needed.
--
-- Safe on any database, at any time, in production. No ALTER, no INSERT, no UPDATE, no DELETE, no DDL.
--
-- ── ADMINER ───────────────────────────────────────────────────────────────────────────────────────
-- Paste the WHOLE file into the "SQL command" box and press Execute.
--
-- Adminer displays only the LAST result set of a multi-statement submission, which is why everything
-- here is one `UNION ALL` rather than three separate SELECTs. The output is a single table:
--
--     section       item                                   status
--     capability    student_records.default_key            MISSING
--     …
--     ledger        2026_12_04_enrollment_uniqueness       NOT RECORDED
--     …
--     precondition  duplicate (school, admission_no)  …    0
--
-- Anything MISSING or NOT RECORDED sorts to the top of its own section, so the actionable rows come
-- first. `precondition` values are counts, not verdicts — read the `[want …]` note beside each.
--
-- ── mysql CLI ────────────────────────────────────────────────────────────────────────────────────
--   mysql -h HOST -u USER -p DBNAME < scripts/sql/verify-schema.sql

SELECT section, subject AS item, status
FROM (
  -- ── 1. Capabilities: one row per object a feature needs ────────────────────────────────────────
  SELECT
    1 AS section_order,
    'capability' AS section,
    -- The specific object, not the feature family: `student_records.default_key` is what the reader
    -- needs to name when asking someone to apply a migration.
    CONCAT(capability, ' → ', object) AS subject,
    CASE WHEN present = 1 THEN 'PASS' ELSE 'MISSING' END AS status,
    CASE WHEN present = 1 THEN 1 ELSE 0 END AS ok_order,
    object AS tiebreak
  FROM (
    -- Scanner: the PWA document scanner writes its draft envelope here.
    -- Required by: 2026_11_24_teacher_remarks_metadata.sql
    SELECT 'scanner' AS capability, 'teacher_remarks.metadata' AS object,
      EXISTS (
        SELECT 1 FROM information_schema.COLUMNS
         WHERE TABLE_SCHEMA = DATABASE()
           AND TABLE_NAME   = 'teacher_remarks'
           AND COLUMN_NAME  = 'metadata'
      ) AS present

    UNION ALL
    -- New year wizard: the promotion ladder reads these instead of a side table.
    -- Required by: 2026_12_01_sm_classes_progression.sql
    SELECT 'class progression', 'sm_classes.next_class_id',
      EXISTS (
        SELECT 1 FROM information_schema.COLUMNS
         WHERE TABLE_SCHEMA = DATABASE()
           AND TABLE_NAME   = 'sm_classes'
           AND COLUMN_NAME  = 'next_class_id'
      )
    UNION ALL
    SELECT 'class progression', 'sm_classes.sort_order',
      EXISTS (
        SELECT 1 FROM information_schema.COLUMNS
         WHERE TABLE_SCHEMA = DATABASE()
           AND TABLE_NAME   = 'sm_classes'
           AND COLUMN_NAME  = 'sort_order'
      )
    UNION ALL
    SELECT 'class progression', 'sm_classes.rank',
      EXISTS (
        SELECT 1 FROM information_schema.COLUMNS
         WHERE TABLE_SCHEMA = DATABASE()
           AND TABLE_NAME   = 'sm_classes'
           AND COLUMN_NAME  = 'rank'
      )

    UNION ALL
    -- Claim guardrail: a second concurrent claim becomes a duplicate-key error, not a race.
    -- Required by: 2026_12_04_enrollment_uniqueness.sql
    SELECT 'enrollment uniqueness', 'student_records.default_key',
      EXISTS (
        SELECT 1 FROM information_schema.COLUMNS
         WHERE TABLE_SCHEMA = DATABASE()
           AND TABLE_NAME   = 'student_records'
           AND COLUMN_NAME  = 'default_key'
      )
    UNION ALL
    SELECT 'enrollment uniqueness', 'uniq_default_per_year',
      EXISTS (
        SELECT 1 FROM information_schema.STATISTICS
         WHERE TABLE_SCHEMA = DATABASE()
           AND TABLE_NAME   = 'student_records'
           AND INDEX_NAME   = 'uniq_default_per_year'
      )

    UNION ALL
    -- Admission: a shared admission number becomes impossible…
    -- Required by: 2026_12_05_admission_number_unique.sql, 2026_12_06_admission_counter.sql
    SELECT 'admission', 'uniq_admission_no_per_school',
      EXISTS (
        SELECT 1 FROM information_schema.STATISTICS
         WHERE TABLE_SCHEMA = DATABASE()
           AND TABLE_NAME   = 'sm_students'
           AND INDEX_NAME   = 'uniq_admission_no_per_school'
      )
    UNION ALL
    -- …and a deleted pupil's number can never be reissued.
    SELECT 'admission', 'sm_admission_counters',
      EXISTS (
        SELECT 1 FROM information_schema.TABLES
         WHERE TABLE_SCHEMA = DATABASE()
           AND TABLE_NAME   = 'sm_admission_counters'
      )

    UNION ALL
    -- Claim audit: names the teacher who claimed or transferred a pupil, so a disputed move can be
    -- traced. Required by: 2026_12_07_promotion_actor.sql
    SELECT 'claim audit', 'sm_student_promotions.teacher_id',
      EXISTS (
        SELECT 1 FROM information_schema.COLUMNS
         WHERE TABLE_SCHEMA = DATABASE()
           AND TABLE_NAME   = 'sm_student_promotions'
           AND COLUMN_NAME  = 'teacher_id'
      )
  ) capability_checks

  UNION ALL

  -- ── 2. Ledger: which expected migrations has this database recorded? ──────────────────────────
  SELECT
    2,
    'ledger',
    expected.migration,
    CASE WHEN m.migration IS NULL THEN 'NOT RECORDED' ELSE 'recorded' END,
    CASE WHEN m.migration IS NULL THEN 0 ELSE 1 END,
    expected.migration
  FROM (
    SELECT '2026_11_24_teacher_remarks_metadata' AS migration
    UNION ALL SELECT '2026_12_01_sm_classes_progression'
    UNION ALL SELECT '2026_12_03_deactivate_orphan_years'
    UNION ALL SELECT '2026_12_04_enrollment_uniqueness'
    UNION ALL SELECT '2026_12_05_admission_number_unique'
    UNION ALL SELECT '2026_12_06_admission_counter'
    UNION ALL SELECT '2026_12_07_promotion_actor'
  ) expected
  LEFT JOIN migrations m ON m.migration = expected.migration

  UNION ALL

  -- ── 3. Preconditions: read BEFORE applying ────────────────────────────────────────────────────
  -- The two unique indexes refuse to build on duplicate data, so these counts are the gate.

  -- Exactly one year should be flagged active.
  SELECT 3, 'precondition', 'active academic years  [want 1]', CAST(COUNT(*) AS CHAR), 1,
         'a-active years'
    FROM sm_academic_years WHERE active_status = 1

  UNION ALL
  -- …and it must actually have classes, or nobody can be placed into it.
  SELECT 3, 'precondition', 'active years that have classes  [want 1]', CAST(COUNT(*) AS CHAR), 1,
         'b-active with classes'
    FROM sm_academic_years y
   WHERE y.active_status = 1
     AND EXISTS (SELECT 1 FROM sm_classes c WHERE c.academic_id = y.id)

  UNION ALL
  -- Must be 0 before 2026_12_05 can create uniq_admission_no_per_school.
  SELECT 3, 'precondition', 'duplicate (school, admission_no)  [want 0]', CAST(COUNT(*) AS CHAR), 1,
         'c-duplicate admission numbers'
    FROM (
      SELECT school_id, admission_no FROM sm_students
       WHERE admission_no IS NOT NULL
       GROUP BY school_id, admission_no HAVING COUNT(*) > 1
    ) d1

  UNION ALL
  -- Must be 0 before 2026_12_04 can create uniq_default_per_year.
  SELECT 3, 'precondition', 'pupils with 2 live enrollments in a year  [want 0]', CAST(COUNT(*) AS CHAR), 1,
         'd-double enrollments'
    FROM (
      SELECT student_id, academic_id FROM student_records
       WHERE is_default = 1 AND academic_id IS NOT NULL
       GROUP BY student_id, academic_id HAVING COUNT(*) > 1
    ) d2

  UNION ALL
  -- `sm_general_settings.academic_id` and `sm_academic_years.active_status` record the same fact and
  -- nothing keeps them in step. The year-switch action writes both in one transaction, but a manual
  -- `UPDATE sm_academic_years SET active_status = 1` leaves settings on the previous year. Staging
  -- hit exactly this, and it presented as "marks committed but View Result is blank": result reads
  -- resolve the year through this row, so the new term was looked up under the old year.
  --
  -- Reported as n/a when no year is flagged active, because that state is legitimate mid-rollover.
  SELECT 3, 'precondition', 'settings year matches the active year  [want OK]',
         CASE
           WHEN (SELECT COUNT(*) FROM sm_academic_years WHERE active_status = 1) = 0
             THEN 'n/a - no active year'
           WHEN (SELECT academic_id FROM sm_general_settings LIMIT 1) =
                (SELECT id FROM sm_academic_years WHERE active_status = 1 LIMIT 1)
             THEN 'OK'
           ELSE CONCAT(
             'DRIFT settings=',
             COALESCE((SELECT CAST(academic_id AS CHAR) FROM sm_general_settings LIMIT 1), 'NULL'),
             ' active=',
             COALESCE((SELECT CAST(id AS CHAR) FROM sm_academic_years WHERE active_status = 1 LIMIT 1), 'NULL')
           )
         END,
         1,
         'e-settings year drift'

  UNION ALL
  -- 0 is normal: the counter seeds itself from MAX(admission_no) on the next admission.
  --
  -- Read through information_schema, NOT `FROM sm_admission_counters`. This script must run on a
  -- database that does not have the table yet — that is its whole job — and a direct reference makes
  -- the entire query fail with ER_NO_SUCH_TABLE (1146), taking the capability checks down with it.
  -- The row count is the table's `TABLE_ROWS`, which for InnoDB is an estimate; it is here only to
  -- distinguish "empty, will reseed" from "already issuing numbers", so an estimate is sufficient.
  SELECT 3, 'precondition', 'admission counter rows  [0 = seeds on use]',
         COALESCE((
           SELECT CAST(TABLE_ROWS AS CHAR) FROM information_schema.TABLES
            WHERE TABLE_SCHEMA = DATABASE()
              AND TABLE_NAME   = 'sm_admission_counters'
         ), 'n/a — table missing'),
         1,
         'e-counter rows'

  UNION ALL
  -- A class can be paired with a section row while its offerings hang off a *different* section row
  -- with the same name — the duplicate-section bug from the UPPER BASIC 7 step of the New year
  -- wizard. `getClassSections` keys on the pair, so such a class is invisible in the onboarding
  -- picker, timetable, attendance and marks despite existing and being active.
  --
  -- Repaired by 2026_12_08_upper_basic_section_repair.sql. Expect 0. Any non-zero row names the
  -- class to look at.
  SELECT 3, 'precondition', 'classes paired with a section holding none of their offerings  [want 0]',
         CAST(COUNT(*) AS CHAR),
         1,
         'f-orphan pairings'
    FROM (
      SELECT cs.id
        FROM sm_class_sections cs
       WHERE cs.active_status = 1
         AND NOT EXISTS (
           SELECT 1 FROM sm_assign_subjects a
            WHERE a.class_id = cs.class_id AND a.section_id = cs.section_id
              AND a.academic_id = cs.academic_id AND a.active_status = 1
         )
         AND EXISTS (
           SELECT 1 FROM sm_assign_subjects a2
            WHERE a2.class_id = cs.class_id AND a2.academic_id = cs.academic_id
              AND a2.active_status = 1
         )
       GROUP BY cs.id
    ) orphan_pairs

  UNION ALL
  -- The marks scanner reads its mark scheme from the pupil's category, so a category that does not
  -- match the class applies the wrong columns. Promotion used to leave it stale; see
  -- 2026_12_09_student_category_from_class.sql. Expect 0.
  SELECT 3, 'precondition', 'pupils whose category disagrees with their class  [want 0]',
         CAST(COUNT(*) AS CHAR),
         1,
         'g-category drift'
    FROM (
      SELECT sr.id
        FROM student_records sr
        JOIN sm_students s ON s.id = sr.student_id
        JOIN sm_classes cl ON cl.id = sr.class_id
        LEFT JOIN sm_student_categories cat ON cat.id = s.student_category_id
       WHERE sr.academic_id = (SELECT id FROM sm_academic_years WHERE active_status = 1 LIMIT 1)
         AND sr.active_status = 1
         AND CASE
               WHEN REPLACE(UPPER(TRIM(cl.class_name)),'  ',' ') IN (
                 'DAYCARE','CRECHE','NURSERY 1','NURSERY 2','GRADE K',
                 'LOWER BASIC 1','LOWER BASIC 2','LOWER BASIC 3',
                 'MIDDLE BASIC 4','MIDDLE BASIC 5','MIDDLE BASIC 6','UPPER BASIC 7'
               ) THEN 1 ELSE NULL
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
    ) cat_drift
) AS checks
ORDER BY section_order, ok_order, tiebreak;
