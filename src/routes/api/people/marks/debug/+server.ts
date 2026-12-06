import { json } from "@sveltejs/kit";
import type { RequestHandler } from "@sveltejs/kit";
import { render } from "svelte/server";
import { assertScanScope } from "$lib/server/people/scan/scan-access";
import { guard, requireNumber, resolveScanRequest } from "$lib/server/people/scan/scan-request";
import { createAssessmentServiceForRequest } from "$lib/server/service/assessment.service";
import { createTenantContext } from "$lib/server/mastra/tenant-context";
import { pageToHtml } from "$lib/server/helpers/utils";
import ResultTemplate from "$lib/components/template/ResultTemplate.svelte";

/**
 * TEMPORARY — diagnostics for "View Result renders an empty sheet".
 *
 * Returns the assembled marksheet as JSON so the gap between "rows exist in the database" and
 * "the template renders nothing" can be observed directly instead of inferred. The PDF route
 * renders the same object through `ResultTemplate`, so whatever this reports is what the sheet
 * received.
 *
 * `?format=html` additionally returns the exact string handed to `html2pdf` — the same
 * `pageToHtml(render(ResultTemplate))` the PDF route builds. That separates the two remaining
 * possibilities: a `<tr>` per record in the HTML means the stylesheet is hiding them, while no
 * `<tr>` means the template never saw the records.
 *
 * Scoped exactly like the PDF route: same auth, same `assertScanScope`, same tenant context, so it
 * cannot read a pupil the caller could not already open a report for.
 *
 * **Remove this file once the blank-sheet cause is fixed.** It exposes no data the PDF does not,
 * but it is scaffolding and should not survive the investigation.
 */
export const GET: RequestHandler = async ({ url, locals }) =>
  guard(async () => {
    const context = await resolveScanRequest({ user: locals.user, url });
    const studentId = requireNumber(url.searchParams.get("student"), "student");
    const examTypeId = requireNumber(url.searchParams.get("exam"), "exam");
    const wantsHtml = url.searchParams.get("format") === "html";

    await assertScanScope({
      user: locals.user,
      studentId,
      examTypeId,
      schoolId: context.schoolId,
      academicId: context.academicId,
      allowedClassSections: context.allowedClassSections,
    });

    const assessment = await createAssessmentServiceForRequest(
      createTenantContext({
        schoolId: context.schoolId,
        userId: context.user.id,
        staffId: context.user.staffId,
        academicId: context.academicId,
        examTypeId,
        studentId,
      })
    );

    const marksheet = await assessment.getStudentResult({
      id: studentId,
      examId: examTypeId,
      withImages: false,
    });

    if (!marksheet) {
      return json(
        {
          found: false,
          studentId,
          examTypeId,
          requestedAcademicId: context.academicId,
          message: "getStudentResult returned null",
        },
        { status: 404, headers: { "cache-control": "no-store" } }
      );
    }

    if (wantsHtml) {
      const { body, head } = render(ResultTemplate, { props: { data: marksheet } });
      const html = pageToHtml(body, head);

      /**
       * Counting markers rather than eyeballing the markup: `tr` says the rows reached the DOM,
       * `stylesheetBytes` says the inline Tailwind compiled into the page. A page with records but
       * a tiny stylesheet renders as an unstyleable table that the binary can drop off-page.
       */
      const count = (needle: string) => html.split(needle).length - 1;
      return new Response(html, {
        headers: {
          "content-type": "text/html; charset=utf-8",
          "cache-control": "no-store",
          "x-debug-rows": String(marksheet.records.length),
          "x-debug-tr-tags": String(count("<tr")),
          "x-debug-td-tags": String(count("<td")),
          "x-debug-html-bytes": String(html.length),
          "x-debug-category": marksheet.student.category ?? "unknown",
        },
      });
    }

    return json(
      {
        found: true,
        requestedAcademicId: context.academicId,
        // The three numbers that decide whether the body renders.
        counts: {
          records: marksheet.records.length,
          subjects: marksheet.subjects.length,
          ratings: marksheet.ratings?.length ?? 0,
        },
        student: {
          id: marksheet.student.id,
          fullName: marksheet.student.fullName,
          category: marksheet.student.category,
          className: marksheet.student.className,
          sectionName: marksheet.student.sectionName,
          term: marksheet.student.term,
          sessionYear: marksheet.student.sessionYear,
        },
        examType: marksheet.examType,
        score: marksheet.score,
        // Per-record shape, truncated: enough to see titles/marks alignment without a wall of JSON.
        records: marksheet.records.map((record) => ({
          subject: record.subject,
          subjectCode: record.subjectCode,
          subjectId: record.subjectId,
          totalScore: record.totalScore,
          grade: record.grade,
          titles: record.titles,
          marks: record.marks,
          objectives: record.objectives?.length ?? 0,
        })),
      },
      { headers: { "cache-control": "no-store" } }
    );
  });
