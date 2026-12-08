<script lang="ts">
  import { toast } from "svelte-sonner";
  import { Button } from "$lib/components/ui/button";
  import { Badge } from "$lib/components/ui/badge";
  import { Input } from "$lib/components/ui/input";
  import { Spinner } from "$lib/components/ui/spinner";
  import * as Dialog from "$lib/components/ui/dialog";
  import * as Select from "$lib/components/ui/select";
  import PeopleSelect from "$lib/components/people/people-select.svelte";
  import ImagePlus from "@lucide/svelte/icons/image-plus";
  import FolderUp from "@lucide/svelte/icons/folder-up";
  import UserCheck from "@lucide/svelte/icons/user-check";
  import FolderInput from "@lucide/svelte/icons/folder-input";
  import Trash2 from "@lucide/svelte/icons/trash-2";
  import Images from "@lucide/svelte/icons/images";
  import TriangleAlert from "@lucide/svelte/icons/triangle-alert";

  /**
   * The photo claim gallery.
   *
   * Admins drop photos into a class pool; teachers see only the pools for the classes they teach and
   * claim a photo to one of their pupils. Claiming moves the file out of the pool, so a claimed
   * photo cannot be claimed twice.
   *
   * The `unplaced` pool is the way out of the legacy import: those photos had no class in their
   * metadata, and only filenames to go on. Rather than guess — which would put a child's photo in
   * the wrong room and nobody would check — they wait here and an admin files each one by eye.
   *
   * Every action here is gated server-side as well. This screen hides controls a viewer cannot use;
   * it is not what enforces the rule.
   */

  type PoolPhoto = {
    contentHash: string;
    ext: string;
    url: string;
    size: number;
    originalName: string | null;
    uploadedAt: string | null;
    uploadedBy: number | null;
  };

  type Pool = {
    key: string;
    classId: number | null;
    sectionId: number | null;
    label: string;
    photos: PoolPhoto[];
  };

  type ClassOption = {
    classId: number;
    sectionId: number;
    className: string | null;
    sectionName: string | null;
  };

  let {
    canUpload = false,
    canClearPool = false,
  }: {
    canUpload?: boolean;
    canClearPool?: boolean;
  } = $props();

  const UNPLACED = "unplaced";

  let loading = $state(true);
  let error = $state<string | null>(null);
  let pools = $state<Pool[]>([]);
  let classes = $state<ClassOption[]>([]);
  let unplacedCount = $state(0);
  let activeFilter = $state<string>("all");
  /** Viewer permissions come from the server, so the UI cannot disagree with what it may do. */
  let serverCanUpload = $state(canUpload);
  let serverCanClear = $state(canClearPool);

  let busy = $state<string | null>(null);
  let fileInput = $state<HTMLInputElement | null>(null);
  let uploadClass = $state("");
  let uploadSection = $state("");
  let moveTarget = $state<PoolPhoto | null>(null);
  let moveClass = $state("");
  let moveSection = $state("");
  let claimTarget = $state<PoolPhoto | null>(null);
  let claimClass = $state("");
  let claimSection = $state("");
  let claimStudentId = $state("");
  let roster = $state<{ id: number; fullName: string | null; admissionNo: number | null }[]>([]);
  let rosterLoading = $state(false);
  let clearTarget = $state<Pool | null>(null);

  const classChoices = $derived(
    classes.map((option) => ({
      value: `${option.classId}:${option.sectionId}`,
      label: `${option.className ?? "Class"} ${option.sectionName ?? ""}`.trim(),
    }))
  );

  const visiblePools = $derived(
    activeFilter === "all" ? pools : pools.filter((pool) => pool.key === activeFilter)
  );

  const totalPhotos = $derived(pools.reduce((sum, pool) => sum + pool.photos.length, 0));

  async function load(): Promise<void> {
    loading = true;
    error = null;
    try {
      const response = await fetch("/api/photos/pool");
      const body = (await response.json()) as {
        ok?: boolean;
        pools?: Pool[];
        classes?: ClassOption[];
        unplacedCount?: number;
        canUpload?: boolean;
        canClearPool?: boolean;
        error?: string;
      };
      if (!response.ok || !body.ok) {
        error = body.error ?? "Could not load the photos";
        return;
      }
      pools = body.pools ?? [];
      classes = body.classes ?? [];
      unplacedCount = body.unplacedCount ?? 0;
      serverCanUpload = body.canUpload ?? false;
      serverCanClear = body.canClearPool ?? false;
    } catch {
      error = "Could not reach the server";
    } finally {
      loading = false;
    }
  }

  $effect(() => {
    void load();
  });

  /** Pool key for a chosen class/section pair, or null when nothing is selected. */
  function keyFor(classValue: string, sectionValue: string): string | null {
    if (!classValue || !sectionValue) return null;
    return `${classValue}-${sectionValue}`;
  }

  function pickFiles(): void {
    fileInput?.click();
  }

  async function upload(files: FileList | null): Promise<void> {
    if (!files || files.length === 0) return;
    const key = keyFor(uploadClass, uploadSection);
    if (!key) {
      toast.error("Choose a class and section first");
      return;
    }
    const [classId, sectionId] = key.split("-");
    busy = "upload";
    try {
      const payload = new FormData();
      payload.set("classId", classId);
      payload.set("sectionId", sectionId);
      for (const file of files) payload.append("files", file);

      const response = await fetch("/api/photos/upload", { method: "POST", body: payload });
      const body = (await response.json()) as { ok?: boolean; message?: string; error?: string };
      if (!response.ok || !body.ok) {
        toast.error(body.error ?? "Upload failed");
        return;
      }
      toast.success(body.message ?? "Photos added");
      await load();
    } catch {
      toast.error("Upload failed");
    } finally {
      busy = null;
      if (fileInput) fileInput.value = "";
    }
  }

  function openMove(photo: PoolPhoto): void {
    moveTarget = photo;
    moveClass = "";
    moveSection = "";
  }

  async function submitMove(): Promise<void> {
    if (!moveTarget) return;
    const key = keyFor(moveClass, moveSection);
    if (!key) {
      toast.error("Choose a class and section");
      return;
    }
    busy = "move";
    try {
      const response = await fetch("/api/photos/file", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          fromPool: UNPLACED,
          toPool: key,
          contentHash: moveTarget.contentHash,
          ext: moveTarget.ext,
        }),
      });
      const body = (await response.json()) as { ok?: boolean; message?: string; error?: string };
      if (!response.ok || !body.ok) {
        toast.error(body.error ?? "Could not file that photo");
        return;
      }
      toast.success(body.message ?? "Filed");
      moveTarget = null;
      await load();
    } finally {
      busy = null;
    }
  }

  function openClaim(photo: PoolPhoto, poolKey: string): void {
    claimTarget = photo;
    claimStudentId = "";
    roster = [];
    const [classId, sectionId] = poolKey.split("-");
    claimClass = classId ?? "";
    claimSection = sectionId ?? "";
    void loadRoster(poolKey);
  }

  /** The roster decides who a photo can be claimed to, so it is read for that class only. */
  async function loadRoster(poolKey: string): Promise<void> {
    const [classId, sectionId] = poolKey.split("-");
    if (!classId || !sectionId) return;
    rosterLoading = true;
    try {
      const response = await fetch(
        `/api/photos/roster?classId=${classId}&sectionId=${sectionId}`
      );
      if (!response.ok) return;
      const body = (await response.json()) as {
        students?: { id: number; fullName: string | null; admissionNo: number | null }[];
      };
      roster = body.students ?? [];
    } finally {
      rosterLoading = false;
    }
  }

  async function submitClaim(): Promise<void> {
    if (!claimTarget || !claimStudentId) {
      toast.error("Pick a pupil");
      return;
    }
    busy = "claim";
    try {
      const response = await fetch("/api/photos/claim", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          url: claimTarget.url,
          studentId: Number(claimStudentId),
        }),
      });
      const body = (await response.json()) as {
        success?: boolean;
        photoUrl?: string;
        message?: string;
      };
      if (!response.ok || !body.success) {
        toast.error(body.message ?? "Could not claim that photo");
        return;
      }
      toast.success("Photo claimed");
      claimTarget = null;
      await load();
    } finally {
      busy = null;
    }
  }

  async function submitClear(): Promise<void> {
    if (!clearTarget || clearTarget.classId === null || clearTarget.sectionId === null) return;
    busy = "clear";
    try {
      const response = await fetch("/api/photos/clear", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          classId: clearTarget.classId,
          sectionId: clearTarget.sectionId,
        }),
      });
      const body = (await response.json()) as { ok?: boolean; message?: string; error?: string };
      if (!response.ok || !body.ok) {
        toast.error(body.error ?? "Could not clear that pool");
        return;
      }
      toast.success(body.message ?? "Pool cleared");
      clearTarget = null;
      await load();
    } finally {
      busy = null;
    }
  }

  function formatSize(bytes: number): string {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }
</script>

<div class="space-y-4">
  {#if error}
    <div class="flex items-start gap-2 rounded-lg border border-destructive/40 bg-destructive/10 p-3 text-sm text-destructive">
      <TriangleAlert class="mt-0.5 size-4 shrink-0" />
      <p class="min-w-0 text-pretty">{error}</p>
    </div>
  {/if}

  <!-- Upload: only rendered for admins, and refused server-side regardless. -->
  {#if serverCanUpload}
    <div class="rounded-xl border border-border bg-card p-3">
      <div class="flex min-w-0 flex-col gap-2 sm:flex-row sm:items-end">
        <div class="grid min-w-0 flex-1 gap-2 sm:grid-cols-2">
          <label class="flex min-w-0 flex-col gap-1">
            <span class="text-xs font-medium text-muted-foreground">Class</span>
            <PeopleSelect
              ariaLabel="Class to upload into"
              value={uploadClass}
              options={[...new Map(classes.map((c) => [String(c.classId), {
                value: String(c.classId),
                label: c.className ?? `Class ${c.classId}`,
              }])).values()]}
              placeholder="Select class"
              onchange={(next) => {
                uploadClass = next;
                uploadSection = "";
              }}
            />
          </label>
          <label class="flex min-w-0 flex-col gap-1">
            <span class="text-xs font-medium text-muted-foreground">Section</span>
            <PeopleSelect
              ariaLabel="Section to upload into"
              value={uploadSection}
              options={classes
                .filter((c) => String(c.classId) === uploadClass)
                .map((c) => ({
                  value: String(c.sectionId),
                  label: c.sectionName ?? `Section ${c.sectionId}`,
                }))}
              placeholder="Select section"
              disabled={uploadClass === ""}
              onchange={(next) => (uploadSection = next)}
            />
          </label>
        </div>

        <input
          bind:this={fileInput}
          type="file"
          accept="image/jpeg,image/png,image/webp"
          multiple
          class="sr-only"
          onchange={(event) => void upload(event.currentTarget.files)}
        />
        <div class="flex shrink-0 gap-2">
          <Button
            variant="outline"
            class="min-h-11 sm:min-h-9"
            disabled={busy !== null}
            onclick={pickFiles}
          >
            <FolderUp class="size-4" />
            <span class="ms-1.5">Upload photos</span>
          </Button>
        </div>
      </div>
      <p class="mt-2 text-xs text-muted-foreground">
        Photos go into that class's pool. Teachers claim them for their own pupils.
      </p>
    </div>
  {/if}

  {#if unplacedCount > 0}
    <div class="flex items-start gap-2 rounded-lg border border-border bg-muted/40 p-3">
      <FolderInput class="mt-0.5 size-4 shrink-0 text-muted-foreground" />
      <p class="min-w-0 text-pretty text-xs text-muted-foreground">
        <span class="font-medium text-foreground">{unplacedCount} photos are unplaced.</span>
        They came from an old import that stored no class, so nothing could file them automatically.
        Use <span class="font-medium">Unplaced</span> below and move each one to its class.
      </p>
    </div>
  {/if}

  <div class="flex min-w-0 flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
    <div class="flex flex-wrap items-center gap-1.5">
      <Button
        variant={activeFilter === "all" ? "default" : "outline"}
        size="sm"
        class="min-h-9"
        onclick={() => (activeFilter = "all")}
      >
        <Images class="size-3.5" />
        <span class="ms-1.5">All ({totalPhotos})</span>
      </Button>
      {#each pools as pool (pool.key)}
        <Button
          variant={activeFilter === pool.key ? "default" : "outline"}
          size="sm"
          class="min-h-9"
          onclick={() => (activeFilter = pool.key)}
        >
          {pool.label} ({pool.photos.length})
        </Button>
      {/each}
    </div>
  </div>

  {#if loading}
    <div class="flex items-center justify-center gap-2 py-12 text-sm text-muted-foreground">
      <Spinner class="size-4" /> Loading photos…
    </div>
  {:else if visiblePools.length === 0}
    <div class="rounded-xl border border-border bg-card p-8 text-center">
      <ImagePlus class="mx-auto size-6 text-muted-foreground" />
      <p class="mt-2 text-sm font-medium text-foreground">No photos yet</p>
      <p class="mt-1 text-xs text-muted-foreground">
        {serverCanUpload
          ? "Upload a class's photos above and teachers can claim them for their pupils."
          : "Nothing has been added for your classes yet."}
      </p>
    </div>
  {:else}
    {#each visiblePools as pool (pool.key)}
      <section class="space-y-2">
        <div class="flex min-w-0 items-center justify-between gap-2">
          <h3 class="min-w-0 truncate text-sm font-medium text-foreground">{pool.label}</h3>
          <div class="flex shrink-0 items-center gap-2">
            <span class="text-xs text-muted-foreground">{pool.photos.length} photo(s)</span>
            {#if serverCanClear && pool.classId !== null && pool.photos.length > 0}
              <Button
                variant="ghost"
                size="sm"
                class="min-h-9 text-muted-foreground"
                onclick={() => (clearTarget = pool)}
              >
                <Trash2 class="size-3.5" />
                <span class="ms-1.5">Clear</span>
              </Button>
            {/if}
          </div>
        </div>

        {#if pool.photos.length === 0}
          <p class="rounded-lg border border-border bg-card p-4 text-xs text-muted-foreground">
            This pool is empty.
          </p>
        {:else}
          <ul class="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">
            {#each pool.photos as photo (photo.contentHash)}
              <li class="group overflow-hidden rounded-xl border border-border bg-card">
                <div class="relative aspect-square bg-muted/40">
                  <img
                    src={photo.url}
                    alt={photo.originalName ?? "Pool photo"}
                    loading="lazy"
                    class="size-full object-cover"
                  />
                </div>
                <div class="space-y-2 p-2">
                  <p class="truncate text-xs text-muted-foreground" title={photo.originalName ?? ""}>
                    {photo.originalName ?? "Untitled"}
                  </p>
                  <p class="text-[11px] text-muted-foreground">{formatSize(photo.size)}</p>
                  <div class="flex gap-1">
                    {#if pool.key === UNPLACED}
                      <Button
                        variant="outline"
                        size="xs"
                        class="min-h-8 flex-1"
                        onclick={() => openMove(photo)}
                      >
                        <FolderInput class="size-3" />
                        <span class="ms-1">File</span>
                      </Button>
                    {:else}
                      <Button
                        variant="outline"
                        size="xs"
                        class="min-h-8 flex-1"
                        onclick={() => openClaim(photo, pool.key)}
                      >
                        <UserCheck class="size-3" />
                        <span class="ms-1">Claim</span>
                      </Button>
                    {/if}
                  </div>
                </div>
              </li>
            {/each}
          </ul>
        {/if}
      </section>
    {/each}
  {/if}
</div>

<!-- File an unplaced photo into a class -->
<Dialog.Root open={moveTarget !== null} onOpenChange={(next) => !next && (moveTarget = null)}>
  <Dialog.Content class="sm:max-w-md">
    <Dialog.Header>
      <Dialog.Title>File this photo</Dialog.Title>
      <Dialog.Description>
        {moveTarget?.originalName ?? "Photo"} — choose the class it belongs to.
      </Dialog.Description>
    </Dialog.Header>
    <div class="grid gap-2 sm:grid-cols-2">
      <label class="flex min-w-0 flex-col gap-1">
        <span class="text-xs font-medium text-muted-foreground">Class</span>
        <PeopleSelect
          ariaLabel="Class"
          value={moveClass}
          options={[...new Map(classes.map((c) => [String(c.classId), {
            value: String(c.classId),
            label: c.className ?? `Class ${c.classId}`,
          }])).values()]}
          placeholder="Select class"
          onchange={(next) => {
            moveClass = next;
            moveSection = "";
          }}
        />
      </label>
      <label class="flex min-w-0 flex-col gap-1">
        <span class="text-xs font-medium text-muted-foreground">Section</span>
        <PeopleSelect
          ariaLabel="Section"
          value={moveSection}
          options={classes
            .filter((c) => String(c.classId) === moveClass)
            .map((c) => ({
              value: String(c.sectionId),
              label: c.sectionName ?? `Section ${c.sectionId}`,
            }))}
          placeholder="Select section"
          disabled={moveClass === ""}
          onchange={(next) => (moveSection = next)}
        />
      </label>
    </div>
    <Dialog.Footer>
      <Button variant="outline" onclick={() => (moveTarget = null)}>Cancel</Button>
      <Button disabled={busy === "move"} onclick={submitMove}>
        {busy === "move" ? "Moving…" : "File photo"}
      </Button>
    </Dialog.Footer>
  </Dialog.Content>
</Dialog.Root>

<!-- Claim a pool photo for a pupil -->
<Dialog.Root open={claimTarget !== null} onOpenChange={(next) => !next && (claimTarget = null)}>
  <Dialog.Content class="sm:max-w-md">
    <Dialog.Header>
      <Dialog.Title>Claim this photo</Dialog.Title>
      <Dialog.Description>
        Pick the pupil this photo belongs to. It is removed from the pool once claimed.
      </Dialog.Description>
    </Dialog.Header>
    {#if rosterLoading}
      <p class="flex items-center gap-2 py-4 text-sm text-muted-foreground">
        <Spinner class="size-4" /> Loading the class roster…
      </p>
    {:else if roster.length === 0}
      <p class="rounded-lg border border-border bg-muted/40 p-3 text-xs text-muted-foreground">
        This class has no pupils yet.
      </p>
    {:else}
      <Select.Root type="single" bind:value={claimStudentId}>
        <Select.Trigger
          aria-label="Pupil"
          class="min-h-11 w-full justify-between rounded-md border border-border bg-background px-3 text-sm font-normal data-[placeholder]:text-muted-foreground"
        >
          {roster.find((s) => String(s.id) === claimStudentId)?.fullName ?? "Select a pupil"}
        </Select.Trigger>
        <Select.Content class="max-h-72">
          {#each roster as pupil (pupil.id)}
            <Select.Item value={String(pupil.id)} label={pupil.fullName ?? `#${pupil.id}`} />
          {/each}
        </Select.Content>
      </Select.Root>
    {/if}
    <Dialog.Footer>
      <Button variant="outline" onclick={() => (claimTarget = null)}>Cancel</Button>
      <Button disabled={busy === "claim" || !claimStudentId} onclick={submitClaim}>
        {busy === "claim" ? "Claiming…" : "Claim photo"}
      </Button>
    </Dialog.Footer>
  </Dialog.Content>
</Dialog.Root>

<!-- Clear a pool -->
<Dialog.Root open={clearTarget !== null} onOpenChange={(next) => !next && (clearTarget = null)}>
  <Dialog.Content class="sm:max-w-md">
    <Dialog.Header>
      <Dialog.Title>Clear {clearTarget?.label}?</Dialog.Title>
      <Dialog.Description>
        This deletes every unclaimed photo in that pool. Claimed photos are already on pupil records
        and are not affected.
      </Dialog.Description>
    </Dialog.Header>
    <Dialog.Footer>
      <Button variant="outline" onclick={() => (clearTarget = null)}>Cancel</Button>
      <Button variant="destructive" disabled={busy === "clear"} onclick={submitClear}>
        {busy === "clear" ? "Clearing…" : `Delete ${clearTarget?.photos.length ?? 0} photos`}
      </Button>
    </Dialog.Footer>
  </Dialog.Content>
</Dialog.Root>
