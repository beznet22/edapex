# 13 · Pupil identity and names

A pupil's name lives in three columns on `sm_students`: `first_name`, `last_name` and `full_name`.
Only the first two are real data. `full_name` is a **derived display value**, and holding it as a
stored copy is the source of every problem in this document.

## The rule

> `full_name = first_name + " " + last_name`, and the **pupil record is authoritative** — never a
> photographed paper, never a file import.

Screens were reading different columns and disagreeing about the same child:

| Screen | Reads | Shows for id 847 |
|---|---|---|
| View / Edit dialog | `first_name` + `last_name` | MSENDOO SHAKPANDE |
| Students list, search | `full_name` | MSENDO SHAKPANDE |
| Report card / PDF | `full_name` | MSENDO SHAKPANDE |

Same table, same row, three answers. A pupil reported as "missing" (admission 991) was there the
whole time: her profile said `MERCY TORKWASE` / `MANASSEH`, but `full_name` held another child's
name, and every search box reads `full_name`.

## Why the columns diverged — three writers

Names were written by three paths, and two of them touched only some of the columns.

| Writer | Wrote | Kept in sync |
|---|---|---|
| Year bootstrap / import | all three, independently | **no** — the origin of most damage |
| `updateStudent` (profile edit) | parts **and** a derived `full_name` | yes |
| `upsertMarksheet` (scan commit) | `full_name` only, from the paper | **no** |

The marksheet writer was the worst of them. It read the name off the scanned sheet and wrote it over
`full_name` alone, so a paper read as "MSENDO" renamed the report while the profile stayed "MSENDOO" —
and the next profile edit re-derived `full_name` from the parts and silently reverted the paper.
Either side could win, and neither could be trusted.

## What was changed

**`updateStudent` derives `full_name`.** When the caller supplies `first_name` or `last_name` without
an explicit `full_name`, the full name is computed from the parts. An explicit value still wins, so
callers that deliberately set a display name are not overridden.

**`upsertMarksheet` no longer writes the name.** The record owns it. A disagreement between the paper
and the record is logged, not persisted:

```
[marksheet] name on paper ("MSENDO") differs from the pupil record ("MSENDOO SHAKPANDE")
            for student 847; keeping the record
```

`scan-mapper.ts` already documented that a photographed sheet must never rename a real pupil. The
service now agrees with it.

## Data repairs

`scripts/sql/2026_12_11_student_name_repair.sql` — applied to production.

| Adm | Was | Now | Basis |
|---|---|---|---|
| 925 | MSENDO SHAKPANDE | MSENDOO SHAKPANDE | profile and report must agree |
| 991 | DIVINE MESUGHSHATER AONDCHETMBER | MERCY MANASSEH TORKWASE | name given by the school |

**Held, not repaired** — the wrong name is provable, the right one is not:

| Adm | `full_name` holds | Why held |
|---|---|---|
| 994 | ARIELLE ONSTE OKPO | a misspelling of the pupil at admission 990, one row away — the correct name cannot be established from this database |
| 1019 | DOOFANTER ARUKAH IORNENGE | assembled from names belonging to other pupils; no source in the data |
| 80 | DELIGHT  AIGBOO UGBOJI | school asked for it to be left alone |

`MERCY MANASSEH TORKWASE` is deliberately **not** `first_name || last_name` — the school wants the
surname first. That is why the 82 remaining rows with a differing `full_name` cannot be normalised in
bulk.

## Finding this class of defect

Every row whose `full_name` shares no token with either name part is suspect:

```sql
SELECT id, admission_no, first_name, last_name, full_name
  FROM sm_students
 WHERE first_name IS NOT NULL AND last_name IS NOT NULL AND full_name IS NOT NULL AND full_name <> ''
   AND INSTR(UPPER(full_name), UPPER(SUBSTRING_INDEX(TRIM(last_name),  ' ', 1))) = 0
   AND INSTR(UPPER(full_name), UPPER(SUBSTRING_INDEX(TRIM(first_name), ' ', 1))) = 0;
```

A weaker form — `full_name <> CONCAT(first_name, ' ', last_name)` — returns ~82 of 994 rows but most
are case or word-order differences (`Taversima Kumaoron` vs `TAVERSHIMA KUMAORON`), which are
cosmetic and will self-correct as each pupil is next edited.

## Search behaviour

Both the roster query and the claim pool match **name tokens or the admission number**, which is why
a pupil with a wrong `full_name` can still be found by typing their admission number. That is the
workaround to hand someone while a name is under repair.

## Tests

- `tests/unit/people/class-category-sync.test.ts` — class → category, the same "stored copy of a
  derived fact" trap applied to the mark scheme.
- `tests/unit/people/staff-password-policy.test.ts`, `login-landing.test.ts` — unrelated to names,
  listed here because they exercise the same people page.

## Known gaps

- The 82 rows above are unnormalised by design.
- Admissions 994 and 1019 are still wrong and need a register check, or the pupil's photo, to decide.
- `full_name` is still stored rather than computed. Removing the column would eliminate this class of
  bug permanently, but every search and report depends on it, so that is a migration rather than a
  fix.
