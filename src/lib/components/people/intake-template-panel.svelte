<script lang="ts">
  import { Button } from "$lib/components/ui/button";
  import { UseClipboard } from "$lib/hooks/use-clipboard.svelte";
  import Copy from "@lucide/svelte/icons/copy";
  import Check from "@lucide/svelte/icons/check";
  import ChevronDown from "@lucide/svelte/icons/chevron-down";
  import type { TemplateField } from "$lib/people/intake/intake-templates";

  /**
   * The "send this to them" panel.
   *
   * The admin is not the one filling the form — they are the one distributing it — so the template
   * has to be copyable, and it has to make the split obvious: personal fields blank for the staff
   * member or parent, official fields (designation, department, class, category) marked as the
   * school's to complete. A template that does not say which is which comes back filled in by the
   * wrong person.
   *
   * Collapsed by default. It is reference material sitting next to the box the admin actually uses,
   * so it should be reachable without competing with it.
   */
  let {
    fields,
    template,
    example,
  }: {
    fields: TemplateField[];
    /** The blank form to send. */
    template: string;
    /** A filled sample, using invented names. */
    example: string;
  } = $props();

  const clipboard = new UseClipboard({ delay: 2_000 });
  let expanded = $state(false);

  const adminFields = $derived(fields.filter((field) => field.owner === "admin"));
  const personFields = $derived(fields.filter((field) => field.owner === "person"));
</script>

<div class="rounded-lg border border-border">
  <div class="flex min-w-0 items-center justify-between gap-2 px-3 py-2">
    <button
      type="button"
      class="flex min-h-9 min-w-0 flex-1 items-center gap-2 text-start"
      aria-expanded={expanded}
      onclick={() => (expanded = !expanded)}
    >
      <ChevronDown
        class="size-4 shrink-0 text-muted-foreground transition-transform {expanded
          ? 'rotate-180'
          : ''}"
      />
      <span class="min-w-0">
        <span class="block truncate text-sm font-medium text-foreground">Send this template</span>
        <span class="block truncate text-xs text-muted-foreground">
          {personFields.length} to fill · {adminFields.length} for the school
        </span>
      </span>
    </button>

    <Button
      type="button"
      variant="outline"
      size="sm"
      class="min-h-9 shrink-0"
      onclick={() => clipboard.copy(template)}
      aria-label="Copy the blank template"
    >
      {#if clipboard.copied}
        <Check class="size-4" />
        <span class="ms-1.5">Copied</span>
      {:else if clipboard.status === "failure"}
        <span class="ms-0">Copy failed</span>
      {:else}
        <Copy class="size-4" />
        <span class="ms-1.5">Copy</span>
      {/if}
    </Button>
  </div>

  {#if expanded}
    <div class="space-y-3 border-t border-border px-3 py-3">
      <!--
        The split is stated before the text, because the text alone is what gets sent to someone
        who cannot see this explanation.
      -->
      <div class="grid gap-2 sm:grid-cols-2">
        <div class="min-w-0">
          <p class="text-xs font-medium text-foreground">They fill in</p>
          <ul class="mt-1 space-y-0.5 text-xs text-muted-foreground">
            {#each personFields as field (field.label)}
              <li class="min-w-0">
                <span class="text-foreground">{field.label}</span>{#if field.optional}<span
                    class="text-muted-foreground"> (optional)</span
                  >{/if}{#if field.hint}<span class="block truncate ps-2 text-muted-foreground"
                    >{field.hint}</span
                  >{/if}
              </li>
            {/each}
          </ul>
        </div>
        <div class="min-w-0">
          <p class="text-xs font-medium text-foreground">The school fills in</p>
          <ul class="mt-1 space-y-0.5 text-xs text-muted-foreground">
            {#each adminFields as field (field.label)}
              <li class="text-foreground">{field.label}</li>
            {/each}
          </ul>
        </div>
      </div>

      <div class="min-w-0">
        <div class="mb-1 flex items-center justify-between gap-2">
          <p class="text-xs font-medium text-foreground">Blank template</p>
          <p class="text-xs text-muted-foreground">What you copy and send</p>
        </div>
        <pre
          class="max-h-64 overflow-auto whitespace-pre-wrap break-words rounded-md border border-border bg-muted/40 p-3 font-mono text-xs leading-relaxed text-foreground">{template}</pre>
      </div>

      <details class="group">
        <summary
          class="min-h-9 cursor-pointer list-none text-xs font-medium text-muted-foreground hover:text-foreground"
        >
          Show a filled example
        </summary>
        <pre
          class="mt-2 max-h-64 overflow-auto whitespace-pre-wrap break-words rounded-md border border-border bg-muted/40 p-3 font-mono text-xs leading-relaxed text-foreground">{example}</pre>
      </details>
    </div>
  {/if}
</div>
