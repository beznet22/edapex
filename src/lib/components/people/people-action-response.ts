import { deserialize } from "$app/forms";

/**
 * Result of a programmatic SvelteKit form-action call.
 *
 * Action responses are devalue-serialized envelopes that use HTTP 200 even for
 * validation failures, so callers must branch on `type`, never on `response.ok`.
 */
export type PeopleActionReply =
  | { kind: "success"; data: Record<string, unknown> }
  | {
      kind: "failure";
      error: string;
      /**
       * Present when a refusal is about recorded work — `demoteStudent` refuses rather than silently
       * stranding a term's marks, and the dialog needs the figures to name them.
       */
      work?: {
        marks: number;
        results: number;
        ratings: number;
        attendance: number;
        remarks: number;
      };
      /** Subjects already held by another teacher — see `assignTeacherAction`. */
      conflicts?: {
        offeringId: number;
        subjectName: string | null;
        teacherId: number | null;
        teacherName: string | null;
      }[];
      /**
       * A pupil already on file with this name. Confirming "different child" resubmits with
       * `confirmedDistinct`, so the dialog needs the details to show, not just the message.
       */
      clash?: { fullName: string; admissionNo: number | null };
    }
  | { kind: "error"; error: string };

function workFrom(value: unknown): Extract<PeopleActionReply, { kind: "failure" }>["work"] {
  if (!isRecord(value)) return undefined;
  const read = (key: string): number => {
    const raw = value[key];
    return typeof raw === "number" && Number.isFinite(raw) ? raw : 0;
  };
  return {
    marks: read("marks"),
    results: read("results"),
    ratings: read("ratings"),
    attendance: read("attendance"),
    remarks: read("remarks"),
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function messageFrom(value: unknown, fallback: string): string {
  if (typeof value === "string" && value.length > 0) return value;
  if (isRecord(value) && typeof value.message === "string" && value.message.length > 0) {
    return value.message;
  }
  if (isRecord(value) && typeof value.error === "string" && value.error.length > 0) {
    return value.error;
  }
  return fallback;
}

function conflictsFrom(
  value: unknown[]
): Extract<PeopleActionReply, { kind: "failure" }>["conflicts"] {
  const out: NonNullable<
    Extract<PeopleActionReply, { kind: "failure" }>["conflicts"]
  > = [];
  for (const entry of value) {
    if (!isRecord(entry)) continue;
    const offeringId = Number(entry.offeringId);
    if (!Number.isInteger(offeringId) || offeringId <= 0) continue;
    out.push({
      offeringId,
      subjectName: typeof entry.subjectName === "string" ? entry.subjectName : null,
      teacherId: typeof entry.teacherId === "number" ? entry.teacherId : null,
      teacherName: typeof entry.teacherName === "string" ? entry.teacherName : null,
    });
  }
  return out.length > 0 ? out : undefined;
}

function clashFrom(
  value: unknown
): Extract<PeopleActionReply, { kind: "failure" }>["clash"] {
  if (!isRecord(value)) return undefined;
  const fullName = typeof value.fullName === "string" ? value.fullName : "";
  if (fullName === "") return undefined;
  return {
    fullName,
    admissionNo:
      typeof value.admissionNo === "number" && Number.isFinite(value.admissionNo)
        ? value.admissionNo
        : null,
  };
}

export async function submitPeopleAction(
  url: string,
  payload: FormData
): Promise<PeopleActionReply> {
  try {
    const response = await fetch(url, { method: "POST", body: payload });
    const result: unknown = deserialize(await response.text());
    if (!isRecord(result)) {
      return { kind: "error", error: "Unexpected response" };
    }
    if (result.type === "success") {
      return { kind: "success", data: isRecord(result.data) ? result.data : {} };
    }
    if (result.type === "failure") {
      const work = isRecord(result.data) ? workFrom(result.data.work) : undefined;
      const conflicts =
        isRecord(result.data) && Array.isArray(result.data.conflicts)
          ? conflictsFrom(result.data.conflicts)
          : undefined;
      const clash = isRecord(result.data) ? clashFrom(result.data.clash) : undefined;
      return {
        kind: "failure",
        error: messageFrom(result.data, "Could not save"),
        ...(work === undefined ? {} : { work }),
        ...(conflicts === undefined ? {} : { conflicts }),
        ...(clash === undefined ? {} : { clash }),
      };
    }
    return { kind: "error", error: messageFrom(result.error, "Could not save") };
  } catch {
    return { kind: "error", error: "Network error" };
  }
}

export function numberField(data: Record<string, unknown>, key: string): number {
  const value = data[key];
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

export function stringField(data: Record<string, unknown>, key: string): string | null {
  const value = data[key];
  return typeof value === "string" && value.length > 0 ? value : null;
}
