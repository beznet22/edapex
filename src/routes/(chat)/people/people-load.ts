import { error } from "@sveltejs/kit";
import { ParentRepository } from "$lib/server/repository/parent.repo";
import { StaffRepository } from "$lib/server/repository/staff.repo";
import { StudentRepository } from "$lib/server/repository/student.repo";
import { SettingsService } from "$lib/server/service/settings.service";
import { canSelfAssign, resolveSelectedClass } from "$lib/server/people/people-access";
import { parsePeopleParams } from "$lib/server/people/people-params";
import { countScanStatuses, getScanStatuses, type ScanStatusCounts } from "$lib/server/people/scan/scan-status";
import { pickCurrentTerm } from "$lib/promotions/term-picker";
import type { AuthUser } from "$lib/types/auth-types";
import { ClaimService } from "$lib/server/promotions/claim.service";
import { loadPool } from "./people-pool-load";
import {
  createPeopleProvider,
  repositoriesFor,
  toClassOptions,
  type PeoplePrelude,
} from "./people-prelude";
import type { ScopedRepositoryProvider } from "$lib/server/mastra/scoped-repository";
import type {
  AssignmentConfig,
  ClassOption,
  PeoplePageData,
  StudentRosterRow,
} from "$lib/server/people/people-types";

export async function loadPeoplePage(input: {
  user: AuthUser;
  url: URL;
  /** From the layout load, so a tab click does not recompute it. */
  prelude: PeoplePrelude;
  allowedClasses: ClassOption[];
  /** The request-scoped provider from the layout, carrying its warm configuration cache. */
  provider?: ScopedRepositoryProvider;
}): Promise<PeoplePageData> {
  const { user, url, prelude, allowedClasses } = input;
  const { canManage, staffId, schoolId, academicId, viewer } = prelude;
  const filters = parsePeopleParams({ searchParams: url.searchParams, canManage });

  const shared = input.provider ?? (await createPeopleProvider({ user, schoolId, staffId }));
  const { provider, results, assignments } = repositoriesFor(shared);

  // The New year wizard needs the source year it is rolling over, not just its id.
  const activeYear = academicId === null ? null : await results.getActiveAcademicYear();
  const academic = activeYear
    ? { id: activeYear.id, title: activeYear.title ?? String(activeYear.year) }
    : null;

  let staff: PeoplePageData["staff"];
  let parents: PeoplePageData["parents"];
  let students: PeoplePageData["students"];
  let pool: PeoplePageData["pool"];
  let assignment: AssignmentConfig | undefined;

  if (canManage && filters.tab === "staff") {
    const staffRepo = provider.getRepo(StaffRepository);
    const [directory, options] = await Promise.all([
      staffRepo.listDirectory({
        schoolId,
        q: filters.q,
        status: filters.status,
        includeInactive: filters.includeInactive,
        sort: filters.sort,
        dir: filters.dir,
        page: filters.page,
        pageSize: filters.pageSize,
      }),
      staffRepo.getStaffRegistrationOptions(),
    ]);
    staff = { ...directory, options };
  }

  if (filters.tab === "parents") {
    const parentRepo = provider.getRepo(ParentRepository);
    parents = await parentRepo.listDirectory({
      schoolId,
      academicId,
      /**
       * Admins see the whole year. A teacher sees only the parents of pupils on their own roster —
       * the same `allowedClasses` the roster tab is gated by, so the two tabs cannot disagree about
       * what a teacher is responsible for.
       */
      classSections: canManage
        ? null
        : allowedClasses.map((option) => ({
            classId: option.classId,
            sectionId: option.sectionId,
          })),
      allYears: filters.allYears,
      q: filters.q,
      status: filters.status,
      sort: filters.sort,
      dir: filters.dir,
      page: filters.page,
      pageSize: filters.pageSize,
    });
  }

  if (filters.tab === "roster") {
    const requested =
      filters.classId !== null && filters.sectionId !== null
        ? { classId: filters.classId, sectionId: filters.sectionId }
        : null;
    // A requested class outside the allowed set is ignored and falls back to the
    // first allowed row. With no request, teachers get their first assignment
    // while admins are prompted until they pick (auto-select when there is one).
    const policy = requested || !canManage ? "first" : "single";
    const selected = resolveSelectedClass(requested, allowedClasses, policy);

    let rows: StudentRosterRow[] = [];
    let total = 0;
    let stats = { total: 0, active: 0, noAdmission: 0 };

    // Terms (exam types) drive scan status. Default to the term that is **running today**, read from
    // the `<MONTH>/<YYYY>` in each title — not the last term by id, which showed July's term in
    // December.
    const examTypes = academicId !== null ? await results.getExamTypes(academicId) : [];
    const examTypeOptions = examTypes
      .filter((examType) => examType.id !== null)
      .map((examType) => ({ id: examType.id as number, title: examType.title ?? null }));

    const requestedExam =
      filters.examTypeId !== null
        ? examTypeOptions.find((option) => option.id === filters.examTypeId)?.id ?? null
        : null;
    const currentTerm = pickCurrentTerm(examTypeOptions, new Date());
    const selectedExamTypeId = requestedExam ?? currentTerm.term?.id ?? null;

    let scanCounts: ScanStatusCounts | null = null;
    let activeRosterCount = 0;
    let publishableIds: number[] = [];

    if (selected !== null && academicId !== null) {
      const studentRepo = provider.getRepo(StudentRepository);
      const roster = await studentRepo.getClassRosterPage({
        schoolId,
        academicId,
        classId: selected.classId,
        sectionId: selected.sectionId,
        q: filters.q,
        sort: "name",
        dir: filters.dir,
        page: filters.page,
        pageSize: filters.pageSize,
        includeInactive: filters.includeInactive,
      });
      rows = roster.rows;
      total = roster.total;
      stats = roster.stats;

      if (selectedExamTypeId !== null && rows.length > 0) {
        const statuses = await getScanStatuses({
          schoolId,
          academicId,
          examTypeId: selectedExamTypeId,
          studentIds: rows.map((row) => row.id),
        });
        rows = rows.map((row) => ({
          ...row,
          scanStatus: statuses.get(row.id) ?? "not_uploaded",
        }));

        /**
         * Counts are class-wide, not page-wide.
         *
         * They used to be derived from the current page, so a class with 3 ungraded pupils across
         * two pages reported "1" — which reads as "one left" when it means "one here". Publish
         * gating also needs the whole class, since a partial publish hands some parents a result
         * before the rest of the class has one.
         */
        const classIds = await studentRepo.getActiveRosterStudentIds({
          schoolId,
          academicId,
          classId: selected.classId,
          sectionId: selected.sectionId,
          includeInactive: filters.includeInactive,
        });
        const classStatuses = await getScanStatuses({
          schoolId,
          academicId,
          examTypeId: selectedExamTypeId,
          studentIds: classIds,
        });
        scanCounts = countScanStatuses(classStatuses);
        activeRosterCount = classIds.length;
        /**
         * The ids `Publish All` should send. Derived from the class-wide status map, not from
         * `rows`, because the roster is paginated — publishing only the visible page would leave
         * the rest of the class behind while the button claimed to publish everything.
         */
        publishableIds = classIds.filter((id) => classStatuses.get(id) === "committed");
      }
    }

    students = {
      classes: allowedClasses,
      selected,
      rows,
      total,
      stats,
      examTypes: examTypeOptions,
      selectedExamTypeId,
      scanCounts,
      activeRosterCount,
      publishableIds,
    };
  }

  if (!canManage && filters.tab === "roster" && viewer.noClassAssigned) {
    const eligible = canSelfAssign({
      isAdminOrIt: false,
      staffId,
      activeAssignments: 0,
      staffActive: user.activeStatus !== 0,
    });

    let classes: ClassOption[] = [];
    let subjects: AssignmentConfig["subjects"] = [];
    let offerings: AssignmentConfig["offerings"] = [];
    let previousPicks: AssignmentConfig["previousPicks"] = [];

    if (eligible && academicId !== null) {
      const [classRows, subjectRows] = await Promise.all([
        results.getClassSections({ schoolId, academicId }),
        assignments.listSubjectOptions({ schoolId, academicId }),
      ]);
      classes = toClassOptions(classRows);
      subjects = subjectRows;

      /**
       * The year before the active one, by id. The source year is what carries last year's choices,
       * and it is only used to *pre-tick* checkboxes — the teacher still confirms every box.
       */
      const years = await results.getAcademicYears();
      const previous = years
        .filter((year) => year.id !== academicId)
        .sort((a, b) => b.id - a.id)
        .find((year) => year.id < academicId);

      const [offeringRows, resolvedPicks] = await Promise.all([
        assignments.listOfferingsForYear({ schoolId, academicId }),
        previous === undefined || staffId === null
          ? Promise.resolve([])
          : assignments.resolvePreviousPicks({
              schoolId,
              sourceAcademicId: previous.id,
              targetAcademicId: academicId,
              staffId,
            }),
      ]);

      offerings = offeringRows
        .filter(
          (row): row is typeof row & { classId: number; sectionId: number; subjectId: number } =>
            row.classId !== null && row.sectionId !== null && row.subjectId !== null
        )
        .map((row) => ({
          offeringId: row.offeringId,
          classId: row.classId,
          sectionId: row.sectionId,
          subjectId: row.subjectId,
          subjectName: row.subjectName,
          taken: row.teacherId !== null,
        }));

      /**
       * Assigned to the outer binding. Declaring `previousPicks` in the destructure above shadowed
       * it, so the value never left this block and every checkbox started empty.
       */
      previousPicks = resolvedPicks;
    }

    assignment = {
      canSelfAssign: eligible,
      subjects,
      classes,
      conflicts: [],
      offeringCount: offerings.length,
      offerings,
      previousPicks,
    };
  }

  if (filters.tab === "students") {
    pool = await loadPool(shared, { user, schoolId, staffId, filters });
  }

  /**
   * The year switcher's options, oldest first so the list reads chronologically.
   *
   * `records` is what makes the choice legible: the active year is the one pupils move *into*, so an
   * active year showing 0 beside a previous year showing 681 is the rollover working, not a fault.
   * Without that number the dropdown looks like it does nothing.
   */
  const yearRows = await results.getAcademicYears();
  const enrollment = await new ClaimService(shared).listYearEnrollmentCounts(schoolId);
  const years = [...yearRows]
    .sort((a, b) => a.id - b.id)
    .map((year) => ({
      id: year.id,
      title: year.title ?? String(year.year),
      isActive: year.activeStatus === 1,
      records: enrollment.get(year.id) ?? 0,
    }));

  return {
    tab: filters.tab,
    canManage,
    academic,
    years,
    viewer,
    filters,
    assignment,
    staff,
    parents,
    students,
    pool,
  };
}
