import { json } from "@sveltejs/kit";
import type { RequestHandler } from "@sveltejs/kit";
import { createTenantContext } from "$lib/server/mastra/tenant-context";
import { ScopedRepositoryProvider } from "$lib/server/mastra/scoped-repository";
import { StaffRepository } from "$lib/server/repository/staff.repo";
import { StudentRepository } from "$lib/server/repository/student.repo";
import { getDatabase } from "$lib/server/db";
import { isAdminOrIt } from "$lib/server/people/people-access";
import { assertScanBudget, ScanSpendCapError, SPEND_REACHED } from "$lib/server/people/scan/scan-budget";
import { ExtractionError } from "$lib/server/people/extraction/provider-client";
import { extractStaffIntake } from "$lib/server/people/intake/intake-extract";
import { loadIntakeOptions, resolveStaffIntake } from "$lib/server/people/intake/intake-resolve";

/**
 * Pasted staff form → a preview, never a write.
 *
 * The model is asked for names, the resolver turns those into ids against the live tables, and the
 * result goes back for the admin to confirm. Nothing here creates a staff member — that is the
 * existing `?/createStaff` action, which already validates and guards. Keeping the two apart means
 * a model mistake can only produce a wrong suggestion on screen, never a wrong row in the database.
 */

const MAX_PASTE_CHARS = 8_000;

export const POST: RequestHandler = async ({ request, locals }) => {
  if (!locals.user) return json({ ok: false, error: "Not signed in" }, { status: 401 });
  if (!isAdminOrIt(locals.user)) {
    return json({ ok: false, error: "Only an administrator can add staff" }, { status: 403 });
  }

  const body = (await request.json().catch(() => null)) as { text?: unknown } | null;
  const text = typeof body?.text === "string" ? body.text.trim() : "";
  if (text === "") return json({ ok: false, error: "Paste the registration form first" }, { status: 400 });
  if (text.length > MAX_PASTE_CHARS) {
    return json(
      { ok: false, error: `That is ${text.length} characters — paste one form at a time` },
      { status: 413 }
    );
  }

  const schoolId = locals.user.schoolId ?? 1;

  try {
    await assertScanBudget({ schoolId });
  } catch (cause) {
    if (cause instanceof ScanSpendCapError) {
      return json({ ok: false, error: cause.message, code: SPEND_REACHED }, { status: 402 });
    }
    throw cause;
  }

  const db = await getDatabase();
  const provider = new ScopedRepositoryProvider(
    db,
    createTenantContext({ schoolId, userId: locals.user.id, staffId: locals.user.staffId })
  );
  const staffRepo = provider.getRepo(StaffRepository);
  const studentRepo = provider.getRepo(StudentRepository);

  try {
    const [extracted, options] = await Promise.all([
      extractStaffIntake(text),
      loadIntakeOptions({ staffRepo, studentRepo }),
    ]);

    const preview = await resolveStaffIntake({
      raw: extracted.data,
      staffRepo,
      studentRepo,
      options: options.staff,
    });

    console.log(
      `[intake:staff] parsed user=${locals.user.id} provider=${extracted.provider} ` +
        `ms=${extracted.durationMs} errors=${preview.errors.length}`
    );

    return json(
      {
        ok: true,
        preview,
        options: options.staff,
        provider: extracted.provider,
        durationMs: extracted.durationMs,
      },
      { headers: { "cache-control": "no-store" } }
    );
  } catch (cause) {
    const isProviderError = cause instanceof ExtractionError;
    const message = isProviderError
      ? cause.message
      : cause instanceof Error
        ? cause.message
        : "Could not read the pasted form";

    console.error(`[intake:staff] failed user=${locals.user.id} ${message}`);

    return json(
      { ok: false, error: message, code: isProviderError ? cause.code : "INTAKE_FAILED" },
      { status: isProviderError ? 502 : 500 }
    );
  }
};
