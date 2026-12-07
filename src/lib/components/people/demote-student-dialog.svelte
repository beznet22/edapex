<script lang="ts">
  import { invalidateAll } from "$app/navigation";
  import { toast } from "svelte-sonner";
  import DialogShell from "./dialog-shell.svelte";
  import { Button } from "$lib/components/ui/button";
  import { submitPeopleAction } from "./people-action-response";

  /**
   * Confirm returning a claimed pupil to the pool.
   *
   * A menu item must not perform a destructive write on a single stray tap — this is the inverse of
   * a claim, and the pupil leaves the roster and its teacher's list. So the action opens this and
   * writes only on an explicit confirm.
   *
   * **Pupils with marks need a second, harder step.** The server refuses a plain demote once work is
   * recorded, because releasing the claim would strand that work against an enrolment nobody can
   * reach. An administrator can force it, but only after being shown exactly what will be deleted —
   * which is why the counts are named rather than summarised as "all data".
   */
  let {
    open = $bindable(false),
    studentId = null,
    studentName = "",
    className = "",
    canForce = false,
    onDone,
  }: {
    open?: boolean;
    studentId?: number | null;
    studentName?: string;
    className?: string;
    /** Administrators may destroy recorded work; everyone else is simply refused. */
    canForce?: boolean;
    onDone?: () => void;
  } = $props();

  type Work = {
    marks: number;
    results: number;
    ratings: number;
    attendance: number;
    remarks: number;
  };

  let pending = $state(false);
  let error = $state<string | null>(null);
  /** Set once the server has refused because work exists. Drives the force step. */
  let blockedWork = $state<Work | null>(null);

  $effect(() => {
    if (open) {
      error = null;
      blockedWork = null;
    }
  });

  const workTotal = $derived(
    blockedWork === null
      ? 0
      : blockedWork.marks +
        blockedWork.results +
        blockedWork.ratings +
        blockedWork.attendance +
        blockedWork.remarks
  );

  /** The parts worth naming — a table with zero rows is noise. */
  const workLines = $derived(
    blockedWork === null
      ? []
      : (
          [
            ["marks", blockedWork.marks],
            ["subject results", blockedWork.results],
            ["trait ratings", blockedWork.ratings],
            ["attendance records", blockedWork.attendance],
            ["teacher remarks", blockedWork.remarks],
          ] as const
        ).filter(([, count]) => count > 0)
  );

  async function submit(force: boolean): Promise<void> {
    if (studentId === null) return;
    pending = true;
    error = null;
    try {
      const payload = new FormData();
      payload.set("studentId", String(studentId));
      if (force) payload.set("force", "true");

      const reply = await submitPeopleAction("?/demoteStudent", payload);

      if (reply.kind === "failure" && reply.work !== undefined) {
        // The pupil has work. Show it and let an administrator decide; everyone else stops here.
        blockedWork = reply.work;
        error = canForce ? null : reply.error;
        return;
      }
      if (reply.kind !== "success") {
        error = reply.error;
        return;
      }

      await invalidateAll();
      open = false;
      toast.success(`${studentName || "Pupil"} returned to the pool`);
      onDone?.();
    } catch {
      error = "Could not demote that pupil";
    } finally {
      pending = false;
    }
  }
</script>

<DialogShell
  bind:open
  title={blockedWork === null ? "Return pupil to the pool" : "This pupil has recorded marks"}
  description={blockedWork === null
    ? "They leave this roster and become claimable again by any teacher."
    : "Demoting would strand this work against an enrolment nobody can reach."}
  compact
>
  {#if error}
    <p class="rounded-lg border border-destructive/40 bg-destructive/10 p-3 text-sm text-destructive">
      {error}
    </p>
  {/if}

  <p class="text-sm text-foreground">
    <span class="font-semibold">{studentName || "This pupil"}</span>
    {#if className}
      <span class="text-muted-foreground"> · {className}</span>
    {/if}
  </p>

  {#if blockedWork === null}
    <p class="mt-2 text-sm text-muted-foreground">
      Their record in this year is removed and the previous year's record is restored, so the claim
      can be made again. Nothing is deleted from the database.
    </p>
  {:else}
    <div class="mt-3 rounded-lg border border-destructive/40 bg-destructive/5 p-3">
      <p class="text-xs font-semibold uppercase tracking-wide text-destructive">
        {workTotal} record{workTotal === 1 ? "" : "s"} for this year
      </p>
      <ul class="mt-2 space-y-1 text-sm text-foreground">
        {#each workLines as [label, count] (label)}
          <li class="flex items-center justify-between gap-3">
            <span class="capitalize">{label}</span>
            <span class="font-mono tabular-nums text-muted-foreground">{count}</span>
          </li>
        {/each}
      </ul>
    </div>

    {#if canForce}
      <p class="mt-3 text-sm text-destructive">
        Forcing the demotion <span class="font-semibold">permanently deletes</span> all of the above.
        This cannot be undone.
      </p>
    {:else}
      <p class="mt-3 text-sm text-muted-foreground">
        Only an administrator can demote this pupil. Ask one to review it if the claim was a mistake.
      </p>
    {/if}
  {/if}

  {#snippet footer()}
    <Button variant="outline" disabled={pending} onclick={() => (open = false)}>Cancel</Button>
    {#if blockedWork === null}
      <Button variant="destructive" disabled={pending || studentId === null} onclick={() => submit(false)}>
        {pending ? "Returning…" : "Return to pool"}
      </Button>
    {:else if canForce}
      <Button variant="destructive" disabled={pending} onclick={() => submit(true)}>
        {pending ? "Deleting…" : `Delete ${workTotal} record${workTotal === 1 ? "" : "s"} & demote`}
      </Button>
    {/if}
  {/snippet}
</DialogShell>
