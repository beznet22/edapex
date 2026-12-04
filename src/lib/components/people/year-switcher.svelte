<script lang="ts">
  import { invalidateAll } from "$app/navigation";
  import { toast } from "svelte-sonner";
  import * as Select from "$lib/components/ui/select";
  import { Badge } from "$lib/components/ui/badge";
  import CalendarRange from "@lucide/svelte/icons/calendar-range";
  import { submitPeopleAction } from "./people-action-response";

  /**
   * The academic year switcher.
   *
   * Which year is *active* decides which year the Students pool moves pupils into: the active year is
   * the target, the most recent earlier year holding pupils is the source. Changing it here is the
   * same operation as the New year wizard's "Make active" box, made reachable without re-running a
   * bootstrap that would be refused.
   *
   * Each row shows its enrollment count. That is not decoration — an active year reading 0 beside a
   * previous year reading 681 is the rollover working correctly, and without the number the switch
   * looks like it did nothing.
   */
  let {
    years,
    activeId,
  }: {
    years: { id: number; title: string; isActive: boolean; records: number }[];
    activeId: number | null;
  } = $props();

  let pending = $state(false);
  let open = $state(false);

  /**
   * The selected year is held locally, not read back from `activeId`.
   *
   * The server value comes through the provider's five-minute configuration cache, so immediately
   * after a change it still names the *old* year — the trigger would repaint the previous choice and
   * the click would look ignored. The write already succeeded at that point, so the UI follows the
   * optimistic value and `activeId` only re-seeds it when the props genuinely change.
   */
  let selectedId = $state<number | null>(activeId);

  $effect(() => {
    selectedId = activeId;
  });

  const active = $derived(years.find((year) => year.id === selectedId) ?? null);

  async function choose(value: string): Promise<void> {
    const yearId = Number(value);
    if (!Number.isInteger(yearId) || yearId === selectedId) {
      open = false;
      return;
    }

    const previous = selectedId;
    selectedId = yearId;
    pending = true;
    try {
      const payload = new FormData();
      payload.set("yearId", String(yearId));
      const reply = await submitPeopleAction("?/setActiveYear", payload);
      if (reply.kind !== "success") {
        selectedId = previous;
        toast.error(reply.error);
        return;
      }
      const picked = years.find((year) => year.id === yearId);
      toast.success(`${picked?.title ?? "Year"} is now the active year`);
      await invalidateAll();
    } catch {
      selectedId = previous;
      toast.error("Could not change the academic year");
    } finally {
      pending = false;
      open = false;
    }
  }
</script>

<Select.Root
  type="single"
  value={selectedId === null ? "" : String(selectedId)}
  bind:open
  disabled={pending}
  onValueChange={(next) => void choose(next)}
>
  <Select.Trigger
    aria-label="Academic year"
    class="min-h-11 w-full justify-between gap-2 rounded-xl border border-border bg-background px-3 text-sm font-medium text-foreground data-[placeholder]:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50 sm:min-h-9 sm:w-auto"
  >
    <span class="flex min-w-0 items-center gap-2">
      <CalendarRange class="size-4 shrink-0 text-muted-foreground" />
      {#if active}
        <span class="truncate font-semibold">{active.title}</span>
        <Badge variant="secondary" class="hidden shrink-0 px-1.5 py-0 font-normal sm:inline-flex">
          {active.records} enrolled
        </Badge>
      {:else}
        <span class="truncate text-muted-foreground">No active year</span>
      {/if}
    </span>
  </Select.Trigger>

  <Select.Content class="max-h-80 min-w-[16rem]">
    {#each years as year (year.id)}
      <Select.Item value={String(year.id)} label={year.title} class="min-h-11 py-2 pe-9">
        <div class="flex w-full items-center gap-2">
          <span class="flex-1 truncate text-sm">{year.title}</span>
          <span class="shrink-0 text-xs tabular-nums text-muted-foreground">
            {year.records} enrolled
          </span>
        </div>
      </Select.Item>
    {/each}
  </Select.Content>
</Select.Root>
