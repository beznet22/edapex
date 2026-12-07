<script lang="ts">
  import { untrack } from "svelte";
  import Search from "@lucide/svelte/icons/search";
  import { Input } from "$lib/components/ui/input";

  let {
    value = "",
    onSearch,
    placeholder = "Search people",
  }: {
    value?: string;
    onSearch: (query: string) => void;
    placeholder?: string;
  } = $props();

  let term = $state(untrack(() => value));
  let timer: ReturnType<typeof setTimeout> | null = null;
  /**
   * The last query **this** component sent to the URL.
   *
   * Without it the sync effect below is a feedback loop: the URL lags the keystroke by the debounce,
   * so `goto` returns an older `value` and writing it back truncated what was being typed and threw
   * the caret to the end. That is what made searching feel like the page was reloading.
   */
  let lastSent = untrack(() => value);

  $effect(() => {
    const external = value;
    // Mid-typing this component owns the text; a pending debounce means an in-flight `goto` will
    // only echo an older value back. Only adopt a change that did not originate here — a back
    // button, a tab switch, an external clear.
    if (timer !== null) return;
    if (external === untrack(() => lastSent)) return;
    lastSent = external;
    term = external;
  });

  $effect(() => () => {
    if (timer !== null) clearTimeout(timer);
  });

  function schedule(next: string): void {
    term = next;
    if (timer !== null) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      const query = term.trim();
      // Recorded before the round trip so the sync effect can tell its own echo from an outside
      // change and leave the caret alone.
      lastSent = query;
      // One character counts. The old two-character floor meant the first keystroke visibly did
      // nothing, which reads as a broken input — it was only ever there to spare a submit-based
      // search from noise.
      onSearch(query);
    }, 300);
  }
</script>

<div class="group relative w-full sm:w-80">
  <Search
    class="pointer-events-none absolute left-4 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
  />
  <Input
    type="search"
    {placeholder}
    value={term}
    oninput={(event) => schedule(event.currentTarget.value)}
    class="min-h-11 w-full rounded-full border border-border bg-muted/40 pl-11 text-sm sm:min-h-10"
    aria-label="Search people"
  />
</div>
