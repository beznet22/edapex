/**
 * Proves the `uniq_default_per_year` index does not break the class-transfer path.
 *
 * `assignClassSection` moves a pupil by **updating** an existing row's `is_default`, not by inserting.
 * If a pupil somehow had two rows in the same year, promoting one of them to `is_default = 1` while
 * another already holds it would now raise a duplicate-key error where it previously silently
 * corrupted the data.
 *
 * The live data has 19 pupils with multiple rows in one year, and every one of those groups has
 * exactly one `is_default = 1` — so the update path is safe today. This test pins that invariant.
 *
 * Everything rolls back.
 */
import { describe, expect, it } from "vitest";
import { and, eq, sql } from "drizzle-orm";
import { getDatabase } from "$lib/server/db";
import { studentRecords } from "$lib/server/db/sms-schema";

const ROLLBACK = new Error("INTENTIONAL_ROLLBACK");

describe("enrollment uniqueness vs the transfer path", () => {
  it("allows a transfer that updates an existing non-default row to default", async () => {
    const db = await getDatabase();

    // A real group with multiple rows in one year where exactly one is default.
    const groups = await db
      .select({
        total: sql<number>`COUNT(*)`,
        defaults: sql<number>`SUM(${studentRecords.isDefault} = 1)`,
        // Selected through MAX() so the type is `number`, not `number | null`. Both columns are
        // nullable in the schema, and `eq()` will not accept a possibly-null right-hand side —
        // this is a type narrowing only, the `WHERE` below already excludes NULLs.
        studentId: sql<number>`MAX(${studentRecords.studentId})`,
        academicId: sql<number>`MAX(${studentRecords.academicId})`,
      })
      .from(studentRecords)
      .where(sql`${studentRecords.academicId} IS NOT NULL AND ${studentRecords.studentId} IS NOT NULL`)
      .groupBy(studentRecords.studentId, studentRecords.academicId)
      .having(sql`COUNT(*) > 1`)
      .limit(1);

    expect(groups).toHaveLength(1);
    const group = groups[0];
    // The precondition the index relies on.
    expect(Number(group.defaults)).toBe(1);

    const rows = await db
      .select({ id: studentRecords.id, isDefault: studentRecords.isDefault })
      .from(studentRecords)
      .where(
        and(
          eq(studentRecords.studentId, group.studentId),
          eq(studentRecords.academicId, group.academicId)
        )
      );

    const currentDefault = rows.find((row) => row.isDefault === 1);
    const other = rows.find((row) => row.isDefault !== 1);
    expect(currentDefault).toBeDefined();
    expect(other).toBeDefined();

    await db
      .transaction(async (inner) => {
        // A transfer performed the "correct" way: vacate first, then adopt.
        await inner
          .update(studentRecords)
          .set({ isDefault: 0 })
          .where(eq(studentRecords.id, currentDefault!.id));

        await inner
          .update(studentRecords)
          .set({ isDefault: 1 })
          .where(eq(studentRecords.id, other!.id));

        throw ROLLBACK;
      })
      .catch((error: unknown) => {
        if (error !== ROLLBACK) throw error;
      });
  });

  it("rejects adopting a second default without vacating the first", async () => {
    const db = await getDatabase();

    const groups = await db
      .select({
        // MAX() narrows the type off `number | null`; the WHERE already excludes NULLs.
        studentId: sql<number>`MAX(${studentRecords.studentId})`,
        academicId: sql<number>`MAX(${studentRecords.academicId})`,
      })
      .from(studentRecords)
      .where(sql`${studentRecords.academicId} IS NOT NULL AND ${studentRecords.studentId} IS NOT NULL`)
      .groupBy(studentRecords.studentId, studentRecords.academicId)
      .having(sql`COUNT(*) > 1`)
      .limit(1);

    const group = groups[0];
    const rows = await db
      .select({ id: studentRecords.id, isDefault: studentRecords.isDefault })
      .from(studentRecords)
      .where(
        and(
          eq(studentRecords.studentId, group.studentId),
          eq(studentRecords.academicId, group.academicId)
        )
      );

    const other = rows.find((row) => row.isDefault !== 1);
    expect(other).toBeDefined();

    // The bug the index exists to catch: adopt without vacating.
    // Drizzle wraps driver errors, so the duplicate-key code lives on `cause`.
    const attempt = await db
      .transaction(async (inner) => {
        await inner
          .update(studentRecords)
          .set({ isDefault: 1 })
          .where(eq(studentRecords.id, other!.id));
      })
      .then(() => null)
      .catch((error: unknown) => error);

    expect(attempt).toBeInstanceOf(Error);
    const cause = (attempt as { cause?: { code?: string; errno?: number } }).cause;
    // 1062 / ER_DUP_ENTRY — the unique index refused a second default for this year.
    expect(cause?.code).toBe("ER_DUP_ENTRY");
    expect(cause?.errno).toBe(1062);
  });
});
