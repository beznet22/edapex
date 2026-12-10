<script lang="ts">
  import ResponsiveSheet from "$lib/components/shared/responsive-sheet.svelte";
  import MarksCellEditor from "./marks-cell-editor.svelte";
  import ScanStatusBadge from "./scan-status-badge.svelte";
  import { Badge } from "$lib/components/ui/badge";
  import { Button } from "$lib/components/ui/button";
  import { Input } from "$lib/components/ui/input";
  import { Textarea } from "$lib/components/ui/textarea";
  import { Label } from "$lib/components/ui/label";
  import { Alert, AlertDescription } from "$lib/components/ui/alert";
  import { Spinner } from "$lib/components/ui/spinner";
  import ArrowLeft from "@lucide/svelte/icons/arrow-left";
  import ImageIcon from "@lucide/svelte/icons/image";
  import Copy from "@lucide/svelte/icons/copy";
  import Check from "@lucide/svelte/icons/check";
  import TriangleAlert from "@lucide/svelte/icons/triangle-alert";
  import { toast } from "svelte-sonner";
  import { EXAM_MARK_MAXIMUMS } from "$lib/constants/assessment";
  import type { Marksheet } from "$lib/schema/marksheet";
  import type { ScanUiStatus } from "$lib/server/people/people-types";

  /**
   * Review grid (spec §5, plan Gate 1.4).
   *
   * - Fullscreen sheet on mobile, wide slide-over on desktop (`ResponsiveSheet` owns that split).
   * - Graded categories: the marks table scrolls **horizontally inside itself** with a sticky
   *   subject-code column — the one documented exception to the no-horizontal-scroll rule. Codes
   *   only, never full names, which would push the marks off screen.
   * - DAYCARE has no numeric columns; its results live in `sm_result_stores.teacher_remarks` as one
   *   narrative per subject (verified against live data), so it renders a textarea per subject.
   * - The captured page is not shown inline. A header toggle reveals it, because the grid is the
   *   working surface and the image is only needed when a cell looks doubtful.
   * - No "Adjust crop": without a warp pipeline there is nothing to re-crop; `Re-scan` covers it.
   */
  let {
    open = $bindable(false),
    marksheet,
    status = "draft",
    imageUrl = null,
    warnings = [],
    errors = [],
    paperName = null,
    busy = false,
    loading = false,
    readOnly = false,
    diagnostic = null,
    onsave,
    onrescan,
    onclose,
  }: {
    open: boolean;
    marksheet: Marksheet | null;
    status?: ScanUiStatus;
    imageUrl?: string | null;
    warnings?: string[];
    errors?: string[];
    paperName?: string | null;
    busy?: boolean;
    /** Extraction is still running; show a skeleton rather than an empty grid. */
    loading?: boolean;
    /** Published results are read-only until `Edit & Re-publish` unlocks them. */
    readOnly?: boolean;
    /** A ready-to-send description of what went wrong, copied verbatim by the teacher. */
    diagnostic?: string | null;
    onsave: (marksheet: Marksheet) => void;
    onrescan: () => void;
    /** Back: the draft is kept and the teacher returns to the camera. */
    onclose?: () => void;
  } = $props();

  let copied = $state(false);

  /**
   * What to say when there is no draft.
   *
   * The status is what the server actually reported — `failed` carries a reason, `committed` means
   * the marks are already saved, `not_uploaded` means nothing was captured. Each needs a different
   * sentence, because each needs a different action.
   */
  const nothingTitle = $derived(
    status === "failed"
      ? "This sheet could not be read"
      : status === "committed" || status === "published"
        ? "These marks are already saved"
        : status === "queued" || status === "extracting"
          ? "Still reading this sheet"
          : "No marks captured yet"
  );

  const nothingHint = $derived(
    status === "failed"
      ? "Nothing was saved. Try again, or send the details below so the cause can be fixed."
      : status === "committed" || status === "published"
        ? "Open the result from the roster and use Edit & Re-publish to change it."
        : status === "queued" || status === "extracting"
          ? "Give it a moment, then reopen this student."
          : "Upload a scan for this student first."
  );

  const nothingLines = $derived(
    (errors.length > 0 ? errors : warnings).slice(0, 4).map((line) => line.replace(/^Attempts disagree: /, "Read twice with different values — "))
  );

  const copyReport = async (): Promise<void> => {
    const report =
      diagnostic ??
      [`Scan problem`, `Status: ${status}`, ...errors.map((line) => `Error: ${line}`)].join("\n");
    try {
      await navigator.clipboard.writeText(report);
      copied = true;
      setTimeout(() => (copied = false), 2000);
    } catch {
      toast.error("Could not copy — select the text and copy it manually");
    }
  };

  let draft = $state<Marksheet | null>(null);
  let edited = $state<Set<string>>(new Set());
  let outcomeIssues = $state<Set<number>>(new Set());
  let showImage = $state(false);

  $effect(() => {
    if (marksheet) {
      draft = $state.snapshot(marksheet) as Marksheet;
      edited = new Set();
      outcomeIssues = new Set();
      showImage = false;
    }
  });

  const category = $derived(draft?.student.category ?? "LOWERBASIC");
  const isDaycare = $derived(category === "DAYCARE");
  /**
   * Attendance is printed on the page and stored on the report, but was missing from the grid —
   * a teacher could save a sheet having never seen the figures that go to the parent. Editable
   * because a tesseract/LLM read of a faint attendance box is exactly the kind of value a human
   * should confirm.
   */
  const attendance = $derived({
    daysOpened: draft?.student.daysOpened ?? 0,
    daysPresent: draft?.student.daysPresent ?? 0,
    daysAbsent: draft?.student.daysAbsent ?? 0,
  });
  const ratings = $derived(draft?.ratings ?? []);
  /** Trait key -> human label, e.g. `neatness` -> "Neatness". */
  const traitLabel = (attribute: string): string =>
    attribute
      .split("_")
      .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
      .join(" ");

  function updateAttendance(field: "daysOpened" | "daysPresent" | "daysAbsent", raw: string): void {
    if (!draft) return;
    const parsed = Number.parseInt(raw, 10);
    draft.student[field] = Number.isFinite(parsed) && parsed >= 0 ? parsed : 0;
    draft = draft;
  }

  function updateRating(index: number, raw: string): void {
    if (!draft) return;
    const rating = draft.ratings[index];
    if (!rating) return;
    const parsed = Number.parseInt(raw, 10);
    // The scale is 1-5; anything else would fail `studentRatingsSchema` on commit.
    rating.rate = Number.isFinite(parsed) && parsed >= 1 && parsed <= 5 ? parsed : null;
    draft = draft;
  }
  const maxima = $derived(EXAM_MARK_MAXIMUMS[category] ?? {});
  const titles = $derived(draft?.records[0]?.titles ?? []);

  const cellIssues = $derived.by(() => {
    const issues = new Set<string>();
    if (isDaycare) return issues;
    for (const [rowIndex, record] of (draft?.records ?? []).entries()) {
      record.titles.forEach((title, columnIndex) => {
        const value = record.marks[columnIndex] ?? 0;
        const max = maxima[title.toUpperCase()];
        if (max !== undefined && value > max) issues.add(`${rowIndex}:${columnIndex}`);
      });
    }
    return issues;
  });

  const totals = $derived.by(() => {
    const records = draft?.records ?? [];
    const scored = records.map((record) => ({
      total: record.marks.reduce((sum, mark) => sum + mark, 0),
      full: record.fullMarks.reduce((sum, mark) => sum + mark, 0),
    }));
    const total = scored.reduce((sum, entry) => sum + entry.total, 0);
    const full = scored.reduce((sum, entry) => sum + entry.full, 0);
    return { total, full, percentage: full === 0 ? 0 : Math.round((total / full) * 1000) / 10 };
  });

  const outcomesComplete = $derived(
    (draft?.records ?? []).every((record) => (record.learningOutcome ?? "").trim() !== "")
  );

  /**
   * `committed` means the marksheet is already saved and this is a correction, so the button says
   * "Update marks" rather than "Verify & Continue" — the latter would imply nothing is stored yet.
   */
  const isUpdate = $derived(status === "committed");
  const primaryLabel = $derived(
    busy ? "Saving…" : readOnly ? "Published" : isUpdate ? "Update marks" : "Verify & Continue"
  );

  const canSave = $derived(
    draft !== null &&
      !busy &&
      !readOnly &&
      (isDaycare
        ? draft.records.length > 0 && outcomesComplete && outcomeIssues.size === 0
        : cellIssues.size === 0 &&
          draft.records.length > 0 &&
          draft.records.every((record) => record.subjectId > 0))
  );

  function updateMark(rowIndex: number, columnIndex: number, value: number): void {
    if (!draft) return;
    const record = draft.records[rowIndex];
    if (!record) return;
    const next = [...record.marks];
    next[columnIndex] = value;
    record.marks = next;
    record.totalScore = next.reduce((sum, mark) => sum + mark, 0);
    edited = new Set([...edited, `${rowIndex}:${columnIndex}`]);
    draft = draft;
  }

  function updateOutcome(rowIndex: number, value: string): void {
    if (!draft) return;
    const record = draft.records[rowIndex];
    if (!record) return;
    const trimmed = value.trim();
    record.learningOutcome = trimmed === "" ? null : value;
    const issues = new Set(outcomeIssues);
    if (trimmed === "" || /<[^>]+>/.test(trimmed)) issues.add(rowIndex);
    else issues.delete(rowIndex);
    outcomeIssues = issues;
    draft = draft;
  }

  function closeAndReturn(): void {
    open = false;
    onclose?.();
  }

  const stickyCode =
    "sticky left-0 z-20 bg-background px-3 py-2 text-left text-xs font-bold uppercase tracking-wide text-foreground border-r border-border";
</script>

<ResponsiveSheet
  bind:open
  title="Verify marks"
  description={draft
    ? `${draft.student.fullName} · ADM ${draft.student.adminNo}`
    : loading
      ? "Extracting…"
      : "No draft available"}
  contentClass="md:max-w-3xl"
  mobilePresentation="right"
>
  {#snippet prefix()}
    <Button
      variant="ghost"
      size="icon"
      aria-label="Back to camera"
      class="size-11 rounded-full sm:size-9"
      onclick={closeAndReturn}
    >
      <ArrowLeft class="size-4" />
    </Button>
  {/snippet}

  {#snippet extra()}
    {#if imageUrl && !loading}
      <Button
        variant={showImage ? "default" : "outline"}
        size="icon"
        aria-label={showImage ? "Hide captured page" : "Show captured page"}
        aria-pressed={showImage}
        class="size-11 rounded-full sm:size-9"
        onclick={() => (showImage = !showImage)}
      >
        <ImageIcon class="size-4" />
      </Button>
    {/if}
  {/snippet}

  {#snippet footer()}
    <div class="flex flex-col gap-2 sm:flex-row sm:justify-end">
      {#if !readOnly}
        <Button variant="outline" onclick={onrescan} disabled={busy}>Re-scan</Button>
      {/if}
      <Button onclick={() => draft && onsave(draft)} disabled={!canSave}>
        {primaryLabel}
      </Button>
    </div>
  {/snippet}

  <div class="flex flex-col gap-3 overflow-y-auto px-4 pb-4">
    {#if loading}
      <div class="flex flex-col items-center gap-3 py-16 text-sm text-muted-foreground">
        <Spinner class="size-5" />
        Reading the page…
      </div>
    {:else if !draft}
      <!--
        The empty grid was the least useful thing this sheet could show: "No draft marks" told the
        teacher nothing they could act on and nothing they could report. This says what happened, and
        copies a report that can be pasted into a message unchanged.
      -->
      <div class="mx-auto flex w-full max-w-md flex-col items-center gap-4 px-1 py-10 text-center">
        <div class="flex size-11 items-center justify-center rounded-full bg-muted">
          <TriangleAlert class="size-5 text-muted-foreground" />
        </div>
        <div class="space-y-1">
          <p class="text-sm font-medium">{nothingTitle}</p>
          <p class="text-xs text-muted-foreground">{nothingHint}</p>
        </div>
        {#if nothingLines.length > 0}
          <ul class="w-full space-y-1.5 rounded-md border bg-muted/40 p-3 text-left text-xs text-muted-foreground">
            {#each nothingLines as line}
              <li class="flex gap-2"><span class="text-foreground/40">•</span><span>{line}</span></li>
            {/each}
          </ul>
        {/if}
        <Button variant="outline" size="sm" onclick={copyReport}>
          {#if copied}
            <Check class="mr-2 size-4" /> Copied
          {:else}
            <Copy class="mr-2 size-4" /> Copy details
          {/if}
        </Button>
        <p class="text-[11px] text-muted-foreground">Send the copied details to support if this repeats.</p>
      </div>
    {:else}
      <div class="flex flex-wrap items-center gap-2">
        <ScanStatusBadge {status} />
        <Badge variant="secondary">{category}</Badge>
        <span class="text-xs text-muted-foreground">
          {draft.student.className} · {draft.student.sectionName} · {draft.student.term}
        </span>
      </div>

      {#if paperName && paperName.toUpperCase() !== draft.student.fullName.toUpperCase()}
        <Alert>
          <AlertDescription>
            The page reads “{paperName}” but this row is “{draft.student.fullName}”. Saving files
            the marks under the name above.
          </AlertDescription>
        </Alert>
      {/if}

      {#each errors as error (error)}
        <Alert variant="destructive">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      {/each}

      {#if warnings.length > 0}
        <Alert>
          <AlertDescription>
            <ul class="list-disc pl-4">
              {#each warnings as warning (warning)}
                <li>{warning}</li>
              {/each}
            </ul>
          </AlertDescription>
        </Alert>
      {/if}

      {#if showImage && imageUrl}
        <img
          src={imageUrl}
          alt="Captured log book page"
          class="max-h-72 w-full rounded-xl border border-border object-contain"
        />
      {/if}

      <section class="grid gap-2">
        <h4 class="text-xs font-bold uppercase tracking-wide text-muted-foreground">
          Attendance
        </h4>
        <div class="grid grid-cols-3 gap-2">
          <div class="grid gap-1.5">
            <Label for="days-opened" class="text-xs">Opened</Label>
            <Input
              id="days-opened"
              type="text"
              inputmode="numeric"
              pattern="[0-9]*"
              value={String(attendance.daysOpened)}
              disabled={readOnly}
              oninput={(event) => updateAttendance("daysOpened", event.currentTarget.value)}
            />
          </div>
          <div class="grid gap-1.5">
            <Label for="days-present" class="text-xs">Present</Label>
            <Input
              id="days-present"
              type="text"
              inputmode="numeric"
              pattern="[0-9]*"
              value={String(attendance.daysPresent)}
              disabled={readOnly}
              oninput={(event) => updateAttendance("daysPresent", event.currentTarget.value)}
            />
          </div>
          <div class="grid gap-1.5">
            <Label for="days-absent" class="text-xs">Absent</Label>
            <Input
              id="days-absent"
              type="text"
              inputmode="numeric"
              pattern="[0-9]*"
              value={String(attendance.daysAbsent)}
              disabled={readOnly}
              oninput={(event) => updateAttendance("daysAbsent", event.currentTarget.value)}
            />
          </div>
        </div>
      </section>

      {#if isDaycare}
        <p class="text-xs text-muted-foreground">
          DAYCARE records a learning outcome per subject, not marks. Each one is required.
        </p>
        <div class="flex flex-col gap-3">
          {#each draft.records as record, rowIndex (record.subjectId || record.subjectCode)}
            <div class="grid gap-1.5">
              <Label for={`outcome-${rowIndex}`}>{record.subjectCode}</Label>
              <Textarea
                id={`outcome-${rowIndex}`}
                rows={3}
                value={record.learningOutcome ?? ""}
                aria-invalid={outcomeIssues.has(rowIndex)}
                disabled={readOnly}
                class={outcomeIssues.has(rowIndex) ? "border-destructive" : ""}
                oninput={(event) => updateOutcome(rowIndex, event.currentTarget.value)}
              />
            </div>
          {/each}
        </div>
      {:else}
        <!-- Negate the body's `px-4` so the sticky column lands on the scrollport edge; the
             padding is re-applied inside the cells below. -->
        <div class="-mx-4 overflow-x-auto overscroll-x-contain">
          <table class="min-w-full border-separate border-spacing-0 text-sm">
            <thead>
              <tr>
                <th class="{stickyCode} border-b border-border pl-4">Code</th>
                {#each titles as title (title)}
                  <th
                    class="border-b border-border px-2 py-2 text-center text-xs font-semibold uppercase text-muted-foreground"
                  >
                    {title}
                    <span class="block text-[10px] font-normal normal-case">
                      ({maxima[title.toUpperCase()] ?? "—"})
                    </span>
                  </th>
                {/each}
                <th
                  class="border-b border-border px-2 py-2 text-center text-xs font-semibold uppercase text-muted-foreground"
                >
                  Total
                </th>
              </tr>
            </thead>
            <tbody>
              {#each draft.records as record, rowIndex (record.subjectId || record.subjectCode)}
                <tr>
                  <td class="{stickyCode} border-b border-border/60 whitespace-nowrap pl-4">
                    {record.subjectCode}
                    {#if record.subjectId === 0}
                      <span class="ml-1 text-[10px] font-normal text-destructive">unmatched</span>
                    {/if}
                  </td>
                  {#each titles as title, columnIndex (title)}
                    <td class="border-b border-border/60 px-1 py-1 text-center">
                      <MarksCellEditor
                        value={record.marks[columnIndex] ?? 0}
                        max={maxima[title.toUpperCase()] ?? 100}
                        label="{record.subjectCode} {title}"
                        edited={edited.has(`${rowIndex}:${columnIndex}`)}
                        flagged={cellIssues.has(`${rowIndex}:${columnIndex}`)}
                        disabled={readOnly}
                        onchange={(value) => updateMark(rowIndex, columnIndex, value)}
                      />
                    </td>
                  {/each}
                  <td
                    class="border-b border-border/60 px-2 py-1 text-center text-sm font-bold tabular-nums text-foreground"
                  >
                    {record.marks.reduce((sum, mark) => sum + mark, 0)}
                  </td>
                </tr>
              {/each}
            </tbody>
            <tfoot>
              <tr>
                <td class="{stickyCode} pl-4 font-bold">All</td>
                <td class="px-2 py-2 text-xs text-muted-foreground" colspan={titles.length}>
                  {totals.percentage}% of {totals.full}
                </td>
                <td class="px-2 py-2 text-center font-bold tabular-nums text-foreground">
                  {totals.total}
                </td>
              </tr>
            </tfoot>
          </table>
        </div>
      {/if}

      {#if ratings.length > 0}
        <section class="grid gap-2">
          <h4 class="text-xs font-bold uppercase tracking-wide text-muted-foreground">
            Character ratings
          </h4>
          <div class="grid gap-1.5">
            {#each ratings as rating, index (rating.attribute)}
              <div class="flex items-center justify-between gap-3">
                <Label for={`rating-${index}`} class="text-xs">
                  {traitLabel(rating.attribute ?? "")}
                </Label>
                <div class="flex items-center gap-2">
                  <Input
                    id={`rating-${index}`}
                    type="text"
                    inputmode="numeric"
                    pattern="[1-5]"
                    class="w-14 text-center"
                    value={rating.rate === null ? "" : String(rating.rate)}
                    disabled={readOnly}
                    oninput={(event) => updateRating(index, event.currentTarget.value)}
                  />
                  <span class="w-20 text-xs text-muted-foreground">{rating.remark ?? "—"}</span>
                </div>
              </div>
            {/each}
          </div>
        </section>
      {/if}

      <div class="grid gap-1.5">
        <Label for="scan-remark">Teacher remark</Label>
        <Textarea
          id="scan-remark"
          rows={2}
          disabled={readOnly}
          value={draft.remark?.remark ?? ""}
          oninput={(event) => {
            if (!draft) return;
            draft.remark = { remark: event.currentTarget.value || null };
            draft = draft;
          }}
        />
      </div>
    {/if}
  </div>
</ResponsiveSheet>
