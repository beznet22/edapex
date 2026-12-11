<script lang="ts">
  import { Badge } from "$lib/components/ui/badge";
  import { Button } from "$lib/components/ui/button";
  import UserPlus from "@lucide/svelte/icons/user-plus";
  import ArrowRightLeft from "@lucide/svelte/icons/arrow-right-left";
  import Info from "@lucide/svelte/icons/info";
  import { Button as Btn } from "$lib/components/ui/button";
  import PeoplePager from "./people-pager.svelte";
  import PeopleSkeleton from "./people-skeleton.svelte";
  import PeopleSelect from "./people-select.svelte";
  import PeopleEmptyState from "./people-empty-state.svelte";
  import PeopleTable from "./people-table.svelte";
  import PersonCell from "./person-cell.svelte";
  import type { PoolRow, StudentSearchHit } from "$lib/server/people/people-types";
  import type { ClaimedRow } from "$lib/server/promotions/claim.service";
  import { searchTerms, slicePool } from "$lib/promotions/pool-filter";

  /** A class, without a section — the pool filters by class across every section. */
  type ClassFilterOption = { classId: number; className: string | null };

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
    claimed = [],
    claimedClasses = [],
    view = "pool",
    pageSize,
    fromClasses,
    fromSelected,
    teachable,
    years,
    blocked,
    q,
    onview,
    onfromclass,
    onclaim,
    ontransfer,
    claiming = null,
    transferring = null,
  }: {
    /** **Every** claimable row. Filtering and paging happen here, not on the server. */
    rows: PoolRow[];
    /**
     * **Every** pupil already enrolled in the target year, with who claimed them.
     *
     * The counterpart the pool never had: a claim is silent, so a teacher whose pupil was taken by
     * mistake sees only an absence and has nowhere to look.
     */
    claimed?: ClaimedRow[];
    /** Target-year classes, for the claimed view's filter — a different id space from `fromClasses`. */
    claimedClasses?: ClassFilterOption[];
    /** `pool` = to claim; `claimed` = already in the year. */
    view?: "pool" | "claimed";
    pageSize: number;
    fromClasses: ClassFilterOption[];
    fromSelected: ClassFilterOption | null;
    teachable: { classId: number; sectionId: number; className: string | null; sectionName: string | null }[];
    years: { source: { id: number; title: string }; target: { id: number; title: string } } | null;
    blocked: string | null;
    q: string;
    onview: (view: "pool" | "claimed") => void;
    onfromclass: (option: ClassFilterOption | null) => void;
    /** Called with the pupil and the class to claim them into. */
    onclaim: (row: PoolRow, target: { classId: number; sectionId: number }) => void;
    /** Called with the pupil and the class to move them into. */
    ontransfer: (row: ClaimedRow, target: { classId: number; sectionId: number }) => void;
    /** The pupil currently being claimed, so their row can show progress. */
    claiming?: number | null;
    /** The pupil currently being transferred. */
    transferring?: number | null;
  } = $props();

  /**
   * The answer to "I searched and there was nothing".
   *
   * The pool is "last year, not yet enrolled in this one", so it cannot show a pupil who already
   * holds a row in the target year — including a row a bad promotion left deactivated. That is how a
   * learner becomes unreachable from every screen while still sitting in the database. The lookup is
   * a request rather than a prop because this tab's search is client-side: a server-rendered list
   * would only update on a real navigation, which is exactly the round trip that used to steal the
   * caret out of the search box.
   */
  let hits = $state<StudentSearchHit[]>([]);
  let hitsFor = $state("");

  $effect(() => {
    const term = q.trim();
    if (term.length < 2) {
      hits = [];
      hitsFor = "";
      return;
    }
    let cancelled = false;
    const timer = setTimeout(async () => {
      try {
        const response = await fetch(`/api/people/students/search?q=${encodeURIComponent(term)}`);
        if (!response.ok) return;
        const body = (await response.json()) as { hits?: StudentSearchHit[] };
        if (cancelled) return;
        hits = body.hits ?? [];
        hitsFor = term;
      } catch {
        // Offline or the request failed: the local pool search still works, so say nothing.
      }
    }, 250);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  });

  /** Rows already visible above, so the block does not repeat them. */
  const knownIds = $derived(
    new Set([...rows.map((row) => row.studentId), ...claimed.map((row) => row.studentId)])
  );
  const hitRows = $derived(
    q.trim().length >= 2 && hitsFor === q.trim()
      ? hits.filter((hit) => !knownIds.has(hit.studentId))
      : []
  );

  const hitReason = (hit: StudentSearchHit): string => {
    if (hit.className === null) return "no enrolment on record";
    if (hit.studentActive === 0) return "pupil marked inactive";
    if (hit.recordActive === 0 || hit.isDefault === 0) return "enrolment deactivated";
    return "enrolled this year";
  };

  /**
   * Live search — **entirely client-side**.
   *
   * An earlier version debounced and called `goto`, which re-ran the server load and re-rendered the
   * tab on every pause in typing. The caret left the input mid-word, so the box was unusable. The
   * pool is ~630 rows of four short fields; filtering it here is instant and costs nothing.
   *
   * `q` is still mirrored into the URL after a pause, so a reload keeps the view — but that happens
   * through `replaceState` with invalidation off, so it cannot re-render this component.
   */
  let searchPage = $state(1);
  /**
   * Rows per page — local, like the search.
   *
   * The whole pool is already in memory, so changing the size is a re-slice rather than a request.
   * It was wired to a no-op while the pool was server-paged, which made the control look broken: it
   * moved and nothing changed.
   */
  let localPageSize = $state(pageSize);
  /**
   * Class filter for the Claimed view, independent of the pool's.
   *
   * They mean different things — the pool filters by last year's class, the claimed list by this
   * year's — and they index different rows, so sharing one value made the claimed list vanish the
   * moment a pool class was chosen.
   */
  let claimedFilterClassId = $state<number | null>(null);
  // The header's search box owns the query; this tab only reads it. Reset to page 1 when it changes,
  // so a narrower search does not leave the list on an empty page 4.
  $effect(() => {
    void q;
    searchPage = 1;
  });

  const terms = $derived(searchTerms(q));
  const isClaimed = $derived(view === "claimed");

  /**
   * A target year with no enrolments is the post-New-year state. The pool is still correct — every
   * pupil in the source year is claimable — but the count looks wrong without context, because the
   * Claimed tab reads 0 and the pool reads hundreds.
   */
  const targetIsEmpty = $derived(claimed.length === 0 && rows.length > 0);
  const sourceHasPupils = $derived(rows.length > 0);

  /** The rows for whichever view is active, filtered and paginated. */
  const poolPage = $derived(
    slicePool(rows, terms, fromSelected?.classId ?? null, searchPage, localPageSize)
  );

  /**
   * The claimed view filters client-side too — same reason as the pool: a live search cannot round
   * trip without stealing the caret. `slicePool` needs the pool's shape, so the class filter is
   * applied here against the *destination* class rather than an origin one.
   */
  const claimedPage = $derived.by(() => {
    /**
     * The **pool's** class filter does not apply here.
     *
     * It selects a class from the *previous* year, and these rows carry a class from the *current*
     * one — different id spaces. Applying it meant choosing any class emptied the list, which read as
     * a bug. Selecting a class in the Claimed view should narrow by where pupils are **now**, so that
     * is what `claimedFilterClassId` carries.
     */
    const filtered = claimed.filter((row) => {
      if (claimedFilterClassId !== null && row.classId !== claimedFilterClassId) return false;
      if (terms.length === 0) return true;
      const haystack = [
        ...row.fullName.toUpperCase().replace(/[^A-Z0-9\s]/g, " ").split(/\s+/),
        ...(row.admissionNo === null ? [] : [String(row.admissionNo)]),
      ].filter(Boolean);
      return terms.every((term) => haystack.some((token) => token.includes(term)));
    });

    // Prefix hits first, same rule as everywhere else.
    const ranked = [...filtered].sort((a, b) => {
      const rank = (row: ClaimedRow): number => {
        if (terms.length === 0) return 0;
        const tokens = [
          ...row.fullName.toUpperCase().replace(/[^A-Z0-9\s]/g, " ").split(/\s+/),
          ...(row.admissionNo === null ? [] : [String(row.admissionNo)]),
        ].filter(Boolean);
        return terms.every((term) => tokens.some((token) => token.startsWith(term))) ? 0 : 1;
      };
      return rank(a) - rank(b);
    });

    const totalPages = Math.max(1, Math.ceil(ranked.length / localPageSize));
    const current = Math.min(Math.max(1, searchPage), totalPages);
    const start = (current - 1) * localPageSize;
    return { rows: ranked.slice(start, start + localPageSize), total: ranked.length, page: current };
  });

  const total = $derived(isClaimed ? claimedPage.total : poolPage.total);
  const page = $derived(isClaimed ? claimedPage.page : poolPage.page);
  const visible = $derived(isClaimed ? claimedPage.rows : poolPage.rows);

  /**
   * Class-only options.
   *
   * A teacher holding last year's register knows a pupil's class, not which section they sat in — and
   * the pool spans every section of the class, so offering `LOWER BASIC 2A` and `2B` separately would
   * imply a narrowing that does not exist.
   */
  /**
   * The picker lists whichever year the active view filters on.
   *
   * Class ids are per-year: `CRECHE` is 12 in the source year and 757 in the target. Offering the
   * source list while filtering claimed rows meant selecting a class matched nothing.
   */
  const activeClasses = $derived(isClaimed ? claimedClasses : fromClasses);

  const classOptions = $derived([
    { value: "", label: "All classes" },
    ...activeClasses.map((option) => ({
      value: String(option.classId),
      label: (option.className ?? "").trim(),
    })),
  ]);

  // Whichever view is active owns its own selection: they are different id spaces and different
  // questions, so one shared value emptied the claimed list whenever a pool class was chosen.
  const selectedClassValue = $derived(
    isClaimed
      ? claimedFilterClassId === null
        ? ""
        : String(claimedFilterClassId)
      : fromSelected
        ? String(fromSelected.classId)
        : ""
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

  /** Column sets match the Roster tab's shape; Claimed adds who did it. */
  const poolColumns = [
    { key: "name", label: "Student" },
    { key: "admission", label: "Admission no" },
    { key: "class", label: "Last year's class" },
    { key: "actions", label: "Actions", align: "right" as const },
  ];

  const claimedColumns = [
    { key: "name", label: "Student" },
    { key: "admission", label: "Admission no" },
    { key: "class", label: "Current class" },
    { key: "claimant", label: "Claimed by" },
    { key: "actions", label: "Actions", align: "right" as const },
  ];

  function handleClassChange(value: string): void {
    if (value === "") {
      onfromclass(null);
      return;
    }
    const classId = Number(value);
    // Paging is local now, so reset it here rather than expecting a navigation to do it.
    searchPage = 1;

    if (isClaimed) {
      claimedFilterClassId = Number.isFinite(classId) ? classId : null;
      return;
    }

    if (!Number.isFinite(classId)) return;
    const option = fromClasses.find((row) => row.classId === classId);
    if (option) onfromclass(option);
  }

  function claim(row: PoolRow): void {
    const [classId, sectionId] = chosenTarget.split(":").map(Number);
    if (!Number.isFinite(classId) || !Number.isFinite(sectionId)) return;
    onclaim(row, { classId, sectionId });
  }

</script>

{#if blocked}
  <PeopleEmptyState title="Claiming is not open yet" description={blocked} />
{:else}
  <div class="flex min-w-0 flex-col gap-3">
    <!--
      Search lives in the page header, not here. Two inputs over the same query meant two places to
      type and no way to tell which one applied. The header's box already filters this tab.
    -->
    <!--
      Two rows, matching the Roster tab: the view switch and class filter on top, the destination
      picker below. A single cramped row put a segmented control, a dropdown and a label side by side,
      which read as one dense block and did not wrap on a phone.
    -->
    <div class="flex flex-col gap-2 lg:flex-row lg:items-center lg:justify-between">
      <div class="flex flex-col gap-2 sm:flex-row sm:items-center">
        <div
          class="flex w-full shrink-0 rounded-lg border border-border p-1 sm:w-auto"
          role="group"
          aria-label="Which pupils"
        >
          <Btn
            variant={view === "pool" ? "default" : "ghost"}
            size="sm"
            aria-pressed={view === "pool"}
            class="min-h-11 flex-1 sm:min-h-9"
            onclick={() => onview("pool")}
          >
            To claim
            <span class="ms-1.5 tabular-nums text-xs opacity-70">{rows.length}</span>
          </Btn>
          <Btn
            variant={view === "claimed" ? "default" : "ghost"}
            size="sm"
            aria-pressed={view === "claimed"}
            class="min-h-11 flex-1 sm:min-h-9"
            onclick={() => onview("claimed")}
          >
            Claimed
            <span class="ms-1.5 tabular-nums text-xs opacity-70">{claimed.length}</span>
          </Btn>
        </div>

        <div class="w-full sm:w-56">
          <PeopleSelect
            value={selectedClassValue}
            options={classOptions}
            placeholder="All classes"
            ariaLabel={isClaimed ? "Filter by claimed class" : "Filter by last year's class"}
            class="min-h-11"
            contentClass="max-h-72"
            onchange={handleClassChange}
          />
        </div>
      </div>

      {#if needsTargetChoice}
        <div class="w-full lg:w-64">
          <PeopleSelect
            bind:value={chosenTarget}
            onchange={(value) => {
              targetTouched = true;
              chosenTarget = value;
            }}
            options={targetOptions}
            placeholder={isClaimed ? "Move into…" : "Claim into…"}
            ariaLabel={isClaimed ? "Class to move into" : "Class to claim into"}
            class="min-h-11"
            contentClass="max-h-72"
          />
        </div>
      {/if}
    </div>

    <!--
      A year with structure but no pupils is the state left by a fresh New year, and it silently
      changes what the pool means: the target becomes that empty year and every active pupil appears
      as claimable. Say so, rather than letting the numbers look wrong.
    -->
    {#if !isClaimed && targetIsEmpty && sourceHasPupils}
      <div
        class="flex items-start gap-2 rounded-lg border border-border bg-muted/40 p-3 text-sm text-muted-foreground"
      >
        <Info class="mt-0.5 size-4 shrink-0" />
        <p>
          <span class="font-medium text-foreground">{years?.target.title} has nobody enrolled yet.</span>
          That is expected straight after New year — pupils move across as teachers claim them. The
          {total} shown below come from {years?.source.title}.
        </p>
      </div>
    {/if}

    <!--
      The summary adapts to the view. "not yet enrolled in" is meaningless on the Claimed tab, where
      every row is enrolled by definition.
    -->
    <p class="text-sm text-muted-foreground">
      {#if isClaimed}
        {total} pupil(s) enrolled in {years?.target.title ?? "the current year"}.
      {:else if years}
        {total} pupil(s) from {years.source.title} not yet enrolled in {years.target.title}.
      {:else}
        {total} pupil(s) to claim.
      {/if}
    </p>

    {#if hitRows.length > 0}
      <!--
        The answer to "I searched and there was nothing". Everything above is scoped to pupils who
        are *not yet* enrolled; this block ignores the scope and says where each match actually sits,
        because "not in this list" and "not in the school" are very different answers.
      -->
      <div class="rounded-lg border border-border bg-muted/40 p-3">
        <p class="mb-2 text-sm font-medium text-foreground">
          Found outside this list ({hitRows.length})
        </p>
        <ul class="flex flex-col gap-2">
          {#each hitRows as hit (hit.studentId)}
            <li class="flex flex-wrap items-baseline justify-between gap-2 text-sm">
              <span class="flex min-w-0 items-baseline gap-2">
                <span class="truncate font-medium text-foreground">{hit.fullName}</span>
                <span class="tabular-nums text-muted-foreground">
                  {hit.admissionNo ?? "no admission no"}
                </span>
              </span>
              <span class="flex items-baseline gap-2 text-muted-foreground">
                <span>
                  {#if hit.className}
                    {`${hit.className}${hit.sectionName ?? ""}`}{hit.academicYear ? ` · ${hit.academicYear}` : ""}
                  {:else}
                    —
                  {/if}
                </span>
                <Badge variant={hit.studentActive === 0 || hit.recordActive === 0 || hit.isDefault === 0 ? "secondary" : "outline"}>
                  {hitReason(hit)}
                </Badge>
              </span>
            </li>
          {/each}
        </ul>
        <p class="mt-2 text-xs text-muted-foreground">
          This list only holds last year’s pupils who have no row in the current year. A match above
          may be under <span class="text-foreground">Claimed</span>, or on the
          <span class="text-foreground">Roster</span> tab with “show inactive” on.
        </p>
      </div>
    {/if}

    {#if rows.length === 0 && blocked === null && years === null}
      <!-- First paint: the pool has not arrived. Distinct from "nothing to claim", which is a real
           answer and must not be pre-empted by a shimmer. -->
      <PeopleSkeleton rows={5} />
    {:else if rows.length === 0}
      <PeopleEmptyState
        title="Nothing left to claim"
        description={q.trim() === "" && fromSelected === null
          ? "Every pupil from last year has been claimed. The leftovers audit will show anything unaccounted for."
          : "No pupil matches that search or class filter."}
      />
    {:else}
      <!--
        The same `PeopleTable` the Roster tab uses, with the same `PersonCell`. A hand-rolled `<ul>`
        here made this tab look like a different application — different row height, no header, no
        avatar — while every other tab shares one table.
      -->
      <PeopleTable columns={isClaimed ? claimedColumns : poolColumns} rows={visible}>
        {#snippet row(entry: PoolRow | ClaimedRow)}
          <td class="px-3 py-3">
            <PersonCell name={entry.fullName} colorful />
          </td>
          <td class="px-3 py-3 text-sm tabular-nums text-muted-foreground">
            {entry.admissionNo ?? "—"}
          </td>
          <td class="px-3 py-3 text-sm text-muted-foreground">
            {#if isClaimed}
              {@const claimedRow = entry as ClaimedRow}
              {claimedRow.className
                ? `${claimedRow.className}${claimedRow.sectionName ?? ""}`
                : "—"}
            {:else}
              {@const poolRow = entry as PoolRow}
              {poolRow.fromClassName
                ? `${poolRow.fromClassName}${poolRow.fromSectionName ?? ""}`
                : "no class last year"}
            {/if}
          </td>
          {#if isClaimed}
            {@const claimedRow = entry as ClaimedRow}
            <td class="px-3 py-3">
              {#if claimedRow.promotedBy}
                <span class="truncate text-sm text-muted-foreground">{claimedRow.promotedBy}</span>
              {:else}
                <Badge variant="secondary">unattributed</Badge>
              {/if}
            </td>
          {/if}
          <td class="px-3 py-3 text-right">
            {#if isClaimed}
              {@const claimedRow = entry as ClaimedRow}
              <Btn
                size="sm"
                variant="outline"
                disabled={transferring !== null || chosenTarget === ""}
                onclick={() => {
                  const [classId, sectionId] = chosenTarget.split(":").map(Number);
                  if (!Number.isFinite(classId) || !Number.isFinite(sectionId)) return;
                  ontransfer(claimedRow, { classId, sectionId });
                }}
              >
                <ArrowRightLeft class="size-4" />
                <span class="ms-1">Transfer</span>
              </Btn>
            {:else}
              {@const poolRow = entry as PoolRow}
              <Btn
                size="sm"
                disabled={claiming !== null || chosenTarget === ""}
                onclick={() => claim(poolRow)}
              >
                <UserPlus class="size-4" />
                <span class="ms-1">Add to my class</span>
              </Btn>
            {/if}
          </td>
        {/snippet}

        {#snippet card(entry: PoolRow | ClaimedRow)}
          <div class="rounded-xl border border-border bg-card p-4">
            <div class="flex items-start justify-between gap-3">
              <PersonCell
                name={entry.fullName}
                colorful
                secondary={isClaimed
                  ? (() => {
                      const row = entry as ClaimedRow;
                      return row.className ? `${row.className}${row.sectionName ?? ""}` : "—";
                    })()
                  : (() => {
                      const row = entry as PoolRow;
                      return row.fromClassName
                        ? `was ${row.fromClassName}${row.fromSectionName ?? ""}`
                        : "no class last year";
                    })()}
                tertiary={entry.admissionNo ? `ADM ${entry.admissionNo}` : "No admission number"}
              />
            </div>

            <div class="mt-3 flex items-center justify-end gap-2">
              {#if isClaimed}
                {@const claimedRow = entry as ClaimedRow}
                {#if claimedRow.promotedBy}
                  <span class="min-w-0 flex-1 truncate text-xs text-muted-foreground">
                    {claimedRow.promotedBy}
                  </span>
                {/if}
                <Btn
                  size="sm"
                  variant="outline"
                  class="min-h-11"
                  disabled={transferring !== null || chosenTarget === ""}
                  onclick={() => {
                    const [classId, sectionId] = chosenTarget.split(":").map(Number);
                    if (!Number.isFinite(classId) || !Number.isFinite(sectionId)) return;
                    ontransfer(claimedRow, { classId, sectionId });
                  }}
                >
                  <ArrowRightLeft class="size-4" />
                  <span class="ms-1">Transfer</span>
                </Btn>
              {:else}
                {@const poolRow = entry as PoolRow}
                <Btn
                  size="sm"
                  class="min-h-11"
                  disabled={claiming !== null || chosenTarget === ""}
                  onclick={() => claim(poolRow)}
                >
                  <UserPlus class="size-4" />
                  <span class="ms-1">Add to my class</span>
                </Btn>
              {/if}
            </div>
          </div>
        {/snippet}

        {#snippet empty()}
          {isClaimed
            ? "No pupil in this year matches that filter yet."
            : "No pupil matches that search or class filter."}
        {/snippet}
      </PeopleTable>

      <PeoplePager
        {page}
        pageSize={localPageSize}
        {total}
        onpage={(next) => (searchPage = next)}
        onpagesize={(size) => {
          // Compute the new page from the OLD size first — assigning `localPageSize` then reading it
          // here would divide by the new value and land on the wrong page.
          const firstRow = (page - 1) * localPageSize;
          searchPage = Math.floor(firstRow / size) + 1;
          localPageSize = size;
        }}
      />
    {/if}
  </div>
{/if}
