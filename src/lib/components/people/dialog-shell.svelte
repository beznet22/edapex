<script lang="ts">
  import type { Snippet } from "svelte";
  import { Dialog as DialogPrimitive } from "bits-ui";
  import * as Dialog from "$lib/components/ui/dialog";

  /**
   * The shared shell for every People dialog.
   *
   * Why it exists: the dialogs each passed `DIALOG_CONTENT`, a hand-written class string with
   * `p-4 pt-12` — 48px of top padding invented to dodge the close button, which is what produced the
   * dead band above every title and the cramped body below it. shadcn's own `Dialog.Content` already
   * handles the close button; the override was fighting it.
   *
   * This wrapper lets the primitive do its job and only declares what is genuinely project-specific:
   * a scrollable body with a sticky footer, so a long form never hides its Save button.
   */
  let {
    open = $bindable(false),
    title,
    description = null,
    /** `lg` (32rem) fits a form; `2xl` is for table-like content such as assignments. */
    width = "lg",
    /** Removes the max height, for short confirmations that should hug their content. */
    compact = false,
    /** Passed to the primitive — lets a caller block dismissal during a long write. */
    onInteractOutside,
    onEscapeKeydown,
    /**
     * Hides the corner close button.
     *
     * Needed for a dialog that genuinely must be answered — a forced password change, for instance.
     * Blocking an outside click while leaving a close button is theatre: the one control a person
     * reaches for would still dismiss it.
     */
    dismissible = true,
    footer,
    children,
  }: {
    open?: boolean;
    title: string;
    description?: string | null;
    width?: "lg" | "2xl";
    compact?: boolean;
    onInteractOutside?: DialogPrimitive.ContentProps["onInteractOutside"];
    onEscapeKeydown?: DialogPrimitive.ContentProps["onEscapeKeydown"];
    dismissible?: boolean;
    footer?: Snippet;
    children: Snippet;
  } = $props();
</script>

<!--
  `escapeKeydownBehavior` / `interactOutsideBehavior` are set from `dismissible` because bits-ui does
  not let `onEscapeKeydown` cancel a close: its escape layer invokes the handler only *after*
  deciding the behaviour is `close`, and ignores `preventDefault`. Verified against
  `use-escape-layer.svelte.js` — Escape dismissed the forced-password dialog even with the handler
  attached. `ignore` is the supported refusal, so a dialog that must be answered declares it here.
-->
<Dialog.Root bind:open>
  <Dialog.Content
    class="flex max-h-[min(90dvh,44rem)] w-full flex-col gap-0 overflow-hidden p-0 {width === '2xl'
      ? 'sm:max-w-2xl'
      : 'sm:max-w-lg'}"
    {onInteractOutside}
    {onEscapeKeydown}
    showCloseButton={dismissible}
    escapeKeydownBehavior={dismissible ? "close" : "ignore"}
    interactOutsideBehavior={dismissible ? "close" : "ignore"}
  >
    <!--
      Padding lives on the three regions, not the content box, so the body scrolls while the header and
      footer stay put. `pe-12` clears the close button without the old fixed `pt-12`, which pushed the
      title down and left a dead band.

      No divider under the header: a line between a title and the content that belongs to it is a box
      inside a box. The actions menu sits in the body, so the close button owns this corner.
    -->
    <Dialog.Header class="shrink-0 px-4 pe-12 pt-5 pb-2 text-start sm:px-6">
      <Dialog.Title class="text-base font-semibold">{title}</Dialog.Title>
      {#if description}
        <Dialog.Description class="text-sm text-muted-foreground">{description}</Dialog.Description>
      {/if}
    </Dialog.Header>

    <div
      class="min-h-0 flex-1 overflow-y-auto overflow-x-hidden px-4 pb-4 pt-2 sm:px-6 {compact
        ? ''
        : 'space-y-4'}"
    >
      {@render children()}
    </div>

    {#if footer}
      <!--
        Flat footer: no rule and no tinted strip. The body is `flex-1 min-h-0 overflow-y-auto` and this
        is `shrink-0`, so the body is clipped at its own bounds and content never paints underneath —
        an edge here was decoration, not a scroll affordance. `pt-1` keeps the buttons off the last
        field without rebuilding the bar that made these dialogs look dated.
      -->
      <Dialog.Footer
        class="shrink-0 flex-col-reverse gap-2 px-4 pb-4 pt-1 sm:flex-row sm:justify-end sm:px-6"
      >
        {@render footer()}
      </Dialog.Footer>
    {/if}
  </Dialog.Content>
</Dialog.Root>
