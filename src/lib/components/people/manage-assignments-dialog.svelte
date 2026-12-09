<script lang="ts">
  import { invalidateAll } from "$app/navigation";
  import { toast } from "svelte-sonner";
  import DialogShell from "./dialog-shell.svelte";
  import FormField from "./form-field.svelte";
  import { Button } from "$lib/components/ui/button";
  import PeopleSelect from "./people-select.svelte";
  import ClassSubjectStep from "./class-subject-step.svelte";
  import AssignTeacherStep from "./assign-teacher-step.svelte";
  import ConflictPanel from "./conflict-panel.svelte";
  import {
    numberField,
    submitPeopleAction,
  } from "./people-action-response";
  import type {
    ClassOption,
    ConflictGroup,
    OfferingRow,
    StaffDirectoryRow,
    SubjectOption,
  } from "$lib/server/people/people-types";

  type AssignmentConfig = {
    enabled: boolean;
    subjects: SubjectOption[];
    classes: ClassOption[];
    conflicts: ConflictGroup[];
    offeringCount: number;
    teachers: Pick<StaffDirectoryRow, "id" | "fullName" | "firstName" | "lastName">[];
  };

  let {
    open = $bindable(false),
    presetTeacherId = null,
    initialStep = "subjects",
  }: {
    open?: boolean;
    presetTeacherId?: number | null;
    initialStep?: "subjects" | "teacher" | "conflicts";
  } = $props();

  let step = $state<"subjects" | "teacher" | "conflicts">("subjects");
  let config = $state<AssignmentConfig | null>(null);
  let loading = $state(false);
  let error = $state<string | null>(null);
  let pending = $state(false);

  let selectedClass = $state<ClassOption | null>(null);
  let selectedSubjects = $state<number[]>([]);

  let offerings = $state<OfferingRow[]>([]);
  let offeringsBusy = $state(false);
  let selectedOfferings = $state<number[]>([]);
  let teacherId = $state<number>(0);
  let creatingClass = $state(false);
  let createClassError = $state<string | null>(null);
  let subjectPending = $state(false);
  let subjectError = $state<string | null>(null);
  let unassigningId = $state<number | null>(null);
  /**
   * Subjects already held by someone else, returned by the server when a plain assign is refused.
   * Non-empty means the admin has to decide, per subject, whether to take it over.
   */
  let blockedAssignments = $state<
    { offeringId: number; subjectName: string | null; teacherId: number | null; teacherName: string | null }[]
  >([]);

  async function loadConfig(): Promise<void> {
    loading = true;
    error = null;
    try {
      const response = await fetch("/people/assignments");
      if (!response.ok) {
        error = "Could not load the assignment configuration";
        return;
      }
      config = (await response.json()) as AssignmentConfig;
      if (presetTeacherId && presetTeacherId > 0) {
        teacherId = presetTeacherId;
        step = "teacher";
        const first = config.classes[0];
        if (first) await selectClass(first);
      }
    } catch {
      error = "Could not load the assignment configuration";
    } finally {
      loading = false;
    }
  }

  async function selectClass(option: ClassOption): Promise<void> {
    selectedClass = option;
    selectedOfferings = [];
    blockedAssignments = [];
    offeringsBusy = true;
    try {
      const params = new URLSearchParams({
        classId: String(option.classId),
        sectionId: String(option.sectionId),
      });
      const response = await fetch(`/people/offerings?${params.toString()}`);
      if (!response.ok) {
        error = "Could not load the class subjects";
        offerings = [];
        return;
      }
      offerings = (await response.json()) as OfferingRow[];
    } catch {
      error = "Could not load the class subjects";
      offerings = [];
    } finally {
      offeringsBusy = false;
    }
  }

  $effect(() => {
    if (open) {
      step = initialStep;
      selectedClass = null;
      selectedSubjects = [];
      offerings = [];
      selectedOfferings = [];
      blockedAssignments = [];
      teacherId = presetTeacherId ?? 0;
      void loadConfig();
    }
  });

  async function post(
    action: string,
    fields: Record<string, string>
  ): Promise<{ ok: boolean; body: Record<string, unknown> }> {
    pending = true;
    error = null;
    try {
      const payload = new FormData();
      for (const [key, value] of Object.entries(fields)) payload.set(key, value);
      const reply = await submitPeopleAction(action, payload);
      if (reply.kind !== "success") {
        error = reply.error;
        return { ok: false, body: {} };
      }
      await invalidateAll();
      return { ok: true, body: reply.data };
    } finally {
      pending = false;
    }
  }

  /**
   * Create a class, then reload the configuration and select it.
   *
   * The config fetch is what repopulates the class dropdown; selecting the new class immediately is
   * the behaviour the admin expects, since they just made it to add subjects to it.
   */
  /**
   * Add or rename a subject for this year.
   *
   * Same two actions the teacher's onboarding uses — the subject catalogue is one list for the whole
   * school-year, and both surfaces must be able to correct it. An admin sees the same duplicate-code
   * refusal a teacher does.
   */
  async function createSubject(payload: { subjectName: string; subjectCode: string }): Promise<void> {
    subjectPending = true;
    subjectError = null;
    try {
      const form = new FormData();
      form.set("subjectName", payload.subjectName);
      form.set("subjectCode", payload.subjectCode);
      const reply = await submitPeopleAction("?/createSubject", form);
      if (reply.kind !== "success") {
        subjectError = reply.error;
        return;
      }
      toast.success(`${payload.subjectName} added`);
      await loadConfig();
      const subjectId = numberField(reply.data, "subjectId");
      // Tick what was just created — the reason to add a subject here is to assign it.
      if (subjectId !== null && !selectedSubjects.includes(subjectId)) {
        selectedSubjects = [...selectedSubjects, subjectId];
      }
    } catch {
      subjectError = "Could not add the subject";
    } finally {
      subjectPending = false;
    }
  }

  async function updateSubject(payload: {
    subjectId: number;
    subjectName: string;
    subjectCode: string;
  }): Promise<void> {
    subjectPending = true;
    subjectError = null;
    try {
      const form = new FormData();
      form.set("subjectId", String(payload.subjectId));
      form.set("subjectName", payload.subjectName);
      form.set("subjectCode", payload.subjectCode);
      const reply = await submitPeopleAction("?/updateSubject", form);
      if (reply.kind !== "success") {
        subjectError = reply.error;
        return;
      }
      const affected = numberField(reply.data, "affectedClasses");
      toast.success(
        affected !== null && affected > 0
          ? `${payload.subjectName} updated — used by ${affected} class${affected === 1 ? "" : "es"} this year`
          : `${payload.subjectName} updated`
      );
      await loadConfig();
    } catch {
      subjectError = "Could not update the subject";
    } finally {
      subjectPending = false;
    }
  }

  async function createClass(payload: { className: string; sectionCount: number }): Promise<void> {
    creatingClass = true;
    createClassError = null;
    try {
      const form = new FormData();
      form.set("className", payload.className);
      form.set("sectionCount", String(payload.sectionCount));
      const reply = await submitPeopleAction("?/createClass", form);
      if (reply.kind !== "success") {
        createClassError = reply.error;
        return;
      }
      const classId = numberField(reply.data, "classId");
      const created = reply.data.created === true;
      const added = Array.isArray(reply.data.added)
        ? (reply.data.added as string[]).join(", ")
        : "";
      /**
       * "Already exists" was the whole message before, even when the call had just added the section
       * the admin was missing — so the one case this form now fixes looked like a refusal.
       */
      toast.success(
        created
          ? `${payload.className} created`
          : added !== ""
            ? `${payload.className}: added section ${added}`
            : `${payload.className} already exists with those sections`
      );

      await loadConfig();
      const match = config?.classes.find((option) => option.classId === classId);
      if (match) await selectClass(match);
    } catch {
      createClassError = "Could not create the class";
    } finally {
      creatingClass = false;
    }
  }

  async function createOfferings(): Promise<void> {
    if (!selectedClass) return;
    const result = await post("?/createOfferings", {
      classId: String(selectedClass.classId),
      sectionId: String(selectedClass.sectionId),
      subjectIds: selectedSubjects.join(","),
    });
    if (!result.ok) return;
    toast.success(
      `Created ${numberField(result.body, "created")}, reactivated ${numberField(result.body, "reactivated")}, skipped ${numberField(result.body, "skipped")}`
    );
    await selectClass(selectedClass);
    step = "teacher";
  }

  /**
   * Clear a teacher from one class subject.
   *
   * The offering survives — this is not a delete. See `clearOfferingTeacher`: deactivating would
   * remove the subject from the class, which is a different intent.
   */
  async function unassignTeacher(offering: OfferingRow): Promise<void> {
    unassigningId = offering.id;
    error = null;
    try {
      const form = new FormData();
      form.set("offeringId", String(offering.id));
      const reply = await submitPeopleAction("?/unassignTeacher", form);
      if (reply.kind !== "success") {
        error = reply.error;
        return;
      }
      await invalidateAll();
      toast.success(
        `Unassigned ${offering.subjectName ?? "subject"} from ${offering.teacherName ?? "the teacher"}`
      );
      if (selectedClass) await selectClass(selectedClass);
    } catch {
      error = "Could not unassign the teacher";
    } finally {
      unassigningId = null;
    }
  }

  /**
   * Assign the selected class subjects to one teacher.
   *
   * `confirmReplace` is set only from the conflict panel. It is safe to send **all** the selected
   * offerings with it: `replace` only affects rows whose teacher is someone else, and those are
   * exactly the rows the panel named. The uncontested ones have no teacher, so it changes nothing
   * for them.
   *
   * Sending only the contested ids instead would be wrong — `assignOfferingTeacher` throws *before*
   * writing, inside one transaction, so the first attempt assigned nothing at all, free subjects
   * included.
   */
  async function assignTeacher(confirmReplace = false): Promise<void> {
    if (!selectedClass || teacherId <= 0 || selectedOfferings.length === 0) return;

    pending = true;
    error = null;
    try {
      const payload = new FormData();
      payload.set("offeringIds", selectedOfferings.join(","));
      payload.set("teacherId", String(teacherId));
      payload.set("replace", confirmReplace ? "true" : "false");
      const reply = await submitPeopleAction("?/assignTeacher", payload);

      if (reply.kind === "failure" && reply.conflicts !== undefined && reply.conflicts.length > 0) {
        blockedAssignments = reply.conflicts;
        return;
      }
      if (reply.kind !== "success") {
        error = reply.error;
        return;
      }

      blockedAssignments = [];
      await invalidateAll();
      toast.success(`Updated ${numberField(reply.data, "updated")} class subjects`);
      if (selectedClass) await selectClass(selectedClass);
    } catch {
      error = "Could not assign the teacher";
    } finally {
      pending = false;
    }
  }

  function teacherLabel(teacher: {
    id: number;
    fullName: string | null;
    firstName: string | null;
    lastName: string | null;
  }): string {
    if (teacher.fullName) return teacher.fullName;
    const name = `${teacher.firstName ?? ""} ${teacher.lastName ?? ""}`.trim();
    return name || `Teacher ${teacher.id}`;
  }

  const teacherOptions = $derived(
    config
      ? config.teachers.map((teacher) => ({
          value: String(teacher.id),
          label: teacherLabel(teacher),
        }))
      : []
  );

  const className = $derived(
    config
      ? Object.fromEntries(
          config.classes.map((option) => [
            `${option.classId}:${option.sectionId}`,
            `${option.className ?? "Class"} · ${option.sectionName ?? "Section"}`,
          ])
        )
      : {}
  );
</script>

<DialogShell
  bind:open
  title="Manage assignments"
  description="Create class subjects, then assign one teacher. Replacement needs confirmation."
  width="2xl"
>

    <div class="-mx-1 flex gap-1 overflow-x-auto px-1 pb-1 scrollbar-hide">
      {#each [["subjects", "Class subjects"], ["teacher", "Assign teacher"], ["conflicts", "Conflicts"]] as [key, label]}
        <Button
          variant={step === key ? "default" : "ghost"}
          size="sm"
          aria-current={step === key ? "step" : undefined}
          class="shrink-0 rounded-full text-xs font-bold"
          onclick={() => (step = key as typeof step)}
        >
          {label}
        </Button>
      {/each}
    </div>

    {#if error}
      <p class="rounded-lg border border-border bg-destructive/10 p-3 text-sm text-destructive">
        {error}
      </p>
    {/if}

    {#if loading || !config}
      <p class="rounded-lg border border-border bg-muted/40 p-3 text-xs text-muted-foreground">
        Loading…
      </p>
    {:else if step === "subjects"}
      <ClassSubjectStep
        classes={config.classes}
        subjects={config.subjects}
        {selectedClass}
        selectedSubjects={selectedSubjects}
        onclass={selectClass}
        onsubject={(ids) => (selectedSubjects = ids)}
        oncreateclass={(payload) => void createClass(payload)}
        creating={creatingClass}
        createError={createClassError}
        oncreatesubject={(payload) => void createSubject(payload)}
        onupdatesubject={(payload) => void updateSubject(payload)}
        {subjectPending}
        {subjectError}
      />

    {:else if step === "teacher"}
      <AssignTeacherStep
        {offerings}
        isBusy={offeringsBusy}
        selected={selectedOfferings}
        onselect={(ids) => (selectedOfferings = ids)}
        onunassign={(offering) => void unassignTeacher(offering)}
        unassigning={unassigningId}
      />
      <FormField label="Teacher" for="assignment-teacher">
        <PeopleSelect
          id="assignment-teacher"
          ariaLabel="Teacher"
          value={teacherId > 0 ? String(teacherId) : ""}
          options={teacherOptions}
          placeholder="Select a teacher"
          onchange={(next) => (teacherId = Number(next))}
        />
      </FormField>

      {#if blockedAssignments.length > 0}
        <!--
          Naming the subject and the teacher, instead of a "replace an existing teacher" checkbox.
          The admin's question is "do I take THIS from THEM", which a single boolean cannot express —
          and the only way to answer it is to see whose it is.
        -->
        <div class="rounded-lg border border-destructive/40 bg-destructive/5 p-3">
          <p class="text-xs font-semibold uppercase tracking-wide text-destructive">
            Already taught by someone else
          </p>
          <ul class="mt-2 space-y-1 text-sm">
            {#each blockedAssignments as conflict (conflict.offeringId)}
              <li class="flex flex-wrap items-center justify-between gap-2">
                <span class="min-w-0 truncate text-foreground">
                  {conflict.subjectName ?? "Subject"}
                </span>
                <span class="text-xs text-muted-foreground">
                  {conflict.teacherName ?? `Teacher ${conflict.teacherId ?? "?"}`}
                </span>
              </li>
            {/each}
          </ul>
          <p class="mt-2 text-xs text-muted-foreground">
            Confirming moves {blockedAssignments.length === 1 ? "it" : "them"} to the teacher chosen
            above. The previous teacher loses {blockedAssignments.length === 1 ? "it" : "them"}.
          </p>
        </div>
      {/if}

    {:else if step === "conflicts"}
      <ConflictPanel conflicts={config.conflicts} labels={className} />
    {/if}

  {#snippet footer()}
    {#if step === "subjects"}
      <Button
        type="button"
        disabled={pending || !selectedClass || selectedSubjects.length === 0}
        onclick={createOfferings}
      >
        {pending ? "Working…" : "Create class subjects"}
      </Button>
    {:else if step === "teacher"}
      <Button
        type="button"
        variant={blockedAssignments.length > 0 ? "destructive" : "default"}
        disabled={pending || teacherId <= 0 || selectedOfferings.length === 0}
        onclick={() => void assignTeacher(blockedAssignments.length > 0)}
      >
        {#if pending}
          Working…
        {:else if blockedAssignments.length > 0}
          Take over {blockedAssignments.length} subject{blockedAssignments.length === 1 ? "" : "s"}
        {:else}
          Assign teacher
        {/if}
      </Button>
    {/if}
  {/snippet}
</DialogShell>
