import type { ClassOption, PeopleTab } from "./people-types";

export type PeopleUser =
  | {
      staffId?: number | null;
      designation?: string | null;
      isAdministrator?: boolean;
      /** `infix_roles.name`, e.g. `Admin`, `Super admin`, `Teacher`. */
      roleName?: string | null;
      /** `users.role_id`. Present on every auth user; resolved to a name where it matters. */
      roleId?: number | null;
    }
  | null
  | undefined;

/**
 * The admin roles, by name.
 *
 * Measured on staging: 10 users hold the `Admin` role and **every one** has
 * `users.is_administrator = 'no'`. Before this was checked, those ten were treated as ordinary
 * teachers — the role said Admin and the code ignored it.
 */
const ADMIN_ROLES = new Set(["Admin", "Super admin"]);

/**
 * The role **ids** that mean admin.
 *
 * `roleName` is checked when a caller has resolved it; otherwise the id is compared, because the auth
 * service does not join `infix_roles` on its hot path and `isAdminOrIt` must stay synchronous.
 *
 * Verified against the live `infix_roles` table: 1 = Super admin, 5 = Admin. **5, not 2** — role 2 is
 * `Student` and holds 900 users, so an off-by-one here would make every pupil an admin.
 */
const ADMIN_ROLE_IDS = new Set<number>([1, 5]);

/**
 * Three signals grant admin, and any one is enough.
 *
 *   - `users.is_administrator` — the explicit flag, and the only one the "Make admin" button writes.
 *   - `sm_staffs.designation` — `it` / `admin` job titles, derived from `designation_id`. Used by
 *     `api/uploads`, filestore and model selection, so dropping it here would silently revoke access
 *     those places still grant.
 *   - `infix_roles.name` — the role the school actually set.
 *
 * Read-union, single write target: the button can only *add* admin, never accidentally remove access
 * someone has by role or designation.
 */
export function isAdminOrIt(user: PeopleUser): boolean {
  if (!user) return false;
  if (user.isAdministrator === true) return true;
  if (user.designation === "admin" || user.designation === "it") return true;
  if (user.roleName != null && ADMIN_ROLES.has(user.roleName)) return true;
  return user.roleId != null && ADMIN_ROLE_IDS.has(user.roleId);
}

export function canAccessPeople(user: PeopleUser): boolean {
  if (isAdminOrIt(user)) return true;
  return typeof user?.staffId === "number" && user.staffId > 0;
}

export function allowedTabs(user: PeopleUser): PeopleTab[] {
  // `roster` is the class roll; `students` is the claim pool. A teacher needs both: one to read,
  // one to claim from.
  if (isAdminOrIt(user)) return ["staff", "parents", "roster", "students"];
  return ["roster", "students"];
}

export function defaultTabFor(user: PeopleUser): PeopleTab {
  return isAdminOrIt(user) ? "staff" : "roster";
}

export function isClassAllowed(
  allowed: ClassOption[],
  classId: number,
  sectionId: number
): boolean {
  return allowed.some((option) => option.classId === classId && option.sectionId === sectionId);
}

export type ClassSelectionPolicy = "first" | "single" | "none";

export function resolveSelectedClass(
  requested: { classId: number | null; sectionId: number | null } | null,
  allowed: ClassOption[],
  policy: ClassSelectionPolicy
): ClassOption | null {
  if (allowed.length === 0) return null;

  if (requested && requested.classId !== null && requested.sectionId !== null) {
    const match = allowed.find(
      (option) =>
        option.classId === requested.classId && option.sectionId === requested.sectionId
    );
    if (match) return match;
  }

  if (policy === "first") return allowed[0] ?? null;
  if (policy === "single" && allowed.length === 1) return allowed[0] ?? null;
  return null;
}

export function canSelfAssign(input: {
  enabled: boolean;
  isAdminOrIt: boolean;
  staffId: number | null;
  activeAssignments: number;
  staffActive: boolean;
}): boolean {
  return (
    input.enabled &&
    !input.isAdminOrIt &&
    typeof input.staffId === "number" &&
    input.staffId > 0 &&
    input.staffActive &&
    input.activeAssignments === 0
  );
}

export function shouldRedirectToPeople(input: {
  pathname: string;
  staffId: number | null;
  isAdminOrIt: boolean;
  hasActiveAssignments: boolean;
  hasActiveYear: boolean;
}): boolean {
  const { pathname, staffId, isAdminOrIt, hasActiveAssignments, hasActiveYear } = input;
  if (staffId === null || staffId <= 0) return false;
  if (isAdminOrIt) return false;
  if (hasActiveAssignments) return false;
  if (!hasActiveYear) return false;
  if (pathname === "/people" || pathname.startsWith("/people/")) return false;
  return pathname === "/" || pathname.startsWith("/chat");
}
