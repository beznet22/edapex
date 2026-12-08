<script lang="ts">
  import { Checkbox } from "$lib/components/ui/checkbox";
  import { Label } from "$lib/components/ui/label";
  import PeopleSelect from "./people-select.svelte";
  import NewClassForm from "./new-class-form.svelte";
  import { Button } from "$lib/components/ui/button";
  import Plus from "@lucide/svelte/icons/plus";
  import Pencil from "@lucide/svelte/icons/pencil";
  import { Input } from "$lib/components/ui/input";
  import type { ClassOption, SubjectOption } from "$lib/server/people/people-types";

  let {
    classes,
    subjects,
    selectedClass,
    selectedSubjects = [],
    onclass,
    onsubject,
    /** When provided, the step can create a new class inline. */
    oncreateclass,
    creating = false,
    createError = null,
    /** When provided, subjects can be added and renamed inline. */
    oncreatesubject,
    onupdatesubject,
    subjectPending = false,
    subjectError = null,
  }: {
    classes: ClassOption[];
    subjects: SubjectOption[];
    selectedClass: ClassOption | null;
    selectedSubjects?: number[];
    onclass: (option: ClassOption) => void;
    onsubject: (subjectIds: number[]) => void;
    /** Omitted for a teacher — only a manager may add a class to the year. */
    oncreateclass?: (payload: { className: string; sectionCount: number }) => void;
    creating?: boolean;
    createError?: string | null;
    /**
     * Add a subject to the catalogue for this year.
     *
     * Omitted when the caller cannot write — the picker still works, it just does not offer the
     * affordance. Every caller in the app passes it: a teacher setting up their classes needs to name
     * what they teach, and an admin correcting the catalogue needs the same.
     */
    oncreatesubject?: (payload: { subjectName: string; subjectCode: string }) => void;
    /** Rename a subject or change its code. */
    onupdatesubject?: (payload: {
      subjectId: number;
      subjectName: string;
      subjectCode: string;
    }) => void;
    subjectPending?: boolean;
    subjectError?: string | null;
  } = $props();

  let newClassOpen = $state(false);
  /**
   * Which subject row is open for editing, or `"new"` for the add form.
   *
   * One inline editor at a time, in place. A modal for two fields would be heavier than the task, and
   * the list is the context the person needs while editing — especially the other codes, since a
   * duplicate is the one thing that will be refused.
   */
  let editing = $state<number | "new" | null>(null);
  let draftName = $state("");
  let draftCode = $state("");

  function startAdd(): void {
    editing = "new";
    draftName = "";
    draftCode = "";
  }

  function startEdit(subject: SubjectOption): void {
    editing = subject.id;
    draftName = subject.subjectName ?? "";
    draftCode = subject.subjectCode ?? "";
  }

  function submitSubject(): void {
    if (editing === null) return;
    if (editing === "new") {
      oncreatesubject?.({ subjectName: draftName, subjectCode: draftCode });
      return;
    }
    onupdatesubject?.({ subjectId: editing, subjectName: draftName, subjectCode: draftCode });
  }

  const value = $derived(selectedClass ? `${selectedClass.classId}:${selectedClass.sectionId}` : "");

  const classOptions = $derived(
    classes.map((option) => ({
      value: `${option.classId}:${option.sectionId}`,
      label: `${option.className ?? "Class"} · ${option.sectionName ?? "Section"}`,
    }))
  );

  function handleClass(next: string): void {
    const [classIdRaw, sectionIdRaw] = next.split(":");
    const classId = Number(classIdRaw);
    const sectionId = Number(sectionIdRaw);
    const match = classes.find(
      (option) => option.classId === classId && option.sectionId === sectionId
    );
    if (match) onclass(match);
  }

  function toggleSubject(subjectId: number): void {
    const next = selectedSubjects.includes(subjectId)
      ? selectedSubjects.filter((id) => id !== subjectId)
      : [...selectedSubjects, subjectId];
    onsubject(next);
  }
</script>

<div class="space-y-3">
  <div class="space-y-1">
    <div class="flex items-center justify-between gap-2">
      <Label for="assignment-class" class="text-sm text-foreground">Class and section</Label>
      {#if oncreateclass}
        <Button
          type="button"
          variant="ghost"
          size="sm"
          class="h-8 gap-1 px-2 text-xs"
          onclick={() => (newClassOpen = !newClassOpen)}
        >
          <Plus class="size-3.5" />
          New class
        </Button>
      {/if}
    </div>
    <PeopleSelect
      id="assignment-class"
      ariaLabel="Class and section"
      value={value}
      options={classOptions}
      placeholder="Select a class"
      onchange={handleClass}
    />
  </div>

  {#if oncreateclass && newClassOpen}
    <NewClassForm
      open={newClassOpen}
      pending={creating}
      error={createError}
      onsubmit={(payload) => oncreateclass?.(payload)}
    />
  {/if}

  <fieldset class="min-w-0">
    <div class="flex items-center justify-between gap-2">
      <legend class="text-sm font-medium text-foreground">Subjects</legend>
      {#if oncreatesubject}
        <Button
          type="button"
          variant="ghost"
          size="sm"
          class="h-8 gap-1 px-2 text-xs"
          onclick={startAdd}
        >
          <Plus class="size-3.5" />
          New subject
        </Button>
      {/if}
    </div>

    {#if subjectError}
      <p class="mt-2 rounded-md border border-destructive/40 bg-destructive/10 p-2 text-xs text-destructive">
        {subjectError}
      </p>
    {/if}

    {#if editing !== null}
      <!--
        Inline, above the list rather than in a modal: the other codes are directly below, and a
        duplicate code is the one thing this form refuses.
      -->
      <div class="mt-2 grid gap-2 rounded-md border border-border bg-card p-2 sm:grid-cols-[1fr_8rem_auto]">
        <Input
          id="subject-name"
          value={draftName}
          placeholder="Subject name"
          oninput={(event) => (draftName = event.currentTarget.value)}
        />
        <Input
          id="subject-code"
          value={draftCode}
          placeholder="Code"
          class="uppercase"
          oninput={(event) => (draftCode = event.currentTarget.value)}
        />
        <div class="flex gap-1">
          <Button
            type="button"
            size="sm"
            class="h-9 flex-1"
            disabled={subjectPending || draftName.trim().length < 2 || draftCode.trim().length === 0}
            onclick={submitSubject}
          >
            {editing === "new" ? "Add" : "Save"}
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            class="h-9 px-2 text-xs"
            onclick={() => (editing = null)}
          >
            Cancel
          </Button>
        </div>
      </div>
    {/if}

    <div class="mt-2 grid max-h-64 gap-1 overflow-y-auto sm:grid-cols-2">
      {#each subjects as subject (subject.id)}
        <div
          class="flex min-h-11 items-center gap-2 rounded-md border border-border px-2 text-sm text-foreground sm:min-h-9 {selectedSubjects.includes(
            subject.id
          )
            ? 'bg-primary/10 border-primary/30'
            : ''}"
        >
          <Checkbox
            id={`assignment-subject-${subject.id}`}
            checked={selectedSubjects.includes(subject.id)}
            onCheckedChange={() => toggleSubject(subject.id)}
          />
          <Label
            for={`assignment-subject-${subject.id}`}
            class="min-w-0 flex-1 truncate text-sm font-normal text-foreground"
          >
            {subject.subjectName}
            {#if subject.subjectCode}
              <span class="text-xs text-muted-foreground"> · {subject.subjectCode}</span>
            {/if}
          </Label>
          {#if onupdatesubject}
            <Button
              type="button"
              variant="ghost"
              size="icon"
              class="size-7 shrink-0 text-muted-foreground"
              aria-label={`Edit ${subject.subjectName ?? "subject"}`}
              title="Edit subject"
              onclick={() => startEdit(subject)}
            >
              <Pencil class="size-3.5" />
            </Button>
          {/if}
        </div>
      {/each}
    </div>
    <p class="mt-2 text-xs text-muted-foreground">
      {selectedSubjects.length} selected · active catalog only, no free text
    </p>
  </fieldset>
</div>
