<script lang="ts">
  import * as Select from "$lib/components/ui/select";
  import { Button } from "$lib/components/ui/button";
  import { Badge } from "$lib/components/ui/badge";
  import { Spinner } from "$lib/components/ui/spinner";
  import UserRound from "@lucide/svelte/icons/user-round";
  import Users from "@lucide/svelte/icons/users";
  import UserPlus from "@lucide/svelte/icons/user-plus";
  import Link2 from "@lucide/svelte/icons/link-2";
  import type { ParentCandidate } from "$lib/server/repository/student.repo";

  /**
   * Which parent record a new pupil links to.
   *
   * The live data has guardian emails shared by up to three `sm_parents` rows, sometimes all
   * pointing at one `user_id`. Picking one is a decision about **data**, not a preference, so this
   * shows the parent and the children already on each record and lets an admin choose — rather than
   * `limit 1` quietly choosing for them.
   *
   * Options are deliberately two-tier, because "HAAGA CLEMENT" and "IYUESE JULIA HAAGA ·
   * CIVIRTER GEORGINA HAAGA" are different kinds of fact and reading them as one line makes the
   * list unscannable. The parent is the bold first line; the pupils are the muted second.
   *
   * A record sharing a login with an earlier option is marked, because choosing row B over row A
   * often does not change which account the family signs in with — only which record the child
   * hangs off. Silence there would let an admin think they had separated two families when they
   * had not.
   */

  const CREATE_NEW = "new";

  let {
    candidates,
    loading = false,
    /** `""` means nothing chosen yet; the caller decides whether that blocks submit. */
    value = $bindable(""),
    email = "",
    disabled = false,
  }: {
    candidates: ParentCandidate[];
    loading?: boolean;
    value?: string;
    email?: string;
    disabled?: boolean;
  } = $props();

  const current = $derived(candidates.find((entry) => String(entry.parentId) === value) ?? null);

  /**
   * Which candidates share a `user_id` with another candidate.
   *
   * Computed across the whole list rather than pairwise, so the label stays true regardless of the
   * order the rows arrive in.
   */
  const sharedLogins = $derived.by(() => {
    const seen = new Map<number, number>();
    for (const candidate of candidates) {
      if (candidate.userId === null) continue;
      seen.set(candidate.userId, (seen.get(candidate.userId) ?? 0) + 1);
    }
    const shared = new Set<number>();
    for (const [userId, count] of seen) {
      if (count > 1) shared.add(userId);
    }
    return shared;
  });

  const pupilSummary = (candidate: ParentCandidate): string => {
    if (candidate.pupils.length === 0) return "No pupils linked yet";
    return candidate.pupils
      .map((pupil) => pupil.fullName ?? `#${pupil.admissionNo ?? "?"}`)
      .join(" · ");
  };

  const parentName = (candidate: ParentCandidate): string =>
    candidate.guardiansName?.trim() || "Unnamed parent record";
</script>

<div class="flex min-w-0 flex-col gap-2">
  <div class="flex min-w-0 items-center justify-between gap-2">
    <p class="text-sm font-medium text-foreground">Parent</p>
    {#if loading}
      <span class="flex items-center gap-1.5 text-xs text-muted-foreground">
        <Spinner class="size-3" /> Looking up {email}
      </span>
    {:else if candidates.length > 0}
      <span class="truncate text-xs text-muted-foreground">
        {candidates.length} record{candidates.length === 1 ? "" : "s"} for {email}
      </span>
    {/if}
  </div>

  <Select.Root type="single" bind:value {disabled}>
    <Select.Trigger
      aria-label="Parent record"
      class="min-h-11 w-full justify-between rounded-md border border-border bg-background px-3 py-2 text-start text-sm font-normal text-foreground data-[placeholder]:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50 sm:min-h-9"
    >
      {#if current}
        <span class="flex min-w-0 flex-col">
          <span class="truncate font-medium">{parentName(current)}</span>
          <span class="truncate text-xs text-muted-foreground">{pupilSummary(current)}</span>
        </span>
      {:else if value === CREATE_NEW}
        <span class="flex items-center gap-2 font-medium">
          <UserPlus class="size-4 text-muted-foreground" /> Create a new parent
        </span>
      {:else}
        <span>Select a parent</span>
      {/if}
    </Select.Trigger>

    <Select.Content class="max-h-80 w-[--bits-select-anchor-width] min-w-72">
      {#if candidates.length > 0}
        <Select.Group>
          <Select.Label class="px-2 py-1.5 text-xs font-semibold uppercase tracking-wide">
            Reuse an existing parent
          </Select.Label>
          {#each candidates as candidate (candidate.parentId)}
            <Select.Item
              value={String(candidate.parentId)}
              label={parentName(candidate)}
              class="min-h-11 items-start py-2"
            >
              <span class="flex min-w-0 flex-col gap-1">
                <span class="flex min-w-0 items-center gap-1.5">
                  <UserRound class="size-3.5 shrink-0 text-muted-foreground" />
                  <span class="truncate font-medium text-foreground">{parentName(candidate)}</span>
                  {#if candidate.userId !== null && sharedLogins.has(candidate.userId)}
                    <Badge variant="outline" class="shrink-0 gap-1 px-1.5 py-0 text-[10px]">
                      <Link2 class="size-2.5" /> same login
                    </Badge>
                  {/if}
                </span>
                <span class="flex min-w-0 items-center gap-1.5 ps-5">
                  <Users class="size-3 shrink-0 text-muted-foreground" />
                  <span class="truncate text-xs text-muted-foreground">
                    {pupilSummary(candidate)}
                  </span>
                </span>
              </span>
            </Select.Item>
          {/each}
        </Select.Group>
        <Select.Separator />
      {/if}

      <Select.Item value={CREATE_NEW} label="Create a new parent" class="min-h-11">
        <span class="flex min-w-0 flex-col gap-0.5">
          <span class="flex items-center gap-1.5">
            <UserPlus class="size-3.5 shrink-0 text-muted-foreground" />
            <span class="font-medium text-foreground">Create a new parent</span>
          </span>
          <span class="ps-5 text-xs text-muted-foreground">
            {candidates.length === 0
              ? "No existing record uses this email"
              : "Ignore the matches above and start a new record"}
          </span>
        </span>
      </Select.Item>
    </Select.Content>
  </Select.Root>

  {#if candidates.length > 1 && value === ""}
    <!--
      Two or more records means the email alone cannot decide. Left unselected on purpose, so the
      admin answers rather than accepting whichever row happened to sort first.
    -->
    <p class="text-xs text-destructive">
      This email is on {candidates.length} parent records. Choose the right one before admitting.
    </p>
  {:else if candidates.length === 1 && current}
    <p class="text-pretty text-xs text-muted-foreground">
      The guardian details below belong to this shared parent record and are not edited here.
      Change them on the Parents tab.
    </p>
  {/if}

  {#if current && candidates.length > 1}
    <!--
      Informational, never automatic. Two records on one address is sometimes one family split
      across rows and sometimes two people who share it; only a person can tell which, so the
      cleanup lives on the Parents tab where all the records can be compared.
    -->
    <p class="text-pretty text-xs text-muted-foreground">
      This email is on {candidates.length - 1} other parent
      {candidates.length - 1 === 1 ? "record" : "records"}. They are not merged or changed here —
      review them on the Parents tab.
    </p>
  {/if}
</div>
