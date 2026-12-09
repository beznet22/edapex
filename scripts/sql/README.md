# SQL migrations

Hand-applied schema changes. There is no migration runner for these — Drizzle owns `drizzle/`, and
these files are the changes that were written by hand and applied directly.

**The rule: every new file adds a row to the table below and a check to `verify-schema.sql`, in the
same commit.** A migration nobody can find is a migration that gets applied twice or not at all.

---

## Before touching production

Run the read-only check first:

```bash
mysql -h HOST -u USER -p DBNAME < scripts/sql/verify-schema.sql
```

It changes nothing. It prints `PASS` / `MISSING` per capability, then which migrations the ledger has
recorded, then a few data-sanity counts.

Then: apply **only** the files whose capabilities read `MISSING`, in the order below, and run the check
again. The diff is the proof.

Never apply DDL to production to discover whether the DDL was needed.

---

## The files

| File | What it changes | Needed by | Idempotent | Mutates data |
|---|---|---|---|---|
| `2026_11_24_teacher_remarks_metadata.sql` | adds `teacher_remarks.metadata LONGTEXT NULL` | the PWA document scanner | yes | no |
| `2026_12_01_sm_classes_progression.sql` | adds `sm_classes.sort_order`, `.rank`, `.next_class_id` | the New year wizard / promotion ladder | yes | no |
| `2026_12_03_deactivate_orphan_years.sql` | sets `active_status = 0` on academic years with no classes | active-year resolution | yes | **yes** |
| `2026_12_04_enrollment_uniqueness.sql` | adds generated `student_records.default_key` + unique `uniq_default_per_year` | the claim pool's double-claim guardrail | yes | no |
| `2026_12_05_admission_number_unique.sql` | unique `(school_id, admission_no)` on `sm_students` | admission | yes | no |
| `2026_12_06_admission_counter.sql` | creates `sm_admission_counters` (one row per school) | admission numbering | yes | no (seeded lazily by the app) |
| `2026_12_07_promotion_actor.sql` | adds `sm_student_promotions.teacher_id` | claim/transfer audit trail | yes | no |
| `2026_12_08_upper_basic_section_repair.sql` | repoints class/section pairings onto the section holding their offerings, drops the now-orphaned duplicate sections | the onboarding wizard / timetable / attendance (a mispaired class is invisible) | yes | **yes** |
| `2026_12_09_student_category_from_class.sql` | sets `student_category_id` from the pupil's class, **active year only** | the marks scanner's mark scheme | yes | **yes** |

`drop-mysql-telegram-artifacts.sql` is a one-off cleanup, not part of the schema history.

### Deliberately not applied

`2026_12_02_promotion_register.sql` — **deleted, never applied.** It created two staging tables for
the `/people/promotions` reconciliation workflow, which the claim pool replaced. The state it held
(who claimed which pupil) is recorded in `student_records`, which is the source of truth rather than a
mirror of it. A staging table that duplicates a fact already held elsewhere is a second source of
truth, and it drifts.

---

## Order

Dependencies are few, but they are real:

```
2026_11_24   before the marks scanner is deployed to that environment
2026_12_01   before any New year bootstrap run
2026_12_04   before any claim is taken
2026_12_05   before admission mints its first number
2026_12_06   with 2026_12_05
2026_12_07   before the Claimed view is deployed — its join reads the column
2026_12_08   any time; it repairs data, not schema. Run `verify-schema.sql` first — the check
             reports the count it will fix, and running it on a healthy database changes nothing.
2026_12_09   after the category-sync code fix is deployed, so the repair is not immediately undone
             by the next promotion. Active year only by request — re-run per year if that changes.
2026_12_03   last — it inspects class rows the others do not create
```

**None of these is "already applied".** Whether an environment has a given migration is a question for
`verify-schema.sql`, per environment — it was applied on dev, which says nothing about production.
Every file is idempotent, so applying one twice costs nothing and guessing wrong costs a broken
deploy.

`2026_11_24` is the one most likely to be assumed rather than checked, because it predates this
handbook. It is not optional: `scan-status.ts` and `scan-budget.ts` select `teacher_remarks.metadata`
directly, so without the column the roster's scan column and the scan page fail with
`ER_BAD_FIELD_ERROR`. It ships with the marks-scanner feature, not with claiming, so an environment
running the scanner needs it whether or not it has any of the 2026_12_* files.

---

## Conventions these files follow

**Guarded by `information_schema` + `PREPARE`.** `ADD COLUMN IF NOT EXISTS` is MariaDB-only, and some
`PREPARE` forms are MySQL-only, so these use the narrow form both engines accept. Verified on
MariaDB 11.5.2 (dev) and MySQL 8.0.41.

**Ledger entry at the end**, guarded by `WHERE NOT EXISTS`, using `FROM DUAL` + a scalar subquery.
Writing it as `INSERT … SELECT … FROM migrations` does not work: an aggregate without `GROUP BY`
always yields a row, so the guard filters nothing and `MAX(batch)` of the empty set still inserts —
silently recording batch 1.

**State the blast radius in the header.** Which table, how many rows, and whether it locks. A migration
whose file says "3,728 rows / 1.92 MB, nullable column, metadata-only" can be approved; one that says
nothing cannot.

**No `DELETE` on these tables.** `sm_students.academic_id` and `student_records.academic_id` are both
`ON DELETE CASCADE` from `sm_academic_years`, and `student_records` cascades into `sm_result_stores`
and `sm_mark_stores`. Deleting a year deletes its pupils and their marks. This has destroyed the dev
database more than once.

**Check the precondition before asserting a constraint.** A `UNIQUE` index fails outright on dirty
data. Count the duplicates first and write a report rather than leaving a half-applied migration.

---

## Verifying after applying

Each file ends with a post-verify `SELECT`. Expected output is noted in the file. `verify-schema.sql`
re-checks all of it from one place.
