# 12 · Admission and claiming

Replaces the old `/people/promotions` reconciliation page. The school's register is no longer the
placement authority — teachers claim pupils, and the register is reduced to **new pupils only**.

## Why the change

The CSV-based page asked staff to match 686 register rows to 805 database learners one at a time. It
worked, but it assumed the register could identify children. Measured against real data, only **half**
could be pinned automatically:

| Outcome | Rows |
|---|---|
| Date of birth + name agree | 329 |
| Identical name tokens, date agrees or is absent | 14 |
| Identical name, date contradicts | 71 |
| Date only, similar name | 15 |
| No name match at all | 256 |

Worse, the unmatched rows were concentrated in the entry classes: the register put pupils in `DAYCARE`
whom the database had in `CRECHE`. No amount of matching resolves that — it is a disagreement about
where children sit, and only a teacher knows.

So the question changed from *"does this register row match this learner?"* to *"is this pupil in my
class?"* — which a teacher answers from the physical register without any help.

## The two surfaces

### `Students` tab — claiming

A teacher logs in, sees every active pupil from the previous year not yet enrolled in the target year,
and claims the ones on their roll.

- **Pool** = active, has a source-year record, not already in the target year, not graduated.
- **Claim** calls `promoteStudent` with `resultStatus = "PROMOTED"` — no second write path. That
  method already vacates the source record, writes the audit row, mints a roll number and migrates
  chat groups.
- **Release** calls `demoteStudent`, the exact inverse: vacates the target record, restores the
  source, deletes the promotion row. The pupil returns to the pool.
- **Class picker** appears only when a teacher holds more than one class/section.

`Roster` is the renamed former Students tab — the current class roll, unchanged.

### `/people/admission` — new pupils

Reads `LLA_New_Students_2026.csv` (116 rows, all `Status = New`) through a form action; **no staging
table**. Progress is derived: the page lists CSV rows whose pupil is absent from `sm_students`, so a
clerk who admits 60 and closes the tab returns to the remaining 56.

Parent linkage needs no new code — `createStudentIfNotExists` already resolves an existing `sm_parents`
row by sibling admission number, then guardian email. The export supplies `sibling_admission_no` when
exactly one sibling exists, which turns an ambiguous email match into a stated fact.

## The four guardrails

| Rule | Mechanism |
|---|---|
| No double claims | `uniq_default_per_year` on `student_records.default_key` — a database constraint, so two teachers clicking at once yields `ER_DUP_ENTRY` rather than a race |
| Release / undo | `demoteStudent`, available while the target year is active |
| Graduation | bulk `is_graduate = 1` on terminal classes, from the header's 3-dot menu; both the pool and roster queries exclude graduates |
| Leftovers audit | re-reads the pool after the window; each remaining pupil is marked withdrawn or assigned manually |

## Year resolution

**Target = the year flagged active.** Source = the most recent earlier year that still holds pupils,
chosen from enrolment counts.

Not `source + 1`: the moment `2026/2027` was activated that rule demanded `2027/2028`, and during a
partial rollover it moved as pupils were placed.

## Schema

| Migration | Purpose |
|---|---|
| `2026_12_01_sm_classes_progression.sql` | ladder columns for the New year wizard |
| `2026_12_04_enrollment_uniqueness.sql` | the double-claim guardrail |
| `2026_12_05_admission_number_unique.sql` | one pupil per admission number |
| `2026_12_06_admission_counter.sql` | a number is never reissued after a deletion |
| `2026_12_03_deactivate_orphan_years.sql` | clears `active_status` on years with no classes |

Run `scripts/sql/verify-schema.sql` before and after. It is read-only, reports `PASS`/`MISSING` per
capability, and works on a database that has none of the new objects — so you never apply DDL to find
out whether DDL is needed.

## Removed

`/people/promotions`, its staging tables (`promotion_register_imports`, `promotion_register_rows`),
`register.repo.ts`, `decision.service.ts` and `match.ts`. The reconciliation workflow those served no
longer exists, and a staging table that mirrors a fact `student_records` already holds is a second
source of truth waiting to drift.

`2026_12_02_promotion_register.sql` was deleted before it ever reached production.

## Known open items

- **3 pupils are flagged `existing-pupil`** in the new-students export: their name matches someone
  already enrolled. Each needs a human decision — the same child (link) or a namesake (admit). The
  page refuses to submit until "Different child" is ticked.
- **12 duplicate pupil names** exist in the database (e.g. `ISAAC OWOFU AHMODU`, admissions 988 and
  1033). They will appear as two identical rows in the pool.
- **`MIDDLE BASIC 6` carries no section letter** in the register, though 22 of its pupils land in
  section A. Unconfirmed with the school.
