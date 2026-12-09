import { error } from "@sveltejs/kit";
import type { Actions, PageServerLoad } from "./$types";
import { loadPeoplePage } from "./people-load";
import {
  claimStudentAction,
  createStaffAction,
  deactivateStaffAction,
  resetStaffPasswordAction,
  setStaffAdminAction,
  transferStudentAction,
  demoteStudentAction,
  mergeParentRecordsAction,
  retireParentRecordAction,
  updateParentContactAction,
  updateStaffAction,
} from "./people-actions";
import {
  assignTeacherAction,
  createClassAction,
  createOfferingsAction,
  deactivateAssignmentAction,
  unassignTeacherAction,
  createSubjectAction,
  unassignStaffAction,
  updateSubjectAction,
  resolveConflictAction,
  selfAssignAction,
} from "./people-assignment-actions";
import { actionFailure } from "./people-action-context";
import {
  createStudentAction,
  setStudentActiveAction,
  updateStudentAction,
} from "./people-student-actions";
import { preflightNewYearAction, runNewYearAction } from "./people-year-actions";
import { resolveActiveAcademicIdForRedirect } from "../people-bootstrap";
import { setActiveYearAction } from "./people-year-switch-actions";
import { ResultsRepository } from "$lib/server/repository/result.repo";

export const load: PageServerLoad = async ({ locals, url, parent }) => {
  if (!locals.user) {
    throw error(401, "Sign in to view people");
  }

  // The prelude and the provider are already resolved by the layout; this load only pays for the
  // open tab's query. The provider must be reused rather than rebuilt, or its configuration cache
  // is lost and the settings/year/exam-type queries run a second time.
  const { prelude, allowedClasses } = await parent();
  return await loadPeoplePage({
    user: locals.user,
    url,
    prelude,
    allowedClasses,
    provider: locals.peopleProvider,
  });
};

export const actions: Actions = {
  /**
   * Claim a pupil from the Students tab.
   *
   * Not `requireManager`: claiming is a teacher's job. The action itself checks that the target class
   * is one they actually teach.
   */
  claimStudent: async ({ request, locals }) => {
    const result = await claimStudentAction(locals.user, await request.formData());
    if (!result.ok) return actionFailure(result);
    return { success: true };
  },
  /**
   * Move an already-claimed pupil. Teacher-gated like claiming, not `requireManager` — correcting a
   * colleague's mistake is the whole point, and waiting for an admin would let the error reach term.
   */
  /** Grant or revoke admin. Admin-only; see `setStaffAdminAction` for the guards. */
  setStaffAdmin: async ({ request, locals }) => {
    const result = await setStaffAdminAction(locals.user, await request.formData());
    if (!result.ok) return actionFailure(result);
    return { success: true };
  },
  transferStudent: async ({ request, locals }) => {
    const result = await transferStudentAction(locals.user, await request.formData());
    if (!result.ok) return actionFailure(result);
    return { success: true };
  },
  demoteStudent: async ({ request, locals }) => {
    const result = await demoteStudentAction(locals.user, await request.formData());
    if (!result.ok) return actionFailure(result);
    return { success: true };
  },
  createStaff: async ({ request, locals }) => {
    const result = await createStaffAction(locals.user, await request.formData());
    if (!result.ok) return actionFailure(result);
    return { success: true, password: result.password };
  },
  updateStaff: async ({ request, locals }) => {
    const result = await updateStaffAction(locals.user, await request.formData());
    if (!result.ok) return actionFailure(result);
    return { success: true };
  },
  deactivateStaff: async ({ request, locals }) => {
    const result = await deactivateStaffAction(locals.user, await request.formData());
    if (!result.ok) return actionFailure(result);
    return { success: true };
  },
  resetStaffPassword: async ({ request, locals }) => {
    const result = await resetStaffPasswordAction(locals.user, await request.formData());
    if (!result.ok) return actionFailure(result);
    return { success: true, password: result.password };
  },
  createStudent: async ({ request, locals }) => {
    const result = await createStudentAction(locals.user, await request.formData());
    if (!result.ok) return actionFailure(result);
    return {
      success: true,
      studentId: result.studentId,
      studentPassword: result.studentPassword,
      parentPassword: result.parentPassword,
    };
  },
  updateStudent: async ({ request, locals }) => {
    const result = await updateStudentAction(locals.user, await request.formData());
    if (!result.ok) return actionFailure(result);
    return { success: true };
  },
  setStudentActive: async ({ request, locals }) => {
    const result = await setStudentActiveAction(locals.user, await request.formData());
    if (!result.ok) return actionFailure(result);
    return { success: true };
  },
  updateParentContact: async ({ request, locals }) => {
    const result = await updateParentContactAction(locals.user, await request.formData());
    if (!result.ok) return actionFailure(result);
    return { success: true };
  },
  mergeParents: async ({ request, locals }) => {
    const result = await mergeParentRecordsAction(locals.user, await request.formData());
    if (!result.ok) return actionFailure(result);
    return { success: true };
  },
  retireParent: async ({ request, locals }) => {
    const result = await retireParentRecordAction(locals.user, await request.formData());
    if (!result.ok) return actionFailure(result);
    return { success: true };
  },
  unassignStaff: async ({ request, locals }) => {
    const result = await unassignStaffAction(locals.user, await request.formData());
    if (!result.ok) return actionFailure(result);
    return { success: true, cleared: result.cleared };
  },
  createSubject: async ({ request, locals }) => {
    const result = await createSubjectAction(locals.user, await request.formData());
    if (!result.ok) return actionFailure(result);
    return { success: true, subjectId: result.subjectId, subjectName: result.subjectName, subjectCode: result.subjectCode };
  },
  updateSubject: async ({ request, locals }) => {
    const result = await updateSubjectAction(locals.user, await request.formData());
    if (!result.ok) return actionFailure(result);
    return { success: true, affectedClasses: result.affectedClasses };
  },
  createClass: async ({ request, locals }) => {
    const result = await createClassAction(locals.user, await request.formData());
    if (!result.ok) return actionFailure(result);
    return {
      success: true,
      classId: result.classId,
      className: result.className,
      created: result.created,
      added: result.added,
      sections: result.sections,
    };
  },
  createOfferings: async ({ request, locals }) => {
    const result = await createOfferingsAction(locals.user, await request.formData());
    if (!result.ok) return actionFailure(result);
    return {
      success: true,
      created: result.created ?? 0,
      reactivated: result.reactivated ?? 0,
      skipped: result.skipped ?? 0,
    };
  },
  assignTeacher: async ({ request, locals }) => {
    const result = await assignTeacherAction(locals.user, await request.formData());
    if (!result.ok) return actionFailure(result);
    return { success: true, updated: result.updated ?? 0, skipped: result.skipped ?? 0 };
  },
  resolveConflict: async ({ request, locals }) => {
    const result = await resolveConflictAction(locals.user, await request.formData());
    if (!result.ok) return actionFailure(result);
    return { success: true, deactivated: result.deactivated ?? 0 };
  },
  unassignTeacher: async ({ request, locals }) => {
    const result = await unassignTeacherAction(locals.user, await request.formData());
    if (!result.ok) return actionFailure(result);
    return { success: true };
  },
  deactivateAssignment: async ({ request, locals }) => {
    const result = await deactivateAssignmentAction(locals.user, await request.formData());
    if (!result.ok) return actionFailure(result);
    return { success: true };
  },
  setActiveYear: async ({ request, locals }) => {
    const result = await setActiveYearAction(locals.user, await request.formData());
    if (!result.ok) return actionFailure(result);

    /**
     * The provider caches the resolved active year for five minutes, and it is the same instance the
     * page load will use after `invalidateAll()`. Without forcing a refresh here the re-render still
     * resolves the *previous* year: the switcher's label snaps back and the header disagrees with the
     * Students pool, which reads years uncached. Refresh the instance the next load will read.
     */
    const provider = locals.peopleProvider;
    if (provider) {
      await provider.getRepo(ResultsRepository).loadConfigurations(true);
    }

    return { success: true, yearId: result.yearId };
  },
  selfAssign: async ({ request, locals, cookies }) => {
    const form = await request.formData();
    const result = await selfAssignAction(locals.user, form);
    if (!result.ok) return actionFailure(result);

    /**
     * The cookie holds the class the workspace opens on. Onboarding may claim several classes at
     * once, so it comes from the submitted payload rather than being re-derived — and falls back to
     * the first pick when only the legacy single-class fields are present.
     */
    const classesJson = form.get("classes");
    let first: { classId: number; sectionId: number; className: string | null; sectionName: string | null } | null =
      null;

    if (typeof classesJson === "string" && classesJson !== "") {
      try {
        const parsed: unknown = JSON.parse(classesJson);
        if (Array.isArray(parsed) && parsed.length > 0) {
          const head = parsed[0] as Record<string, unknown>;
          const classId = Number(head.classId);
          const sectionId = Number(head.sectionId);
          if (Number.isInteger(classId) && Number.isInteger(sectionId)) {
            first = {
              classId,
              sectionId,
              className: typeof head.className === "string" ? head.className : null,
              sectionName: typeof head.sectionName === "string" ? head.sectionName : null,
            };
          }
        }
      } catch {
        first = null;
      }
    }

    if (!first) {
      const classId = Number(form.get("classId"));
      const sectionId = Number(form.get("sectionId"));
      if (Number.isInteger(classId) && Number.isInteger(sectionId)) {
        first = {
          classId,
          sectionId,
          className: typeof form.get("className") === "string" ? String(form.get("className")) : null,
          sectionName:
            typeof form.get("sectionName") === "string" ? String(form.get("sectionName")) : null,
        };
      }
    }

    /**
     * `academicId` is resolved by the action from the active year; reading it from the form let a
     * stale submission stamp a cookie for a year that is no longer current.
     */
    const academicId = await resolveActiveAcademicIdForRedirect(locals.user?.schoolId ?? 1);

    if (first && academicId !== null) {
      cookies.set(
        "selected-class",
        JSON.stringify({
          classId: first.classId,
          sectionId: first.sectionId,
          academicId,
          className: first.className,
          sectionName: first.sectionName,
        }),
        {
          path: "/",
          httpOnly: true,
          sameSite: "lax",
          maxAge: 60 * 60 * 24 * 365,
        }
      );
    }

    return { success: true };
  },
  preflightNewYear: async ({ request, locals }) => {
    const result = await preflightNewYearAction(locals.user, await request.formData());
    if (!result.ok) return actionFailure(result);
    return { success: true, report: result.report };
  },
  runNewYear: async ({ request, locals }) => {
    const result = await runNewYearAction(locals.user, await request.formData());
    if (!result.ok) return actionFailure(result);
    return {
      success: true,
      targetAcademicId: result.targetAcademicId,
      promoted: result.promoted,
      graduated: result.graduated,
      repeated: result.repeated,
      skipped: result.skipped,
      structure: result.structure,
      assignments: result.assignments,
      dryRun: result.dryRun,
    };
  },
};
