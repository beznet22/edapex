<script lang="ts">
  import * as Command from "$lib/components/ui/command";
  import { Badge } from "$lib/components/ui/badge";
  import { normaliseName } from "$lib/promotions/name";

  /**
   * A searchable command list.
   *
   * Filtering is done here, not by bits-ui, for one reason: `shouldFilter={false}` is required so the
   * caller controls ordering and can search fields bits-ui never sees (register line number, class
   * name). Two consequences worth knowing:
   *
   *   1. Every whitespace-separated token must match, so `ed aar` finds `EDOKA AARON`. Deliberately
   *      not a fuzzy relevance score — these lists are registers of children and a ranked guess is
   *      the wrong tool when a teacher is scanning for an exact name.
   *   2. `Command.Empty` cannot be used. With `shouldFilter={false}` bits-ui sets `filtered.count` to
   *      the *total* item count and never decrements it, so the empty slot would never appear. The
   *      empty state is rendered conditionally instead.
   */

  export interface CommandListItem {
    /** Stable key. */
    id: string | number;
    /** Primary line, shown bold-ish and truncated. */
    label: string;
    /** Right-hand meta, e.g. `LOWER BASIC 1B`. */
    meta?: string;
    /** Extra terms the search should match (class name, line number). */
    keywords?: string;
    /** Rendered as a shadcn Badge on the right. */
    badge?: { text: string; variant: "secondary" | "outline" | "default" | "destructive" };
    /** Unselectable — used for read-only lists. */
    disabled?: boolean;
  }

  let {
    items,
    onSelect,
    placeholder = "Search…",
    emptyText = "No results",
    search = $bindable(""),
    selectedId = null,
    heading,
    listClass = "max-h-[min(26rem,60dvh)]",
    class: className = "",
  }: {
    items: CommandListItem[];
    onSelect?: (item: CommandListItem) => void;
    placeholder?: string;
    emptyText?: string;
    search?: string;
    selectedId?: string | number | null;
    heading?: string;
    listClass?: string;
    class?: string;
  } = $props();

  const tokens = $derived(normaliseName(search).split(" ").filter(Boolean));

  const filtered = $derived.by(() => {
    if (tokens.length === 0) return items;
    return items.filter((item) => {
      const haystack = `${normaliseName(item.label)} ${normaliseName(item.meta ?? "")} ${normaliseName(item.keywords ?? "")}`;
      return tokens.every((token) => haystack.includes(token));
    });
  });

  const groupHeading = $derived(
    heading ?? (filtered.length === items.length ? `${items.length}` : `${filtered.length} of ${items.length}`)
  );
</script>

<Command.Root shouldFilter={false} class="w-full min-w-0 rounded-lg border border-border {className}">
  <Command.Input bind:value={search} {placeholder} />
  <Command.List class="{listClass} overflow-x-hidden">
    {#if filtered.length === 0}
      <p class="py-6 text-center text-sm text-muted-foreground">
        {items.length === 0 ? emptyText : `No match for "${search}".`}
      </p>
    {/if}

    <Command.Group heading={groupHeading}>
      {#each filtered as item (item.id)}
        <Command.Item
          value={String(item.id)}
          disabled={item.disabled}
          onSelect={() => onSelect?.(item)}
          class="flex min-h-12 min-w-0 items-center gap-2 sm:min-h-9 {selectedId !== null &&
          item.id === selectedId
            ? 'bg-accent text-accent-foreground'
            : ''}"
        >
          <span
            class="min-w-0 flex-1 truncate {selectedId !== null && item.id === selectedId
              ? 'font-medium'
              : ''}"
          >
            {item.label}
          </span>
          {#if item.meta}
            <span class="shrink-0 text-xs tabular-nums text-muted-foreground">{item.meta}</span>
          {/if}
          {#if item.badge}
            <Badge variant={item.badge.variant} class="shrink-0">{item.badge.text}</Badge>
          {/if}
        </Command.Item>
      {/each}
    </Command.Group>
  </Command.List>
</Command.Root>
