<script lang="ts">
  import { toast } from "svelte-sonner";
  import DialogShell from "./dialog-shell.svelte";
  import { Button } from "$lib/components/ui/button";
  import PersonCell from "./person-cell.svelte";
  import { submitPeopleAction } from "./people-action-response";
  import StudentDetailFields, {
    type StudentEditForm,
  } from "./student-detail-fields.svelte";
  import type { StudentEditOptions, StudentEditRow } from "$lib/server/people/people-types";

  let {
    open = $bindable(false),
    studentId = null,
    onupdated,
  }: {
    open?: boolean;
    studentId?: number | null;
    onupdated?: () => void;
  } = $props();

  let detail = $state<StudentEditRow | null>(null);
  let options = $state<StudentEditOptions>({ genders: [], categories: [] });
  let editable = $state(false);
  let loading = $state(false);
  let error = $state<string | null>(null);
  let saving = $state(false);
  let savedAt = $state<number | null>(null);
  let uploading = $state(false);
  let returning = $state(false);

  let form = $state<StudentEditForm>({
    firstName: "",
    lastName: "",
    dateOfBirth: "",
    genderId: "",
    categoryId: "",
    rollNo: "",
  });

  let fileInput = $state<HTMLInputElement | null>(null);
  let loadToken = 0;
  let saveTimer: ReturnType<typeof setTimeout> | null = null;
  let queued = false;

  const displayName = $derived(
    `${form.firstName} ${form.lastName}`.trim() || detail?.fullName || null
  );
  const classLine = $derived(
    detail
      ? `${detail.className ?? "Class"} · ${detail.sectionName ?? "Section"}`
      : "Student record"
  );

  function applyDetail(student: StudentEditRow): void {
    detail = student;
    form = {
      firstName: student.firstName ?? "",
      lastName: student.lastName ?? "",
      dateOfBirth: student.dateOfBirth ?? "",
      genderId: student.genderId ? String(student.genderId) : "",
      categoryId: student.studentCategoryId ? String(student.studentCategoryId) : "",
      rollNo: student.rollNo !== null ? String(student.rollNo) : "",
    };
  }

  async function load(): Promise<void> {
    if (!studentId) return;
    const token = ++loadToken;
    loading = true;
    error = null;
    detail = null;
    savedAt = null;
    try {
      const response = await fetch(`/people/students/${studentId}`);
      const body = (await response.json()) as {
        student?: StudentEditRow;
        options?: StudentEditOptions;
        canManage?: boolean;
        message?: string;
        error?: string;
      };
      if (token !== loadToken) return;
      if (!response.ok || !body.student) {
        error = body.message ?? body.error ?? "Could not load this student";
        return;
      }
      applyDetail(body.student);
      options = body.options ?? { genders: [], categories: [] };
      editable = body.canManage === true;
    } catch {
      if (token === loadToken) error = "Could not load this student";
    } finally {
      if (token === loadToken) loading = false;
    }
  }

  $effect(() => {
    if (open && studentId) {
      void load();
    } else if (!open) {
      loadToken += 1;
      detail = null;
      error = null;
      savedAt = null;
    }
  });

  function scheduleSave(): void {
    if (!editable || !detail) return;
    savedAt = null;
    if (saveTimer !== null) clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      saveTimer = null;
      void saveNow();
    }, 700);
  }

  function setField(key: keyof StudentEditForm, value: string): void {
    form[key] = value;
    scheduleSave();
  }

  async function saveNow(): Promise<void> {
    if (!editable || !detail) return;
    if (saving) {
      queued = true;
      return;
    }
    saving = true;
    error = null;
    try {
      const payload = new FormData();
      payload.set("studentId", String(detail.id));
      payload.set("firstName", form.firstName);
      payload.set("lastName", form.lastName);
      payload.set("dateOfBirth", form.dateOfBirth);
      payload.set("genderId", form.genderId);
      payload.set("studentCategoryId", form.categoryId);
      payload.set("rollNo", form.rollNo);
      const reply = await submitPeopleAction("?/updateStudent", payload);
      if (reply.kind !== "success") {
        error = reply.error;
        return;
      }
      savedAt = Date.now();
      detail = {
        ...detail,
        firstName: form.firstName,
        lastName: form.lastName,
        fullName: `${form.firstName} ${form.lastName}`.trim(),
        dateOfBirth: form.dateOfBirth || null,
        genderId: form.genderId ? Number(form.genderId) : null,
        studentCategoryId: form.categoryId ? Number(form.categoryId) : null,
        rollNo: form.rollNo ? Number(form.rollNo) : null,
      };
      onupdated?.();
    } catch {
      error = "Could not save";
    } finally {
      saving = false;
      if (queued) {
        queued = false;
        void saveNow();
      }
    }
  }

  async function toggleActive(): Promise<void> {
    if (!editable || !detail) return;
    saving = true;
    error = null;
    try {
      const payload = new FormData();
      payload.set("studentId", String(detail.id));
      payload.set("active", String(!detail.active));
      const reply = await submitPeopleAction("?/setStudentActive", payload);
      if (reply.kind !== "success") {
        error = reply.error;
        return;
      }
      detail = { ...detail, active: !detail.active };
      savedAt = Date.now();
      onupdated?.();
    } catch {
      error = "Could not update the status";
    } finally {
      saving = false;
    }
  }

  async function uploadPhoto(file: File): Promise<void> {
    if (!editable || !detail) return;
    if (!["image/jpeg", "image/png", "image/webp"].includes(file.type)) {
      error = "Choose a JPEG, PNG or WebP image";
      return;
    }
    if (file.size > 5 * 1024 * 1024) {
      error = "Photo must be 5 MB or smaller";
      return;
    }
    uploading = true;
    error = null;
    try {
      const payload = new FormData();
      payload.set("kind", "studentPhoto");
      payload.set("studentId", String(detail.id));
      payload.set("file", file);
      payload.set("filename", file.name);
      const response = await fetch("/api/uploads", { method: "POST", body: payload });
      const body = (await response.json()) as { photoUrl?: string; message?: string };
      if (!response.ok || !body.photoUrl) {
        error = body.message ?? "Could not upload the photo";
        return;
      }
      detail = { ...detail, studentPhoto: body.photoUrl };
      savedAt = Date.now();
      onupdated?.();
      toast.success("Photo updated");
    } catch {
      error = "Could not upload the photo";
    } finally {
      uploading = false;
    }
  }

  function handleFile(event: Event): void {
    const target = event.currentTarget;
    if (!(target instanceof HTMLInputElement)) return;
    const file = target.files?.[0];
    if (file) void uploadPhoto(file);
  }

  /**
   * Returns this pupil's photo to the pool it was claimed from.
   *
   * The server refuses when no origin was recorded — a photo claimed before that was tracked — so
   * the message says that plainly rather than pretending to move something.
   */
  async function returnPhoto(): Promise<void> {
    if (!detail) return;
    returning = true;
    error = null;
    try {
      const response = await fetch("/api/photos/release", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ studentId: detail.id }),
      });
      const body = (await response.json()) as { ok?: boolean; message?: string; error?: string };
      if (!response.ok || !body.ok) {
        error = body.error ?? "Could not return that photo";
        return;
      }
      toast.success(body.message ?? "Photo returned");
      detail = { ...detail, studentPhoto: null };
      onupdated?.();
    } catch {
      error = "Could not return that photo";
    } finally {
      returning = false;
    }
  }
</script>

<DialogShell
  bind:open
  title={displayName ?? "Student"}
  description={`${classLine}${detail?.admissionNo != null ? ` · ADM ${detail.admissionNo}` : ""}`}
>

    {#if loading}
      <p class="rounded-lg border border-border bg-muted/40 p-3 text-xs text-muted-foreground">
        Loading student…
      </p>
    {:else if error && !detail}
      <p class="rounded-lg border border-border bg-destructive/10 p-3 text-sm text-destructive">
        {error}
      </p>
    {:else if detail}
      <div class="flex items-center gap-3">
        <PersonCell
          name={displayName}
          photo={detail.studentPhoto}
          colorful
          size="lg"
          secondary={detail.active ? "Active student" : "Inactive student"}
        />
        {#if editable}
          <div class="ml-auto flex flex-col items-end gap-1">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={uploading}
              onclick={() => fileInput?.click()}
            >
              {uploading ? "Uploading…" : "Change photo"}
            </Button>
            {#if detail.studentPhoto}
              <!--
                Only shown when a photo exists. A photo claimed from the pool can be put back where
                it came from, which is how a mis-claim is corrected: the wrong one returns to its
                pool and the right one is claimed in its place.
              -->
              <Button
                type="button"
                variant="ghost"
                size="sm"
                class="text-muted-foreground"
                disabled={uploading || returning}
                onclick={returnPhoto}
              >
                {returning ? "Returning…" : "Return to pool"}
              </Button>
            {/if}
            <p class="text-xs text-muted-foreground">JPEG, PNG or WebP, ≤5 MB</p>
            <input
              bind:this={fileInput}
              type="file"
              accept="image/jpeg,image/png,image/webp"
              class="hidden"
              onchange={handleFile}
            />
          </div>
        {/if}
      </div>

      {#if error}
        <p class="rounded-lg border border-border bg-destructive/10 p-3 text-sm text-destructive">
          {error}
        </p>
      {/if}

      {#if !editable}
        <p class="rounded-lg border border-border bg-muted/40 p-3 text-xs text-muted-foreground">
          Read-only. Ask an administrator to change this student's details.
        </p>
      {/if}

      <StudentDetailFields
        {form}
        {options}
        {editable}
        active={detail.active}
        {saving}
        onfield={setField}
        onactive={() => void toggleActive()}
      />

      <!-- Autosave, so there is nothing to submit. The X in the header is the only close. -->
      <p class="text-xs text-muted-foreground" aria-live="polite">
        {#if saving}
          Saving…
        {:else if savedAt}
          All changes saved
        {:else if editable}
          Changes save automatically
        {/if}
      </p>
    {:else}
      <p class="rounded-lg border border-border bg-muted/40 p-3 text-xs text-muted-foreground">
        No student selected.
      </p>
    {/if}
</DialogShell>
