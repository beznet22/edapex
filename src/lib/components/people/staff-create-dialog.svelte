<script lang="ts">
  import { Button } from "$lib/components/ui/button";
  import { Input } from "$lib/components/ui/input";
  import DialogShell from "./dialog-shell.svelte";
  import FormField from "./form-field.svelte";
  import PeopleSelect from "./people-select.svelte";
  import type { StaffOptions } from "$lib/server/people/people-types";

  type StaffFormValue = {
    firstName: string;
    lastName: string;
    email: string;
    mobile: string;
    designationId: string;
    departmentId: string;
    roleId: string;
    genderId: string;
    qualification: string;
    experience: string;
  };

  let {
    open = $bindable(false),
    options,
    pending = false,
    error = null,
    onsubmit,
  }: {
    open?: boolean;
    options: StaffOptions;
    pending?: boolean;
    error?: string | null;
    onsubmit: (fields: FormData) => void;
  } = $props();

  const EMPTY: StaffFormValue = {
    firstName: "",
    lastName: "",
    email: "",
    mobile: "",
    designationId: "",
    departmentId: "",
    roleId: "",
    genderId: "",
    qualification: "",
    experience: "",
  };

  let form = $state<StaffFormValue>({ ...EMPTY });

  function toOptions(
    rows: { id: number; name: string | null }[],
    fallback: string
  ): { value: string; label: string }[] {
    return rows.map((row) => ({
      value: String(row.id),
      label: row.name ?? `${fallback} ${row.id}`,
    }));
  }

  const designationOptions = $derived(toOptions(options.designations, "Designation"));
  const departmentOptions = $derived(toOptions(options.departments, "Department"));
  const roleOptions = $derived(toOptions(options.roles, "Role"));
  const genderOptions = $derived(toOptions(options.genders, "Gender"));

  $effect(() => {
    if (open) form = { ...EMPTY };
  });

  function submit(): void {
    const payload = new FormData();
    for (const [key, value] of Object.entries(form)) payload.set(key, value);
    onsubmit(payload);
  }

  function field<K extends keyof StaffFormValue>(key: K, value: string): void {
    form[key] = value;
  }
</script>

<DialogShell
  bind:open
  title="Add staff"
  description="Creates the staff record and a login. The temporary password is shown once."
>
  {#if error}
    <p class="rounded-lg border border-destructive/40 bg-destructive/10 p-3 text-sm text-destructive">
      {error}
    </p>
  {/if}

  <form
    id="staff-create-form"
    class="grid gap-4 sm:grid-cols-2"
    onsubmit={(event) => {
      event.preventDefault();
      submit();
    }}
  >
<FormField label="First name" for="staff-first-name">
          <Input
          id="staff-first-name"
          value={form.firstName}
          oninput={(event) => field("firstName", event.currentTarget.value)}
          autocomplete="given-name"
          required
        />
        </FormField>
      <FormField label="Last name" for="staff-last-name">
          <Input
          id="staff-last-name"
          value={form.lastName}
          oninput={(event) => field("lastName", event.currentTarget.value)}
          autocomplete="family-name"
          required
        />
        </FormField>
      <FormField label="Email" for="staff-email">
          <Input
          id="staff-email"
          type="email"
          value={form.email}
          oninput={(event) => field("email", event.currentTarget.value)}
          autocomplete="email"
          required
        />
        </FormField>
      <FormField label="Mobile" for="staff-mobile">
          <Input
          id="staff-mobile"
          type="tel"
          value={form.mobile}
          oninput={(event) => field("mobile", event.currentTarget.value)}
          autocomplete="tel"
        />
        </FormField>
      <FormField label="Designation" for="staff-designation">
          <PeopleSelect
          id="staff-designation"
          ariaLabel="Designation"
          value={form.designationId}
          options={designationOptions}
          placeholder="Select designation"
          onchange={(next) => field("designationId", next)}
        />
        </FormField>
      <FormField label="Department" for="staff-department">
          <PeopleSelect
          id="staff-department"
          ariaLabel="Department"
          value={form.departmentId}
          options={departmentOptions}
          placeholder="Select department"
          onchange={(next) => field("departmentId", next)}
        />
        </FormField>
      <FormField label="Role" for="staff-role">
          <PeopleSelect
          id="staff-role"
          ariaLabel="Role"
          value={form.roleId}
          options={roleOptions}
          placeholder="Select role"
          onchange={(next) => field("roleId", next)}
        />
        </FormField>
      <FormField label="Gender" for="staff-gender">
          <PeopleSelect
          id="staff-gender"
          ariaLabel="Gender"
          value={form.genderId}
          options={genderOptions}
          placeholder="Select gender"
          onchange={(next) => field("genderId", next)}
        />
        </FormField>
      <FormField label="Qualification" for="staff-qualification">
          <Input
          id="staff-qualification"
          value={form.qualification}
          oninput={(event) => field("qualification", event.currentTarget.value)}
        />
        </FormField>
      <FormField label="Experience" for="staff-experience">
          <Input
          id="staff-experience"
          value={form.experience}
          oninput={(event) => field("experience", event.currentTarget.value)}
        />
        </FormField>
  </form>

  {#snippet footer()}
    <Button type="submit" form="staff-create-form" disabled={pending}>
      {pending ? "Creating…" : "Create staff"}
    </Button>
  {/snippet}
</DialogShell>
