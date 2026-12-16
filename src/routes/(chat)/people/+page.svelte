<script lang="ts">
  import { goto, invalidateAll } from "$app/navigation";
  import { navigating, page } from "$app/state";
  import { toast } from "svelte-sonner";
  import ChatHeader from "$lib/components/chat-header.svelte";
  import PeopleHeader from "$lib/components/people/people-header.svelte";
  import PeopleTabs from "$lib/components/people/people-tabs.svelte";
  import PeopleFilterMenu from "$lib/components/people/people-filter-menu.svelte";
  import PeopleKpis from "$lib/components/people/people-kpis.svelte";
  import PeopleSkeleton from "$lib/components/people/people-skeleton.svelte";
  import StaffTab from "$lib/components/people/staff-tab.svelte";
  import ParentsTab from "$lib/components/people/parents-tab.svelte";
  import StudentsTab from "$lib/components/people/students-tab.svelte";
  import StudentsPoolTab from "$lib/components/people/students-pool-tab.svelte";
  import MarksReviewSheet from "$lib/components/people/scan/marks-review-sheet.svelte";
  import PdfPreviewSheet from "$lib/components/people/scan/pdf-preview-sheet.svelte";
  import ScanOfflineBanner from "$lib/components/people/scan/scan-offline-banner.svelte";
  import { countQueuedCaptures } from "$lib/people/scan/scan-queue";
  import PeopleSearch from "$lib/components/people/people-search.svelte";
  import ManageAssignmentsDialog from "$lib/components/people/manage-assignments-dialog.svelte";
  import SelfAssignDialog from "$lib/components/people/self-assign-dialog.svelte";
  import NewYearWizard from "$lib/components/people/new-year-wizard.svelte";
  import StudentCreateDialog from "$lib/components/people/student-create-dialog.svelte";
  import DemoteStudentDialog from "$lib/components/people/demote-student-dialog.svelte";
  import UnassignedEmptyState from "$lib/components/people/unassigned-empty-state.svelte";
  import { buildPeopleUrl, type PageSize, type PeopleUrlPatch } from "$lib/people/people-url";
  import { submitPeopleAction } from "$lib/components/people/people-action-response";
  import type { PageData } from "./$types";
  import type {
    ClassOption,
    ParentSort,
    ClaimedRow,
    PeopleTab,
    PoolRow,
    StudentRosterRow,
  } from "$lib/server/people/people-types";

  let { data }: { data: PageData } = $props();

  const tabs: PeopleTab[] = $derived(
    data.canManage ? ["staff", "parents", "roster", "students"] : ["roster", "students", "parents"]
  );
  /** The pool row currently being claimed, so its button can show progress and block re-taps. */
  let claimingStudentId = $state<number | null>(null);
  /** The claimed row currently being transferred. */
  let transferringStudentId = $state<number | null>(null);
  /** Which of the two lists the Students tab shows. Local: flipping it must not re-fetch. */
  let poolView = $state<"pool" | "claimed">("pool");

  const filters = $derived(data.filters);
  /**
   * `filters` is a union of four tab shapes, and TypeScript cannot narrow it from `data.tab` because
   * they are separate values. The roster branch therefore reads its own narrowed view. Returning
   * `null` when the tab is not the roster keeps the type honest rather than casting.
   */
  const rosterFilters = $derived(filters.tab === "roster" ? filters : null);
  const staff = $derived(data.tab === "staff" ? data.staff : undefined);
  const parents = $derived(data.tab === "parents" ? data.parents : undefined);
  const students = $derived(data.tab === "roster" ? data.students : undefined);
  const pool = $derived(data.tab === "students" ? data.pool : undefined);
  // `navigating` from `$app/state` is always an object (its fields are null
  // when idle), so never compare it to null. Doing that kept the skeleton
  // shimmering forever instead of revealing the loaded table.
  const isNavigating = $derived(navigating.to !== null);
  // Only shimmer when nothing is rendered yet (first paint / tab change);
  // a background re-fetch keeps the current rows visible.
  const busy = $derived(
    isNavigating &&
      staff === undefined &&
      parents === undefined &&
      students === undefined &&
      pool === undefined
  );
  let createStaffOpen = $state(false);
  let manageOpen = $state(false);
  let manageTeacherId = $state<number | null>(null);
  let manageStep = $state<"subjects" | "teacher" | "conflicts">("subjects");
  let selfAssignOpen = $state(false);
  let newYearOpen = $state(false);
  let newStudentOpen = $state(false);

  function openManage(
    teacherId: number | null = null,
    step: "subjects" | "teacher" | "conflicts" = "subjects"
  ): void {
    manageTeacherId = teacherId;
    manageStep = step;
    manageOpen = true;
  }

  function navigate(patch: PeopleUrlPatch, noScroll = true): void {
    void goto(buildPeopleUrl(page.url, patch), {
      replaceState: true,
      keepFocus: true,
      noScroll,
    });
  }

  function handleSearch(query: string): void {
    navigate({ q: query });
  }

  function handleTab(tab: PeopleTab): void {
    navigate({ tab });
  }

  /**
   * Grant or revoke admin rights.
   *
   * One flag write. Three signals grant admin — this flag, the `it`/`admin` designation, and the
   * `Admin`/`Super admin` role — so removing this flag does not necessarily remove access. The server
   * refuses the last flag holder and self-demotion; both are re-checked there, not just here.
   */
  async function handleStaffAdmin(staffId: number, makeAdmin: boolean): Promise<void> {
    const payload = new FormData();
    payload.set("staffId", String(staffId));
    payload.set("isAdmin", String(makeAdmin));

    const reply = await submitPeopleAction("?/setStaffAdmin", payload);
    if (reply.kind === "success") {
      toast.success(makeAdmin ? "Administrator rights granted" : "Administrator rights removed");
      await invalidateAll();
    } else {
      toast.error(reply.error);
    }
  }

  /**
   * Move a claimed pupil into a different class.
   *
   * The same one-in-flight guard as claiming: the server would reject a duplicate action anyway, but a
   * button that fires twice on a double-tap produces an error the teacher did not cause.
   */
  async function handleTransfer(
    row: ClaimedRow,
    target: { classId: number; sectionId: number }
  ): Promise<void> {
    if (transferringStudentId !== null) return;
    transferringStudentId = row.studentId;

    const payload = new FormData();
    payload.set("studentId", String(row.studentId));
    payload.set("classId", String(target.classId));
    payload.set("sectionId", String(target.sectionId));

    try {
      const reply = await submitPeopleAction("?/transferStudent", payload);
      if (reply.kind === "success") {
        toast.success(`${row.fullName} moved`);
        await invalidateAll();
      } else {
        toast.error(reply.error);
      }
    } finally {
      transferringStudentId = null;
    }
  }

  /**
   * Claim a pupil into a class.
   *
   * `claimingStudentId` disables every claim button while one is in flight, so a double-tap cannot
   * fire twice. The server would reject the second anyway — the unique index sees to that — but
   * showing an error for the user's own double-tap is a worse experience than not sending it.
   */
  async function handleClaim(
    row: PoolRow,
    target: { classId: number; sectionId: number }
  ): Promise<void> {
    if (claimingStudentId !== null) return;
    claimingStudentId = row.studentId;

    const payload = new FormData();
    payload.set("studentId", String(row.studentId));
    payload.set("classId", String(target.classId));
    payload.set("sectionId", String(target.sectionId));

    try {
      const reply = await submitPeopleAction("?/claimStudent", payload);
      if (reply.kind === "success") {
        toast.success(`${row.fullName} added to your class`);
        // Re-runs `load`, so the pupil leaves the pool and the roster picks them up.
        await invalidateAll();
      } else {
        toast.error(reply.error);
      }
    } finally {
      claimingStudentId = null;
    }
  }

  function handleFilter(patch: PeopleUrlPatch): void {
    navigate(patch);
  }

  function handlePage(next: number): void {
    navigate({ page: next }, false);
  }

  function handlePageSize(size: PageSize): void {
    navigate({ pageSize: size });
  }

  function isParentSort(value: string): value is ParentSort {
    return value === "name" || value === "status" || value === "email";
  }

  function handleSort(key: string): void {
    const dir = filters.sort === key && filters.dir === "asc" ? "desc" : "asc";
    if (filters.tab === "staff" && (key === "name" || key === "role" || key === "status")) {
      navigate({ sort: key, dir });
    } else if (filters.tab === "parents" && isParentSort(key)) {
      navigate({ sort: key, dir });
    } else if (filters.tab === "roster" && key === "name") {
      navigate({ sort: "name", dir });
    }
  }

  function handleClassSelect(option: ClassOption): void {
    navigate({ classId: option.classId, sectionId: option.sectionId });
  }

  function handleExamSelect(examTypeId: number): void {
    navigate({ exam: examTypeId });
  }

  function handleCapture(row: StudentRosterRow): void {
    if (selectedExamTypeId === null) return;
    void goto(
      `/people/scan/${row.id}?exam=${selectedExamTypeId}&classId=${row.classId}&sectionId=${row.sectionId}`
    );
  }

  async function handleReview(row: StudentRosterRow): Promise<void> {
    if (selectedExamTypeId === null) return;

    const status = row.scanStatus ?? "not_uploaded";
    // Only rows that actually hold something are reviewable. `not_uploaded` has no draft and no
    // committed result; opening the sheet there produced an empty grid reading "No draft marks".
    if (status === "not_uploaded" || status === "queued" || status === "extracting") {
      toast.info(
        status === "not_uploaded"
          ? `${row.fullName ?? "This student"} has no marks yet — upload a scan first`
          : "Still extracting — try again in a moment"
      );
      return;
    }

    reviewRow = row;
    reviewExamTypeId = selectedExamTypeId;
    reviewMarkSheet = null;
    reviewWarnings = [];
    reviewErrors = [];
    reviewPaperName = null;
    reviewImageUrl = null;
    reviewReadOnly = false;
    reviewLoading = true;
    reviewOpen = true;

    try {
      const response = await fetch(
        `/api/people/marks/draft?student=${row.id}&exam=${selectedExamTypeId}`,
        { headers: { accept: "application/json" } }
      );
      if (!response.ok) {
        reviewErrors = ["Those marks could not be loaded"];
        return;
      }

      const payload = (await response.json()) as {
        status?: string;
        marksheet?: typeof reviewMarkSheet;
        warnings?: string[];
        errors?: string[];
        imageUrl?: string | null;
        readOnly?: boolean;
        paperIdentity?: { fullName?: string } | null;
      };

      reviewMarkSheet = payload.marksheet ?? null;
      reviewWarnings = payload.warnings ?? [];
      reviewErrors = payload.errors ?? [];
      reviewReadOnly = payload.readOnly ?? false;
      reviewPaperName = payload.paperIdentity?.fullName ?? null;
      reviewImageUrl = payload.imageUrl ?? null;

      // Nothing came back for a row the roster claimed was reviewable — say so instead of
      // presenting an empty grid.
      if (!reviewMarkSheet) {
        reviewOpen = false;
        toast.info("No marks found for this student in this term");
      }
    } finally {
      reviewLoading = false;
    }
  }

  async function handleSaveReview(marksheet: NonNullable<typeof reviewMarkSheet>): Promise<void> {
    if (reviewRow === null || reviewExamTypeId === null) return;
    reviewSaving = true;
    try {
      const response = await fetch("/api/people/marks/commit", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          studentId: reviewRow.id,
          examTypeId: reviewExamTypeId,
          marksheet,
        }),
      });
      if (response.ok) {
        reviewOpen = false;
        await invalidateAll();
      } else {
        const failure = (await response.json()) as { error?: string };
        reviewErrors = [failure.error ?? "Could not save these marks"];
      }
    } finally {
      reviewSaving = false;
    }
  }

  /**
   * Publishes the whole class, or one student.
   *
   * `Publish All` must send every publishable student in the class, not the visible page: the
   * roster paginates at 25 while the gate evaluates the class, so a page-scoped send would leave
   * the rest behind while the button claimed to publish everything. The ids come from the loader,
   * which derives them from the class-wide status map.
   */
  async function handlePublishAll(
    /**
     * When given, publish only this student — that is what a row's own `Publish` action means.
     * Without it the whole class is published, which is what the toolbar button means.
     */
    onlyStudentId?: number
  ): Promise<void> {
    if (selectedExamTypeId === null) return;
    const studentIds = onlyStudentId !== undefined
      ? [onlyStudentId]
      : data.students?.publishableIds ?? [];
    if (studentIds.length === 0) return;

    publishBusy = true;
    try {
      const response = await fetch("/api/people/marks/publish", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ studentIds, examTypeId: selectedExamTypeId }),
      });
      const result = (await response.json()) as {
        sent?: number;
        failed?: number;
        skipped?: number;
        outcomes?: { studentId: number; status: string; message?: string }[];
      };

      const failed = result.outcomes?.filter((outcome) => outcome.status === "failed") ?? [];
      const summary = `${result.sent ?? 0} published · ${failed.length} failed · ${result.skipped ?? 0} already sent`;
      if (failed.length > 0) {
        // Name the first failure, so a partial publish is not mistaken for a clean one.
        toast.error(`${summary} — ${failed[0].message ?? "one row failed"}`);
      } else {
        toast.success(summary);
      }
      await invalidateAll();
    } finally {
      publishBusy = false;
    }
  }

  let demoteOpen = $state(false);
  let demoteRow = $state<StudentRosterRow | null>(null);

  /**
   * Demotion is the inverse of a claim, and a claim is available to any teacher with a class. The
   * action itself refuses nothing on ownership, so the row menu follows the same rule: whoever can
   * see the roster can undo a claim, and `promoted_by` keeps the move traceable.
   */
  function handleDemote(row: StudentRosterRow): void {
    demoteRow = row;
    demoteOpen = true;
  }

  let reviewOpen = $state(false);
  let reviewRow = $state<StudentRosterRow | null>(null);
  let reviewExamTypeId = $state<number | null>(null);
  let reviewMarkSheet = $state<import("$lib/schema/marksheet").Marksheet | null>(null);
  let reviewWarnings = $state<string[]>([]);
  let reviewErrors = $state<string[]>([]);
  /** Same block the scanner offers — the roster is where most of these are opened. */
  const reviewDiagnostic = $derived(
    [
      "Scan problem report",
      `Student: ${reviewRow?.fullName ?? "unknown"} (ADM ${reviewRow?.admissionNo ?? "?"}, id ${reviewRow?.id ?? "?"})`,
      `Exam type: ${reviewExamTypeId ?? "?"}`,
      `Status: ${reviewRow?.scanStatus ?? "unknown"}`,
      `When: ${new Date().toISOString()}`,
      `Page: ${typeof location === "undefined" ? "" : location.href}`,
      reviewErrors.length > 0 ? `Errors: ${reviewErrors.join(" | ")}` : "Errors: none",
      reviewWarnings.length > 0 ? `Warnings: ${reviewWarnings.join(" | ")}` : "Warnings: none",
      `Device: ${typeof navigator === "undefined" ? "" : navigator.userAgent}`,
    ].join("\n")
  );
  let reviewPaperName = $state<string | null>(null);
  let reviewImageUrl = $state<string | null>(null);
  let reviewLoading = $state(false);
  let reviewReadOnly = $state(false);
  let reviewSaving = $state(false);
  let pdfOpen = $state(false);
  let pdfStudent = $state<StudentRosterRow | null>(null);
  let pdfUrl = $state<string | null>(null);
  let publishing = $state(false);
  let queuedCount = $state(0);

  function openResult(row: StudentRosterRow): void {
    if (selectedExamTypeId === null) return;
    pdfStudent = row;
    pdfUrl = `/api/people/marks/pdf/${row.id}?exam=${selectedExamTypeId}`;
    pdfOpen = true;
  }

  async function handlePublishOne(): Promise<void> {
    if (selectedExamTypeId === null || pdfStudent === null) return;
    publishing = true;
    try {
      const response = await fetch("/api/people/marks/publish", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          studentIds: [pdfStudent.id],
          examTypeId: selectedExamTypeId,
        }),
      });
      if (response.ok) {
        pdfOpen = false;
        await invalidateAll();
      }
    } finally {
      publishing = false;
    }
  }

  $effect(() => {
    // Cheap local read; the banner hides itself when the queue is empty.
    void countQueuedCaptures().then((count) => (queuedCount = count));
  });
  let publishBusy = $state(false);

  /**
   * Publishing is all-or-nothing per class.
   *
   * The comparison is class-wide, not page-wide: `scanCounts` now counts the whole class while
   * `rows` is one page. Both `committed` and `published` count as done, so a class does not become
   * un-publishable again once its first student has gone out.
   *
   * This gates *disclosure*, not arithmetic — class averages read `sm_result_stores`, which commit
   * writes, so they are already complete before anybody publishes.
   */
  const allActiveCommitted = $derived.by(() => {
    const counts = students?.scanCounts;
    const total = students?.activeRosterCount ?? 0;
    if (!counts || total === 0) return false;
    return counts.committed + counts.published >= total;
  });

  const selectedExamTypeId = $derived(data.students?.selectedExamTypeId ?? null);
</script>

<svelte:head>
  <title>People · Edapex</title>
</svelte:head>

<div class="flex min-h-0 w-full flex-1 flex-col overflow-hidden">
  <ChatHeader />

  <div class="safe-area-bottom min-h-0 flex-1 overflow-y-auto bg-background">
    <div class="mx-auto w-full max-w-6xl space-y-6 px-4 py-6 sm:px-6 sm:py-8 lg:px-10">
      <PeopleHeader
        canManage={data.canManage}
        onAddStaff={() => (createStaffOpen = true)}
        onAddStudent={() => (newStudentOpen = true)}
        onManageAssignments={() => openManage()}
        onAddClass={
          data.assignment?.canSelfAssign ? () => (selfAssignOpen = true) : undefined
        }
        onNewYear={
          data.canManage && data.academic ? () => (newYearOpen = true) : undefined
        }
        onAdmission={
          data.canManage ? () => void goto("/people/admission") : undefined
        }
        years={data.years ?? []}
        activeYearId={data.academic?.id ?? null}
      />

      {#if data.viewer.noClassAssigned}
        <div class="space-y-3">
          <PeopleTabs {tabs} active={data.tab} onselect={handleTab} />
          <UnassignedEmptyState
            onboarding={filters.onboarding}
            onAddClass={
              data.assignment?.canSelfAssign ? () => (selfAssignOpen = true) : undefined
            }
          />
        </div>
      {:else}
        {#if data.tab === "staff" && staff}
          <PeopleKpis tab="staff" stats={staff.stats} />
        {:else if data.tab === "parents" && parents}
          <PeopleKpis tab="parents" stats={parents.stats} />
        {:else if data.tab === "roster" && students?.selected}
          <PeopleKpis tab="students" stats={students.stats} />
        {/if}

        <div class="space-y-3">
          <!--
            The search sits here, not in the header: on mobile the header stacks title → year →
            search → actions, which pushed the box below the fold and left it several screens from
            the rows it filters. Adjacent to the list it reads as part of it.
          -->
          <PeopleSearch value={filters.q} onSearch={handleSearch} />
          <PeopleTabs {tabs} active={data.tab} onselect={handleTab} />
          <PeopleFilterMenu filters={filters} onChange={handleFilter} />

          {#if busy}
            <PeopleSkeleton />
          {:else if data.tab === "staff" && staff}
            <StaffTab
              rows={staff.rows}
              total={staff.total}
              options={staff.options}
              sort={filters.sort}
              dir={filters.dir}
              page={filters.page}
              pageSize={filters.pageSize}
              onsort={handleSort}
              onpage={handlePage}
              onpagesize={handlePageSize}
              onfilter={handleFilter}
              onmanage={(staffId) => openManage(staffId)}
              onadmin={data.canManage
                ? (staffId: number, makeAdmin: boolean) => void handleStaffAdmin(staffId, makeAdmin)
                : undefined}
              currentStaffId={data.viewer.staffId}
              bind:createOpen={createStaffOpen}
            />
          {:else if data.tab === "parents" && parents}
            <ParentsTab
              rows={parents.rows}
              total={parents.total}
              yearFallback={parents.yearFallback}
              sort={filters.sort}
              dir={filters.dir}
              page={filters.page}
              pageSize={filters.pageSize}
              onsort={handleSort}
              onpage={handlePage}
              onpagesize={handlePageSize}
              canResolve={data.canManage}
            />
          {:else if data.tab === "roster" && students}
            <div class="mb-3">
              <ScanOfflineBanner
                pending={queuedCount}
                onDrained={() => {
                  void countQueuedCaptures().then((count) => (queuedCount = count));
                  void invalidateAll();
                }}
              />
            </div>
            <StudentsTab
              classes={students.classes}
              selected={students.selected}
              rows={students.rows}
              total={students.total}
              sort={filters.sort}
              dir={filters.dir}
              page={filters.page}
              pageSize={filters.pageSize}
              examTypes={students.examTypes}
              selectedExamTypeId={students.selectedExamTypeId}
              scanCounts={students.scanCounts}
              onclass={handleClassSelect}
              onsort={handleSort}
              onpage={handlePage}
              onpagesize={handlePageSize}
              onexam={handleExamSelect}
              oncapture={handleCapture}
              onreview={handleReview}
              onviewresult={openResult}
              onpublishall={() => void handlePublishAll()}
              onpublishone={(row) => void handlePublishAll(row.id)}
              ondemote={handleDemote}
              onfilter={handleFilter}
              includeInactive={rosterFilters?.includeInactive ?? false}
              publishing={publishBusy}
              allActiveCommitted={allActiveCommitted}
            />
          {:else if data.tab === "students" && pool}
            <StudentsPoolTab
              rows={pool.rows}
              claimed={pool.claimed}
              claimedClasses={pool.claimedClasses}
              view={poolView}
              pageSize={pool.pageSize}
              fromClasses={pool.fromClasses}
              fromSelected={pool.fromSelected}
              teachable={pool.teachable}
              years={pool.years}
              blocked={pool.blocked}
              q={filters.q}
              claiming={claimingStudentId}
              transferring={transferringStudentId}
              onview={(next) => (poolView = next)}
              onfromclass={(option) => navigate({ fromClassId: option?.classId ?? null })}
              onclaim={handleClaim}
              ontransfer={handleTransfer}
            />
          {/if}
        </div>
      {/if}
    </div>
  </div>
</div>

<MarksReviewSheet
  bind:open={reviewOpen}
  marksheet={reviewMarkSheet}
  loading={reviewLoading}
  status={reviewRow?.scanStatus ?? "draft"}
  readOnly={reviewReadOnly}
  imageUrl={reviewImageUrl}
  warnings={reviewWarnings}
  errors={reviewErrors}
  paperName={reviewPaperName}
  diagnostic={reviewDiagnostic}
  busy={reviewSaving}
  onsave={(marksheet) => void handleSaveReview(marksheet)}
  onrescan={() => {
    reviewOpen = false;
    if (reviewRow) handleCapture(reviewRow);
  }}
/>

<PdfPreviewSheet
  bind:open={pdfOpen}
  studentName={pdfStudent?.fullName ?? ""}
  {pdfUrl}
  canPublish={pdfStudent?.scanStatus === "committed" ||
    pdfStudent?.scanStatus === "published"}
  publishLabel={pdfStudent?.scanStatus === "published" ? "Publish again" : "Publish"}
  {publishing}
  onpublish={() => void handlePublishOne()}
/>

<ManageAssignmentsDialog
  bind:open={manageOpen}
  presetTeacherId={manageTeacherId}
  initialStep={manageStep}
/>
<SelfAssignDialog
  bind:open={selfAssignOpen}
  classes={data.assignment?.classes ?? []}
  offerings={data.assignment?.offerings ?? []}
  previousPicks={data.assignment?.previousPicks ?? []}
/>
{#if data.academic}
  <NewYearWizard
    bind:open={newYearOpen}
    sourceAcademicId={data.academic.id}
    sourceYearTitle={data.academic.title}
  />
{/if}
<DemoteStudentDialog
  bind:open={demoteOpen}
  studentId={demoteRow?.id ?? null}
  canForce={data.canManage}
  studentName={demoteRow?.fullName ?? ""}
  className={demoteRow
    ? [demoteRow.className, demoteRow.sectionName].filter(Boolean).join(" · ")
    : ""}
/>

<StudentCreateDialog
  bind:open={newStudentOpen}
  oncreated={(summary) => {
    /**
     * Confirm the write. The dialog keeps its own success panel with the generated passwords, but a
     * toast is what tells someone who has already navigated away that it landed — and it matches how
     * every other write on this page reports.
     */
    toast.success(
      summary?.fullName
        ? `${summary.fullName} admitted`
        : "Student admitted"
    );
    void invalidateAll();
  }}
/>
