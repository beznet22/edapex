<script lang="ts">
  import * as Dialog from "$lib/components/ui/dialog";
  import { Button } from "$lib/components/ui/button";
  import { Input } from "$lib/components/ui/input";
  import { Label } from "$lib/components/ui/label";
  import PeopleSelect from "./people-select.svelte";
  import SiblingPicker, { type SiblingSearchRow } from "./sibling-picker.svelte";
  import DialogShell from "./dialog-shell.svelte";
  import FormField from "./form-field.svelte";
  import IntakePaste from "./intake-paste.svelte";
  import IntakeTemplatePanel from "./intake-template-panel.svelte";
  import {
    STUDENT_TEMPLATE_FIELDS,
    renderStudentExample,
    renderStudentTemplate,
  } from "$lib/people/intake/intake-templates";
  import { submitPeopleAction } from "./people-action-response";
  import type { ClassOption } from "$lib/server/people/people-types";
  import type {
    IntakeResolution,
    StudentIntake,
  } from "$lib/server/people/intake/intake-schema";

  type StudentPreview = {
    raw: StudentIntake;
    class: IntakeResolution<{ classId: number; sectionId: number }>;
    category: IntakeResolution<number>;
    gender: IntakeResolution<number>;
    guardianRelation: "father" | "mother" | "other";
    errors: string[];
  };

  type StudentOptions = {
    classes: ClassOption[];
    genders: { id: number; name: string | null }[];
    categories: { id: number; name: string | null }[];
  };

  type CreatedStudent = {
    studentId: number | null;
    studentPassword: string | null;
    parentPassword: string | null;
  };

  let {
    open = $bindable(false),
    oncreated,
  }: {
    open?: boolean;
    oncreated?: () => void;
  } = $props();

  const EMPTY = {
    classValue: "",
    admissionNo: "",
    firstName: "",
    lastName: "",
    email: "",
    mobile: "",
    dateOfBirth: "",
    genderId: "",
    categoryId: "",
    guardianRelation: "other",
    guardiansName: "",
    guardiansEmail: "",
    guardiansMobile: "",
  };

  let form = $state({ ...EMPTY });
  let options = $state<StudentOptions>({ classes: [], genders: [], categories: [] });
  let optionsLoading = $state(false);
  let pending = $state(false);
  let error = $state<string | null>(null);
  let created = $state<CreatedStudent | null>(null);
  let sibling = $state<SiblingSearchRow | null>(null);

  /**
   * Paste → confirm, the same two steps as Add staff.
   *
   * The admission form is pasted far more often than it is typed — the clerk has the message open
   * already — so the fields are filled from the text and then confirmed. `manual` skips straight to
   * the form, which is also what `Enter details manually` does.
   */
  let step = $state<"paste" | "confirm">("paste");
  let reading = $state(false);
  let readError = $state<string | null>(null);
  let preview = $state<StudentPreview | null>(null);

  const classOptions = $derived(
    options.classes.map((option) => ({
      value: `${option.classId}:${option.sectionId}`,
      label: `${option.className ?? "Class"} · ${option.sectionName ?? "Section"}`,
    }))
  );
  const genderOptions = $derived(
    options.genders.map((option) => ({
      value: String(option.id),
      label: option.name ?? `Gender ${option.id}`,
    }))
  );
  const categoryOptions = $derived(
    options.categories.map((option) => ({
      value: String(option.id),
      label: option.name ?? `Category ${option.id}`,
    }))
  );
  const relationOptions = [
    { value: "father", label: "Father" },
    { value: "mother", label: "Mother" },
    { value: "other", label: "Other" },
  ];

  async function loadOptions(): Promise<void> {
    optionsLoading = true;
    try {
      const response = await fetch("/people/student-options");
      if (response.ok) options = (await response.json()) as StudentOptions;
      else error = "Could not load classes and options";
    } catch {
      error = "Could not load classes and options";
    } finally {
      optionsLoading = false;
    }
  }

  $effect(() => {
    if (open) {
      form = { ...EMPTY };
      sibling = null;
      created = null;
      error = null;
      step = "paste";
      readError = null;
      preview = null;
      void loadOptions();
    }
  });

  function selectSibling(row: SiblingSearchRow | null): void {
    sibling = row;
    if (row) {
      form.guardiansName = row.guardianName ?? form.guardiansName;
      form.guardiansEmail = row.guardianEmail ?? form.guardiansEmail;
      form.guardiansMobile = row.guardianMobile ?? form.guardiansMobile;
    }
  }

  function field(key: keyof typeof EMPTY, value: string): void {
    form[key] = value;
  }

  const prefillId = (resolution: IntakeResolution<number>): string =>
    resolution.kind === "resolved" ? String(resolution.value) : "";

  function applyPreview(next: StudentPreview): void {
    form = {
      ...EMPTY,
      firstName: next.raw.firstName,
      lastName: next.raw.lastName,
      genderId: prefillId(next.gender),
      categoryId: prefillId(next.category),
      guardianRelation: next.guardianRelation,
      guardiansName: next.raw.guardianName,
      guardiansEmail: next.raw.guardianEmail,
      guardiansMobile: next.raw.guardianPhone,
      classValue:
        next.class.kind === "resolved"
          ? `${next.class.value.classId}:${next.class.value.sectionId}`
          : "",
    };
    preview = next;
    step = "confirm";
  }

  async function read(text: string): Promise<void> {
    reading = true;
    readError = null;
    try {
      const response = await fetch("/api/people/intake/student", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ text }),
      });
      const body = (await response.json()) as {
        ok?: boolean;
        preview?: StudentPreview;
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

  async function submit(): Promise<void> {
    if (!form.classValue) {
      error = "Select a class and section";
      return;
    }
    const [classId, sectionId] = form.classValue.split(":");
    pending = true;
    error = null;
    try {
      const payload = new FormData();
      payload.set("classId", classId);
      payload.set("sectionId", sectionId);
      for (const [key, value] of Object.entries(form)) {
        if (key === "classValue") continue;
        payload.set(key, value);
      }
      payload.set(
        "siblingAdmissionNo",
        sibling?.admissionNo ? String(sibling.admissionNo) : ""
      );
      const reply = await submitPeopleAction("?/createStudent", payload);
      if (reply.kind !== "success") {
        error = reply.error;
        return;
      }
      created = {
        studentId:
          typeof reply.data.studentId === "number" ? reply.data.studentId : null,
        studentPassword:
          typeof reply.data.studentPassword === "string"
            ? reply.data.studentPassword
            : null,
        parentPassword:
          typeof reply.data.parentPassword === "string"
            ? reply.data.parentPassword
            : null,
      };
      oncreated?.();
    } finally {
      pending = false;
    }
  }
</script>

<DialogShell
  bind:open
  title="Add student"
  description={created
    ? "The pupil is admitted. Passwords are shown once."
    : step === "paste"
      ? "Paste the admission form. The details are read and shown for you to confirm."
      : "Check the details, then create the student, their login and the parent record."}
  width="2xl"
>

    {#if created}
      <div class="space-y-3">
        <p class="rounded-lg border border-border bg-muted/40 p-3 text-sm text-foreground">
          Student created. The passwords below are shown once — share them securely.
        </p>
        {#if created.studentPassword}
          <p class="text-sm text-foreground">
            Student password:
            <span class="font-mono font-semibold">{created.studentPassword}</span>
          </p>
        {/if}
        {#if created.parentPassword}
          <p class="text-sm text-foreground">
            New parent password:
            <span class="font-mono font-semibold">{created.parentPassword}</span>
          </p>
        {:else}
          <p class="text-xs text-muted-foreground">
            Linked to an existing parent; no new parent login was created.
          </p>
        {/if}
      </div>
    {:else if step === "paste"}
      <IntakeTemplatePanel
        fields={STUDENT_TEMPLATE_FIELDS}
        template={renderStudentTemplate()}
        example={renderStudentExample()}
      />

      <IntakePaste
        placeholder={`Paste the whole form, for example:\n\n📋 New Student Admission Form\nfirstName: John\nlastName: Doe\ngender: Male\ncategory: LOWER BASIC\nguardianRelation: Father\nguardianName: Austin Edor\nguardianPhone: +2348096041250\nguardianEmail: edoraustin@yahoo.com\nassignedClass: @class LOWERBASIC 2 B`}
        submitLabel="Read form"
        pending={reading}
        error={readError}
        onsubmit={read}
      />

      <div class="flex justify-center pt-1">
        <Button
          variant="link"
          size="sm"
          onclick={() => {
            preview = null;
            step = "confirm";
          }}
          class="text-muted-foreground"
        >
          Enter details manually instead
        </Button>
      </div>
    {:else}
      {#if error}
        <p class="rounded-lg border border-border bg-destructive/10 p-3 text-sm text-destructive">
          {error}
        </p>
      {/if}
      {#if optionsLoading}
        <p class="rounded-lg border border-border bg-muted/40 p-3 text-xs text-muted-foreground">
          Loading classes…
        </p>
      {:else}
        <form
          class="grid gap-3 sm:grid-cols-2"
          onsubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
        >
          <FormField label="Class and section" for="new-student-class" class="sm:col-span-2">
            <PeopleSelect
              id="new-student-class"
              ariaLabel="Class and section"
              value={form.classValue}
              options={classOptions}
              placeholder="Select a class"
              onchange={(next) => field("classValue", next)}
            />
          </FormField>

          <FormField label="First name" for="new-student-first">
            <Input
              id="new-student-first"
              value={form.firstName}
              oninput={(event) => field("firstName", event.currentTarget.value)}
              required
            />
          </FormField>
          <FormField label="Last name" for="new-student-last">
            <Input
              id="new-student-last"
              value={form.lastName}
              oninput={(event) => field("lastName", event.currentTarget.value)}
              required
            />
          </FormField>
          <FormField label="Student email" for="new-student-email">
            <Input
              id="new-student-email"
              type="email"
              value={form.email}
              oninput={(event) => field("email", event.currentTarget.value)}
            />
          </FormField>
          <FormField label="Student mobile" for="new-student-mobile">
            <Input
              id="new-student-mobile"
              type="tel"
              value={form.mobile}
              oninput={(event) => field("mobile", event.currentTarget.value)}
            />
          </FormField>
          <FormField label="Date of birth" for="new-student-dob">
            <Input
              id="new-student-dob"
              type="date"
              value={form.dateOfBirth}
              oninput={(event) => field("dateOfBirth", event.currentTarget.value)}
            />
          </FormField>
          <FormField label="Admission no (blank = auto)" for="new-student-admission">
            <Input
              id="new-student-admission"
              type="number"
              min="1"
              value={form.admissionNo}
              oninput={(event) => field("admissionNo", event.currentTarget.value)}
            />
          </FormField>
          <FormField label="Gender" for="new-student-gender">
            <PeopleSelect
              id="new-student-gender"
              ariaLabel="Gender"
              value={form.genderId}
              options={genderOptions}
              placeholder="Select gender"
              onchange={(next) => field("genderId", next)}
            />
          </FormField>
          <FormField label="Category" for="new-student-category">
            <PeopleSelect
              id="new-student-category"
              ariaLabel="Category"
              value={form.categoryId}
              options={categoryOptions}
              placeholder="Select category"
              onchange={(next) => field("categoryId", next)}
            />
          </FormField>

          <div class="sm:col-span-2">
            <SiblingPicker selected={sibling} onselect={selectSibling} />
          </div>

          <FormField label="Guardian relation" for="new-student-relation">
            <PeopleSelect
              id="new-student-relation"
              ariaLabel="Guardian relation"
              value={form.guardianRelation}
              options={relationOptions}
              onchange={(next) => field("guardianRelation", next)}
            />
          </FormField>
          <FormField label="Guardian name" for="new-student-guardian-name">
            <Input
              id="new-student-guardian-name"
              value={form.guardiansName}
              oninput={(event) => field("guardiansName", event.currentTarget.value)}
              required
            />
          </FormField>
          <FormField label="Guardian email" for="new-student-guardian-email">
            <Input
              id="new-student-guardian-email"
              type="email"
              value={form.guardiansEmail}
              oninput={(event) => field("guardiansEmail", event.currentTarget.value)}
              required
            />
          </FormField>
          <FormField label="Guardian mobile" for="new-student-guardian-mobile">
            <Input
              id="new-student-guardian-mobile"
              type="tel"
              value={form.guardiansMobile}
              oninput={(event) => field("guardiansMobile", event.currentTarget.value)}
            />
          </FormField>

          {#if sibling}
            <p class="rounded-lg border border-border bg-muted/40 p-3 text-xs text-muted-foreground sm:col-span-2">
              The sibling's existing parent is reused. Guardian edits above are not applied to that
              parent record.
            </p>
          {/if}
        </form>
      {/if}
    {/if}

  {#snippet footer()}
    {#if created}
      <Button type="button" onclick={() => (open = false)}>Done</Button>
    {:else if step === "paste"}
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
      <Button type="submit" form="student-create-form" disabled={pending}>
        {pending ? "Creating…" : "Create student"}
      </Button>
    {/if}
  {/snippet}
</DialogShell>
