<script lang="ts">
  import { Badge } from "$lib/components/ui/badge";
  import { Button } from "$lib/components/ui/button";
  import { Input } from "$lib/components/ui/input";
  import * as Popover from "$lib/components/ui/popover";
  import Check from "@lucide/svelte/icons/check";
  import ListFilter from "@lucide/svelte/icons/list-filter";
  import Search from "@lucide/svelte/icons/search";
  import UserPlus from "@lucide/svelte/icons/user-plus";
  import PeoplePager from "./people-pager.svelte";
  import PeopleSelect from "./people-select.svelte";
  import PeopleEmptyState from "./people-empty-state.svelte";
  import type { ClassOption, PoolRow } from "$lib/server/people/people-types";

  /**
   * The claim pool.
   *
   * A teacher opens this, finds the pupils on their physical register, and claims them. The list is
   * every active pupil from the previous year who is not yet enrolled in the target year, so a claim
   * removes the row for everyone — the pool is a query, not a stored membership.
   *
   * Claiming targets a class the teacher teaches. One class means no choice to make, so the picker is
   * hidden; several means they choose per claim.
   */

  let {
    rows,
    total,
    page,
    pageSize,
    fromClasses,
    fromSelected,
    teachable,
    years,
    blocked,
    q,
    onsearch,
    onfromclass,
    onpage,
    onpagesize,
    onclaim,
    claiming = null,
  }: {
    rows: PoolRow[];
    total: number;
    page: number;
    pageSize: number;
    fromClasses: ClassOption[];
    fromSelected: ClassOption | null;
    teachable: { classId: number; sectionId: number; className: string | null; sectionName: string | null }[];
    years: { source: { id: number; title: string }; target: { id: number; title: string } } | null;
    blocked: string | null;
    q: string;
    onsearch: (query: string) => void;
    onfromclass: (option: ClassOption | null) => void;
    onpage: (page: number) => void;
    onpagesize: (size: 25 | 50 | 100) => void;
    /** Called with the pupil and the class to claim them into. */
    onclaim: (row: PoolRow, target: { classId: number; sectionId: number }) => void;
    /** The pupil currently being claimed, so their row can show progress. */
    claiming?: number | null;
  } = $props();

  let filterOpen = $state(false);
  /**
   * The search box is uncontrolled between navigations by design: typing must not trigger a request
   * per keystroke. `$effect` re-seeds it when the server value changes, which is the only path by
   * which `q` moves (submit, or a tab/class change).
   */
  let searchText = $state(q);
  $effect(() => {
    if (q !== searchText) searchText = q;
  });

  const classOptions = $derived([
    { value: "", label: "All classes" },
    ...fromClasses.map((option) => ({
      value: `${option.classId}:${option.sectionId}`,
      label: `${option.className ?? ""} ${option.sectionName ?? ""}`.trim(),
    })),
  ]);

  const selectedClassValue = $derived(
    fromSelected ? `${fromSelected.classId}:${fromSelected.sectionId}` : ""
  );

  const targetOptions = $derived(
    teachable.map((option) => ({
      value: `${option.classId}:${option.sectionId}`,
      label: `${option.className ?? ""} ${option.sectionName ?? ""}`.trim(),
    }))
  );

  /**
   * Which class a claim goes into.
   *
   * One teachable class needs no decision, so it is preselected and the control disappears. Anything
   * else makes the teacher choose — silently picking the first would put children in the wrong class.
   *
   * Derived rather than initialised, so it re-seeds when the page data arrives for a teacher who
   * teaches exactly one class.
   */
  let chosenTarget = $state<string>("");
  let targetTouched = $state(false);
  $effect(() => {
    if (targetTouched) return;
    chosenTarget = teachable.length === 1 ? (targetOptions[0]?.value ?? "") : "";
  });

  const needsTargetChoice = $derived(teachable.length > 1);

  function submitSearch(): void {
    onsearch(searchText.trim());
  }

  function handleClassChange(value: string): void {
    if (value === "") {
      onfromclass(null);
      return;
    }
    const [classId, sectionId] = value.split(":").map(Number);
    if (!Number.isFinite(classId) || !Number.isFinite(sectionId)) return;
    const option = fromClasses.find((row) => row.classId === classId && row.sectionId === sectionId);
    if (option) onfromclass(option);
  }

  function claim(row: PoolRow): void {
    const [classId, sectionId] = chosenTarget.split(":").map(Number);
    if (!Number.isFinite(classId) || !Number.isFinite(sectionId)) return;
    onclaim(row, { classId, sectionId });
  }

  const activeFilters = $derived(fromSelected !== null ? 1 : 0);
</script>

{#if blocked}
  <PeopleEmptyState title="Claiming is not open yet" description={blocked} />
{:else}
  <div class="flex min-w-0 flex-col gap-3">
    <!--
      Controls stack on a phone and sit inline from `sm:`. `min-w-0` throughout, because the search
      input and the class picker both refuse to shrink below their content otherwise and push the row
      past the viewport.
    -->
    <div class="flex min-w-0 flex-col gap-2 sm:flex-row sm:items-center">
      <form
        class="flex min-w-0 flex-1 gap-2"
        onsubmit={(event) => {
          event.preventDefault();
          submitSearch();
        }}
      >
        <div class="relative min-w-0 flex-1">
          <Search class="pointer-events-none absolute start-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            bind:value={searchText}
            placeholder="Name or admission number"
            class="min-h-12 ps-9 sm:min-h-9"
            aria-label="Search the claim pool"
          />
        </div>
        <Button type="submit" variant="outline" class="min-h-12 shrink-0 sm:min-h-9">Search</Button>
      </form>

      <div class="flex min-w-0 gap-2">
        <div class="min-w-0 flex-1 sm:w-56 sm:flex-none">
          <PeopleSelect
            value={selectedClassValue}
            options={classOptions}
            placeholder="All classes"
            ariaLabel="Filter by last year's class"
            class="min-h-12 sm:min-h-9"
            contentClass="max-h-72"
            onchange={handleClassChange}
          />
        </div>

        <!-- Filter menu, kept separate from the class picker: they narrow different things. -->
        <Popover.Root bind:open={filterOpen}>
          <Popover.Trigger>
            {#snippet child({ props })}
              <Button
                {...props}
                variant={activeFilters > 0 ? "default" : "outline"}
                size="icon"
                class="min-h-12 min-w-12 shrink-0 sm:min-h-9 sm:min-w-9"
                aria-label="Pool filters"
                title="Pool filters"
              >
                <ListFilter class="size-4" />
              </Button>
            {/snippet}
          </Popover.Trigger>
          <Popover.Content align="end" sideOffset={6} class="w-64 p-3">
            <p class="mb-2 text-xs font-medium uppercase tracking-wide text-muted-foreground">
              Last year's class
            </p>
            <div class="max-h-64 space-y-0.5 overflow-y-auto overflow-x-hidden">
              <button
                type="button"
                class="flex w-full items-center gap-2 rounded-md px-2 py-2 text-start text-sm hover:bg-accent"
                onclick={() => {
                  onfromclass(null);
                  filterOpen = false;
                }}
              >
                {#if fromSelected === null}<Check class="size-4" />{:else}<span class="size-4"></span>{/if}
                All classes
              </button>
              {#each fromClasses as option (option.classId + ":" + option.sectionId)}
                {@const isActive =
                  fromSelected?.classId === option.classId &&
                  fromSelected?.sectionId === option.sectionId}
                <button
                  type="button"
                  class="flex w-full items-center gap-2 rounded-md px-2 py-2 text-start text-sm hover:bg-accent"
                  onclick={() => {
                    onfromclass(option);
                    filterOpen = false;
                  }}
                >
                  {#if isActive}<Check class="size-4" />{:else}<span class="size-4"></span>{/if}
                  <span class="truncate">
                    {option.className ?? ""}{option.sectionName ?? ""}
                  </span>
                </button>
              {/each}
            </div>
          </Popover.Content>
        </Popover.Root>
      </div>
    </div>

    {#if needsTargetChoice}
      <div class="flex min-w-0 flex-col gap-1 sm:flex-row sm:items-center sm:gap-2">
        <span class="shrink-0 text-xs text-muted-foreground">Claim into</span>
        <div class="min-w-0 sm:w-64">
          <PeopleSelect
            bind:value={chosenTarget}
            onchange={(value) => {
              targetTouched = true;
              chosenTarget = value;
            }}
            options={targetOptions}
            placeholder="Choose your class"
            ariaLabel="Class to claim into"
            class="min-h-12 sm:min-h-9"
            contentClass="max-h-72"
          />
        </div>
      </div>
    {/if}

    <p class="text-sm text-muted-foreground">
      {#if years}
        {total} pupil(s) from {years.source.title} not yet enrolled in {years.target.title}.
      {:else}
        {total} pupil(s) to claim.
      {/if}
    </p>

    {#if rows.length === 0}
      <PeopleEmptyState
        title="Nothing left to claim"
        description={q === "" && fromSelected === null
          ? "Every pupil from last year has been claimed. The leftovers audit will show anything unaccounted for."
          : "No pupil matches that search or class filter."}
      />
    {:else}
      <ul class="min-w-0 divide-y divide-border rounded-lg border border-border">
        {#each rows as row (row.studentId)}
          <li class="flex min-h-12 min-w-0 items-center gap-2 px-3 py-2 sm:min-h-11">
            <!--
              `min-w-0 flex-1 truncate` on the name is what keeps a long name from widening the row
              past the viewport. The meta column shrinks last.
            -->
            <div class="min-w-0 flex-1">
              <p class="truncate text-sm">{row.fullName}</p>
              <p class="truncate text-xs text-muted-foreground">
                {#if row.admissionNo !== null}#{row.admissionNo}{/if}
                {#if row.fromClassName}
                  · {row.fromClassName}{row.fromSectionName ?? ""}
                {/if}
              </p>
            </div>
            {#if row.fromClassName === null}
              <Badge variant="outline" class="shrink-0">no class last year</Badge>
            {/if}
            <Button
              size="sm"
              class="min-h-12 shrink-0 sm:min-h-9"
              disabled={claiming !== null || chosenTarget === ""}
              onclick={() => claim(row)}
            >
              <UserPlus class="size-4" />
              <span class="ms-1 hidden sm:inline">Add to my class</span>
              <span class="ms-1 sm:hidden">Add</span>
            </Button>
          </li>
        {/each}
      </ul>

      <PeoplePager {page} {pageSize} {total} onpage={onpage} onpagesize={onpagesize} />
    {/if}
  </div>
{/if}
