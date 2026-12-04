<script lang="ts">
  import { toast } from "svelte-sonner";
  import { invalidateAll } from "$app/navigation";
  import ArrowLeft from "@lucide/svelte/icons/arrow-left";
  import Upload from "@lucide/svelte/icons/upload";
  import { Button } from "$lib/components/ui/button";
  import { Badge } from "$lib/components/ui/badge";
  import { Input } from "$lib/components/ui/input";
  import PeopleEmptyState from "$lib/components/people/people-empty-state.svelte";
  import PeopleSelect from "$lib/components/people/people-select.svelte";
  import { submitPeopleAction } from "$lib/components/people/people-action-response";
  import type { PageData } from "./$types";

  /**
   * The new-pupil intake.
   *
   * One pupil per request. A batch would mean one failure rolls back — or half-applies — the whole
   * intake, and the clerk could not tell which child caused it.
   *
   * The three blockers are not errors to work around, they are decisions only a person can make:
   *   `existing-pupil`     — someone with this name is already enrolled; same child, or a namesake?
   *   `no-class`           — the register's class does not exist in the new year
   *   `already-admitted`   — finished, shown so the list reads as progress rather than a to-do
   */

  let { data }: { data: PageData } = $props();

  let busy = $state(false);
  let fileInput = $state<HTMLInputElement | null>(null);
  let search = $state("");
  let confirmed = $state<Set<number>>(new Set());

  const rows = $derived(data.candidates ?? []);

  const visible = $derived.by(() => {
    const query = search.trim().toUpperCase();
    if (query === "") return rows;
    return rows.filter(
      (row) => row.fullName.toUpperCase().includes(query) || String(row.line).includes(query)
    );
  });

  const pending = $derived(rows.filter((row) => !row.admitted));

  function classLabel(row: { className: string; sectionName: string | null }): string {
    return `${row.className}${row.sectionName ?? ""}`.trim();
  }

  async function upload(): Promise<void> {
    const file = fileInput?.files?.[0];
    if (!file) {
      toast.error("Choose a CSV file first");
      return;
    }
    busy = true;
    const payload = new FormData();
    payload.set("file", file);
    try {
      const reply = await submitPeopleAction("?/upload", payload);
      if (reply.kind === "success") {
        toast.success(`Loaded ${String(reply.data.imported ?? "")} rows`);
        await invalidateAll();
      } else {
        toast.error(reply.error);
      }
    } finally {
      busy = false;
    }
  }

  async function useSeed(): Promise<void> {
    busy = true;
    try {
      const reply = await submitPeopleAction("?/useSeed", new FormData());
      if (reply.kind === "success") {
        toast.success(`Loaded ${String(reply.data.imported ?? "")} rows`);
        await invalidateAll();
      } else {
        toast.error(reply.error);
      }
    } finally {
      busy = false;
    }
  }

  async function admit(
    row: (typeof rows)[number],
    classId: number,
    sectionId: number
  ): Promise<void> {
    if (busy) return;
    busy = true;
    const payload = new FormData();
    payload.set("line", String(row.line));
    payload.set("classId", String(classId));
    payload.set("sectionId", String(sectionId));
    if (confirmed.has(row.line)) payload.set("confirmedDistinct", "on");

    try {
      const reply = await submitPeopleAction("?/admit", payload);
      if (reply.kind === "success") {
        toast.success(`${row.fullName} admitted`);
        await invalidateAll();
      } else {
        toast.error(reply.error);
      }
    } finally {
      busy = false;
    }
  }

  /**
   * Which class each row goes into.
   *
   * Defaults to the register's own `assignedClass`, resolved against the target year's real classes.
   * The clerk only overrides when the register is wrong — the common case needs no decision.
   */
  function defaultClass(row: (typeof rows)[number]): { classId: number; sectionId: number } | null {
    const classes = data.target?.classes ?? [];
    const match = classes.find(
      (option) =>
        (option.className ?? "").replace(/\s+/g, " ").trim().toUpperCase() ===
          row.className.replace(/\s+/g, " ").trim().toUpperCase() &&
        (row.sectionName === null ||
          (option.sectionName ?? "").toUpperCase() === row.sectionName.toUpperCase())
    );
    return match ? { classId: match.classId, sectionId: match.sectionId } : null;
  }
</script>

<div class="safe-area-bottom min-h-0 flex-1 overflow-y-auto overflow-x-hidden bg-background">
  <div class="mx-auto w-full max-w-5xl space-y-5 overflow-x-hidden px-4 py-6 sm:px-6 sm:py-8">
    <div class="flex min-w-0 flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
      <div class="min-w-0">
        <a
          href="/people"
          class="mb-2 inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
        >
          <ArrowLeft class="size-3" /> People
        </a>
        <h1 class="text-balance text-xl font-semibold">Admission</h1>
        <p class="text-pretty text-sm text-muted-foreground">
          {#if data.target}
            New pupils for {data.target.title}, compared against the register. Returning pupils are
            claimed on the Students tab.
          {:else}
            New pupils, placed one at a time.
          {/if}
        </p>
      </div>

      {#if data.target}
        <div class="flex shrink-0 flex-wrap gap-2">
          <Button variant="outline" onclick={useSeed} disabled={busy} class="min-h-11">
            Use bundled export
          </Button>
        </div>
      {/if}
    </div>

    {#if !data.allowed}
      <PeopleEmptyState
        title="Not permitted"
        description="Only an administrator can admit pupils."
      />
    {:else if data.blocked}
      <PeopleEmptyState title="Admission is not open yet" description={data.blocked} />
    {:else}
      <!-- Upload: a form action, because `request.formData()` yields the File directly. -->
      <div class="rounded-lg border border-border p-3">
        <div class="flex min-w-0 flex-col gap-2 sm:flex-row sm:items-center">
          <Input
            bind:ref={fileInput}
            type="file"
            accept=".csv,text/csv"
            class="min-h-12 min-w-0 flex-1 sm:min-h-9"
            aria-label="Upload the new-students CSV"
          />
          <Button onclick={upload} disabled={busy} class="min-h-12 shrink-0 sm:min-h-9">
            <Upload class="size-4" />
            <span class="ms-1">Upload</span>
          </Button>
        </div>
        {#if data.filename}
          <p class="mt-2 text-xs text-muted-foreground">
            {data.filename} · {data.totals.total} row(s)
            {#if data.warnings > 0}· {data.warnings} warning(s){/if}
          </p>
        {:else}
          <p class="mt-2 text-xs text-muted-foreground">
            Load the export to begin. Nothing reaches the database until you admit a pupil.
          </p>
        {/if}
      </div>

      {#if rows.length === 0}
        <PeopleEmptyState
          title="No export loaded"
          description="Upload the new-students CSV, or use the bundled export if this server has it."
        />
      {:else}
        <div class="flex min-w-0 flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
          <p class="text-sm">
            <span class="font-medium">{pending.length}</span> to admit
            <span class="text-muted-foreground">· {data.totals.admitted} done</span>
            {#if data.totals.blocked > 0}
              <span class="text-muted-foreground">· {data.totals.blocked} need attention</span>
            {/if}
          </p>
          <Input
            bind:value={search}
            placeholder="Name or line"
            class="min-h-12 min-w-0 sm:min-h-9 sm:w-64"
            aria-label="Search the intake"
          />
        </div>

        <ul class="min-w-0 divide-y divide-border rounded-lg border border-border">
          {#each visible as row (row.line)}
            {@const target = defaultClass(row)}
            {@const isBlocked = row.blocker !== null && row.blocker !== "already-admitted"}
            {@const isConfirmed = confirmed.has(row.line)}
            <li class="flex min-w-0 flex-col gap-2 px-3 py-3 sm:flex-row sm:items-center">
              <div class="min-w-0 flex-1">
                <p class="truncate text-sm {row.admitted ? 'text-muted-foreground line-through' : ''}">
                  {row.fullName}
                </p>
                <p class="truncate text-xs text-muted-foreground">
                  Line {row.line} · {classLabel(row)}
                  {#if row.guardianName}· {row.guardianName}{/if}
                </p>
                {#if row.parentMatch === "sibling-ambiguous"}
                  <p class="mt-1 truncate text-xs text-amber-600 dark:text-amber-400">
                    Family on file: {row.siblingNames}
                  </p>
                {:else if row.parentMatch === "sibling"}
                  <p class="mt-1 text-xs text-muted-foreground">
                    Sibling already enrolled — parent will be linked
                  </p>
                {/if}
              </div>

              <div class="flex shrink-0 items-center gap-2">
                {#if row.blocker === "already-admitted"}
                  <Badge variant="secondary">admitted</Badge>
                {:else if row.blocker === "existing-pupil"}
                  <Badge variant="destructive">name already exists</Badge>
                {:else if row.blocker === "no-class"}
                  <Badge variant="outline">no class</Badge>
                {/if}

                {#if !row.admitted}
                  {#if row.blocker === "existing-pupil"}
                    <!-- A namesake is a real possibility in a school this size, so the clerk decides. -->
                    <label class="flex min-h-12 items-center gap-2 text-xs sm:min-h-9">
                      <input
                        type="checkbox"
                        checked={isConfirmed}
                        onchange={(event) => {
                          const next = new Set(confirmed);
                          if (event.currentTarget.checked) next.add(row.line);
                          else next.delete(row.line);
                          confirmed = next;
                        }}
                      />
                      Different child
                    </label>
                  {/if}
                  <Button
                    size="sm"
                    class="min-h-12 sm:min-h-9"
                    disabled={busy ||
                      target === null ||
                      (isBlocked && !(row.blocker === "existing-pupil" && isConfirmed))}
                    onclick={() => target && admit(row, target.classId, target.sectionId)}
                  >
                    Admit
                  </Button>
                {/if}
              </div>
            </li>
          {/each}
        </ul>
      {/if}
    {/if}
  </div>
</div>
