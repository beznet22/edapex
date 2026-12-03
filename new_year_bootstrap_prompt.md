Analyze the codebase and produce an implementation plan for a "bootstrap new academic year" pipeline.

Goal: one admin action on `/people` that rolls the school into 2026/2027 by:
1. Carrying over all teachers and their subject/class assignments.
2. Promoting every student with an active class to their next class.
3. Recording an audit trail of every change.

Context:
- Edapex DB schema was ported from legacy Laravel schoolify — see `/home/beznet/Workspace/schoolify/docs/academic.md`.
- Report output goes to `docs/people-page`.

Deliverables:
- Data model gaps (year/session, enrollment history, audit table).
- Promotion rules: next-class mapping, repeaters, graduating/leaving students.
- Edge cases: students without active classes, inactive students, teachers with no assignments, missing next class.
- Idempotency, transactions, rollback.
- UI: a "Close Year / New Year" menu item on `/people` (admin-only) with a clone-from-previous-year flow.

Plan and Report only — no code changes yet.
