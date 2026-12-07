<script lang="ts">
  import { Button } from "$lib/components/ui/button";
  import { Textarea } from "$lib/components/ui/textarea";
  import { Spinner } from "$lib/components/ui/spinner";
  import ClipboardPaste from "@lucide/svelte/icons/clipboard-paste";
  import AlertCircle from "@lucide/svelte/icons/circle-alert";

  /**
   * The paste box, shared by Add staff and Add student.
   *
   * The flow it replaces was a ten-field form for a record the admin already has in front of them
   * as a pasted WhatsApp message. Both dialogs now take that message verbatim, hand it to the model
   * once, and show what was understood.
   *
   * `onsubmit` returns whether it worked, so the box keeps the text after a failure — losing a
   * pasted form because the provider hiccuped would be worse than the failure itself.
   */
  let {
    placeholder,
    hint = null,
    submitLabel,
    pending = false,
    error = null,
    onsubmit,
  }: {
    placeholder: string;
    hint?: string | null;
    submitLabel: string;
    pending?: boolean;
    error?: string | null;
    onsubmit: (text: string) => void;
  } = $props();

  let text = $state("");
  let submitting = $state(false);

  const canSubmit = $derived(text.trim() !== "" && !pending && !submitting);

  async function submit(): Promise<void> {
    if (!canSubmit) return;
    submitting = true;
    try {
      await onsubmit(text);
    } finally {
      submitting = false;
    }
  }
</script>

<div class="flex min-w-0 flex-col gap-3">
  {#if error}
    <div
      class="flex items-start gap-2 rounded-lg border border-destructive/40 bg-destructive/10 p-3 text-sm text-destructive"
      role="alert"
    >
      <AlertCircle class="mt-0.5 size-4 shrink-0" />
      <p class="min-w-0 text-pretty">{error}</p>
    </div>
  {/if}

  <Textarea
    bind:value={text}
    {placeholder}
    rows={12}
    disabled={pending || submitting}
    class="min-h-56 resize-y font-mono text-xs leading-relaxed"
    aria-label="Paste the registration form"
    onkeydown={(event) => {
      if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
        event.preventDefault();
        void submit();
      }
    }}
  />

  <div class="flex min-w-0 flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
    <p class="min-w-0 text-pretty text-xs text-muted-foreground">
      {hint ?? "Nothing is saved until you confirm the details on the next screen."}
    </p>
    <Button
      type="button"
      onclick={submit}
      disabled={!canSubmit}
      class="min-h-11 shrink-0 sm:min-h-9"
    >
      {#if pending || submitting}
        <Spinner class="size-4" />
        <span class="ms-2">Reading…</span>
      {:else}
        <ClipboardPaste class="size-4" />
        <span class="ms-2">{submitLabel}</span>
      {/if}
    </Button>
  </div>
</div>
