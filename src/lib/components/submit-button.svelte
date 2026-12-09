<script lang="ts">
  import type { Snippet } from "svelte";
  import { Button } from "./ui/button";
  import { Loader } from "./prompt-kit/loader";
  import { cn } from "$lib/utils/shadcn.js";

  /**
   * Primary submit control with a visible busy state.
   *
   * The previous version faded the label to `opacity-0` and drew a `border-primary` spinner on top.
   * On a primary-filled button that spinner is primary-on-primary — invisible — so the whole control
   * went blank and read as broken rather than busy. This keeps the label in place, dimmed, and puts
   * the spinner beside it in the button's own foreground colour, so both the action and the state
   * stay legible.
   */
  let {
    pending,
    success,
    class: className,
    children,
  }: { pending: boolean; success: boolean; class?: string; children: Snippet } = $props();
</script>

<Button
  type="submit"
  disabled={pending || success}
  aria-busy={pending}
  class={cn("relative w-full transition-all duration-300", className)}
>
  {#if pending}
    <!-- `border-current` overrides the loader's default `border-primary`, which disappears against
         a primary background. -->
    <Loader variant="circular" size="sm" class="mr-2 border-current text-current" />
  {/if}
  <span class={cn(pending && "opacity-80")}>
    {@render children()}
  </span>
  <output aria-live="polite" class="sr-only">
    {pending ? "Working" : success ? "Done" : ""}
  </output>
</Button>
