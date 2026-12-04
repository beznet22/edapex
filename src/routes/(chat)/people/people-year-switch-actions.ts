import { and, eq } from "drizzle-orm";
import { getDatabase } from "$lib/server/db";
import { smAcademicYears, smGeneralSettings } from "$lib/server/db/sms-schema";
import { isAdminOrIt } from "$lib/server/people/people-access";
import type { AuthUser } from "$lib/types/auth-types";

export type SetActiveYearResult = { ok: true; yearId: number } | { ok: false; status: number; error: string };

/**
 * Caller contract: after a success, the *request-scoped* provider's configuration cache must be
 * refreshed. It caches settings, years and the resolved active year for five minutes
 * (`base.repo.ts:29`), and it lives on `locals.peopleProvider`, so busting it requires that same
 * instance — a freshly built provider would prime a cache nobody reads.
 *
 * This is why the action returns the year id rather than refreshing itself: the caller in
 * `+page.server.ts` holds `locals`.
 */

/**
 * Make one year the current one.
 *
 * The rule matches the New year bootstrap's, deliberately: clear the flag on every year for the
 * school, then set it on the chosen one. Narrowing it to "clear the previously active year" would
 * assume at most one year is flagged, and the schema does not enforce that — three were flagged
 * active at once before `2026_12_03` normalised them. Clearing everything is what makes "exactly one
 * active year" true regardless of how the table got into its current state.
 *
 * `sm_general_settings` mirrors the choice because readers of that table (the academic calendar, the
 * settings page) resolve the year from the column rather than joining `sm_academic_years`.
 */
export async function setActiveYearAction(
  user: AuthUser | null | undefined,
  form: FormData
): Promise<SetActiveYearResult> {
  if (!user || !isAdminOrIt(user)) {
    return { ok: false, status: 403, error: "Only an administrator can change the academic year" };
  }

  const yearId = Number(form.get("yearId"));
  if (!Number.isInteger(yearId) || yearId <= 0) {
    return { ok: false, status: 400, error: "Choose a year" };
  }

  const schoolId = user.schoolId ?? 1;
  const db = await getDatabase();

  const [year] = await db
    .select({ id: smAcademicYears.id, title: smAcademicYears.title })
    .from(smAcademicYears)
    .where(and(eq(smAcademicYears.id, yearId), eq(smAcademicYears.schoolId, schoolId)))
    .limit(1);

  if (!year) {
    return { ok: false, status: 404, error: "That year does not exist for this school" };
  }

  await db.transaction(async (tx) => {
    await tx
      .update(smAcademicYears)
      .set({ activeStatus: 0 })
      .where(eq(smAcademicYears.schoolId, schoolId));

    await tx
      .update(smAcademicYears)
      .set({ activeStatus: 1 })
      .where(and(eq(smAcademicYears.id, yearId), eq(smAcademicYears.schoolId, schoolId)));

    await tx
      .update(smGeneralSettings)
      .set({ academicId: yearId, sessionId: yearId })
      .where(eq(smGeneralSettings.schoolId, schoolId));
  });

  return { ok: true, yearId };
}
