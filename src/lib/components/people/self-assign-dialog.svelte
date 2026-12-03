<script lang="ts">
  import { invalidateAll } from "$app/navigation";
  import { goto } from "$app/navigation";
  import { toast } from "svelte-sonner";
  import { Button } from "$lib/components/ui/button";
  import DialogShell from "./dialog-shell.svelte";
  import ClassSubjectStep from "./class-subject-step.svelte";
  import { submitPeopleAction } from "./people-action-response";
  import type { ClassOption, SubjectOption } from "$lib/server/people/people-types";

  let {
    open = $bindable(false),
    classes,
    subjects,
  }: {
    open?: boolean;
    classes: ClassOption[];
    subjects: SubjectOption[];
  } = $props();

  let selectedClass = $state<ClassOption | null>(null);
  let selectedSubjects = $state<number[]>([]);
  let pending = $state(false);
  let error = $state<string | null>(null);

  $effect(() => {
    if (open) {
      selectedClass = classes.length === 1 ? classes[0] : null;
      selectedSubjects = [];
      error = null;
    }
  });

  async function submit(): Promise<void> {
    if (!selectedClass) return;
    pending = true;
    error = null;
    try {
      const payload = new FormData();
      payload.set("classId", String(selectedClass.classId));
      payload.set("sectionId", String(selectedClass.sectionId));
      payload.set("className", selectedClass.className ?? "");
      payload.set("sectionName", selectedClass.sectionName ?? "");
      payload.set("subjectIds", selectedSubjects.join(","));
      const reply = await submitPeopleAction("?/selfAssign", payload);
      if (reply.kind !== "success") {
        error = reply.error;
        return;
      }
      open = false;
      await invalidateAll();
      toast.success("Class assigned");
      void goto(
        `/people?tab=students&classId=${selectedClass.classId}&sectionId=${selectedClass.sectionId}`
      );
    } catch {
      error = "Could not complete the self-assignment";
    } finally {
      pending = false;
    }
  }
</script>

<DialogShell
  bind:open
  title="Add class"
  description="Choose one class and the subjects you teach. This grants immediate access to its roster, chat and files."
>
  {#if error}
    <p class="rounded-lg border border-destructive/40 bg-destructive/10 p-3 text-sm text-destructive">
      {error}
    </p>
  {/if}

  <ClassSubjectStep
    {classes}
    {subjects}
    {selectedClass}
    selectedSubjects={selectedSubjects}
    onclass={(option) => (selectedClass = option)}
    onsubject={(ids) => (selectedSubjects = ids)}
  />

  {#snippet footer()}
    <Button
      type="button"
      disabled={pending || !selectedClass || selectedSubjects.length === 0}
      onclick={submit}
    >
      {pending ? "Assigning…" : "Assign me"}
    </Button>
  {/snippet}
</DialogShell>
