<script lang="ts">
  import type { Snippet } from "svelte";
  import { Label } from "$lib/components/ui/label";

  /**
   * One labelled form control.
   *
   * Every People dialog hand-assembled `<div class="space-y-1"><Label …><Input …></div>` six times over,
   * which is why spacing drifted between them and the fields looked cramped. The layout lives here now,
   * so a field is one element and every dialog agrees on what it looks like.
   *
   * The `for`/`id` pair is required rather than inferred: Svelte cannot see inside `children` to find
   * the control, and a label without an association is a label no screen reader will read.
   */
  let {
    label,
    for: htmlFor,
    hint = null,
    error = null,
    optional = false,
    class: className = "",
    children,
  }: {
    label: string;
    /** The `id` of the control inside `children`. */
    for: string;
    /** One line under the label explaining the field, not the value. */
    hint?: string | null;
    /** Shown in place of the hint when the field is invalid. */
    error?: string | null;
    optional?: boolean;
    class?: string;
    children: Snippet;
  } = $props();

  const describedBy = $derived(
    error !== null ? `${htmlFor}-error` : hint !== null ? `${htmlFor}-hint` : undefined
  );
</script>

<div class="flex min-w-0 flex-col gap-2 {className}">
  <Label
    for={htmlFor}
    class="text-sm font-medium text-foreground"
  >
    {label}
    {#if optional}
      <span class="font-normal text-muted-foreground">(optional)</span>
    {/if}
  </Label>

  <!--
    The control is supplied by the caller, so the described-by id is published on a wrapping slot the
    caller can reference. Rendered as a plain div so a `<select>` or a `<textarea>` drops in unchanged.
  -->
  <div class="min-w-0" data-described-by={describedBy}>
    {@render children()}
  </div>

  {#if error !== null}
    <p id="{htmlFor}-error" class="text-xs text-destructive">{error}</p>
  {:else if hint !== null}
    <p id="{htmlFor}-hint" class="text-xs text-muted-foreground">{hint}</p>
  {/if}
</div>
