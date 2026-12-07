<script lang="ts">
  import { Button } from "$lib/components/ui/button";
  import Copy from "@lucide/svelte/icons/copy";

  /**
   * The flags on a parent row.
   *
   * `Duplicate ×N` used to be a plain label — it named a problem and offered nothing. It is now the
   * entry point to the merge surface, because a badge reporting a data defect on a row an admin is
   * already looking at is the right place to act on it. Without `onresolve` it stays a label.
   */
  let {
    nonGmail,
    duplicateCount,
    onresolve,
  }: {
    nonGmail: boolean;
    duplicateCount: number;
    /** Opens the merge dialog for this parent's email. Omitted when the viewer cannot merge. */
    onresolve?: () => void;
  } = $props();
</script>

<div class="flex flex-wrap items-center gap-1">
  {#if nonGmail}
    <span class="rounded-full border border-border px-2 py-0.5 text-xs text-muted-foreground">
      Non-Gmail
    </span>
  {/if}
  {#if duplicateCount > 1}
    {#if onresolve}
      <Button
        variant="outline"
        size="xs"
        class="gap-1 rounded-full px-2 text-xs text-muted-foreground"
        onclick={onresolve}
        aria-label={`Resolve ${duplicateCount} parent records on this email`}
      >
        <Copy class="size-3" />
        Duplicate ×{duplicateCount}
      </Button>
    {:else}
      <span class="rounded-full border border-border px-2 py-0.5 text-xs text-muted-foreground">
        Duplicate ×{duplicateCount}
      </span>
    {/if}
  {/if}
</div>
