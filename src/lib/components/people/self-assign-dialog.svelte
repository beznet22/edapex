<script lang="ts">
  import { invalidateAll, goto } from "$app/navigation";
  import { toast } from "svelte-sonner";
  import { Button } from "$lib/components/ui/button";
  import { Checkbox } from "$lib/components/ui/checkbox";
  import { Skeleton } from "$lib/components/ui/skeleton";
  import { Input } from "$lib/components/ui/input";
  import Plus from "@lucide/svelte/icons/plus";
  import DialogShell from "./dialog-shell.svelte";
  import { submitPeopleAction } from "./people-action-response";
  import type {
    ClassOption,
    OfferingOption,
    PreviousPick,
  } from "$lib/server/people/people-types";

  /**
   * Onboarding: the one place a teacher is attached to subjects for a new year.
   *
   * The New year rollover creates *offerings* — "this class teaches this subject", with no teacher —
   * and this dialog is what turns them into assignments. That split exists because copying the
   * previous year's staffing forward is what left teachers holding classes their pupils had just left.
   *
   * Three steps, because a teacher normally takes several classes and the subjects differ per class:
   *   1. which classes (pre-ticked from last year)
   *   2. which subjects in each (pre-ticked from last year)
   *   3. confirm
   */
  let {
    open = $bindable(false),
    classes,
    offerings,
    previousPicks = [],
  }: {
    open?: boolean;
    classes: ClassOption[];
    offerings: OfferingOption[];
    previousPicks?: PreviousPick[];
  } = $props();

  type Step = 1 | 2 | 3;

  let step = $state<Step>(1);
  /** Keyed `classId:sectionId`. */
  let chosen = $state<Set<string>>(new Set());
  /** Keyed `classId:sectionId`, each a set of subjectIds. */
  let subjectPicks = $state<Map<string, Set<number>>>(new Map());
  let pending = $state(false);
  let error = $state<string | null>(null);
  let subjectPending = $state(false);
  let subjectError = $state<string | null>(null);
  /** Which class the inline "add subject" form is open for, if any. */
  let addingFor = $state<string | null>(null);
  let draftName = $state("");
  let draftCode = $state("");

  /**
   * Add a subject and immediately claim it for this class.
   *
   * The class is already chosen at step 1, so a subject added here is not free-floating — it becomes
   * an offering for this class, and `selfAssignMany` claims it in the same submission. That is why
   * the reload matters: step 2 renders offerings, and the new one has to appear in the list before
   * the teacher can see it ticked.
   */
  async function addSubject(option: ClassOption): Promise<void> {
    subjectPending = true;
    subjectError = null;
    try {
      const form = new FormData();
      form.set("subjectName", draftName);
      form.set("subjectCode", draftCode);
      const reply = await submitPeopleAction("?/createSubject", form);
      if (reply.kind !== "success") {
        subjectError = reply.error;
        return;
      }
      const subjectId = Number(reply.data.subjectId ?? 0);
      const key = keyOf(option.classId, option.sectionId);
      if (subjectId > 0) {
        const next = new Map(subjectPicks);
        const set = new Set(next.get(key) ?? []);
        set.add(subjectId);
        next.set(key, set);
        subjectPicks = next;
      }
      toast.success(`${draftName} added`);
      addingFor = null;
      draftName = "";
      draftCode = "";
      // Re-read the page so the new offering appears in the list, then re-apply the tick.
      await invalidateAll();
    } catch {
      subjectError = "Could not add the subject";
    } finally {
      subjectPending = false;
    }
  }

  const keyOf = (classId: number, sectionId: number): string => `${classId}:${sectionId}`;

  /** Offerings grouped by class, so step 2 never issues a query per checkbox. */
  const offeringsByClass = $derived.by(() => {
    const map = new Map<string, OfferingOption[]>();
    for (const offering of offerings) {
      const key = keyOf(offering.classId, offering.sectionId);
      const list = map.get(key);
      if (list) list.push(offering);
      else map.set(key, [offering]);
    }
    for (const list of map.values()) {
      list.sort((a, b) => (a.subjectName ?? "").localeCompare(b.subjectName ?? ""));
    }
    return map;
  });

  /** Classes that actually have something to claim; the rest would be dead ends. */
  const selectableClasses = $derived(
    classes.filter((option) => (offeringsByClass.get(keyOf(option.classId, option.sectionId)) ?? []).length > 0)
  );

  const previousKeys = $derived(
    new Set(previousPicks.map((pick) => keyOf(pick.classId, pick.sectionId)))
  );

  $effect(() => {
    if (!open) return;
    step = 1;
    error = null;

    /**
     * Pre-tick last year's classes. The subject pre-selection happens per class on entering step 2,
     * because it depends on which classes survived this step.
     */
    const next = new Set<string>();
    for (const option of selectableClasses) {
      if (previousKeys.has(keyOf(option.classId, option.sectionId))) {
        next.add(keyOf(option.classId, option.sectionId));
      }
    }
    chosen = next;
    subjectPicks = new Map();
  });

  const selectedClasses = $derived(
    selectableClasses.filter((option) => chosen.has(keyOf(option.classId, option.sectionId)))
  );

  function toggleClass(option: ClassOption): void {
    const key = keyOf(option.classId, option.sectionId);
    const next = new Set(chosen);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    chosen = next;
  }

  function subjectSetFor(option: ClassOption): Set<number> {
    return subjectPicks.get(keyOf(option.classId, option.sectionId)) ?? new Set<number>();
  }

  /** Subjects in this class the teacher may actually claim — `taken` rows are excluded. */
  function claimableFor(option: ClassOption): OfferingOption[] {
    const key = keyOf(option.classId, option.sectionId);
    return (offeringsByClass.get(key) ?? []).filter((row) => !row.taken);
  }

  /**
   * Select all, or clear, in one control.
   *
   * Skipping `taken` matters: ticking a subject another teacher holds would fail at confirm with a
   * conflict, so "all" means all that are claimable, and the button reads Clear only when every one
   * of them is already ticked.
   */
  function allClaimableChosen(option: ClassOption): boolean {
    const claimable = claimableFor(option);
    if (claimable.length === 0) return false;
    const picked = subjectSetFor(option);
    return claimable.every((row) => picked.has(row.subjectId));
  }

  function toggleAllFor(option: ClassOption): void {
    const key = keyOf(option.classId, option.sectionId);
    const next = new Map(subjectPicks);
    next.set(
      key,
      allClaimableChosen(option)
        ? new Set<number>()
        : new Set(claimableFor(option).map((row) => row.subjectId))
    );
    subjectPicks = next;
  }

  function toggleSubject(option: ClassOption, subjectId: number): void {
    const key = keyOf(option.classId, option.sectionId);
    const next = new Map(subjectPicks);
    const set = new Set(next.get(key) ?? []);
    if (set.has(subjectId)) set.delete(subjectId);
    else set.add(subjectId);
    next.set(key, set);
    subjectPicks = next;
  }

  const totalSubjects = $derived(
    selectedClasses.reduce((sum, option) => sum + subjectSetFor(option).size, 0)
  );

  /** Step 2 is only passable when every chosen class has at least one subject. */
  const everyClassHasSubjects = $derived(
    selectedClasses.length > 0 &&
      selectedClasses.every((option) => subjectSetFor(option).size > 0)
  );

  function seedSubjectsFromLastYear(): void {
    const next = new Map<string, Set<number>>();
    for (const option of selectedClasses) {
      const key = keyOf(option.classId, option.sectionId);
      const existing = subjectPicks.get(key);
      if (existing && existing.size > 0) {
        next.set(key, existing);
        continue;
      }
      const chosenSubjects = new Set<number>();
      for (const pick of previousPicks) {
        if (pick.classId === option.classId && pick.sectionId === option.sectionId) {
          const available = offeringsByClass.get(key) ?? [];
          if (available.some((row) => row.subjectId === pick.subjectId && !row.taken)) {
            chosenSubjects.add(pick.subjectId);
          }
        }
      }
      next.set(key, chosenSubjects);
    }
    subjectPicks = next;
  }

  function goToStep2(): void {
    seedSubjectsFromLastYear();
    step = 2;
  }

  async function submit(): Promise<void> {
    pending = true;
    error = null;
    try {
      const payload = new FormData();
      const picks = selectedClasses.map((option) => ({
        classId: option.classId,
        sectionId: option.sectionId,
        className: option.className ?? "",
        sectionName: option.sectionName ?? "",
        subjectIds: [...subjectSetFor(option)],
      }));
      payload.set("classes", JSON.stringify(picks));

      const reply = await submitPeopleAction("?/selfAssign", payload);
      if (reply.kind !== "success") {
        error = reply.error;
        return;
      }

      const first = picks[0];
      open = false;
      await invalidateAll();
      toast.success(
        picks.length === 1 ? "Class assigned" : `${picks.length} classes assigned`
      );
      if (first) {
        void goto(`/people?tab=students&classId=${first.classId}&sectionId=${first.sectionId}`);
      }
    } catch {
      error = "Could not complete onboarding";
    } finally {
      pending = false;
    }
  }
</script>

<DialogShell
  bind:open
  title="Set up your classes"
  description="Pick the classes and subjects you teach this session. This unlocks their roster, chat and files."
  width="2xl"
>
  {#if error}
    <p class="rounded-lg border border-destructive/40 bg-destructive/10 p-3 text-sm text-destructive">
      {error}
    </p>
  {/if}

  <!-- Step indicator: three dots and a label, enough to show progress without a wizard chrome. -->
  <div class="flex items-center gap-2 text-xs font-medium uppercase tracking-wide text-muted-foreground">
    <span class:font-semibold={step === 1} class:text-foreground={step === 1}>1 Classes</span>
    <span aria-hidden="true">·</span>
    <span class:font-semibold={step === 2} class:text-foreground={step === 2}>2 Subjects</span>
    <span aria-hidden="true">·</span>
    <span class:font-semibold={step === 3} class:text-foreground={step === 3}>3 Confirm</span>
  </div>

  {#if step === 1}
    {#if selectableClasses.length === 0}
      <p class="rounded-lg border border-border bg-muted/40 p-3 text-sm text-muted-foreground">
        No classes have subjects set up for this year yet. Ask an administrator to run the New year
        setup or add subjects to a class.
      </p>
    {:else}
      <div class="grid gap-2 sm:grid-cols-2">
        {#each selectableClasses as option (keyOf(option.classId, option.sectionId))}
          {@const key = keyOf(option.classId, option.sectionId)}
          {@const isNew = !previousKeys.has(key)}
          <label
            class="flex cursor-pointer items-start gap-3 rounded-lg border border-border p-3 transition-colors hover:bg-muted/40"
          >
            <Checkbox
              checked={chosen.has(key)}
              onCheckedChange={() => toggleClass(option)}
              class="mt-0.5"
            />
            <span class="min-w-0">
              <span class="block text-sm font-medium text-foreground">
                {(option.className ?? "Class") + " " + (option.sectionName ?? "")}
              </span>
              <span class="block text-xs text-muted-foreground">
                {#if isNew}
                  {(offeringsByClass.get(key) ?? []).length} subjects
                {:else}
                  You taught this last year
                {/if}
              </span>
            </span>
          </label>
        {/each}
      </div>
    {/if}
  {:else if step === 2}
    <div class="grid gap-4">
      {#each selectedClasses as option (keyOf(option.classId, option.sectionId))}
        {@const key = keyOf(option.classId, option.sectionId)}
        {@const list = offeringsByClass.get(key) ?? []}
        <div class="rounded-lg border border-border p-3">
          <div class="mb-2 flex items-center justify-between gap-2">
            <p class="text-sm font-medium text-foreground">
              {(option.className ?? "Class") + " " + (option.sectionName ?? "")}
            </p>
            {#if claimableFor(option).length > 0}
              <!-- One control that flips, so the header never carries two competing buttons. -->
              <button
                type="button"
                class="text-xs font-medium text-primary underline-offset-4 hover:underline"
                onclick={() => toggleAllFor(option)}
              >
                {allClaimableChosen(option) ? "Clear" : "Select all"}
              </button>
            {/if}
          </div>
          {#if addingFor === key}
            <div class="mb-2 grid gap-2 rounded-md border border-border bg-card p-2 sm:grid-cols-[1fr_7rem_auto]">
              <Input
                value={draftName}
                placeholder="Subject name"
                oninput={(event) => (draftName = event.currentTarget.value)}
              />
              <Input
                value={draftCode}
                placeholder="Code"
                class="uppercase"
                oninput={(event) => (draftCode = event.currentTarget.value)}
              />
              <div class="flex gap-1">
                <Button
                  type="button"
                  size="sm"
                  class="h-9"
                  disabled={subjectPending || draftName.trim().length < 2 || draftCode.trim().length === 0}
                  onclick={() => void addSubject(option)}
                >
                  Add
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  class="h-9 px-2 text-xs"
                  onclick={() => (addingFor = null)}
                >
                  Cancel
                </Button>
              </div>
            </div>
          {/if}
          {#if subjectError}
            <p class="mb-2 rounded-md border border-destructive/40 bg-destructive/10 p-2 text-xs text-destructive">
              {subjectError}
            </p>
          {/if}
          <div class="grid gap-2 sm:grid-cols-2">
            {#each list as offering (offering.offeringId)}
              <label
                class="flex items-center gap-2 text-sm {offering.taken
                  ? 'cursor-not-allowed text-muted-foreground'
                  : 'cursor-pointer text-foreground'}"
              >
                <Checkbox
                  checked={offering.taken || subjectSetFor(option).has(offering.subjectId)}
                  disabled={offering.taken}
                  onCheckedChange={() => toggleSubject(option, offering.subjectId)}
                />
                <span class="truncate">{offering.subjectName ?? `Subject ${offering.subjectId}`}</span>
                {#if offering.taken}
                  <span class="text-xs text-muted-foreground">taken</span>
                {/if}
              </label>
            {/each}
          </div>
          <!--
            A subject nobody offers for this class is still available to add: the teacher may teach
            something the rollover never created an offering for.
          -->
          <Button
            type="button"
            variant="ghost"
            size="sm"
            class="mt-1 h-8 gap-1 px-2 text-xs"
            onclick={() => {
              addingFor = key;
              subjectError = null;
              draftName = "";
              draftCode = "";
            }}
          >
            <Plus class="size-3.5" />
            New subject
          </Button>
        </div>
      {/each}
    </div>
  {:else}
    <div class="grid gap-3">
      {#each selectedClasses as option (keyOf(option.classId, option.sectionId))}
        {@const key = keyOf(option.classId, option.sectionId)}
        {@const list = offeringsByClass.get(key) ?? []}
        <div class="rounded-lg border border-border p-3">
          <p class="text-sm font-medium text-foreground">
            {(option.className ?? "Class") + " " + (option.sectionName ?? "")}
          </p>
          <p class="mt-1 text-xs text-muted-foreground">
            {list
              .filter((row) => subjectSetFor(option).has(row.subjectId))
              .map((row) => row.subjectName ?? "")
              .filter((name) => name !== "")
              .join(" · ")}
          </p>
        </div>
      {/each}
      <p class="text-xs text-muted-foreground">
        {totalSubjects} subject{totalSubjects === 1 ? "" : "s"} across {selectedClasses.length}
        class{selectedClasses.length === 1 ? "" : "es"}. An administrator can adjust this later.
      </p>
    </div>
  {/if}

  {#snippet footer()}
    {#if step === 1}
      <Button type="button" disabled={selectedClasses.length === 0} onclick={goToStep2}>
        Continue
      </Button>
    {:else if step === 2}
      <Button type="button" variant="outline" onclick={() => (step = 1)}>Back</Button>
      <Button type="button" disabled={!everyClassHasSubjects} onclick={() => (step = 3)}>
        Continue
      </Button>
    {:else}
      <Button type="button" variant="outline" disabled={pending} onclick={() => (step = 2)}>
        Back
      </Button>
      <Button type="button" disabled={pending || !everyClassHasSubjects} onclick={submit}>
        {pending ? "Assigning…" : "Confirm"}
      </Button>
    {/if}
  {/snippet}
</DialogShell>
