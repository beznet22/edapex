<script lang="ts">
  import { Button } from "$lib/components/ui/button";
  import { Input } from "$lib/components/ui/input";
  import { updatePassword } from "$lib/api/auth.remote";
  import { toast } from "svelte-sonner";
  import DialogShell from "./people/dialog-shell.svelte";
  import FormField from "./people/form-field.svelte";

  /**
   * Change your own password.
   *
   * This lived inside the chat onboarding modal, which existed to pick a class on first login. When
   * onboarding moved to `/people` the password field would have gone with it — it was the only place
   * in the app that offered one, so it is extracted here rather than quietly lost.
   */
  let {
    open = $bindable(false),
    /**
     * When true the dialog cannot be dismissed without setting a password.
     *
     * Used for a staff account created with a password somebody else chose — the admin knows it, so
     * the teacher must replace it before using the app. Every escape (outside click, Escape, the
     * close button) is blocked rather than merely discouraged, because a prompt that can be waved
     * away is a prompt that will be.
     */
    required = false,
  }: { open?: boolean; required?: boolean } = $props();

  let password = $state("");
  let confirm = $state("");
  let pending = $state(false);
  let error = $state<string | null>(null);

  const MIN_LENGTH = 6;

  $effect(() => {
    if (open) {
      password = "";
      confirm = "";
      error = null;
    }
  });

  async function submit(): Promise<void> {
    error = null;

    if (password.length < MIN_LENGTH) {
      error = `Use at least ${MIN_LENGTH} characters.`;
      return;
    }
    if (password !== confirm) {
      error = "The two passwords do not match.";
      return;
    }

    pending = true;
    try {
      const result = await updatePassword({ password });
      if (!result.success) {
        error = result.message || "Could not update the password.";
        return;
      }
      toast.success("Password updated.");
      open = false;
    } catch {
      error = "Could not update the password. Try again.";
    } finally {
      pending = false;
    }
  }
</script>

<DialogShell
  bind:open
  title={required ? "Choose your password" : "Change password"}
  description={required
    ? "Your account was created with a temporary password. Set your own to continue."
    : "The new password is used the next time you sign in."}
  compact
  onInteractOutside={required ? (event) => event.preventDefault() : undefined}
  onEscapeKeydown={required ? (event) => event.preventDefault() : undefined}
  dismissible={!required}
>
  {#if error}
    <p class="rounded-lg border border-destructive/40 bg-destructive/10 p-3 text-sm text-destructive">
      {error}
    </p>
  {/if}

  <form
    id="change-password-form"
    class="grid gap-4"
    onsubmit={(event) => {
      event.preventDefault();
      void submit();
    }}
  >
    <FormField label="New password" for="current-new-password" hint="At least 6 characters.">
      <Input
        id="current-new-password"
        type="password"
        autocomplete="new-password"
        bind:value={password}
      />
    </FormField>
    <FormField label="Confirm new password" for="current-confirm-password">
      <Input
        id="current-confirm-password"
        type="password"
        autocomplete="new-password"
        bind:value={confirm}
      />
    </FormField>
  </form>

  {#snippet footer()}
    <Button type="submit" form="change-password-form" disabled={pending}>
      {pending ? "Saving…" : "Update password"}
    </Button>
  {/snippet}
</DialogShell>
