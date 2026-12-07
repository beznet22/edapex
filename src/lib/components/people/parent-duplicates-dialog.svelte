<script lang="ts">
  import { toast } from "svelte-sonner";
  import { invalidateAll } from "$app/navigation";
  import { Button } from "$lib/components/ui/button";
  import { Badge } from "$lib/components/ui/badge";
  import { Spinner } from "$lib/components/ui/spinner";
  import DialogShell from "./dialog-shell.svelte";
  import { submitPeopleAction } from "./people-action-response";
  import UserRound from "@lucide/svelte/icons/user-round";
  import Users from "@lucide/svelte/icons/users";
  import Link2 from "@lucide/svelte/icons/link-2";
  import Archive from "@lucide/svelte/icons/archive";

  /**
   * Duplicate parent records on one email.
   *
   * The picker in Add student stops **new** duplicates; this is where the ones already in the data
   * get resolved. Nothing here happens automatically, because "two rows, same address" is sometimes
   * one family split across records and sometimes two people who share it — only a person can tell
   * which, and the cost of guessing is a child attached to the wrong guardian.
   *
   * Two operations, and the difference matters:
   *
   * - **Merge** moves a record's pupils onto the one being kept, then retires the emptier row.
   *   Its children change who their guardian record is, so it says how many before doing it.
   * - **Retire** only applies to a record with no pupils. Nothing to move, so nothing to lose.
   *
   * Retiring sets `activeStatus = 0` rather than deleting. The row and its history stay, every
   * lookup that matters filters on active, and an admin who retires the wrong record can put it
   * back.
   */

  type Duplicate = {
    parentId: number;
    guardiansName: string | null;
    userId: number | null;
    active: boolean;
    pupils: { studentId: number; fullName: string | null; admissionNo: number | null }[];
  };

  let {
    open = $bindable(false),
    email,
    records,
    onchanged,
  }: {
    open?: boolean;
    email: string;
    records: Duplicate[];
    onchanged?: () => void;
  } = $props();

  let pending = $state<number | null>(null);
  let error = $state<string | null>(null);
  let keepId = $state<number | null>(null);

  $effect(() => {
    if (open) {
      error = null;
      keepId = null;
    }
  });

  const name = (record: Duplicate): string =>
    record.guardiansName?.trim() || "Unnamed parent record";

  const activeRecords = $derived(records.filter((record) => record.active));

  /** Records sharing a login — merging them may not actually separate two sign-ins. */
  const sharedLogins = $derived.by(() => {
    const counts = new Map<number, number>();
    for (const record of records) {
      if (record.userId === null) continue;
      counts.set(record.userId, (counts.get(record.userId) ?? 0) + 1);
    }
    return new Set([...counts.entries()].filter(([, n]) => n > 1).map(([id]) => id));
  });

  async function merge(keep: number, retire: number): Promise<void> {
    pending = retire;
    error = null;
    try {
      const payload = new FormData();
      payload.set("keepParentId", String(keep));
      payload.set("retireParentId", String(retire));
      const reply = await submitPeopleAction("?/mergeParents", payload);
      if (reply.kind !== "success") {
        error = reply.error;
        return;
      }
      toast.success("Records merged");
      await invalidateAll();
      onchanged?.();
    } finally {
      pending = null;
    }
  }

  async function retire(recordId: number): Promise<void> {
    pending = recordId;
    error = null;
    try {
      const payload = new FormData();
      payload.set("parentId", String(recordId));
      const reply = await submitPeopleAction("?/retireParent", payload);
      if (reply.kind !== "success") {
        error = reply.error;
        return;
      }
      toast.success("Record retired");
      await invalidateAll();
      onchanged?.();
    } finally {
      pending = null;
    }
  }
</script>

<DialogShell
  bind:open
  title="Duplicate parent records"
  description="{records.length} records share {email}. Merge the ones that are the same family, or retire the empty ones."
  width="2xl"
>
  {#if error}
    <p class="rounded-lg border border-destructive/40 bg-destructive/10 p-3 text-sm text-destructive">
      {error}
    </p>
  {/if}

  <ul class="flex flex-col gap-2">
    {#each records as record (record.parentId)}
      {@const isKeep = keepId === record.parentId}
      {@const mergeTarget = keepId !== null && !isKeep ? keepId : null}
      <li
        class="rounded-xl border p-3 transition-colors {isKeep
          ? 'border-primary/40 bg-primary/5'
          : 'border-border bg-card'}"
      >
        <div class="flex items-start justify-between gap-3">
          <div class="flex min-w-0 flex-col gap-1">
            <p class="flex min-w-0 flex-wrap items-center gap-1.5">
              <UserRound class="size-3.5 shrink-0 text-muted-foreground" />
              <span class="truncate text-sm font-medium text-foreground">{name(record)}</span>
              {#if !record.active}
                <Badge variant="outline" class="px-1.5 py-0 text-[10px]">retired</Badge>
              {/if}
              {#if record.userId !== null && sharedLogins.has(record.userId)}
                <Badge variant="outline" class="gap-1 px-1.5 py-0 text-[10px]">
                  <Link2 class="size-2.5" /> shared login
                </Badge>
              {/if}
              {#if isKeep}
                <Badge class="px-1.5 py-0 text-[10px]">keeping</Badge>
              {/if}
            </p>

            <p class="flex min-w-0 items-start gap-1.5 ps-5">
              <Users class="mt-0.5 size-3 shrink-0 text-muted-foreground" />
              <span class="text-pretty text-xs text-muted-foreground">
                {#if record.pupils.length === 0}
                  No pupils linked
                {:else}
                  {record.pupils
                    .map((pupil) => pupil.fullName ?? `#${pupil.admissionNo ?? "?"}`)
                    .join(" · ")}
                {/if}
              </span>
            </p>
            <p class="ps-5 font-mono text-[11px] text-muted-foreground">#{record.parentId}</p>
          </div>

          <div class="flex shrink-0 flex-col items-end gap-1.5">
            {#if record.active}
              {#if keepId === null}
                <Button
                  variant="outline"
                  size="sm"
                  class="min-h-9"
                  onclick={() => (keepId = record.parentId)}
                >
                  Keep this
                </Button>
              {:else if mergeTarget !== null}
                <Button
                  variant="outline"
                  size="sm"
                  class="min-h-9"
                  disabled={pending !== null}
                  onclick={() => void merge(mergeTarget, record.parentId)}
                >
                  {#if pending === record.parentId}
                    <Spinner class="size-3.5" />
                    <span class="ms-1.5">Merging…</span>
                  {:else}
                    Merge into kept
                  {/if}
                </Button>
              {/if}

              {#if record.pupils.length === 0}
                <Button
                  variant="ghost"
                  size="sm"
                  class="min-h-9 text-muted-foreground"
                  disabled={pending !== null}
                  onclick={() => void retire(record.parentId)}
                >
                  <Archive class="size-3.5" />
                  <span class="ms-1.5">Retire</span>
                </Button>
              {/if}
            {/if}
          </div>
        </div>
      </li>
    {/each}
  </ul>

  <div class="rounded-lg border border-border bg-muted/40 p-3">
    <p class="text-pretty text-xs text-muted-foreground">
      {#if activeRecords.length <= 1}
        Only one active record remains on this email.
      {:else}
        Pick the record to keep, then merge the others into it. Merging moves their pupils across
        and retires the source row — nothing is deleted, so a mistake can be undone.
      {/if}
    </p>
    {#if sharedLogins.size > 0}
      <p class="mt-1 text-pretty text-xs text-muted-foreground">
        Some records share a login. Merging them changes which record a child hangs off, not which
        account the family signs in with.
      </p>
    {/if}
  </div>

  {#snippet footer()}
    <Button type="button" variant="outline" onclick={() => (open = false)}>Close</Button>
  {/snippet}
</DialogShell>
