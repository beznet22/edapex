<script lang="ts">
  import { invalidateAll } from "$app/navigation";
  import { toast } from "svelte-sonner";
  import * as Dialog from "$lib/components/ui/dialog";
  import { DIALOG_CONTENT_WIDE as PEOPLE_DIALOG_CONTENT, FIELD_INPUT, FIELD_LABEL } from "./people-dialog";
  import { Button } from "$lib/components/ui/button";
  import { submitPeopleAction } from "./people-action-response";
  import type { PreflightReport } from "$lib/server/repository/year-bootstrap.repo";

  let {
    open = $bindable(false),
    sourceAcademicId,
    sourceYearTitle,
  }: {
    open?: boolean;
    sourceAcademicId: number;
    sourceYearTitle: string;
  } = $props();

  type Step = 1 | 2 | 3;

  let step = $state<Step>(1);
  let pending = $state(false);
  let error = $state<string | null>(null);
  let report = $state<PreflightReport | null>(null);

  let targetYear = $state("");
  let targetTitle = $state("");
  let startingDate = $state("");
  let endingDate = $state("");
  let createUpperBasic = $state(true);
  let activate = $state(false);

  let dryRun = $state(false);
  /** Set after a dry run: the real counts, plus the subjects it would have created. */
  let dryResult = $state<{
    promoted: number;
    graduated: number;
    repeated: number;
    skipped: number;
    upperBasicSubjects: { created: string[]; reused: string[] };
  } | null>(null);

  /** Seed the year fields from the source year. Called once, and by "Start over". */
  const seedYearFields = (): void => {
    const next = Number(sourceYearTitle.slice(0, 4)) + 1;
    if (!Number.isFinite(next)) return;
    targetYear = String(next);
    targetTitle = `${next}/${next + 1}`;
    startingDate = `${next}-09-01`;
    endingDate = `${next + 1}-07-30`;
  };

  /**
   * Keep the dialog open while the run is in flight.
   *
   * `bits-ui` closes on overlay click and Escape by default. Without this guard, clicking outside
   * during the multi-second write dismisses the modal with no toast, no error and no result — the
   * run either never started (preflight only) or completed invisibly.
   */
  const guardWhilePending = (event: Event): void => {
    if (pending) event.preventDefault();
  };

  /**
   * Reset the wizard when it opens — but only the *transient* state.
   *
   * `reset()` deliberately does not touch `targetYear`/`targetTitle`/dates once the operator has
   * seen them: this effect re-runs whenever any of those change (Svelte tracks every `$state` read
   * inside), so writing them here would clobber typed input on every keystroke. They are seeded
   * once when the component first mounts, and on an explicit "start over".
   */
  let seeded = false;
  $effect(() => {
    if (!open) return;
    step = 1;
    error = null;
    report = null;
    dryResult = null;
    if (!seeded) {
      seeded = true;
      seedYearFields();
    }
  });

  const blockers = $derived(report?.blockers ?? []);
  const canAdvance = $derived(blockers.length === 0);

  async function loadPreflight(): Promise<void> {
    pending = true;
    error = null;
    try {
      const payload = new FormData();
      payload.set("sourceAcademicId", String(sourceAcademicId));
      payload.set("targetTitle", targetTitle);
      payload.set("createUpperBasic", createUpperBasic ? "1" : "0");
      const reply = await submitPeopleAction("?/preflightNewYear", payload);
      if (reply.kind !== "success") {
        error = reply.error;
        return;
      }
      const parsed = reply.data.report as PreflightReport | undefined;
      if (!parsed) {
        error = "The preflight returned no report";
        return;
      }
      report = parsed;
      step = 2;
    } catch {
      error = "Could not read the current year";
    } finally {
      pending = false;
    }
  }

  async function submit(): Promise<void> {
    pending = true;
    error = null;
    try {
      const payload = new FormData();
      payload.set("sourceAcademicId", String(sourceAcademicId));
      payload.set("targetYear", targetYear);
      payload.set("targetTitle", targetTitle);
      payload.set("startingDate", startingDate);
      payload.set("endingDate", endingDate);
      // Structure-only is the only mode the wizard offers: placement is decided per learner on
      // /people/admission for new pupils; returning pupils are claimed on the Students tab. The ladder is kept in the service for
      // a school that has no register, but it must never run implicitly from here.
      payload.set("mode", "structure-only");
      payload.set("createUpperBasic", createUpperBasic ? "1" : "0");
      payload.set("activate", activate ? "1" : "0");
      payload.set("dryRun", dryRun ? "1" : "0");

      const reply = await submitPeopleAction("?/runNewYear", payload);
      if (reply.kind !== "success") {
        error = reply.error;
        return;
      }
      const promoted = Number(reply.data.promoted ?? 0);
      const graduated = Number(reply.data.graduated ?? 0);
      const repeated = Number(reply.data.repeated ?? 0);
      const skipped = Number(reply.data.skipped ?? 0);

      if (reply.data.dryRun === true) {
        // Nothing was written. Stay open and show the real counts from the rolled-back run.
        dryResult = {
          promoted,
          graduated,
          repeated,
          skipped,
          upperBasicSubjects:
            (reply.data.upperBasicSubjects as { created: string[]; reused: string[] }) ?? {
              created: [],
              reused: [],
            },
        };
        toast.info("Dry run complete — nothing was written");
        return;
      }

      open = false;
      await invalidateAll();
      toast.success(`${targetTitle} created — ${promoted} promoted, ${graduated} graduated`, {
        description: repeated > 0 || skipped > 0
          ? `${repeated} held back · ${skipped} skipped`
          : undefined,
      });
    } catch {
      error = "The new year could not be created";
    } finally {
      pending = false;
    }
  }
</script>

<Dialog.Root bind:open>
  <Dialog.Content
    class={PEOPLE_DIALOG_CONTENT}
    onInteractOutside={guardWhilePending}
    onEscapeKeydown={guardWhilePending}
  >
    <Dialog.Header>
      <Dialog.Title class="text-lg font-semibold">New year</Dialog.Title>
      <Dialog.Description class="text-sm text-muted-foreground">
        Roll {sourceYearTitle} forward. Nothing is written until you confirm on the last step.
      </Dialog.Description>
    </Dialog.Header>

    {#if error}
      <p class="mt-3 rounded-lg border border-border bg-destructive/10 p-3 text-sm text-destructive">
        {error}
      </p>
    {/if}

    <div class="mt-4 flex items-center gap-2 text-xs font-medium uppercase tracking-wide text-muted-foreground">
      {#each [1, 2, 3] as index}
        <span class:pending={index === step} class="rounded-full px-2 py-1 {index === step ? 'bg-accent text-accent-foreground' : ''}">
          {index}
        </span>
        {#if index < 3}<span class="text-border">—</span>{/if}
      {/each}
    </div>

    {#if step === 1}
      <div class="mt-4 grid gap-3">
        <label class="grid gap-1">
          <span class={FIELD_LABEL}>Year</span>
          <input class="rounded-lg border border-border px-3 {FIELD_INPUT}" bind:value={targetYear} placeholder="2026" />
        </label>
        <label class="grid gap-1">
          <span class={FIELD_LABEL}>Title</span>
          <input class="rounded-lg border border-border px-3 {FIELD_INPUT}" bind:value={targetTitle} placeholder="2026/2027" />
        </label>
        <div class="grid gap-3 sm:grid-cols-2">
          <label class="grid gap-1">
            <span class={FIELD_LABEL}>Starts</span>
            <input type="date" class="rounded-lg border border-border px-3 {FIELD_INPUT}" bind:value={startingDate} />
          </label>
          <label class="grid gap-1">
            <span class={FIELD_LABEL}>Ends</span>
            <input type="date" class="rounded-lg border border-border px-3 {FIELD_INPUT}" bind:value={endingDate} />
          </label>
        </div>
        <label class="flex items-start gap-2 text-sm">
          <input type="checkbox" class="mt-1" bind:checked={createUpperBasic} />
          <span>Create UPPER BASIC 7 with sections A, B, C and its 11 subjects</span>
        </label>
        <label class="flex items-start gap-2 text-sm">
          <input type="checkbox" class="mt-1" bind:checked={activate} />
          <span>
            Make {targetTitle || "the new year"} the active year when finished
            <span class="block text-xs text-muted-foreground">
              Leave this off until the term actually begins — the active year is resolved from the
              date range, so activation can flip rosters immediately.
            </span>
          </span>
        </label>
      </div>

      <div class="mt-4 flex justify-end gap-2">
        <Button variant="outline" disabled={pending} onclick={() => (open = false)}>Cancel</Button>
        <Button disabled={pending || targetTitle.trim() === ""} onclick={loadPreflight}>
          {pending ? "Checking…" : "Check the year"}
        </Button>
      </div>
    {/if}

    {#if step === 2 && report}
      <div class="mt-4 grid gap-3 text-sm">
        {#if blockers.length > 0}
          <div class="rounded-lg border border-destructive/40 bg-destructive/10 p-3 text-destructive">
            <p class="font-medium">This rollover cannot start yet.</p>
            <ul class="mt-1 list-disc pl-5">
              {#each blockers as blocker}
                <li>{blocker}</li>
              {/each}
            </ul>
          </div>
        {:else}
          <div class="rounded-lg border border-border p-3">
            <p class="font-medium">{report.sourceYearTitle} → {targetTitle}</p>
            <p class="mt-1 text-muted-foreground">
              This step builds the year's structure only. <span class="text-foreground">No pupil is
              moved.</span> Placement is done afterwards on the Promotions page, one learner at a
              time, against the school's register.
            </p>
            {#if report.missingRungs.length > 0}
              <p class="mt-2 text-xs text-muted-foreground">
                Not on the ladder yet: {report.missingRungs.join(", ")}
              </p>
            {/if}
          </div>
          <div class="rounded-lg border border-border p-3">
            <p class="font-medium">Structure to be created</p>
            <p class="mt-1 text-muted-foreground">
              {report.sourceClasses.length} classes, their sections and subjects, the exam terms and
              their column setups are copied into the new year.
            </p>
            {#if createUpperBasic}
              <p class="mt-2 text-muted-foreground">
                UPPER BASIC 7 has 11 subjects. Those that already exist elsewhere in the catalogue
                are reused — subjects are not tied to a class, so nothing is duplicated. Only the
                genuinely new ones are created, and their names are drafts to be corrected:
                <span class="text-foreground">
                  INT. SCI → INTERMEDIATE SCIENCE, PVS → PRE-VOCATIONAL STUDIES, HISTORY → HISTORY
                </span>
              </p>
            {/if}
          </div>
        {/if}
      </div>

      <div class="mt-4 flex justify-between gap-2">
        <Button variant="outline" onclick={() => (step = 1)}>Back</Button>
        <Button disabled={!canAdvance} onclick={() => (step = 3)}>Review</Button>
      </div>
    {/if}

    {#if step === 3}
      <div class="mt-4 grid gap-3 text-sm">
        <div class="rounded-lg border border-border p-3">
          <p class="font-medium">{sourceYearTitle} → {targetTitle}</p>
          <ul class="mt-2 grid gap-1 text-muted-foreground">
            <li>{report?.sourceClasses.length ?? 0} classes with their sections and subjects</li>
            <li>Exam terms and column setups copied</li>
            <li>{createUpperBasic ? "UPPER BASIC 7 created with sections A, B, C" : "UPPER BASIC 7 not created"}</li>
            <li>{activate ? "Will become the active year" : "Will stay inactive"}</li>
            <li class="text-foreground">No pupil is moved — placement happens on the Promotions page</li>
          </ul>
        </div>
        <p class="text-xs text-muted-foreground">
          This runs as one transaction. If any step fails, nothing is written.
        </p>

        {#if dryResult}
          <div class="rounded-lg border border-border bg-muted/40 p-3">
            <p class="font-medium">Dry run complete — nothing was written</p>
            <ul class="mt-2 grid gap-1 text-muted-foreground">
              <li>Structure, assignments and terms would be created</li>
              <li>{dryResult.promoted + dryResult.repeated + dryResult.graduated + dryResult.skipped} pupils left untouched</li>
            </ul>
            {#if dryResult.upperBasicSubjects.created.length > 0}
              <p class="mt-2 text-muted-foreground">
                Would create {dryResult.upperBasicSubjects.created.length} new subject(s):
                <span class="text-foreground">{dryResult.upperBasicSubjects.created.join(", ")}</span>
              </p>
            {/if}
            {#if dryResult.upperBasicSubjects.reused.length > 0}
              <p class="mt-1 text-xs text-muted-foreground">
                Reusing existing: {dryResult.upperBasicSubjects.reused.join(", ")}
              </p>
            {/if}
          </div>
        {/if}

        <label class="flex items-start gap-2 text-sm">
          <input type="checkbox" class="mt-1" bind:checked={dryRun} disabled={pending} />
          <span>
            Dry run — verify without writing anything
            <span class="block text-xs text-muted-foreground">
              Runs the full rollover, then rolls it back. Nothing is saved.
            </span>
          </span>
        </label>
      </div>

      <div class="mt-4 flex justify-between gap-2">
        <Button variant="outline" disabled={pending} onclick={() => (step = 2)}>Back</Button>
        <Button disabled={pending} onclick={submit}>
          {#if pending}
            {dryRun ? "Dry running…" : "Creating…"}
          {:else}
            {dryRun ? `Dry run ${targetTitle}` : `Create ${targetTitle}`}
          {/if}
        </Button>
      </div>

      {#if pending}
        <!--
          The run takes several seconds (structure clone, assignments, exam terms). Without an
          explicit busy state the modal looks frozen, which is what made the previous attempt look
          like nothing happened.
        -->
        <div class="mt-3 rounded-lg border border-border bg-muted/40 p-3 text-sm">
          <p class="font-medium">{dryRun ? "Dry running" : "Creating"} {targetTitle}…</p>
          <p class="mt-1 text-muted-foreground">
            Cloning classes, sections, subjects, exam terms and chat groups. No pupil is moved. This
            runs as one transaction — do not close this window.
            {#if dryRun}Everything will be rolled back at the end.{/if}
          </p>
        </div>
      {/if}
    {/if}
  </Dialog.Content>
</Dialog.Root>
