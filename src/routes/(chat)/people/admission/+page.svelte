<script lang="ts">
  import { toast } from "svelte-sonner";
  import { invalidateAll } from "$app/navigation";
  import ArrowLeft from "@lucide/svelte/icons/arrow-left";
  import Upload from "@lucide/svelte/icons/upload";
  import FileUp from "@lucide/svelte/icons/file-up";
  import UserPlus from "@lucide/svelte/icons/user-plus";
  import Check from "@lucide/svelte/icons/check";
  import { Button } from "$lib/components/ui/button";
  import { Input } from "$lib/components/ui/input";
  import PeopleTable from "$lib/components/people/people-table.svelte";
  import PeoplePager from "$lib/components/people/people-pager.svelte";
  import PeopleSearch from "$lib/components/people/people-search.svelte";
  import PeopleSelect from "$lib/components/people/people-select.svelte";
  import PersonCell from "$lib/components/people/person-cell.svelte";
  import StatusPill from "$lib/components/people/status-pill.svelte";
  import PeopleEmptyState from "$lib/components/people/people-empty-state.svelte";
  import StudentCreateDialog from "$lib/components/people/student-create-dialog.svelte";
  import { submitPeopleAction } from "$lib/components/people/people-action-response";
  import type { StudentPrefill } from "$lib/server/promotions/admission-prefill";
  import type { PageSize } from "$lib/people/people-url";
  import type { PageData } from "./$types";

  /**
   * The new-pupil intake, sharing the People vocabulary.
   *
   * Same shell, title treatment, table, pager, search, pills, empty states and dialog as `/people`
   * — this page is a view over the same records, so it should not read as a separate tool. The
   * previous version was a hand-rolled `<ul>`, which is why it never matched.
   *
   * **No tabs.** The other People screens switch between staff, parents and pupils; admission has
   * one job and one list, so a tab bar would imply navigation that does not exist.
   *
   * Admitting goes through the **Add student** dialog rather than a second write path: the row
   * opens that modal prefilled and the clerk confirms. A name clash, the sibling link and the
   * passwords-once panel therefore behave identically however a pupil arrives.
   *
   * The blockers are decisions only a person can make:
   *   `existing-pupil`     — someone with this name is already enrolled; same child, or a namesake?
   *   `no-class`           — the register's class does not exist in the new year
   *   `already-admitted`   — finished, shown so the list reads as progress rather than a to-do
   */

  let { data }: { data: PageData } = $props();

  let busy = $state(false);
  let fileInput = $state<HTMLInputElement | null>(null);
  let search = $state("");
  let prefilling = $state<number | null>(null);

  let dialogOpen = $state(false);
  let prefill = $state<StudentPrefill | null>(null);

  /**
   * Client-side paging.
   *
   * The export is already in memory for the session (~116 rows) and `listCandidates` has already
   * checked every one against the database, so paging through the server would add a round trip
   * without changing the result.
   */
  let page = $state(1);
  let pageSize = $state<PageSize>(25);

  const rows = $derived(data.candidates ?? []);

  /**
   * Class **and section** selector.
   *
   * A pair, not a class name: `NURSERY 1` has three sections and the register names one of them, so
   * "NURSERY 1" as a filter would mix children who are being admitted into 1A, 1B and 1C. The value
   * is the register's own `class:section` key.
   *
   * `"unplaced"` is its own entry because a row whose class did not resolve has no key at all —
   * without it, selecting a class would silently drop exactly the rows that need attention.
   */
  const UNPLACED = "unplaced";
  let classFilter = $state("all");

  const sectionKey = (row: { className: string; sectionName: string | null }): string =>
    `${row.className}${row.sectionName ?? ""}`.trim();

  const classChoices = $derived.by(() => {
    const seen = new Map<string, number>();
    for (const row of rows) {
      const key = sectionKey(row);
      if (key === "") continue;
      seen.set(key, (seen.get(key) ?? 0) + 1);
    }
    const options = [...seen.entries()]
      .sort(([a], [b]) => a.localeCompare(b, undefined, { numeric: true }))
      .map(([key, count]) => ({ value: key, label: `${key} (${count})` }));
    return [
      { value: "all", label: `All classes (${rows.length})` },
      ...options,
      { value: UNPLACED, label: "Unplaced — needs a class" },
    ];
  });

  const inClass = $derived.by(() => {
    if (classFilter === "all") return rows;
    if (classFilter === UNPLACED) return rows.filter((row) => sectionKey(row) === "");
    return rows.filter((row) => sectionKey(row) === classFilter);
  });

  const visible = $derived.by(() => {
    const query = search.trim().toUpperCase();
    if (query === "") return inClass;
    return inClass.filter(
      (row) => row.fullName.toUpperCase().includes(query) || String(row.line).includes(query)
    );
  });

  const totalPages = $derived(Math.max(1, Math.ceil(visible.length / pageSize)));
  const currentPage = $derived(Math.min(page, totalPages));
  const pageRows = $derived(visible.slice((currentPage - 1) * pageSize, currentPage * pageSize));

  const pending = $derived(rows.filter((row) => !row.admitted));

  const columns = [
    { key: "name", label: "Name" },
    { key: "class", label: "Class" },
    { key: "guardian", label: "Guardian" },
    { key: "status", label: "Status" },
    { key: "actions", label: "", align: "right" as const },
  ];

  function classLabel(row: { className: string; sectionName: string | null }): string {
    return `${row.className}${row.sectionName ?? ""}`.trim();
  }

  function handleSearch(value: string): void {
    search = value;
    page = 1;
  }

  function handleClassFilter(value: string): void {
    classFilter = value;
    page = 1;
  }

  function handlePageSize(size: PageSize): void {
    pageSize = size;
    page = 1;
  }

  function pickFile(): void {
    fileInput?.click();
  }

  async function upload(): Promise<void> {
    const file = fileInput?.files?.[0];
    if (!file) return;
    busy = true;
    const payload = new FormData();
    payload.set("file", file);
    try {
      const reply = await submitPeopleAction("?/upload", payload);
      if (reply.kind === "success") {
        toast.success(`Loaded ${String(reply.data.imported ?? "")} rows`);
        page = 1;
        await invalidateAll();
      } else {
        toast.error(reply.error);
      }
    } finally {
      busy = false;
      // Clear so re-picking the same file still fires a change.
      if (fileInput) fileInput.value = "";
    }
  }

  async function useSeed(): Promise<void> {
    busy = true;
    try {
      const reply = await submitPeopleAction("?/useSeed", new FormData());
      if (reply.kind === "success") {
        toast.success(`Loaded ${String(reply.data.imported ?? "")} rows`);
        page = 1;
        await invalidateAll();
      } else {
        toast.error(reply.error);
      }
    } finally {
      busy = false;
    }
  }

  /**
   * Ask the server for the full register row, resolved against the active year.
   *
   * The `AdmissionCandidate` in the table is a trimmed projection — no birth date, no sibling
   * admission number. Those are exactly what must survive into the write, so the modal is handed
   * the whole row rather than the visible subset.
   */
  async function admit(row: (typeof rows)[number]): Promise<void> {
    if (prefilling !== null) return;
    prefilling = row.line;
    try {
      const payload = new FormData();
      payload.set("line", String(row.line));
      const reply = await submitPeopleAction("?/prefill", payload);
      if (reply.kind !== "success") {
        toast.error(reply.error);
        return;
      }
      const raw = reply.data.prefill;
      if (typeof raw !== "object" || raw === null) {
        toast.error("Could not read that row");
        return;
      }
      prefill = raw as StudentPrefill;
      dialogOpen = true;
    } finally {
      prefilling = null;
    }
  }

  /** One status pill per row, so the table and the card cannot disagree about what it says. */
  function statusOf(row: (typeof rows)[number]): { label: string; tone: "active" | "muted" } {
    if (row.admitted) return { label: "Admitted", tone: "active" };
    if (row.blocker === "existing-pupil") return { label: "Name on file", tone: "muted" };
    if (row.blocker === "no-class") return { label: "No class", tone: "muted" };
    return { label: "Ready", tone: "muted" };
  }

  /**
   * The row's one action.
   *
   * A 3-dot menu would be a menu with a single item, so it is a direct icon button instead — the
   * label still carries the pupil's name for screen readers. Sized to a comfortable touch target
   * on mobile and tightened on desktop, matching the other tabs' action cells.
   */
  const rowActionClass =
    "size-11 rounded-full text-muted-foreground sm:size-9";
</script>

<svelte:head>
  <title>Admission · Edapex</title>
</svelte:head>

<div class="safe-area-bottom min-h-0 flex-1 overflow-y-auto bg-background">
  <div class="mx-auto w-full max-w-6xl space-y-6 px-4 py-6 sm:px-6 sm:py-8 lg:px-10">
    <!-- Header matches `/people`: an uppercase heavy title and actions on the trailing edge. -->
    <header class="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
      <div class="min-w-0">
        <a
          href="/people"
          class="mb-2 inline-flex min-h-9 items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
        >
          <ArrowLeft class="size-3" /> People
        </a>
        <h1
          class="text-2xl font-black uppercase tracking-tight text-foreground sm:text-3xl lg:text-4xl"
        >
          Admission
        </h1>
        <p class="mt-1 max-w-prose text-sm leading-6 text-muted-foreground">
          {#if data.target}
            New pupils for {data.target.title}, compared against the register. Returning pupils are
            claimed on the Students tab.
          {:else}
            New pupils, placed one at a time.
          {/if}
        </p>
      </div>

      {#if data.target && data.allowed && !data.blocked}
        <!--
          One icon button per upload path. The native file input is hidden behind the first, because
          a bare `<input type="file">` renders differently in every browser and reads as a form
          field rather than an action.
        -->
        <div class="flex w-full shrink-0 items-center gap-2 sm:w-auto">
          <input
            bind:this={fileInput}
            type="file"
            accept=".csv,text/csv"
            class="sr-only"
            aria-label="Upload the new-students CSV"
            onchange={upload}
          />
          <Button
            variant="outline"
            onclick={pickFile}
            disabled={busy}
            class="min-h-11 w-full sm:min-h-9 sm:w-auto"
          >
            <FileUp class="size-4" />
            <span class="ms-1.5">Upload CSV</span>
          </Button>
          <Button
            variant="outline"
            size="icon"
            onclick={useSeed}
            disabled={busy}
            class="size-11 shrink-0 sm:size-9"
            aria-label="Load the bundled export"
            title="Load the bundled export"
          >
            <Upload class="size-4" />
          </Button>
        </div>
      {/if}
    </header>

    {#if !data.allowed}
      <PeopleEmptyState
        title="Not permitted"
        description="Only an administrator can admit pupils."
      />
    {:else if data.blocked}
      <PeopleEmptyState title="Admission is not open yet" description={data.blocked} />
    {:else if rows.length === 0}
      <PeopleEmptyState
        title="No export loaded"
        description="Upload the new-students CSV, or use the bundled export if this server has it."
      />
    {:else}
      <div class="space-y-3">
        <!--
          Progress and search on one line at desktop, stacked on mobile. The counts are the only
          summary this page needs — there is no per-year statistic to show above them.
        -->
        <div class="flex min-w-0 flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div class="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
            <p class="text-sm">
              <span class="font-semibold text-foreground">{pending.length}</span>
              <span class="text-muted-foreground">to admit</span>
            </p>
            {#if data.filename}
              <p class="min-w-0 truncate text-xs text-muted-foreground">
                {data.filename} · {data.totals.admitted} done
                {#if data.totals.blocked > 0}· {data.totals.blocked} need attention{/if}
              </p>
            {/if}
          </div>
          <div class="flex min-w-0 flex-col gap-2 sm:flex-row sm:items-center">
            <div class="min-w-0 sm:w-56">
              <PeopleSelect
                ariaLabel="Select class and section"
                value={classFilter}
                options={classChoices}
                placeholder="All classes"
                onchange={handleClassFilter}
              />
            </div>
            <div class="min-w-0 sm:w-64">
              <PeopleSearch
                value={search}
                onSearch={handleSearch}
                placeholder="Search name or line"
              />
            </div>
          </div>
        </div>

        <PeopleTable columns={columns} rows={pageRows}>
          {#snippet row(entry: (typeof rows)[number])}
            <td class="px-3 py-3">
              <PersonCell name={entry.fullName} colorful secondary={`Line ${entry.line}`} />
            </td>
            <td class="px-3 py-3 text-sm text-muted-foreground">
              {classLabel(entry) || "—"}
            </td>
            <td class="px-3 py-3 text-sm text-muted-foreground">
              <p class="truncate">{entry.guardianName || "No guardian"}</p>
              {#if entry.guardianEmail}
                <p class="truncate text-xs">{entry.guardianEmail}</p>
              {/if}
            </td>
            <td class="px-3 py-3">
              <StatusPill {...statusOf(entry)} />
            </td>
            <td class="px-3 py-3 text-right">
              {#if entry.admitted}
                <span
                  class="inline-flex size-11 items-center justify-center text-muted-foreground sm:size-9"
                  title="Already admitted"
                >
                  <Check class="size-4" />
                </span>
              {:else}
                <Button
                  variant="ghost"
                  size="icon"
                  class={rowActionClass}
                  disabled={prefilling !== null || entry.blocker === "no-class"}
                  onclick={() => void admit(entry)}
                  aria-label={prefilling === entry.line
                    ? `Opening ${entry.fullName}`
                    : `Admit ${entry.fullName}`}
                  title={entry.blocker === "no-class"
                    ? "This row has no class in the active year"
                    : `Admit ${entry.fullName}`}
                >
                  {#if prefilling === entry.line}
                    <span class="size-4 animate-pulse rounded-full bg-current"></span>
                  {:else}
                    <UserPlus class="size-4" />
                  {/if}
                </Button>
              {/if}
            </td>
          {/snippet}

          {#snippet card(entry: (typeof rows)[number])}
            <div class="rounded-xl border border-border bg-card p-4">
              <div class="flex items-start justify-between gap-3">
                <PersonCell
                  name={entry.fullName}
                  colorful
                  secondary={`${classLabel(entry) || "No class"} · line ${entry.line}`}
                  tertiary={entry.guardianName || null}
                />
                <StatusPill {...statusOf(entry)} />
              </div>

              {#if entry.parentMatch === "sibling-ambiguous"}
                <p class="mt-2 truncate text-xs text-muted-foreground">
                  Family on file: {entry.siblingNames}
                </p>
              {:else if entry.parentMatch === "sibling"}
                <p class="mt-2 text-xs text-muted-foreground">
                  Sibling enrolled — parent will be linked
                </p>
              {/if}

              <!--
                The action is a full-width button on a card. On a phone the card is the only
                surface, so the primary action has to be tappable without aiming at an icon.
              -->
              <div class="mt-3">
                {#if entry.admitted}
                  <p class="flex items-center gap-1.5 text-xs text-muted-foreground">
                    <Check class="size-3.5" /> Already admitted
                  </p>
                {:else}
                  <Button
                    variant="outline"
                    class="w-full"
                    disabled={prefilling !== null || entry.blocker === "no-class"}
                    onclick={() => void admit(entry)}
                  >
                    {#if prefilling === entry.line}
                      <span class="size-4 animate-pulse rounded-full bg-current"></span>
                      <span class="ms-2">Opening…</span>
                    {:else}
                      <UserPlus class="size-4" />
                      <span class="ms-2">Admit</span>
                    {/if}
                  </Button>
                {/if}
              </div>
            </div>
          {/snippet}

          {#snippet empty()}
            No rows match “{search}”.
          {/snippet}
        </PeopleTable>

        <PeoplePager
          page={currentPage}
          {pageSize}
          total={visible.length}
          onpage={(next) => (page = next)}
          onpagesize={handlePageSize}
        />
      </div>
    {/if}
  </div>
</div>

<StudentCreateDialog
  bind:open={dialogOpen}
  {prefill}
  oncreated={(summary) => {
    prefill = null;
    toast.success(summary?.fullName ? `${summary.fullName} admitted` : "Student admitted");
    void invalidateAll();
  }}
/>
