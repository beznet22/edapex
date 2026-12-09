<script lang="ts">
  import { untrack } from "svelte";
  import * as Dialog from "$lib/components/ui/dialog";
  import { Button } from "$lib/components/ui/button";
  import { Input } from "$lib/components/ui/input";
  import { Label } from "$lib/components/ui/label";
  import PeopleSelect from "./people-select.svelte";
  import ParentPicker from "./parent-picker.svelte";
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
  import type { ParentCandidate } from "$lib/server/repository/student.repo";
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

  /**
   * What the admission page hands over when a clerk clicks Admit.
   *
   * `line` identifies the register row so the modal can say where the data came from. The rest is
   * the resolved register row: names, DOB, guardian details, and the sibling the export already
   * matched on guardian email. `siblingAdmissionNo` matters most — dropping it would let
   * `createStudentIfNotExists` re-resolve the parent by email alone, and 58 guardian emails in this
   * school cover more than one parent record.
   */
  export type StudentPrefill = {
    line: number;
    firstName: string;
    lastName: string;
    dateOfBirth: string | null;
    genderId: number | null;
    categoryId: number | null;
    classValue: string | null;
    guardianRelation: "father" | "mother" | "other";
    guardianName: string;
    guardianEmail: string;
    guardianPhone: string;
    siblingAdmissionNo: number | null;
    siblingNames: string;
    registerClass: string;
    /** Set when the export flagged this row as naming someone already enrolled. */
    existingPupil: boolean;
    /** Parent records already on the guardian email, so the picker opens populated. */
    parentCandidates: ParentCandidate[];
  };

  let {
    open = $bindable(false),
    oncreated,
    prefill = null,
  }: {
    open?: boolean;
    /** Called after a successful write, with enough detail for the host page to name the pupil. */
    oncreated?: (summary: { fullName: string; studentId: number | null }) => void;
    prefill?: StudentPrefill | null;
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
  /**
   * Parent resolution.
   *
   * `parentChoice` is the admin's decision, not a guess: a `sm_parents` id, or `"new"`. When the
   * guardian email matches several records nothing is preselected, because picking one for them is
   * exactly the silent guess this replaced.
   */
  let parentCandidates = $state<ParentCandidate[]>([]);
  let parentChoice = $state("");
  let parentLoading = $state(false);
  /** The email the candidate list was fetched for, so a keystroke does not refetch per character. */
  let lookedUpEmail = $state("");
  let lookupTimer: ReturnType<typeof setTimeout> | null = null;
  /**
   * Monotonic request id.
   *
   * Responses can land out of order when the email is edited mid-flight; without this an older
   * lookup for a different address could overwrite a newer one and the picker would list the wrong
   * family's parents — the failure this whole surface exists to prevent.
   */
  let lookupSeq = 0;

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

  /**
   * A pupil already on file with this name.
   *
   * Refused by the action until confirmed. Shown here with the found pupil named, so the clerk is
   * deciding about a specific child rather than acknowledging a generic error.
   */
  let clash = $state<{ fullName: string; admissionNo: number | null } | null>(null);
  let confirmedDistinct = $state(false);
  /** The register row's sibling link, kept separately because it is not a form field. */
  let siblingAdmissionNo = $state<string>("");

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

  /**
   * Reset whenever the dialog opens — **tracked on `open` and `prefill` only.**
   *
   * The body writes `parentCandidates` and then reads it a few lines later to decide the
   * preselection. In Svelte 5 a read inside an effect is a dependency, so the effect subscribed to
   * a value it also assigned: every run allocated a fresh `[]`, which re-triggered the effect, which
   * allocated another. That is an unbounded loop, and it froze the browser the moment Admit opened
   * this dialog from the admission page.
   *
   * `untrack` keeps the initialisation out of the dependency graph, so the reset happens exactly
   * once per open.
   */
  $effect(() => {
    const isOpen = open;
    const seed = prefill;
    if (!isOpen) return;

    untrack(() => {
      form = { ...EMPTY };
      created = null;
      error = null;
      step = "paste";
      readError = null;
      preview = null;
      clash = null;
      confirmedDistinct = false;
      siblingAdmissionNo = "";
      parentCandidates = [];
      parentChoice = "";
      lookedUpEmail = "";
      void loadOptions();

    /**
     * Coming from the admission page, the row already holds everything the paste step would
     * extract — so it opens straight on the confirm step with the fields filled. The clerk still
     * reviews and can edit every value; nothing is written until they press the button.
     */
      if (seed) {
        form = {
          ...EMPTY,
          firstName: seed.firstName,
          lastName: seed.lastName,
          dateOfBirth: seed.dateOfBirth ?? "",
          genderId: seed.genderId === null ? "" : String(seed.genderId),
          categoryId: seed.categoryId === null ? "" : String(seed.categoryId),
          classValue: seed.classValue ?? "",
          guardianRelation: seed.guardianRelation,
          guardiansName: seed.guardianName,
          guardiansEmail: seed.guardianEmail,
          guardiansMobile: seed.guardianPhone,
          admissionNo: "",
        };
        siblingAdmissionNo =
          seed.siblingAdmissionNo === null ? "" : String(seed.siblingAdmissionNo);
        clash = seed.existingPupil
          ? { fullName: `${seed.lastName} ${seed.firstName}`.toUpperCase(), admissionNo: null }
          : null;
        step = "confirm";

        /**
         * The register row already carries the candidates, so the picker is populated without a
         * round trip. The clerk should not have to retype the email they just imported to
         * discover that three families share it.
         */
        parentCandidates = seed.parentCandidates;
        lookedUpEmail = seed.guardianEmail;
        if (seed.parentCandidates.length === 1) {
          parentChoice = String(seed.parentCandidates[0].parentId);
        } else if (seed.parentCandidates.length === 0) {
          parentChoice = "new";
        } else {
          parentChoice = "";
        }
      }
    });
  });

  /**
   * Look up every parent record on this guardian email.
   *
   * Debounced because the field is typed into directly in the manual flow. The list is what lets an
   * admin see that an email belongs to two families before creating a third.
   */
  function scheduleParentLookup(email: string): void {
    if (lookupTimer !== null) clearTimeout(lookupTimer);
    if (email.trim() === "") {
      parentCandidates = [];
      parentChoice = "";
      lookedUpEmail = "";
      return;
    }
    lookupTimer = setTimeout(() => void loadParentCandidates(email), 350);
  }

  async function loadParentCandidates(email: string): Promise<void> {
    const target = email.trim();
    if (target === "" || target === lookedUpEmail) return;

    const seq = ++lookupSeq;
    parentLoading = true;
    try {
      const response = await fetch(
        `/api/people/parents/by-email?email=${encodeURIComponent(target)}`
      );
      // A newer lookup has started; this answer describes an email no longer in the field.
      if (seq !== lookupSeq) return;
      if (!response.ok) return;

      const body = (await response.json()) as { candidates?: ParentCandidate[] };
      if (seq !== lookupSeq) return;

      const found = body.candidates ?? [];
      parentCandidates = found;
      lookedUpEmail = target;

      /**
       * Preselect only when there is nothing to decide: one record, or none at all. Two or more
       * stays blank on purpose — see the picker's note.
       */
      if (found.length === 1) parentChoice = String(found[0].parentId);
      else if (found.length === 0) parentChoice = "new";
      else parentChoice = "";
    } catch {
      if (seq !== lookupSeq) return;
      parentCandidates = [];
    } finally {
      if (seq === lookupSeq) parentLoading = false;
    }
  }

  /** A chosen existing record supplies the guardian details; they are read-only thereafter. */
  const chosenParent = $derived(
    parentCandidates.find((candidate) => String(candidate.parentId) === parentChoice) ?? null
  );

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

    /**
     * The paste path must resolve the parent too.
     *
     * This was missing, and it is the whole reason both entry points share one modal: a pasted form
     * filled the guardian email but left the picker empty, so admitting it would have created a
     * second parent record for a family already on file. Only the CSV path was populated because
     * that prefill carries its candidates.
     */
    void loadParentCandidates(next.raw.guardianEmail);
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

  /**
   * An ambiguous email must be answered, not defaulted.
   *
   * Several parent records on one address is common in this school's data, and silently linking to
   * whichever came back first is how a child ends up on the wrong family.
   */
  const parentBlocks = $derived(
    parentLoading || (parentCandidates.length > 1 && parentChoice === "")
  );

  async function submit(): Promise<void> {
    if (!form.classValue) {
      error = "Select a class and section";
      return;
    }
    if (parentBlocks) {
      error = "Choose which parent record this pupil belongs to";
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
        // The action reads `studentCategoryId`; the form field is `categoryId` for historical
        // reasons. Sending the bare field name made every submit fail with "Select a category".
        payload.set(key === "categoryId" ? "studentCategoryId" : key, value);
      }
      /*
       * The admin's choice, sent explicitly.
       *
       * `parentId` is the authority: the repository links exactly that record and skips its own
       * sibling/email matching. The register's sibling admission number still travels as a hint for
       * the paths without a human, but it never overrides a decision made here.
       */
      if (chosenParent) payload.set("parentId", String(chosenParent.parentId));
      payload.set("siblingAdmissionNo", siblingAdmissionNo);
      if (confirmedDistinct) payload.set("confirmedDistinct", "on");

      const reply = await submitPeopleAction("?/createStudent", payload);
      if (reply.kind !== "success") {
        error = reply.error;
        // The action names the pupil it found; keep it so the clerk can confirm and retry.
        if (reply.kind === "failure" && reply.clash) {
          clash = reply.clash;
          confirmedDistinct = false;
        }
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
      oncreated?.({
        fullName: `${form.firstName} ${form.lastName}`.trim(),
        studentId: created.studentId,
      });
    } finally {
      pending = false;
    }
  }
</script>

<DialogShell
  bind:open
  title={prefill ? `Admit ${prefill.firstName} ${prefill.lastName}`.trim() : "Add student"}
  description={created
    ? "The pupil is admitted. Passwords are shown once."
    : prefill
      ? `From the register, line ${prefill.line}. Check the details, then admit. Nothing is written until you do.`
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

      {#if clash}
        <!--
          A block, not a warning. Admitting a duplicate writes a learner with a fresh admission
          number, and unpicking that is far harder than answering this question.
        -->
        <div class="space-y-2 rounded-lg border border-destructive/40 bg-destructive/10 p-3">
          <p class="text-sm font-medium text-destructive">
            Someone with this name is already enrolled
          </p>
          <p class="text-pretty text-sm text-destructive">
            {clash.fullName}{#if clash.admissionNo} · admission no {clash.admissionNo}{/if}
          </p>
          <label class="flex min-h-11 cursor-pointer items-center gap-2 text-sm text-foreground">
            <input
              type="checkbox"
              checked={confirmedDistinct}
              onchange={(event) => (confirmedDistinct = event.currentTarget.checked)}
            />
            This is a different child
          </label>
        </div>
      {/if}

      {#if optionsLoading}
        <p class="rounded-lg border border-border bg-muted/40 p-3 text-xs text-muted-foreground">
          Loading classes…
        </p>
      {:else}
        <form
          id="student-create-form"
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


          <FormField
            label="Guardian email"
            for="new-student-guardian-email"
            hint="Also used to find an existing parent — siblings share one record."
            class="sm:col-span-2"
          >
            <Input
              id="new-student-guardian-email"
              type="email"
              value={form.guardiansEmail}
              oninput={(event) => {
                field("guardiansEmail", event.currentTarget.value);
                scheduleParentLookup(event.currentTarget.value);
              }}
              autocomplete="email"
              required
            />
          </FormField>

          <div class="sm:col-span-2">
            <ParentPicker
              candidates={parentCandidates}
              loading={parentLoading}
              email={lookedUpEmail}
              bind:value={parentChoice}
              disabled={pending}
            />
          </div>

          <!--
            These fields describe the parent record. When an existing one is chosen they are shown
            read-only, because editing them here would change the record for every sibling on it —
            including children who are not on this screen.
          -->
          <FormField label="Guardian relation" for="new-student-relation">
            <PeopleSelect
              id="new-student-relation"
              ariaLabel="Guardian relation"
              value={form.guardianRelation}
              options={relationOptions}
              disabled={chosenParent !== null}
              onchange={(next) => field("guardianRelation", next)}
            />
          </FormField>
          <FormField label="Guardian name" for="new-student-guardian-name">
            <Input
              id="new-student-guardian-name"
              value={chosenParent ? (chosenParent.guardiansName ?? "") : form.guardiansName}
              oninput={(event) => field("guardiansName", event.currentTarget.value)}
              disabled={chosenParent !== null}
              required
            />
          </FormField>
          <FormField label="Guardian mobile" for="new-student-guardian-mobile">
            <Input
              id="new-student-guardian-mobile"
              type="tel"
              value={chosenParent ? (chosenParent.guardiansMobile ?? "") : form.guardiansMobile}
              oninput={(event) => field("guardiansMobile", event.currentTarget.value)}
              disabled={chosenParent !== null}
            />
          </FormField>
        </form>
      {/if}
    {/if}

  {#snippet footer()}
    {#if created}
      <Button type="button" onclick={() => (open = false)}>Done</Button>
    {:else if step === "paste"}
      <Button type="button" variant="outline" onclick={() => (open = false)}>Cancel</Button>
    {:else}
      {#if !prefill}
        <Button
          type="button"
          variant="ghost"
          onclick={() => (step = "paste")}
          disabled={pending}
        >
          Back to paste
        </Button>
      {/if}
      <Button
        type="submit"
        form="student-create-form"
        disabled={pending || (clash !== null && !confirmedDistinct) || parentBlocks}
      >
        {pending ? "Creating…" : prefill ? "Admit student" : "Create student"}
      </Button>
    {/if}
  {/snippet}
</DialogShell>
