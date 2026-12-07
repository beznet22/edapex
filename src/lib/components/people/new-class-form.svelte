<script lang="ts">
  import { Button } from "$lib/components/ui/button";
  import { Checkbox } from "$lib/components/ui/checkbox";
  import { Input } from "$lib/components/ui/input";
  import { Label } from "$lib/components/ui/label";
  import PeopleSelect from "./people-select.svelte";

  /**
   * Create a class for the active year.
   *
   * One section by default. The checkbox reveals a count, because most classes have a single roll
   * and asking every time would be noise — but a class with `1A`/`1B`/`1C` needs them at creation,
   * since a pupil's record points at a class *and* a section and adding sections later leaves the
   * first cohort attached to an incomplete shape.
   *
   * The names are always `A`, `B`, `C`, `D` in order — the admin chooses how many, not what they
   * are called, so a year's sections stay consistent with the ones the rollover created.
   */
  let {
    open,
    pending = false,
    error = null,
    onsubmit,
  }: {
    open: boolean;
    pending?: boolean;
    error?: string | null;
    onsubmit: (payload: { className: string; sectionCount: number }) => void;
  } = $props();

  const MAX_SECTIONS = 4;

  let className = $state("");
  let multiSection = $state(false);
  let sectionCount = $state(2);

  $effect(() => {
    if (open) {
      className = "";
      multiSection = false;
      sectionCount = 2;
    }
  });

  const trimmed = $derived(className.trim());
  const effectiveSections = $derived(multiSection ? sectionCount : 1);
  const sectionNames = $derived(
    Array.from({ length: effectiveSections }, (_, index) =>
      String.fromCharCode("A".charCodeAt(0) + index)
    )
  );

  const sectionOptions = $derived(
    Array.from({ length: MAX_SECTIONS }, (_, index) => {
      const count = index + 1;
      return {
        value: String(count),
        label:
          count === 1
            ? "1 section (A)"
            : `${count} sections (${Array.from({ length: count }, (_, i) =>
                String.fromCharCode("A".charCodeAt(0) + i)
              ).join(", ")})`,
      };
    })
  );
</script>

{#if open}
  <div class="space-y-3 rounded-lg border border-border bg-muted/30 p-3">
    <div class="space-y-1">
      <Label for="new-class-name" class="text-sm text-foreground">Class name</Label>
      <Input
        id="new-class-name"
        value={className}
        maxlength={200}
        placeholder="e.g. UPPER BASIC 7"
        oninput={(event) => (className = event.currentTarget.value)}
      />
    </div>

    <div class="flex min-h-11 items-center gap-2">
      <Checkbox
        id="new-class-multi"
        checked={multiSection}
        onCheckedChange={(next) => {
          multiSection = next === true;
          if (!multiSection) sectionCount = 2;
        }}
      />
      <Label for="new-class-multi" class="text-sm font-normal text-muted-foreground">
        This class has more than one section
      </Label>
    </div>

    {#if multiSection}
      <div class="space-y-1">
        <Label for="new-class-sections" class="text-sm text-foreground">How many sections</Label>
        <PeopleSelect
          id="new-class-sections"
          ariaLabel="Number of sections"
          value={String(sectionCount)}
          options={sectionOptions}
          placeholder="Select a number"
          onchange={(next) => (sectionCount = Number(next))}
        />
      </div>
    {/if}

    <p class="text-xs text-muted-foreground">
      {#if trimmed.length === 0}
        Give the class a name. Sections are named {sectionNames.join(", ")}.
      {:else}
        Creates <span class="font-medium text-foreground">{trimmed}</span> with
        {effectiveSections}
        section{effectiveSections === 1 ? "" : "s"} ({sectionNames.join(", ")}) for the active year.
      {/if}
    </p>

    {#if error}
      <p class="rounded-lg border border-destructive/40 bg-destructive/10 p-2 text-xs text-destructive">
        {error}
      </p>
    {/if}

    <div class="flex justify-end gap-2">
      <Button
        type="button"
        size="sm"
        disabled={pending || trimmed.length < 2}
        onclick={() => onsubmit({ className: trimmed, sectionCount: effectiveSections })}
      >
        {pending ? "Creating…" : "Create class"}
      </Button>
    </div>
  </div>
{/if}
