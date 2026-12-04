<script lang="ts">
  import { Button } from "$lib/components/ui/button";
  import { Input } from "$lib/components/ui/input";
  import DialogShell from "./dialog-shell.svelte";
  import FormField from "./form-field.svelte";
  import type { ParentDirectoryRow } from "$lib/server/people/people-types";

  let {
    open = $bindable(false),
    parent = null,
    pending = false,
    error = null,
    onsave,
  }: {
    open?: boolean;
    parent?: ParentDirectoryRow | null;
    pending?: boolean;
    error?: string | null;
    onsave: (form: FormData) => void;
  } = $props();

  let email = $state("");
  let mobile = $state("");

  $effect(() => {
    if (open && parent) {
      email = parent.email ?? "";
      mobile = parent.phone ?? "";
    }
  });

  function submit(): void {
    if (!parent) return;
    const payload = new FormData();
    payload.set("parentId", String(parent.id));
    payload.set("guardianEmail", email);
    payload.set("guardianMobile", mobile);
    onsave(payload);
  }
</script>

<DialogShell
  bind:open
  title={parent?.name ?? "Parent"}
  description="Contact details only. Accounts and logins are not changed from this page."
>
  {#if error}
    <p class="rounded-lg border border-destructive/40 bg-destructive/10 p-3 text-sm text-destructive">
      {error}
    </p>
  {/if}

  <form
    id="parent-edit-form"
    class="grid gap-4"
    onsubmit={(event) => {
      event.preventDefault();
      submit();
    }}
  >
    <FormField label="Email" for="parent-email">
      <Input
        id="parent-email"
        type="email"
        value={email}
        oninput={(event) => (email = event.currentTarget.value)}
        maxlength={200}
        autocomplete="email"
      />
    </FormField>
    <FormField label="Mobile" for="parent-mobile">
      <Input
        id="parent-mobile"
        type="tel"
        value={mobile}
        oninput={(event) => (mobile = event.currentTarget.value)}
        maxlength={200}
        autocomplete="tel"
      />
    </FormField>

    <p class="rounded-lg border border-border bg-muted/40 p-3 text-xs text-muted-foreground">
      Clearing a field removes that contact detail. Duplicate emails are allowed and keep the
      Duplicate badge.
    </p>
  </form>

  {#snippet footer()}
    <Button type="submit" form="parent-edit-form" disabled={pending}>
      {pending ? "Saving…" : "Save contact"}
    </Button>
  {/snippet}
</DialogShell>
