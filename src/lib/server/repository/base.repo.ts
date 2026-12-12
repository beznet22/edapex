import { getDatabase } from "../db";
import type { MySql2Database } from "drizzle-orm/mysql2/driver";
import { smAcademicYears, smExamTypes, smGeneralSettings } from "../db/sms-schema";
import { eq, and, desc, type SQL } from "drizzle-orm";
import type { ExamType } from "$lib/schema/marksheet";
import { ALLOWED_DESIGNATIONS } from "$lib/types/sms-types";
import { DbInternalError } from "../helpers/errors";

import { type MySQLDrizzleClient } from "../db";
import type { TenantContext } from "../mastra/tenant-context";
import type { ScopedRepositoryProvider } from "../mastra/scoped-repository";
export type { MySQLDrizzleClient };

export type AcademicYearData = typeof smAcademicYears.$inferSelect;
export type ExamTypeData = typeof smExamTypes.$inferSelect;
export type GeneralSetting = typeof smGeneralSettings.$inferSelect;

// Configuration cache interface. Owned by ScopedRepositoryProvider (Slice 9);
// the Map<schoolId, ConfigurationCache> is gone — each provider has its own
// cache bound to the request lifetime.
export interface ConfigurationCache {
  generalSettings: GeneralSetting[];
  academicYears: AcademicYearData[];
  examTypes: ExamTypeData[];
  activeAcademicYear: AcademicYearData | null;
  lastUpdated: number;
}

const CACHE_TTL = 5 * 60 * 1000; // 5 minutes cache TTL

export class BaseRepository {
  constructor(
    public readonly db: MySQLDrizzleClient,
    public readonly tenant: TenantContext,
    public readonly provider?: ScopedRepositoryProvider
  ) {}

  static async build<T extends BaseRepository>(this: new (db: MySQLDrizzleClient, tenant: TenantContext, provider?: ScopedRepositoryProvider) => T, db?: MySQLDrizzleClient, tenant?: TenantContext, provider?: ScopedRepositoryProvider): Promise<T> {
    const finalDb = db || await getDatabase();
    // Default tenant for singleton fallback (though we should avoid it)
    const finalTenant = tenant || { schoolId: 1, userId: 1, designationId: ALLOWED_DESIGNATIONS.IT, classId: null, sectionId: null, examId: null, academicId: null };
    return new this(finalDb, finalTenant as TenantContext, provider);
  }

  /**
   * Generic create method to insert records into any table
   */
  async create<T extends { [key: string]: any }>(params: {
    table: any;
    values: T;
  }) {
    return this.withErrorHandling(async () => {
      return await this.db.insert(params.table).values(params.values);
    }, "create");
  }

  /**
   * Find the active academic year based on current date
   * An academic year is active if current date is between startingDate and endingDate
   */
  private findActiveAcademicYear(academicYears: AcademicYearData[]): AcademicYearData | null {
    const today = new Date();
    today.setHours(0, 0, 0, 0); // Reset time to midnight for accurate date comparison

    // Newest first: when a year's date range has just ended (rollover) and
    // multiple years are still flagged activeStatus=1, first-by-id would pick
    // an arbitrarily old year. Preferring the newest year keeps the school on
    // its most recent session until the next one is created.
    const newestFirst = [...academicYears].sort((a, b) => b.id - a.id);

    for (const year of newestFirst) {
      if (!year.startingDate || !year.endingDate) continue;

      const startDate = new Date(year.startingDate);
      const endDate = new Date(year.endingDate);

      // Reset time to midnight for accurate comparison
      startDate.setHours(0, 0, 0, 0);
      endDate.setHours(23, 59, 59, 999);

      // Check if today is between start and end date (inclusive)
      if (today >= startDate && today <= endDate) {
        return year;
      }
    }

    // Fallback: return the NEWEST year with activeStatus = 1 if no date match
    return newestFirst.find((year: AcademicYearData) => year.activeStatus === 1) || null;
  }

  /**
   * Load all configurations (general settings, academic years, exam types).
   *
   * Slice 9: the cache is owned by ScopedRepositoryProvider (per-request).
   * Repos without a provider (cron/worker fallback) skip caching entirely —
   * every call hits the database. This is intentional: the process-global
   * Map<schoolId, ConfigurationCache> that previously lived in this module
   * is gone, because it leaked state across concurrent requests.
   */
  async loadConfigurations(forceRefresh: boolean = false): Promise<ConfigurationCache> {
    const now = Date.now();
    const schoolId = this.tenant.schoolId;
    const cached = this.provider?.getConfigCache() ?? null;

    // Return cached data if valid and not forcing refresh
    if (!forceRefresh && cached && now - cached.lastUpdated < CACHE_TTL) {
      return cached;
    }

    // Load all configurations in parallel
    const [generalSettings, academicYears, examTypes] = await Promise.all([
      this.db.select().from(smGeneralSettings).where(eq(smGeneralSettings.schoolId, schoolId)),
      this.db.select().from(smAcademicYears).where(eq(smAcademicYears.schoolId, schoolId)).orderBy(smAcademicYears.id),
      this.db.select().from(smExamTypes).where(eq(smExamTypes.schoolId, schoolId)).orderBy(smExamTypes.id),
    ]);

    // Find active academic year based on current date
    const activeAcademicYear = this.findActiveAcademicYear(academicYears);

    const newCache: ConfigurationCache = {
      generalSettings,
      academicYears,
      examTypes,
      activeAcademicYear,
      lastUpdated: now,
    };

    this.provider?.setConfigCache(newCache);

    return newCache;
  }

  /**
   * Get general settings (cached)
   */
  async getGeneralSettings(forceRefresh: boolean = false): Promise<GeneralSetting[]> {
    const config = await this.loadConfigurations(forceRefresh);
    return config.generalSettings;
  }

  /**
   * Get a specific general setting by school ID
   */
  async getGeneralSettingBySchoolId(schoolId: number = 1): Promise<GeneralSetting | null> {
    const settings = await this.getGeneralSettings();
    return settings.find((s) => s.schoolId === schoolId) || settings[0] || null;
  }

  /**
   * Get all academic years (cached)
   */
  async getAcademicYears(forceRefresh: boolean = false): Promise<AcademicYearData[]> {
    const config = await this.loadConfigurations(forceRefresh);
    return config.academicYears;
  }

  /**
   * Get active academic year (cached)
   */
  async getActiveAcademicYear(forceRefresh: boolean = false): Promise<AcademicYearData> {
    const config = await this.loadConfigurations(forceRefresh);
    return config.activeAcademicYear!;
  }

  /**
   * Get academic year by ID
   */
  async getAcademicYearById(id: number): Promise<AcademicYearData | null> {
    const years = await this.getAcademicYears();
    return years.find((year) => year.id === id) || null;
  }

  /**
   * Get active academicId
   */
  async getAcademicId() {
    const year = await this.getActiveAcademicYear();
    if (!year) {
      throw new Error("Active academic year not found");
    }
    return year.id;
  }

  /**
   * Terms (exam types) for one academic year.
   *
   * `academicId` is optional for backward compatibility, but callers that already know which year
   * they are reading should pass it: defaulting to the *active* year is wrong once the next year has
   * been created and activated while pupils are still enrolled in the previous one.
   */
  async getExamTypes(academicId?: number): Promise<ExamType[]> {
    const yearId = academicId ?? (await this.getAcademicId());
    return await this.db
      .select({
        id: smExamTypes.id,
        activeStatus: smExamTypes.activeStatus,
        title: smExamTypes.title,
        isAverage: smExamTypes.isAverage,
        percentage: smExamTypes.percentage,
        averageMark: smExamTypes.averageMark,
      })
      .from(smExamTypes)
      .where(and(eq(smExamTypes.activeStatus, 1), eq(smExamTypes.academicId, yearId)));
  }

  /**
   * Resolve an exam term.
   *
   * Without `examId` this is "the current term of the active year", which is what the chat context
   * wants. With one, the term is looked up **by id alone**: exam ids are globally unique, so the
   * active-year condition only ever turned a valid historical term into `undefined` — which is how a
   * 2025 report came back with an empty term and the *active* year's `sessionYear` stamped on it.
   * `academicId` overrides the year for the no-examId case.
   */
  async getCurrentTerm(examId?: number, academicId?: number): Promise<ExamType> {
    const field = examId ? eq(smExamTypes.id, examId) : undefined;
    const resolvedAcademicId =
      academicId ?? (examId ? undefined : await this.getAcademicId());
    const [examType] = await this.db
      .select({ id: smExamTypes.id, title: smExamTypes.title })
      .from(smExamTypes)
      .where(
        and(
          eq(smExamTypes.activeStatus, 1),
          ...(resolvedAcademicId === undefined
            ? []
            : [eq(smExamTypes.academicId, resolvedAcademicId)]),
          field
        )
      )
      .orderBy(desc(smExamTypes.createdAt)) // Or desc(smExamTypes.id)
      .limit(1);

    return examType;
  }

  /**
   * Wrap async operations with consistent error handling
   */
  protected async withErrorHandling<T>(
    operation: () => Promise<T>,
    context: string,
    options?: { passThrough?: (error: unknown) => boolean }
  ): Promise<T> {
    try {
      return await operation();
    } catch (error) {
      if (options?.passThrough?.(error)) {
        throw error;
      }
      console.error(`Failed to ${context}`, error);
      throw new DbInternalError({ cause: error });
    }
  }

  /**
   * Build optional filter conditions
   */
  protected optionalFilters(conditions: Array<SQL<unknown> | undefined>): SQL<unknown> | undefined {
    const valid = conditions.filter((c): c is SQL<unknown> => c !== undefined);
    return valid.length ? and(...valid) : undefined;
  }
}

// export const base = await BaseRepository.build();
