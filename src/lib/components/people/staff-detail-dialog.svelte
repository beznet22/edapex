<script lang="ts">
  import { Button } from "$lib/components/ui/button";
  import * as DropdownMenu from "$lib/components/ui/dropdown-menu";
  import EllipsisVertical from "@lucide/svelte/icons/ellipsis-vertical";
  import { Input } from "$lib/components/ui/input";
  import DialogShell from "./dialog-shell.svelte";
  import FormField from "./form-field.svelte";
  import * as Avatar from "$lib/components/ui/avatar";
  import { initials } from "$lib/people/people-display";
  import type { StaffDirectoryRow } from "$lib/server/people/people-types";

  type EditFields = {
    firstName: string;
    lastName: string;
    email: string;
    mobile: string;
    qualification: string;
    experience: string;
  };

  let {
    open = $bindable(false),
    staff = null,
    pending = false,
    error = null,
    photoUrl = null,
    uploading = false,
    onsave,
    onremove,
    onphoto,
    onmanage,
    onadmin,
    onresetpassword,
    onunassign,
    isAdmin = false,
    isSelf = false,
  }: {
    open?: boolean;
    staff?: StaffDirectoryRow | null;
    pending?: boolean;
    error?: string | null;
    photoUrl?: string | null;
    uploading?: boolean;
    onsave: (form: FormData) => void;
    onremove: (form: FormData) => void;
    /** Reset the login to the shared default. Admin-only; omitted for anyone else. */
    onresetpassword?: () => void;
    /** Release every class and subject this staff member holds. Admin-only. */
    onunassign?: () => void;
    onphoto: (file: File) => void;
    onmanage?: () => void;
    /** Toggle administrator rights. Admin-only; the parent decides whether to pass this. */
    onadmin?: () => void;
    /** Whether this staff member currently holds admin rights. */
    isAdmin?: boolean;
    /** True when this is the signed-in user — self-demotion is blocked. */
    isSelf?: boolean;
  } = $props();

  /** A permission drop needs a second click; a grant does not. */
  let confirmingAdmin = $state(false);

  let form = $state<EditFields>({
    firstName: "",
    lastName: "",
    email: "",
    mobile: "",
    qualification: "",
    experience: "",
  });
  let fileInput = $state<HTMLInputElement | null>(null);

  $effect(() => {
    if (open && staff) {
      form = {
        firstName: staff.firstName ?? "",
        lastName: staff.lastName ?? "",
        email: staff.email ?? "",
        mobile: staff.mobile ?? "",
        qualification: "",
        experience: "",
      };
    }
  });

  function submit(): void {
    if (!staff) return;
    const payload = new FormData();
    payload.set("staffId", String(staff.id));
    payload.set("firstName", form.firstName);
    payload.set("lastName", form.lastName);
    payload.set("email", form.email);
    payload.set("mobile", form.mobile);
    payload.set("qualification", form.qualification);
    payload.set("experience", form.experience);
    onsave(payload);
  }

  function remove(): void {
    if (!staff) return;
    const payload = new FormData();
    payload.set("staffId", String(staff.id));
    onremove(payload);
  }

  function handleFile(event: Event): void {
    const target = event.currentTarget;
    if (!(target instanceof HTMLInputElement)) return;
    const file = target.files?.[0];
    if (file) onphoto(file);
  }

  const displayPhoto = $derived(photoUrl ?? staff?.staffPhoto ?? null);
</script>

<DialogShell
  bind:open
  title={staff
    ? (staff.fullName ?? `${staff.firstName ?? ""} ${staff.lastName ?? ""}`.trim())
    : "Staff"}
  description={staff?.designation ?? staff?.department ?? null}
>
  {#if error}
    <p class="rounded-lg border border-destructive/40 bg-destructive/10 p-3 text-sm text-destructive">
      {error}
    </p>
  {/if}

  {#if staff}
    <!--
      Identity: photo first, because it is how a person is recognised in a list of 90 staff. The
      actions menu lives at the end of this row rather than in the header — in the header it sat
      beside the close button, and two controls in one corner read as one confusing control.
    -->
    <div class="flex items-center gap-3">
      <Avatar.Root class="size-14 rounded-full">
        {#if displayPhoto}
          <Avatar.Image src={displayPhoto} alt="" class="size-full object-cover" />
        {/if}
        <Avatar.Fallback class="bg-muted text-sm font-semibold text-muted-foreground">
          {initials(staff.fullName)}
        </Avatar.Fallback>
      </Avatar.Root>
      <div class="flex min-w-0 flex-col gap-1">
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={uploading}
          onclick={() => fileInput?.click()}
        >
          {uploading ? "Uploading…" : "Change photo"}
        </Button>
        <p class="text-xs text-muted-foreground">JPEG, PNG or WebP, up to 5 MB</p>
      </div>
      <input
        bind:this={fileInput}
        type="file"
        accept="image/jpeg,image/png,image/webp"
        class="hidden"
        onchange={handleFile}
      />

      <div class="ms-auto shrink-0">
        {#if onmanage || onadmin || (staff && staff.active)}
          <DropdownMenu.Root>
            <DropdownMenu.Trigger>
              {#snippet child({ props })}
                <Button
                  {...props}
                  type="button"
                  variant="ghost"
                  size="icon"
                  class="size-9"
                  aria-label="Staff actions"
                  title="Staff actions"
                >
                  <EllipsisVertical class="size-4" />
                </Button>
              {/snippet}
            </DropdownMenu.Trigger>
            <DropdownMenu.Content align="end" class="w-56">
              {#if onmanage}
                <DropdownMenu.Item onclick={onmanage}>Manage classes</DropdownMenu.Item>
              {/if}
              {#if onadmin}
                <DropdownMenu.Item
                  disabled={pending || (isAdmin && isSelf)}
                  onclick={() => (isAdmin ? (confirmingAdmin = true) : onadmin?.())}
                >
                  {isAdmin ? "Remove admin" : "Make admin"}
                </DropdownMenu.Item>
              {/if}
              {#if onadmin && confirmingAdmin}
                <DropdownMenu.Item onclick={() => { confirmingAdmin = false; onadmin?.(); }}>
                  Confirm remove admin
                </DropdownMenu.Item>
              {/if}
              {#if onunassign}
                <DropdownMenu.Separator />
                <!--
                  All-or-nothing, and the label says so: onboarding only reopens when a teacher holds
                  no assignments, so clearing one subject would leave them exactly as stuck.
                -->
                <DropdownMenu.Item disabled={pending} onclick={onunassign}>
                  Unassign from all classes
                </DropdownMenu.Item>
              {/if}
              {#if onresetpassword}
                <DropdownMenu.Separator />
                <!--
                  The recovery path for "this email already exists but they cannot sign in". Small
                  and out of the way: it is a repair, not part of editing a person.
                -->
                <DropdownMenu.Item
                  disabled={pending || !staff?.userId}
                  onclick={onresetpassword}
                >
                  Reset password
                </DropdownMenu.Item>
              {/if}
              {#if staff && staff.active}
                <DropdownMenu.Separator />
                <!--
                  A menu closes on click, so a two-step confirm inside it makes the second step
                  unreachable. Removing is one labelled action; the record survives and can be
                  re-created.
                -->
                <DropdownMenu.Item class="text-destructive" disabled={pending} onclick={remove}>
                  Remove from staff
                </DropdownMenu.Item>
              {/if}
            </DropdownMenu.Content>
          </DropdownMenu.Root>
        {/if}
      </div>
    </div>

    <form
      id="staff-edit-form"
      class="grid gap-4 sm:grid-cols-2"
      onsubmit={(event) => {
        event.preventDefault();
        submit();
      }}
    >
      <FormField label="First name" for="staff-edit-first-name">
        <Input
          id="staff-edit-first-name"
          value={form.firstName}
          oninput={(event) => (form.firstName = event.currentTarget.value)}
        />
      </FormField>
      <FormField label="Last name" for="staff-edit-last-name">
        <Input
          id="staff-edit-last-name"
          value={form.lastName}
          oninput={(event) => (form.lastName = event.currentTarget.value)}
        />
      </FormField>
      <FormField label="Email" for="staff-edit-email">
        <Input
          id="staff-edit-email"
          type="email"
          value={form.email}
          oninput={(event) => (form.email = event.currentTarget.value)}
        />
      </FormField>
      <FormField label="Mobile" for="staff-edit-mobile">
        <Input
          id="staff-edit-mobile"
          type="tel"
          value={form.mobile}
          oninput={(event) => (form.mobile = event.currentTarget.value)}
        />
      </FormField>
      <FormField label="Qualification" for="staff-edit-qualification" optional>
        <Input
          id="staff-edit-qualification"
          value={form.qualification}
          oninput={(event) => (form.qualification = event.currentTarget.value)}
        />
      </FormField>
      <FormField label="Experience" for="staff-edit-experience" optional>
        <Input
          id="staff-edit-experience"
          value={form.experience}
          oninput={(event) => (form.experience = event.currentTarget.value)}
        />
      </FormField>
    </form>

    {#if !staff.active}
      <p class="rounded-lg border border-border bg-muted/40 p-3 text-xs text-muted-foreground">
        This person is removed and can be restored by re-creating their record. Nothing was deleted.
      </p>
    {/if}
  {/if}

  {#snippet footer()}
    <!--
      Administrative actions live behind a menu, not beside Save.
      Six buttons in one row is what made the old footer overflow at 650px and stack six deep on a
      phone. Destructive and rarely-used actions are separated from the two a person actually presses.
    -->
    <!-- Cancel is omitted on purpose: the X in the header closes the dialog, and a second Close
         button at the bottom was two ways to do one thing. -->
    <Button type="submit" form="staff-edit-form" disabled={pending}>
      {pending ? "Saving…" : "Save changes"}
    </Button>
  {/snippet}
</DialogShell>
