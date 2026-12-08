<script lang="ts">
  import { Button } from "$lib/components/ui/button";
  import { Input } from "$lib/components/ui/input";
  import DialogShell from "./dialog-shell.svelte";
  import FormField from "./form-field.svelte";
  import PeopleSelect from "./people-select.svelte";
  import IntakePaste from "./intake-paste.svelte";
  import IntakeTemplatePanel from "./intake-template-panel.svelte";
  import {
    STAFF_TEMPLATE_FIELDS,
    renderStaffExample,
    renderStaffTemplate,
  } from "$lib/people/intake/intake-templates";
  import type { StaffOptions } from "$lib/server/people/people-types";
  import type { IntakeResolution, StaffIntake } from "$lib/server/people/intake/intake-schema";

  /**
   * Add staff — paste a registration form, confirm what was read, create.
   *
   * This replaced a ten-field form. The admin already has the details as a pasted message, so the
   * form asked them to retype what they were about to copy. Now the message goes in whole and the
   * model fills the fields.
   *
   * The confirm step is not optional. The model reads names, and a name that matched nothing comes
   * back as an unresolved field with the real options attached — the admin picks, and only then is
   * `Create staff` enabled. That is the same review gate the marks scanner uses: a model mistake can
   * reach the screen, never the database.
   *
   * Manual entry is still reachable: `Enter details manually` starts the same confirm step with
   * every field blank, so nothing is lost when a form is not to hand.
   */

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

  type StaffPreview = {
    raw: StaffIntake;
    designation: IntakeResolution<number>;
    department: IntakeResolution<number>;
    role: IntakeResolution<number>;
    gender: IntakeResolution<number>;
    errors: string[];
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

  let step = $state<"paste" | "confirm">("paste");
  let useDefaultPassword = $state(false);
  let form = $state<StaffFormValue>({ ...EMPTY });
  let pasted = $state("");
  let reading = $state(false);
  let readError = $state<string | null>(null);
  let preview = $state<StaffPreview | null>(null);

  $effect(() => {
    if (open) {
      step = "paste";
      form = { ...EMPTY };
      useDefaultPassword = false;
      pasted = "";
      readError = null;
      preview = null;
    }
  });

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

  /** A resolved field pre-fills; an unresolved one stays blank so the select shows its prompt. */
  function prefill(resolution: IntakeResolution<number>): string {
    return resolution.kind === "resolved" ? String(resolution.value) : "";
  }

  function applyPreview(next: StaffPreview): void {
    form = {
      firstName: next.raw.firstName,
      lastName: next.raw.lastName,
      email: next.raw.email,
      mobile: next.raw.mobile,
      designationId: prefill(next.designation),
      departmentId: prefill(next.department),
      roleId: prefill(next.role),
      genderId: prefill(next.gender),
      qualification: next.raw.qualification,
      experience: next.raw.experience,
    };
    preview = next;
    step = "confirm";
  }

  async function read(text: string): Promise<void> {
    reading = true;
    readError = null;
    pasted = text;
    try {
      const response = await fetch("/api/people/intake/staff", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ text }),
      });
      const body = (await response.json()) as {
        ok?: boolean;
        preview?: StaffPreview;
        error?: string;
      };
      if (!response.ok || !body.ok || !body.preview) {
        readError = body.error ?? "Could not read that form";
        return;
      }
      applyPreview(body.preview);
    } catch {
      readError = "Could not reach the server. Check the connection and try again.";
    } finally {
      reading = false;
    }
  }

  function startManual(): void {
    preview = null;
    step = "confirm";
  }

  /**
   * A field the model could not resolve is blocking until the admin sets it. The select is the
   * only way to fix it, so the state is derived from the form rather than from whether a preview
   * exists — manual entry has no preview at all.
   */
  type UnresolvedField = {
    label: string;
    resolution: IntakeResolution<number>;
    field: keyof StaffFormValue;
  };

  const unresolvedLabels = $derived.by((): UnresolvedField[] => {
    if (!preview) return [];
    const items: UnresolvedField[] = [
      { label: "Designation", resolution: preview.designation, field: "designationId" },
      { label: "Department", resolution: preview.department, field: "departmentId" },
      { label: "Gender", resolution: preview.gender, field: "genderId" },
    ];
    return items.filter(
      (item) => item.resolution.kind === "unresolved" && form[item.field] === ""
    );
  });

  const blockers = $derived.by(() => {
    const list: string[] = [];
    if (form.firstName.trim() === "") list.push("First name is required");
    if (form.lastName.trim() === "") list.push("Last name is required");
    if (form.email.trim() === "") list.push("Email is required");
    for (const item of unresolvedLabels) {
      list.push(`${item.label}: ${item.resolution.kind === "unresolved" ? item.resolution.reason : ""}`);
    }
    return list;
  });

  const canCreate = $derived(blockers.length === 0 && !pending);

  function submit(): void {
    if (!canCreate) return;
    const payload = new FormData();
    for (const [key, value] of Object.entries(form)) payload.set(key, value);
    if (useDefaultPassword) payload.set("useDefaultPassword", "on");
    onsubmit(payload);
  }

  function field<K extends keyof StaffFormValue>(key: K, value: string): void {
    form[key] = value;
  }

  /** Candidate suggestions for a field the model could not resolve. */
  function candidatesFor(resolution: IntakeResolution<number>): string[] {
    return resolution.kind === "unresolved" ? resolution.candidates : [];
  }
</script>

<DialogShell
  bind:open
  title="Add staff"
  description={step === "paste"
    ? "Paste the registration form. The details are read and shown for you to confirm."
    : "Check the details, then create the record. The temporary password is shown once."}
  width="2xl"
>
  {#if error}
    <div class="rounded-lg border border-destructive/40 bg-destructive/10 p-3 text-sm text-destructive">
      <p class="text-pretty">{error}</p>
      {#if error.includes("already exists")}
        <!--
          The dead end an admin actually hits: the account is real, so creation is refused, but the
          person cannot sign in and there is no way forward from here. The repair needs the staff row,
          which this dialog does not have, so it points at the one screen that does.
        -->
        <p class="mt-1.5 text-pretty text-xs">
          That account already exists. If they cannot sign in, find them in the staff list and use
          <span class="font-medium">Reset password</span> from their actions menu.
        </p>
      {/if}
    </div>
  {/if}

  {#if step === "paste"}
    <IntakeTemplatePanel
      fields={STAFF_TEMPLATE_FIELDS}
      template={renderStaffTemplate()}
      example={renderStaffExample()}
    />

    <IntakePaste
      placeholder={`Paste the whole form, for example:\n\n📋 New Staff Registration Form\n* First Name: John Doe\n* Last Name: Emmanuel\n* Email: doejohn@gmail.com\n* Phone: 08096041250\n* Qualification (Optional):\n* Experience (Optional):\n* Gender: Male\n* Department: Academic\n* Designation: Class Teacher\n* Role: Teacher`}
      submitLabel="Read form"
      pending={reading}
      error={readError}
      onsubmit={read}
    />

    <div class="flex justify-center pt-1">
      <Button variant="link" size="sm" onclick={startManual} class="text-muted-foreground">
        Enter details manually instead
      </Button>
    </div>
  {:else}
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
      <FormField
        label="Email"
        for="staff-email"
        error={form.email.trim() === "" ? "Required — this is the login" : null}
      >
        <Input
          id="staff-email"
          type="email"
          value={form.email}
          oninput={(event) => field("email", event.currentTarget.value)}
          autocomplete="email"
          required
        />
      </FormField>
      <FormField label="Mobile" for="staff-mobile" optional>
        <Input
          id="staff-mobile"
          type="tel"
          value={form.mobile}
          oninput={(event) => field("mobile", event.currentTarget.value)}
          autocomplete="tel"
        />
      </FormField>

      <FormField
        label="Designation"
        for="staff-designation"
        error={preview && form.designationId === "" && preview.designation.kind === "unresolved"
          ? preview.designation.reason
          : null}
        hint={preview && form.designationId === "" && preview.designation.kind === "unresolved"
          ? `Did you mean: ${candidatesFor(preview.designation).join(", ") || "—"}`
          : null}
      >
        <PeopleSelect
          id="staff-designation"
          ariaLabel="Designation"
          value={form.designationId}
          options={designationOptions}
          placeholder="Select designation"
          onchange={(next) => field("designationId", next)}
        />
      </FormField>
      <FormField
        label="Department"
        for="staff-department"
        error={preview && form.departmentId === "" && preview.department.kind === "unresolved"
          ? preview.department.reason
          : null}
        hint={preview && form.departmentId === "" && preview.department.kind === "unresolved"
          ? `Did you mean: ${candidatesFor(preview.department).join(", ") || "—"}`
          : null}
      >
        <PeopleSelect
          id="staff-department"
          ariaLabel="Department"
          value={form.departmentId}
          options={departmentOptions}
          placeholder="Select department"
          onchange={(next) => field("departmentId", next)}
        />
      </FormField>
      <FormField label="Role" for="staff-role" optional>
        <PeopleSelect
          id="staff-role"
          ariaLabel="Role"
          value={form.roleId}
          options={roleOptions}
          placeholder="Select role"
          onchange={(next) => field("roleId", next)}
        />
      </FormField>
      <FormField
        label="Gender"
        for="staff-gender"
        error={preview && form.genderId === "" && preview.gender.kind === "unresolved"
          ? preview.gender.reason
          : null}
      >
        <PeopleSelect
          id="staff-gender"
          ariaLabel="Gender"
          value={form.genderId}
          options={genderOptions}
          placeholder="Select gender"
          onchange={(next) => field("genderId", next)}
        />
      </FormField>
      <FormField label="Qualification" for="staff-qualification" optional>
        <Input
          id="staff-qualification"
          value={form.qualification}
          oninput={(event) => field("qualification", event.currentTarget.value)}
        />
      </FormField>
      <FormField label="Experience" for="staff-experience" optional>
        <Input
          id="staff-experience"
          value={form.experience}
          oninput={(event) => field("experience", event.currentTarget.value)}
        />
      </FormField>

      <!--
        Opt-in shortcut. A random password is the default because one shared default across every
        new account means a single leak opens all of them. When it is used, the account is flagged
        and the teacher is made to choose their own password at next sign-in.
      -->
      <label
        class="flex min-h-11 cursor-pointer items-start gap-2.5 rounded-xl border border-border bg-card p-3 sm:col-span-2"
      >
        <input
          type="checkbox"
          class="mt-0.5 size-4 shrink-0"
          checked={useDefaultPassword}
          onchange={(event) => (useDefaultPassword = event.currentTarget.checked)}
        />
        <span class="min-w-0">
          <span class="block text-sm font-medium text-foreground">Use the default password</span>
          <span class="block text-pretty text-xs text-muted-foreground">
            Sets it to <span class="font-mono font-medium">123456</span>. The staff member must change
            it the next time they sign in. Leave unticked for a random password.
          </span>
        </span>
      </label>
    </form>

    {#if blockers.length > 0}
      <div class="rounded-lg border border-border bg-muted/40 p-3">
        <p class="text-xs font-medium text-foreground">Before this can be created</p>
        <ul class="mt-1 list-disc pl-4 text-xs text-muted-foreground">
          {#each blockers as blocker (blocker)}
            <li>{blocker}</li>
          {/each}
        </ul>
      </div>
    {/if}
  {/if}

  {#snippet footer()}
    {#if step === "paste"}
      <Button type="button" variant="outline" onclick={() => (open = false)}>Cancel</Button>
    {:else}
      <Button
        type="button"
        variant="ghost"
        onclick={() => (step = "paste")}
        disabled={pending}
      >
        Back to paste
      </Button>
      <Button type="submit" form="staff-create-form" disabled={!canCreate}>
        {pending ? "Creating…" : "Create staff"}
      </Button>
    {/if}
  {/snippet}
</DialogShell>
