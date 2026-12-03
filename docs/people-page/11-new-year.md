# 11 — New Year Bootstrap

Admin-only rollover of one academic year into the next. One menu item on `/people`
(**New** → **New year**), one transaction, no deletes.

Approved plan: `~/.commandcode/plans/new-year-bootstrap-pipeline.md` (rev. 3).

## Why a rollover is not a rename

Every academic year owns its **own** class, section, subject, exam and exam-setup rows —
`academic_id` is on all of them. `LOWER BASIC 2` in 2025/2026 (id 18) is a different row from
`LOWER BASIC 2` in 2026/2027. A rollover therefore **clones the structure and remaps ids**; a
pupil cannot keep `class_id = 18` across the boundary.

`sm_staffs` has no `academic_id`. Teachers are year-agnostic — only their **assignment** rows are
cloned.

## The class ladder

There is no ordering column in the legacy schema, so the ladder lives in code:

`src/lib/server/people/class-ladder.ts`

```
DAYCARE → CRECHE → NURSERY 1 → NURSERY 2 → GRADE K
        → LOWER BASIC 1 → 2 → 3 → MIDDLE BASIC 4 → 5 → 6
        → UPPER BASIC 7 → (terminal)
```

The order is **not** guessed. It was derived from the live 2025/2026 roster by average pupil age:

| Class | Avg age | | Class | Avg age |
|---|---|---|---|---|
| DAYCARE | 2.2 | | LOWER BASIC 1 | 7.3 |
| CRECHE | 3.3 | | LOWER BASIC 2 | 7.9 |
| NURSERY 1 | 4.2 | | LOWER BASIC 3 | 9.2 |
| NURSERY 2 | 5.2 | | MIDDLE BASIC 4 | 10.5 |
| GRADE K | 6.3 | | MIDDLE BASIC 5 | 10.9 |
| | | | MIDDLE BASIC 6 | 12.0 |

The numbers are **absolute levels** — LOWER BASIC runs 1–3 and MIDDLE BASIC continues 4–6. UPPER
BASIC therefore continues at **7**, matching the printed log book exactly (`UPPER BASIC 7`,
`Category: UPPERBASIC7`).

The **category** is `UPPERBASIC` — the family name — the same way `LOWERBASIC` covers LOWER BASIC
1–3 and `MIDDLEBASIC` covers MIDDLE BASIC 4–6. Only the class row carries the level number. The
paper's `UPPERBASIC7` text is irrelevant to scanning, because `category` is read from the database,
never from the page.

Class names in the database are not clean: `NURSERY  1` and `MIDDLE  BASIC 4` carry double spaces.
Every comparison goes through `normalizeClassName`.

## Progression columns

`scripts/sql/2026_12_01_sm_classes_progression.sql` adds three nullable ints to `sm_classes`:

| Column | Meaning |
|---|---|
| `sort_order` | position within its category |
| `rank` | absolute ladder position, 1…N |
| `next_class_id` | explicit target; `NULL` = terminal |

Resolution order at promote time:

```
next_class_id IS NOT NULL           → use it
else rank + 1 in the same year      → use that
else                                → terminal → graduate
```

**Seeding is per year, never global.** Successors resolve against that year's own rows by name, so
a `next_class_id` cannot point across academic years. `findCrossYearLinks` asserts this in
preflight and in the integration test.

## Pipeline stages

All stages run inside one `db.transaction`.

| Stage | What happens |
|---|---|
| 0 — Preflight | Read-only. Blocks on duplicate current records, cross-year links, missing `rank`, and an already-populated target year |
| 1 — Structure | Create/reuse the target year, clone classes, sections, class-sections, subjects, exam types, exams, exam setups, grade bands |
| 2 — Assignments | Clone `sm_assign_subjects`, deduping on `(school, academic, class, section, subject)` — the schema has no unique index |
| 3 — Pupils | Promote / graduate / hold back, one pupil at a time through `promoteStudent` |
| 4 — Activate | Only after everything else; the year becomes current last |

### Destinations resolve by name, never by id

Class ids are **per academic year** — `LOWER BASIC 2` is id 18 in 2025/2026 and a fresh id in
2026/2027. Any id lookup across the boundary either misses or silently matches an unrelated class.

An earlier draft of this pipeline resolved `next_class_id` from the *source* year's rows, which made
every MIDDLE BASIC 6 pupil look terminal: UPPER BASIC 7 does not exist in 2025/2026, so there was no
row to point at. The wizard reported **"18 will graduate"** and the write path would have set
`is_graduate = 1` on all of them, silently removing them from school.

The successor name now comes from `nextLadderClass()`, and the destination id is looked up by that
name in the **target** year. A missing destination is reported as a blocker, never as graduation.

**Nobody graduates from 2025/2026** — UPPER BASIC 7 is the terminal rung, and the run creates it
before candidates resolve.

### Term titles roll forward

`nextTermTitle()` rewrites the trailing `/YYYY` when cloning `sm_exam_types`, so 2026/2027 does not
print last year's exam window on this year's reports:

```
FIRST TERM EXAMINATION - DEC/2025          → FIRST TERM EXAMINATION - DEC/2026
SECOND TERM EXAMINATION - MCH/2026         → SECOND TERM EXAMINATION - MAR/2027
THIRD TERM EXAMINATION- JULY/2026          → THIRD TERM EXAMINATION- JULY/2027
FIRST TERM EXAMINATION  - NOV/ 2024        → FIRST TERM EXAMINATION  - NOV/2025
```

`MCH` is respelled to **MAR**, the standard abbreviation the sibling terms already use. The
inconsistent `EXAMINATION  -` spacing and the spelled-out `JULY` are preserved — that history is not
ours to rewrite, and changing it would break continuity with titles already on parents' PDFs.

### `exam_term_id` is part of the clone

`sm_exam_setups` carries `exam_term_id`, and `loadScanFacts` filters on it:

```ts
and(eq(smExamSetups.academicId, …), eq(smExamSetups.examTermId, input.examTypeId))
```

Omitting it leaves every cloned setup unattached, so **every scan in the new year finds zero column
titles** — silent, and fatal to the scanner. The clone maps the source term id through `examTypeMap`.


### Who gets promoted

Auto-selected only when **all** hold:

- current record for the source year (`is_default = 1`, `active_status = 1`, `is_graduate = 0`)
- `sm_students.active_status = 1`
- an active `sm_result_stores` row for the year — "committed" means the marksheet was saved
- category is not `DAYCARE` (the baby room is promoted by hand)
- a resolvable destination class

Everyone else — including DAYCARE pupils and anyone without committed results — can be added by
hand in step 3 of the wizard.

### Graduation

Terminal class → `is_default = 0`, `is_promote = 1`, `is_graduate = 1` on the source record. **No
new record is created** and `sm_students.active_status` stays 1, so history remains queryable. The
legacy `graduates` table is not used: its `session_id` FKs to `sm_sessions`, not
`sm_academic_years`.

### Repeaters

Held-back pupils are written as `resultStatus: "REPEATED"` into the **same class in the new year**,
so the history row is honest rather than the pupil silently vanishing.

## UPPER BASIC 7

New for 2026/2027: one class, sections **A, B, C**, and 11 subjects —
`MATH, ENG, CCA, CRS, INT. SCI, ICT, PHE, CIVIC, FRENCH, PVS, HISTORY`.

Mark scheme is MIDDLEBASIC's: `MTA 30 · CA 10 · REPORT 10 · EXAM 50`.

`UPPERBASIC` is registered in **six** code places plus one data row:

| File | Change |
|---|---|
| `src/lib/types/sms-types.ts` | `CATEGORY` |
| `src/lib/schema/marksheet.ts` | `categoryEnum`, `TITLES_BY_CATEGORY`, inline `z.enum` |
| `src/lib/server/people/scan/scan-mapper.ts` | `TITLES_BY_CATEGORY`, `GRADERS` branch |
| `src/lib/constants/assessment.ts` | `EXAM_MARK_MAXIMUMS` |
| `sm_student_categories` | one row, `category_name = 'UPPERBASIC'` |

**Exactly one category row.** Every reader of `sm_student_categories` ignores `academic_id`
(`student.repo.ts`), and `resolveStudentCategoryId` matches on the exact string with `LIMIT 1`. A
second row with the same name would make category resolution ambiguous.

## Categories: what the code actually does

Worth stating plainly, because the docs were misleading:

- `categoryEnum.parse` runs **on commit** in `scan-facts.ts`. The paper prints `Category: CRECHE`,
  but **`CRECHE` is not a member** — so `toCategory` throws for a CRECHE pupil unless the stored
  category is one of the five known values.
- `creche → DAYCARE` exists only in `CATEGORY_MAP` in `src/lib/utils/marksheet-ast-parser.ts` —
  the **markdown fixture parser**, a different path that does not gate commits.
- Live data: no CRECHE category row exists; the 50 CRECHE pupils are stored as `NURSERY`.

## Rollback

The transaction means a failure leaves nothing behind. Re-running against a target that already
has `sm_class_sections` rows is refused — resume, never a second clone.

## Verification

| Layer | Command | Result |
|---|---|---|
| Ladder | `npx vitest run tests/unit/people/class-ladder.test.ts` | 15 pass |
| Integration | `RUN_LIVE_E2E=1 npx vitest run --project integration tests/integration/year-bootstrap.test.ts` | 4 pass — includes a full clone inside a rolled-back transaction, asserting zero residue |
| Types | `pnpm run check` | 0 errors |
| Regression | `npx vitest run --project unit` | 965 pass; 31 pre-existing failures identical on a clean checkout |
