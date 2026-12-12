import { dev } from "$app/environment";

export enum AttributeEnum {
    Poor = 1,
    Fair,
    Good,
    VeryGood,
    Excellent,
}

export const AttributeRemark = {
    1: "Poor",
    2: "Fair",
    3: "Good",
    4: "Very Good",
    5: "Excellent",
} as const;

/**
 * The categories graded A–E on a percentage, as opposed to the EYFS scale
 * (Emerging / Expected / Exceeding).
 *
 * Every place that asks "is this a graders category?" used to spell out
 * `LOWERBASIC || MIDDLEBASIC`, and UPPER BASIC was forgotten in each one: the report template
 * rendered no score columns for it, and `getGrade` graded it on the EYFS bands. One predicate, so a
 * new basic category cannot be half-supported again.
 */
export const isGradersCategory = (category: string): boolean =>
  category === "LOWERBASIC" || category === "MIDDLEBASIC" || category === "UPPERBASIC";

/**
 * Whether the unauthenticated marksheet-JSON endpoint (`GET /api/people/marks/report`) serves.
 *
 * It is keyed off SvelteKit's `dev` (`$app/environment`), which Vite resolves from its **mode**:
 * `true` under `pnpm run dev`, `false` in a production build, whatever the host sets
 * `NODE_ENV` to. `process.env.NODE_ENV` would be the wrong signal here — it is `undefined` in the
 * built server unless the host exports it, so `NODE_ENV === "production"` silently reads as "not
 * production" and the endpoint would serve. The mode is baked in at build time and cannot drift.
 *
 * To open it on prod, change this to `true`.
 *
 * The endpoint performs no sign-in check, by design: it exists to fetch raw marksheets for an
 * external renderer. That is exactly why it defaults off where pupils' data is reachable.
 */
export const REPORT_JSON_ENDPOINT_ENABLED: boolean = dev;

/**
 * Maximum marks per exam title, keyed by student category.
 * DAYCARE is excluded — it uses text-based learning outcomes, not numeric marks.
 */
export const EXAM_MARK_MAXIMUMS: Record<string, Record<string, number>> = {
    NURSERY: { CA: 30, ORAL: 5, PSYCHO: 5, HW: 10, EXAM: 50 },
    GRADEK: { CA1: 20, CA2: 20, HW: 2, REPORT: 4, PSYCHO: 4, EXAM: 50 },
    LOWERBASIC: { MTA: 30, CA: 10, REPORT: 10, EXAM: 50 },
    MIDDLEBASIC: { MTA: 30, CA: 10, REPORT: 10, EXAM: 50 },
    UPPERBASIC: { MTA: 20, CA: 10, REPORT: 10, EXAM: 60 },
};
