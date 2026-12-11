import type { AuthUser } from "$lib/types/auth-types";

/**
 * `roster` is a class's current pupils; `students` is the claim pool — every active pupil from the
 * previous year not yet enrolled in the current one. The distinction is the point: a teacher opening
 * `students` is claiming children, not reading a roll.
 */
export type PeopleTab = "staff" | "parents" | "roster" | "students";
export type SortDir = "asc" | "desc";

export type StaffStatus = "all" | "active" | "inactive" | "no_email" | "linked" | "unlinked";
export type ParentStatus = "all" | "linked" | "unlinked" | "no_email" | "non_gmail" | "duplicate";

export type StaffSort = "name" | "role" | "status";
export type ParentSort = "name" | "status" | "email";
export type StudentSort = "name";

export type ClassOption = {
  classId: number;
  className: string | null;
  sectionId: number;
  sectionName: string | null;
};

export type SubjectOption = {
  id: number;
  subjectName: string;
  subjectCode: string | null;
  subjectType: "T" | "P";
};

export type StaffDirectoryRow = {
  id: number;
  fullName: string | null;
  firstName: string | null;
  lastName: string | null;
  email: string | null;
  mobile: string | null;
  staffPhoto: string | null;
  userId: number | null;
  active: boolean;
  linked: boolean;
  designation: string | null;
  department: string | null;
  /**
   * Whether `users.is_administrator` is set.
   *
   * Only one of the three admin signals — see `isAdminOrIt`. The button reflects this flag alone,
   * because this flag is all it writes.
   */
  isAdministrator: boolean;
};

export type StaffStats = {
  total: number;
  active: number;
  noEmail: number;
  linked: number;
};

export type StaffOptions = {
  designations: { id: number; name: string | null }[];
  departments: { id: number; name: string | null }[];
  roles: { id: number; name: string | null }[];
  genders: { id: number; name: string | null }[];
};

export type ParentDirectoryRow = {
  id: number;
  name: string;
  email: string | null;
  phone: string | null;
  userId: number | null;
  linked: boolean;
  duplicateCount: number;
};

export type ParentStats = {
  total: number;
  linked: number;
  unlinked: number;
  noEmail: number;
  duplicate: number;
};

export type StudentRosterRow = {
  id: number;
  fullName: string | null;
  admissionNo: number | null;
  studentPhoto: string | null;
  classId: number;
  className: string | null;
  sectionId: number;
  sectionName: string | null;
  active: boolean;
  /** Derived scan state for the selected exam. Absent when no exam is selected. */
  scanStatus?: ScanUiStatus;
  /** Set when the last extraction failed, so the row can show a reason on demand. */
  scanFailureMessage?: string | null;
};

/** Client-safe status vocabulary, re-exported so the roster row has no server import. */
export type ScanUiStatus =
  | "not_uploaded"
  | "queued"
  | "extracting"
  | "draft"
  | "committed"
  | "published"
  | "failed";

export type StudentEditRow = {
  id: number;
  admissionNo: number | null;
  rollNo: number | null;
  firstName: string | null;
  lastName: string | null;
  fullName: string | null;
  dateOfBirth: string | null;
  studentPhoto: string | null;
  genderId: number | null;
  studentCategoryId: number | null;
  classId: number | null;
  className: string | null;
  sectionId: number | null;
  sectionName: string | null;
  active: boolean;
};

export type StudentEditOptions = {
  genders: { id: number; name: string | null }[];
  categories: { id: number; name: string | null }[];
};

export type StudentStats = {
  total: number;
  active: number;
  noAdmission: number;
};

export type ConflictRawRow = {
  classId: number | null;
  sectionId: number | null;
  subjectId: number | null;
  activeTeachers: number;
  teacherIds: string | null;
};

export type ConflictGroup = {
  classId: number;
  sectionId: number;
  subjectId: number;
  activeTeachers: number;
  teacherIds: number[];
};

export type OfferingRow = {
  id: number;
  classId: number;
  sectionId: number;
  subjectId: number;
  subjectName: string | null;
  teacherId: number | null;
  teacherName: string | null;
  active: boolean;
};

export type StaffFilters = {
  tab: "staff";
  q: string;
  status: StaffStatus;
  sort: StaffSort;
  dir: SortDir;
  page: number;
  pageSize: number;
  includeInactive: boolean;
  allYears: false;
  classId: null;
  sectionId: null;
  onboarding: boolean;
};

export type ParentFilters = {
  tab: "parents";
  q: string;
  status: ParentStatus;
  sort: ParentSort;
  dir: SortDir;
  page: number;
  pageSize: number;
  includeInactive: false;
  allYears: boolean;
  classId: null;
  sectionId: null;
  onboarding: boolean;
};

export type StudentFilters = {
  tab: "roster";
  q: string;
  status: "all";
  sort: StudentSort;
  dir: SortDir;
  page: number;
  pageSize: number;
  /** Opt-in, matching staff: a removed student is hidden from the roster by default. */
  includeInactive: boolean;
  allYears: false;
  classId: number | null;
  sectionId: number | null;
  /** Selected exam type (term) for scan status. Null = not chosen yet. */
  examTypeId: number | null;
  onboarding: boolean;
};

export type PoolFilters = {
  tab: "students";
  q: string;
  sort: StudentSort;
  dir: SortDir;
  page: number;
  pageSize: number;
  /**
   * Filter the pool by the class pupils are coming *from*, not by where they are going.
   *
   * Class only, no section: last year's 2A and 2B are one class to a teacher holding the register.
   */
  fromClassId: number | null;
  onboarding: boolean;
};

export type PeopleFilters = StaffFilters | ParentFilters | StudentFilters | PoolFilters;

/** One claimable class+subject pair in the active year. `taken` means another teacher holds it. */
export type OfferingOption = {
  offeringId: number;
  classId: number;
  sectionId: number;
  subjectId: number;
  subjectName: string | null;
  taken: boolean;
};

/** A class+subject the teacher held last year, used only to pre-tick the picker. */
export type PreviousPick = {
  classId: number;
  sectionId: number;
  subjectId: number;
};

export type AssignmentConfig = {
  canSelfAssign: boolean;
  subjects: SubjectOption[];
  classes: ClassOption[];
  conflicts: ConflictGroup[];
  offeringCount: number;
  offerings: OfferingOption[];
  previousPicks: PreviousPick[];
};

export type PeopleViewer = {
  staffId: number | null;
  allowedClasses: ClassOption[];
  hasActiveAssignments: boolean;
  noClassAssigned: boolean;
};

export type PeopleIdentity = Pick<AuthUser, "id" | "staffId" | "designation" | "isAdministrator" | "schoolId">;

export type PeoplePageData = {
  tab: PeopleTab;
  canManage: boolean;
  /** Active academic year, or null when the school has none. Drives the New year wizard. */
  academic: { id: number; title: string } | null;
  /**
   * Every year, for the header switcher. `records` is what makes the choice legible: the active year
   * is the one pupils are moved *into*, so an active year showing 0 next to a previous year showing
   * 681 is the rollover working, not a bug.
   */
  years: {
    id: number;
    title: string;
    isActive: boolean;
    records: number;
  }[];
  viewer: PeopleViewer;
  filters: PeopleFilters;
  assignment?: AssignmentConfig;
  staff?: { rows: StaffDirectoryRow[]; total: number; stats: StaffStats; options: StaffOptions };
  parents?: {
    rows: ParentDirectoryRow[];
    total: number;
    stats: ParentStats;
    yearFallback: boolean;
  };
  students?: {
    classes: ClassOption[];
    selected: ClassOption | null;
    rows: StudentRosterRow[];
    total: number;
    stats: StudentStats;
    /** Exam types (terms) available for scanning. */
    examTypes: { id: number; title: string | null }[];
    /** Selected term, defaults to the current one. */
    selectedExamTypeId: number | null;
    /** Toolbar counters, present only when a term is selected. */
    scanCounts?: {
      pending: number;
      drafts: number;
      committed: number;
      published: number;
      failed: number;
    } | null;
    /**
     * How many students the class holds, across all pages. Publish gating compares
     * `scanCounts.committed + published` against this, so a partly-verified class cannot publish.
     */
    activeRosterCount?: number;
    /**
     * Class-wide ids that are ready to publish. `Publish All` sends these, not the visible page.
     */
    publishableIds?: number[];
  };
  /**
   * The claim pool — every active pupil from the previous year not yet enrolled in the target year.
   *
   * Deliberately a separate key from the roster: `students` used to mean the roster, and the rename
   * is the whole point of this tab.
   */
  pool?: {
    /**
     * **Every** claimable row, not a page.
     *
     * The tab filters and pages this in the browser: a live search cannot round-trip without the
     * input losing focus, and ~630 rows of four short fields is a small payload.
     */
    rows: PoolRow[];
    /** `rows.length`, so the client does not have to recount. */
    used: number;
    /**
     * Every pupil already enrolled in the target year, with who claimed them.
     *
     * The counterpart the pool never had: a claim is silent, so a teacher whose pupil was taken by
     * mistake sees only an absence. All teachers see this, not just admins — the person who notices
     * is the one whose register is short.
     */
    claimed: ClaimedRow[];
    /**
     * Class options for the Claimed view, from the **target** year.
     *
     * Separate from `fromClasses` because class ids are per-year: `CRECHE` is id 12 in 2025/2026 and
     * 757 in 2026/2027. Filtering claimed pupils against source-year ids matched nothing.
     */
    claimedClasses: { classId: number; className: string | null }[];
    pageSize: number;
    /** Classes pupils are coming *from*, one entry per class — not per section. */
    fromClasses: { classId: number; className: string | null }[];
    fromSelected: { classId: number; className: string | null } | null;
    /** Classes this teacher may claim into. One entry means the picker is skipped. */
    teachable: { classId: number; sectionId: number; className: string | null; sectionName: string | null }[];
    /** The years the pool spans. Absent when either is unresolvable. */
    years: { source: { id: number; title: string }; target: { id: number; title: string } } | null;
    /** Populated when the pool cannot be shown — missing year, no structure, closed window. */
    blocked: string | null;
  };
};

/** One pupil found by the cross-year search, with where they last sat. */
export type StudentSearchHit = {
  studentId: number;
  fullName: string;
  admissionNo: number | null;
  /** `sm_students.active_status`: 0 means the pupil row itself is switched off. */
  studentActive: number;
  className: string | null;
  sectionName: string | null;
  academicYear: string | null;
  /** The enrolment row's own flags. Both are why a pupil can be invisible. */
  recordActive: number | null;
  isDefault: number | null;
};

/** One pupil already enrolled in the target year, and who put them there. */
export type ClaimedRow = {
  studentId: number;
  fullName: string;
  admissionNo: number | null;
  classId: number | null;
  sectionId: number | null;
  className: string | null;
  sectionName: string | null;
  /** The teacher's display name, or null when the enrolment predates the actor column. */
  promotedBy: string | null;
  promotedById: number | null;
};

/** One claimable pupil, as the pool table renders them. */
export type PoolRow = {
  studentId: number;
  fullName: string;
  admissionNo: number | null;
  fromClassName: string | null;
  fromSectionName: string | null;
  fromClassId: number | null;
  fromSectionId: number | null;
};
