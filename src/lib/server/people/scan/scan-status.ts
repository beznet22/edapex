import { and, eq, inArray, like, sql } from "drizzle-orm";
import { getDatabase } from "$lib/server/db";
import { smResultStores, smStudentTimelines, teacherRemarks } from "$lib/server/db/sms-schema";
import {
  isStaleExtracting,
  isStaleQueued,
  parseEnvelope,
  type ScanEnvelope,
  type ScanStatusKey,
  type ScanUiStatus,
} from "./scan-types";

export interface ScanStatusSources {
  envelope: ScanEnvelope | null;
  hasResultRows: boolean;
  hasPublishedTimeline: boolean;
  now?: Date;
}

const PRECEDENCE: ScanStatusKey[] = [
  "queued",
  "extracting",
  "failed",
  "draft",
  "published",
  "committed",
];

/**
 * Single source of truth for a row's scan state.
 *
 * Two records can describe the same row, and they answer different questions:
 *
 * - The **envelope** is the present tense: where this scan is right now (queued, draft, committed).
 * - A **publish timeline** is a fact about the past: this student's result was sent once.
 *
 * Both can be true at the same time — a pupil published in July and re-scanned in November has a
 * timeline *and* a fresh draft. The envelope therefore wins whenever it exists, and the timeline
 * is consulted only for rows the scanner never touched, where it is the sole record of publishing.
 *
 * Checking the timeline first inverted that: its query matches any `exam-<term>-%` row regardless
 * of date, so once a student had ever been published every later state was masked as `published`.
 * A new capture would show "Published" with no `Review & Save`, `Scan Next` would skip the row,
 * and the Publish All gate would count a stale timeline as verified.
 *
 * The one exception below is deliberate: a `committed` envelope plus a publish timeline is
 * `published`, because `markScanPublished` writes `published` to the envelope *after* the send, so
 * seeing `committed` there means the send landed but the envelope write did not.
 */
export function resolveScanStatus(sources: ScanStatusSources): ScanUiStatus {
  const { envelope, hasResultRows, hasPublishedTimeline } = sources;
  const now = sources.now ?? new Date();

  // No envelope: the timeline is the only surviving record of a publish.
  if (!envelope) {
    if (hasPublishedTimeline) return "published";
    return hasResultRows ? "committed" : "not_uploaded";
  }

  if (envelope.status === "queued" && isStaleQueued(envelope, { now })) return "failed";
  /**
   * Extraction is detached from the request, so a restart can orphan it. Reporting `extracting`
   * forever would leave the row spinning with no way out; `failed` is the honest state, and it
   * lets the teacher retry.
   */
  if (isStaleExtracting(envelope, { now })) return "failed";
  if (PRECEDENCE.includes(envelope.status)) {
    // Send succeeded, envelope write lost — publish is still the truthful state.
    if (envelope.status === "committed" && hasPublishedTimeline) return "published";
    return envelope.status;
  }

  return hasResultRows ? "committed" : "not_uploaded";
}

export interface ScanStatusQuery {
  schoolId: number;
  academicId: number;
  examTypeId: number;
  studentIds: number[];
}

export type ScanStatusMap = Map<number, ScanUiStatus>;

/**
 * Reads the three sources in one round trip each and resolves a status per student.
 *
 * Returns an empty map for an empty roster rather than issuing `IN ()` queries.
 */
export async function getScanStatuses(query: ScanStatusQuery): Promise<ScanStatusMap> {
  const statuses: ScanStatusMap = new Map();
  if (query.studentIds.length === 0) return statuses;

  const db = await getDatabase();

  const [envelopeRows, resultRows, timelineRows] = await Promise.all([
    db
      .select({ studentId: teacherRemarks.studentId, metadata: teacherRemarks.metadata })
      .from(teacherRemarks)
      .where(
        and(
          eq(teacherRemarks.examTypeId, query.examTypeId),
          eq(teacherRemarks.academicId, query.academicId),
          inArray(teacherRemarks.studentId, query.studentIds)
        )
      ),
    db
      .select({ studentId: smResultStores.studentId })
      .from(smResultStores)
      .where(
        and(
          eq(smResultStores.examTypeId, query.examTypeId),
          eq(smResultStores.academicId, query.academicId),
          inArray(smResultStores.studentId, query.studentIds)
        )
      )
      .groupBy(smResultStores.studentId),
    db
      .select({ studentId: smStudentTimelines.staffStudentId })
      .from(smStudentTimelines)
      .where(
        and(
          eq(smStudentTimelines.schoolId, query.schoolId),
          eq(smStudentTimelines.academicId, query.academicId),
          eq(smStudentTimelines.visibleToStudent, 1),
          like(smStudentTimelines.type, sql`${`exam-${query.examTypeId}-%`}`),
          inArray(smStudentTimelines.staffStudentId, query.studentIds)
        )
      )
      .groupBy(smStudentTimelines.staffStudentId),
  ]);

  const envelopes = new Map<number, ScanEnvelope | null>();
  for (const row of envelopeRows) {
    if (row.studentId === null) continue;
    envelopes.set(row.studentId, parseEnvelope(row.metadata));
  }
  const withResults = new Set(resultRows.map((row) => row.studentId));
  const published = new Set(timelineRows.map((row) => row.studentId));

  const now = new Date();
  for (const studentId of query.studentIds) {
    statuses.set(
      studentId,
      resolveScanStatus({
        envelope: envelopes.get(studentId) ?? null,
        hasResultRows: withResults.has(studentId),
        hasPublishedTimeline: published.has(studentId),
        now,
      })
    );
  }

  return statuses;
}

export interface ScanStatusCounts {
  pending: number;
  drafts: number;
  committed: number;
  published: number;
  failed: number;
}

/** Toolbar counters. `pending` is what the poll must watch; `drafts` is the backlog badge. */
export function countScanStatuses(statuses: ScanStatusMap): ScanStatusCounts {
  const counts: ScanStatusCounts = { pending: 0, drafts: 0, committed: 0, published: 0, failed: 0 };
  for (const status of statuses.values()) {
    switch (status) {
      case "queued":
      case "extracting":
        counts.pending += 1;
        break;
      case "draft":
        counts.drafts += 1;
        break;
      case "committed":
        counts.committed += 1;
        break;
      case "published":
        counts.published += 1;
        break;
      case "failed":
        counts.failed += 1;
        break;
      case "not_uploaded":
        break;
    }
  }
  return counts;
}

/**
 * A marksheet that a teacher has verified. `committed` and `published` are the two states where
 * the numbers on screen are a human decision rather than a model guess.
 */
export const isVerified = (status: ScanUiStatus): boolean =>
  status === "committed" || status === "published";

/**
 * `extract` is a **draft** operation. Re-running the model on a verified row would replace a
 * teacher's marksheet with output nobody has reviewed, so the route refuses it and `Re-scan`
 * (which starts a fresh capture) is the intended redo path.
 */
export const canReExtract = (status: ScanUiStatus): boolean => !isVerified(status);

/**
 * `capture` replaces the current draft, which is what `Re-scan` means. It must not replace a
 * verified row either — that would drop a committed marksheet back to `queued` and discard the
 * teacher's edits. Editing a published row is the separate `Edit & Re-publish` flow.
 *
 * **`committed` is re-capturable; `published` is not.** A committed result is the teacher's own
 * verified draft — unpublished, so no parent has seen it. The row actions have always offered
 * `Re-scan` for it (`scan-row-actions.svelte` labels `committed` as "Uploaded" and lists `Re-scan`),
 * but this predicate refused, so the button answered "already committed" and the teacher had no way
 * to redo a sheet the model had read badly. Only a published result is protected: that one has gone
 * to a parent and must change through `Edit & Re-publish`.
 *
 * This is only safe because `resolveScanStatus` now lets a live envelope win: a legacy row whose
 * publish is known only from a timeline resolves to `published` and stays protected.
 */
export const canRecapture = (status: ScanUiStatus | null): boolean =>
  status === null || status !== "published";

/**
 * Statuses a marksheet may be saved from.
 *
 * `committed` is included so `View Mark` can correct an already-saved row — the spec labels that
 * action "(Edit)". `published` is deliberately excluded: a result a parent has received must be
 * changed through `Edit & Re-publish`, which re-sends the PDF, not silently overwritten here.
 */
export const canCommitFrom = (status: ScanUiStatus): boolean =>
  status === "draft" || status === "failed" || status === "committed";

/** The poll runs only while something is actually in flight. */
export function shouldPoll(statuses: ScanStatusMap): boolean {
  for (const status of statuses.values()) {
    if (status === "queued" || status === "extracting") return true;
  }
  return false;
}
