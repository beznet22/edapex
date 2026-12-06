import type { PageServerLoad } from "./$types";
import { error } from "@sveltejs/kit";
import { isAdminOrIt } from "$lib/server/people/people-access";

/**
 * TEMPORARY — a bare page that renders one result PDF and nothing else.
 *
 * The sheet inside `/people` failed with a spinner and gave no way to tell whether the problem was
 * the PDF endpoint, the WASM engine, the layout, or the sheet chrome. This page removes every one of
 * those except the engine and the endpoint, so a failure here is one of exactly two things.
 *
 * Admin-only, and it re-uses the same scoped endpoint the roster does — it grants no new reach.
 *
 * **Delete with `/api/people/marks/debug` once View Result is confirmed working.**
 */
export const load: PageServerLoad = async ({ locals, url }) => {
  if (!isAdminOrIt(locals.user)) {
    throw error(403, "Not permitted");
  }

  const studentId = Number(url.searchParams.get("student") ?? "0");
  const examTypeId = Number(url.searchParams.get("exam") ?? "0");

  return {
    studentId: Number.isInteger(studentId) && studentId > 0 ? studentId : null,
    examTypeId: Number.isInteger(examTypeId) && examTypeId > 0 ? examTypeId : null,
  };
};
