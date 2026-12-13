import { error, json } from "@sveltejs/kit";
import type { RequestHandler } from "@sveltejs/kit";
import { REPORT_JSON_ENDPOINT_ENABLED } from "$lib/constants/assessment";
import { createAssessmentServiceForRequest } from "$lib/server/service/assessment.service";
import { createTenantContext } from "$lib/server/mastra/tenant-context";
import { getDatabase } from "$lib/server/db";
import { ScopedRepositoryProvider } from "$lib/server/mastra/scoped-repository";
import { StudentRepository } from "$lib/server/repository/student.repo";
import type { Marksheet } from "$lib/schema/marksheet";
import { render } from "svelte/server";
import { pageToHtml } from "$lib/server/helpers";
import ResultTemplate from "$lib/components/template/ResultTemplate.svelte";

/**
 * Raw marksheet JSON for a whole class/section, ready to hand to an external renderer.
 *
 * **No sign-in check, deliberately.** This exists so something outside the app can fetch the same
 * `Marksheet` objects the PDF template consumes and render them itself. That is also why it is gated
 * by `REPORT_JSON_ENDPOINT_ENABLED` in `src/lib/constants/assessment.ts`, which is `dev` — on in a
 * dev build, off everywhere else. Open it on prod by changing that constant, knowingly.
 *
 * ```
 * GET /api/people/marks/report?year=2025&examTypeId=5&classId=18&sectionId=5
 * GET /api/people/marks/report?year=2026/2027&examTypeId=8&classId=26
 * GET /api/people/marks/report?year=4&examTypeId=5&classId=18&sectionId=5&images=1
 * ```
 *
 * - `year` — academic year id (`4`), calendar year (`2025`), or title (`2025/2026`). Optional:
 *   defaults to the active year.
 * - `sectionId` — optional. Omit to cover every section of the class.
 * - `images=1` — base64-embeds pupil and school photos. The default is off: it makes the payload
 *   several times larger, and photo paths are exactly what broke publishing once (`EISDIR`).
 * - `html=1` — also render each sheet through `ResultTemplate` and return the HTML beside the JSON
 *   (`sheets[i].html`), which is the exact document the PDF route prints. Off by default: HTML is
 *   ~30 KB a sheet, so a whole class is megabytes of markup nobody asked for.
 * - `studentId=` — one pupil only, instead of the whole section/class. Handy for eyeballing a
 *   single report.
 *
 * The year is resolved **before** anything is read, and the exam term is checked against it. Term
 * ids are not unique across years — each rollover clones them — so accepting a term from another
 * year would quietly return an empty class instead of saying so.
 *
 * Pupils with no result for the term are reported in `skipped` with a reason rather than aborting
 * the class: a single absent pupil should not cost the other twenty-six their sheets.
 */
export const GET: RequestHandler = async ({ url }) => {
  if (!REPORT_JSON_ENDPOINT_ENABLED) {
    error(404, "Not found");
  }

  const examTypeId = positiveInt(url.searchParams.get("examTypeId"), "examTypeId");
  const classId = positiveInt(url.searchParams.get("classId"), "classId");
  const sectionId = positiveIntOrNull(url.searchParams.get("sectionId"));
  const withImages = url.searchParams.get("images") === "1";

  const db = await getDatabase();
  const provider = new ScopedRepositoryProvider(
    db,
    createTenantContext({ schoolId: 1, userId: 0 })
  );
  const assessment = await createAssessmentServiceForRequest(
    createTenantContext({ schoolId: 1, userId: 0, examTypeId })
  );
  const students = provider.getRepo(StudentRepository);

  const years = await students.getAcademicYears();
  const activeYear = await students.getActiveAcademicYear();
  const year = resolveYear(years, url.searchParams.get("year")) ?? activeYear;
  if (!year) {
    error(
      400,
      `Unknown year "${url.searchParams.get("year") ?? ""}". Known years: ${years
        .map((candidate) => `${candidate.id} (${candidate.title})`)
        .join(", ")}`
    );
  }

  const terms = await students.getExamTypes(year.id);
  const term = terms.find((candidate) => candidate.id === examTypeId);
  if (!term) {
    error(
      400,
      `Exam type ${examTypeId} does not belong to ${year.title} (academic ${year.id}). Terms in that year: ${terms
        .map((candidate) => `${candidate.id} (${candidate.title ?? "untitled"})`)
        .join(", ") || "none"}`
    );
  }

  const sections =
    sectionId === null ? await sectionIdsForClass(assessment, classId, year.id) : [sectionId];

  const withHtml = url.searchParams.get("html") === "1";
  const onlyStudentId = positiveIntOrNull(url.searchParams.get("studentId"));

  const sheets: (Marksheet & { html?: string })[] = [];
  const skipped: { studentId: number; name: string | null; reason: string }[] = [];

  for (const currentSectionId of sections) {
    const roster =
      (await students.getStudentsByClassSection({
        classId,
        sectionId: currentSectionId,
        academicId: year.id,
      })) ?? [];

    for (const pupil of roster) {
      if (pupil.id === null) continue;
      if (onlyStudentId !== null && pupil.id !== onlyStudentId) continue;
      const sheet = await assessment.getStudentResult({
        id: pupil.id,
        examId: examTypeId,
        withImages,
        academicId: year.id,
      });
      if (sheet) {
        sheets.push(withHtml ? { ...sheet, html: renderSheet(sheet) } : sheet);
      } else {
        skipped.push({
          studentId: pupil.id,
          name: pupil.name,
          reason: `no result for ${term.title ?? `exam type ${examTypeId}`}`,
        });
      }
    }
  }

  sheets.sort((a, b) => a.student.fullName.localeCompare(b.student.fullName));

  return json({
    year: { id: year.id, title: year.title, year: year.year },
    examTypeId,
    examTitle: term.title ?? null,
    classId,
    sectionId,
    sections: sections.length,
    count: sheets.length,
    skippedCount: skipped.length,
    skipped,
    sheets,
  });
};

/**
 * The exact document the PDF route prints for this sheet.
 *
 * Rendered the same way `api/people/marks/pdf/[studentId]` does — `ResultTemplate` through
 * `pageToHtml` — so what comes back here is what the PDF contains, minus the PDF converter. A
 * template error fails the whole request rather than returning a sheet with no HTML quietly.
 */
function renderSheet(sheet: Marksheet): string {
  const { body, head } = render(ResultTemplate, { props: { data: sheet } });
  return pageToHtml(body, head);
}

/** Every section a class runs in that year, so `sectionId` can be omitted. */
async function sectionIdsForClass(
  assessment: Awaited<ReturnType<typeof createAssessmentServiceForRequest>>,
  classId: number,
  academicId: number
): Promise<number[]> {
  const rows = await assessment.getClassSections({ schoolId: 1, academicId });
  const ids = new Set<number>();
  for (const row of rows) {
    if (row.classId === classId && row.sectionId !== null) ids.add(row.sectionId);
  }
  return [...ids].sort((a, b) => a - b);
}

type AcademicYearRow = {
  id: number;
  title: string;
  year: string;
};

/**
 * Accept the three ways a year gets named: its id, its calendar year, or its title.
 *
 * `2025` is ambiguous in principle — it is both a calendar year and a prefix of the title — so the
 * title is matched first and the calendar year second; either way it resolves to the same row here.
 */
function resolveYear(
  years: AcademicYearRow[],
  raw: string | null
): AcademicYearRow | null {
  if (raw === null || raw.trim() === "") {
    return null;
  }
  const value = raw.trim();
  const byId = /^\d+$/.test(value)
    ? years.find((year) => year.id === Number(value))
    : undefined;
  if (byId) return byId;
  return (
    years.find((year) => year.title.toLowerCase() === value.toLowerCase()) ??
    years.find((year) => year.year === value) ??
    null
  );
}

function positiveInt(raw: string | null, name: string): number {
  const value = Number(raw);
  if (raw === null || !Number.isInteger(value) || value <= 0) {
    error(400, `${name} must be a positive integer`);
  }
  return value;
}

function positiveIntOrNull(raw: string | null): number | null {
  if (raw === null || raw.trim() === "") return null;
  const value = Number(raw);
  if (!Number.isInteger(value) || value <= 0) {
    error(400, "sectionId must be a positive integer");
  }
  return value;
}
