import type { PageServerLoad } from "./$types";

/**
 * TEMPORARY — a bare page that renders one result PDF and nothing else.
 *
 * **Public on purpose.** It grants no access to anything: the only document it will render from the
 * school's data is one the caller must already be allowed to open, and for everyone else it falls
 * back to a static sample that is already on disk. A diagnostic page that is itself gated by the
 * thing it is diagnosing cannot diagnose it — the whole point is to reach it from a phone that is
 * not signed in.
 *
 * `?student=&exam=` switches to a real report; without them it renders
 * `static/pdfjs/sample-result.pdf`, which is the output of `bin/html2pdf` for a known-good
 * marksheet. If the sample renders, the engine and viewer work and the problem is the endpoint. If
 * the sample does not render, it is the engine or the viewer.
 *
 * **Delete with `/api/people/marks/debug` once View Result is confirmed working.**
 */
export const load: PageServerLoad = async ({ url, locals }) => {
  const studentId = Number(url.searchParams.get("student") ?? "0");
  const examTypeId = Number(url.searchParams.get("exam") ?? "0");

  const hasTarget =
    Number.isInteger(studentId) && studentId > 0 && Number.isInteger(examTypeId) && examTypeId > 0;

  /**
   * A real report is only offered to a signed-in caller; the endpoint re-checks scope anyway, so a
   * wrong pupil still returns 403 rather than someone else's marks. Anonymous visitors get the
   * sample, which is what makes this page usable as a diagnostic at all.
   */
  const useReal = hasTarget && locals.user !== null && locals.user !== undefined;

  return {
    mode: useReal ? "real" : hasTarget ? "sample (signed out)" : "sample",
    studentId: useReal ? studentId : null,
    examTypeId: useReal ? examTypeId : null,
    sampleUrl: "/pdfjs/sample-result.pdf",
  };
};
