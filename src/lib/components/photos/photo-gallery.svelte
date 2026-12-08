<script lang="ts">
  import { toast } from "svelte-sonner";
  import { Button } from "$lib/components/ui/button";
  import { Badge } from "$lib/components/ui/badge";
  import { Input } from "$lib/components/ui/input";
  import { Spinner } from "$lib/components/ui/spinner";
  import * as Dialog from "$lib/components/ui/dialog";
  import * as Select from "$lib/components/ui/select";
  import PeopleSelect from "$lib/components/people/people-select.svelte";
  import { compressImage } from "$lib/compression.utils";
  import DialogShell from "$lib/components/people/dialog-shell.svelte";
  import ImagePlus from "@lucide/svelte/icons/image-plus";
  import FolderUp from "@lucide/svelte/icons/folder-up";
  import UserCheck from "@lucide/svelte/icons/user-check";
  import FolderInput from "@lucide/svelte/icons/folder-input";
  import Trash2 from "@lucide/svelte/icons/trash-2";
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
    /**
     * The pool the page's filter control has selected. `"all"` shows everything.
     *
     * Owned by the page because the control lives in the page toolbar, alongside the search box and
     * the New menu — the gallery should not grow a second set of filters underneath it.
     */
    filter = $bindable("all"),
    /** Pool names, pushed up so the page can render them in its own filter menu. */
    pools: poolSummary = $bindable([]),
    /** The class list, so the page's New menu can render its own class picker. */
    classes: classList = $bindable([]),
    /** Whether upload is allowed, pushed up so the New menu can hide the entry. */
    canUpload: canUploadBound = $bindable(false),
    /** Opens the upload dialog from the page's New menu. */
    uploadOpen = $bindable(false),
  }: {
    canUpload?: boolean;
    canClearPool?: boolean;
    filter?: string;
    pools?: { key: string; label: string; count: number }[];
    classes?: ClassOption[];
    uploadOpen?: boolean;
  } = $props();

  const UNPLACED = "unplaced";

  let loading = $state(true);
  let error = $state<string | null>(null);
  let pools = $state<Pool[]>([]);
  let classes = $state<ClassOption[]>([]);
  let unplacedCount = $state(0);
  /** Viewer permissions come from the server, so the UI cannot disagree with what it may do. */
  let serverCanUpload = $state(canUpload);
  let serverCanClear = $state(canClearPool);
  /** Filing an unplaced photo into a class is a manager action; claiming is not. */
  let serverCanFile = $state(false);
  let serverCanClaim = $state(true);

  let busy = $state<string | null>(null);
  let fileInput = $state<HTMLInputElement | null>(null);
  let uploadClass = $state("");
  let uploadSection = $state("");
  let uploadFiles = $state<File[]>([]);
  /** Skip the class pickers and send everything to the sorting queue. */
  let uploadUnplaced = $state(false);
  let moveTarget = $state<PoolPhoto | null>(null);
  let moveClass = $state("");
  let moveSection = $state("");
  let claimTarget = $state<PoolPhoto | null>(null);
  let claimClass = $state("");
  let claimSection = $state("");
  let claimStudentId = $state("");
  let claimClasses = $state<ClassOption[]>([]);
  let claimNeedsClass = $state(false);
  let claimResolvedLabel = $state<string | null>(null);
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
    filter === "all" ? pools : pools.filter((pool) => pool.key === filter)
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
      poolSummary = pools.map((pool) => ({
        key: pool.key,
        label: pool.label,
        count: pool.photos.length,
      }));
      classes = body.classes ?? [];
      classList = classes;
      unplacedCount = body.unplacedCount ?? 0;
      serverCanUpload = body.canUpload ?? false;
      canUploadBound = serverCanUpload;
      serverCanClear = body.canClearPool ?? false;
      serverCanFile = (body as { canFile?: boolean }).canFile ?? false;
      serverCanClaim = (body as { canClaim?: boolean }).canClaim ?? true;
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

  /**
   * Photos being uploaded, shown before the server has answered.
   *
   * A folder of 40 photos takes a while to compress and send, and an empty grid for that long reads
   * as a failure. Each entry holds a local object URL so the tile paints immediately; the list is
   * cleared and reconciled against the server's answer when the request settles.
   */
  let optimistic = $state<{ id: string; url: string; name: string }[]>([]);

  function clearOptimistic(): void {
    for (const entry of optimistic) URL.revokeObjectURL(entry.url);
    optimistic = [];
  }

  async function upload(files: FileList | null): Promise<void> {
    if (!files || files.length === 0) return;
    const key = uploadUnplaced ? "unplaced" : keyFor(uploadClass, uploadSection);
    if (!key) {
      toast.error("Choose a class and section first");
      return;
    }
    busy = "upload";

    optimistic = Array.from(files).map((file, index) => ({
      id: `${Date.now()}-${index}`,
      url: URL.createObjectURL(file),
      name: file.name,
    }));

    try {
      const payload = new FormData();
      if (uploadUnplaced) {
        payload.set("unplaced", "1");
      } else {
        const [classId, sectionId] = key.split("-");
        payload.set("classId", classId);
        payload.set("sectionId", sectionId);
      }

      /**
       * Compress here, not on the server.
       *
       * `compressImage` uses `OffscreenCanvas` and `createImageBitmap`, which exist in the browser
       * and nowhere else — calling it server-side threw on every upload. Shrinking here also means
       * the bytes crossing the network are already small, which is the latency that actually
       * matters for a folder of photos.
       */
      for (const file of files) {
        const compressed = await compressImage(file).catch(() => null);
        payload.append("files", compressed?.file ?? file);
      }

      const response = await fetch("/api/photos/upload", { method: "POST", body: payload });
      const body = (await response.json()) as { ok?: boolean; message?: string; error?: string };
      if (!response.ok || !body.ok) {
        toast.error(body.error ?? "Upload failed");
        return;
      }
      toast.success(body.message ?? "Photos added");
      uploadOpen = false;
      await load();
    } catch {
      toast.error("Upload failed");
    } finally {
      busy = null;
      clearOptimistic();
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
    claimClasses = [];
    claimResolvedLabel = null;
    claimNeedsClass = false;

    if (poolKey === UNPLACED) {
      /**
       * An unplaced photo has no class, so the **teacher's own** class decides the roster. As asking
       * them to re-pick what the system already knows is noise, `mine=1` resolves it server-side and
       * the dialog states which class it settled on for confirmation.
       */
      void loadMyRoster();
      return;
    }

    const [classId, sectionId] = poolKey.split("-");
    claimClass = classId ?? "";
    claimSection = sectionId ?? "";
    void loadRoster(poolKey);
  }

  /**
   * The caller's own roster, for claiming an unplaced photo.
   *
   * Three outcomes and each is shown differently: one class is stated as a confirmation, several
   * become a picker, and none (an admin, who belongs to no class) falls back to the full class list.
   */
  async function loadMyRoster(): Promise<void> {
    rosterLoading = true;
    try {
      const response = await fetch("/api/photos/roster?mine=1");
      if (!response.ok) return;
      const body = (await response.json()) as {
        students?: { id: number; fullName: string | null; admissionNo: number | null }[];
        classes?: ClassOption[];
        needsClass?: boolean;
        resolvedClass?: ClassOption | null;
      };
      roster = body.students ?? [];
      claimClasses = body.classes ?? [];
      claimNeedsClass = body.needsClass ?? false;
      claimResolvedLabel = body.resolvedClass
        ? `${body.resolvedClass.className ?? "Class"} ${body.resolvedClass.sectionName ?? ""}`.trim()
        : null;
    } finally {
      rosterLoading = false;
    }
  }

  /** An admin picks a class before the roster can be read. */
  async function pickClaimClass(value: string): Promise<void> {
    claimClass = value.split(":")[0] ?? "";
    claimSection = value.split(":")[1] ?? "";
    if (!claimClass || !claimSection) return;
    claimNeedsClass = false;
    await loadRoster(`${claimClass}-${claimSection}`);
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
    const claimed = claimTarget;
    busy = "claim";
    // A claimed photo leaves the pool, so removing the tile immediately is not a guess — it is the
    // outcome. Restored below if the write is refused.
    pools = pools.map((pool) => ({
      ...pool,
      photos: pool.photos.filter((photo) => photo.contentHash !== claimed.contentHash),
    }));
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
        await load();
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


{#snippet uploadFooter()}
  <Button variant="outline" onclick={() => (uploadOpen = false)}>Cancel</Button>
  <Button
    disabled={busy === "upload" ||
      (!uploadUnplaced && (uploadClass === "" || uploadSection === ""))}
    onclick={() => fileInput?.click()}
  >
    {busy === "upload" ? "Uploading…" : "Choose photos"}
  </Button>
{/snippet}

{#snippet moveFooter()}
  <Button variant="outline" onclick={() => (moveTarget = null)}>Cancel</Button>
  <Button disabled={busy === "move" || !moveClass || !moveSection} onclick={submitMove}>
    {busy === "move" ? "Moving…" : "File photo"}
  </Button>
{/snippet}

{#snippet claimFooter()}
  <Button variant="outline" onclick={() => (claimTarget = null)}>Cancel</Button>
  <Button disabled={busy === "claim" || !claimStudentId} onclick={submitClaim}>
    {busy === "claim" ? "Claiming…" : "Claim photo"}
  </Button>
{/snippet}

{#snippet clearFooter()}
  <Button variant="outline" onclick={() => (clearTarget = null)}>Cancel</Button>
  <Button variant="destructive" disabled={busy === "clear"} onclick={submitClear}>
    {busy === "clear" ? "Clearing…" : `Delete ${clearTarget?.photos.length ?? 0} photos`}
  </Button>
{/snippet}

{#snippet uploadBody()}
  <!--
    Unplaced first, because it is the escape hatch for the case that actually happens: a folder of
    photos with no class attached. Ticking it disables the pickers rather than hiding them, so the
    choice stays visible and reversible.
  -->
  <label
    class="flex min-h-11 cursor-pointer items-start gap-2.5 rounded-xl border border-border bg-card p-3"
  >
    <input
      type="checkbox"
      class="mt-0.5 size-4 shrink-0"
      checked={uploadUnplaced}
      onchange={(event) => (uploadUnplaced = event.currentTarget.checked)}
    />
    <span class="min-w-0">
      <span class="block text-sm font-medium text-foreground">Upload as unplaced</span>
      <span class="block text-pretty text-xs text-muted-foreground">
        Use this when you do not know the class. The photos wait in the Unplaced queue, where anyone
        can file them or claim them for a pupil.
      </span>
    </span>
  </label>

  <div class="grid gap-3 sm:grid-cols-2 {uploadUnplaced ? 'opacity-50' : ''}">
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
        disabled={uploadUnplaced}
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
        disabled={uploadUnplaced || uploadClass === ""}
        onchange={(next) => (uploadSection = next)}
      />
    </label>
  </div>

  <!--
    A drop target, not just a file input. An admin arrives with a folder, and a dashed panel that
    accepts a click or a drop is where a photo upload is expected to live.
  -->
  <label
    class="flex cursor-pointer flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-border bg-muted/20 px-4 py-8 text-center transition-colors hover:border-primary/40 hover:bg-primary/5"
  >
    <input
      bind:this={fileInput}
      type="file"
      accept="image/jpeg,image/png,image/webp"
      multiple
      class="sr-only"
      onchange={(event) => void upload(event.currentTarget.files)}
    />
    <FolderUp class="size-6 text-muted-foreground" />
    <span class="text-sm font-medium text-foreground">Choose photos</span>
    <span class="text-xs text-muted-foreground">
      {uploadFiles.length > 0
        ? `${uploadFiles.length} selected`
        : "JPEG, PNG or WebP. You can select many at once."}
    </span>
  </label>
{/snippet}

<div class="space-y-4">
  {#if error}
    <div
      class="flex items-start gap-2 rounded-xl border border-destructive/40 bg-destructive/10 p-3 text-sm text-destructive"
    >
      <TriangleAlert class="mt-0.5 size-4 shrink-0" />
      <p class="min-w-0 text-pretty">{error}</p>
    </div>
  {/if}

  {#if unplacedCount > 0}
    <div class="flex items-start gap-2 rounded-xl border border-border bg-muted/40 p-3">
      <FolderInput class="mt-0.5 size-4 shrink-0 text-muted-foreground" />
      <p class="min-w-0 text-pretty text-xs text-muted-foreground">
        <span class="font-medium text-foreground">{unplacedCount} photos are unplaced.</span>
        They came from an old import that stored no class. Pick
        <span class="font-medium">Unplaced</span> in the filter, then file each one or claim it for a
        pupil.
      </p>
    </div>
  {/if}

  {#if loading}
    <div class="flex items-center justify-center gap-2 py-12 text-sm text-muted-foreground">
      <Spinner class="size-4" /> Loading photos…
    </div>
  {:else if visiblePools.length === 0 && optimistic.length === 0}
    <div class="rounded-2xl border border-border bg-card p-10 text-center">
      <div
        class="mx-auto flex size-12 items-center justify-center rounded-full bg-muted/60"
      >
        <ImagePlus class="size-6 text-muted-foreground" />
      </div>
      <p class="mt-3 text-sm font-medium text-foreground">No photos yet</p>
      <p class="mt-1 text-pretty text-xs text-muted-foreground">
        {serverCanUpload
          ? "Add a class's photos and teachers can claim them for their pupils."
          : "Nothing has been added for your classes yet."}
      </p>
    </div>
  {:else}
    {#if busy === "upload" && optimistic.length > 0}
      <section class="space-y-3">
        <div class="flex min-w-0 items-center gap-2">
          <h3 class="text-sm font-semibold text-foreground">Uploading</h3>
          <span
            class="rounded-full bg-muted px-2 py-0.5 text-[11px] font-medium tabular-nums text-muted-foreground"
          >
            {optimistic.length}
          </span>
          <Spinner class="size-3.5 text-muted-foreground" />
        </div>
        <ul class="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">
          {#each optimistic as entry (entry.id)}
            <li class="overflow-hidden rounded-2xl border border-border bg-card">
              <div class="relative aspect-square overflow-hidden bg-muted/40">
                <img
                  src={entry.url}
                  alt={entry.name}
                  class="size-full object-cover opacity-60"
                />
                <!-- Local preview: the bytes exist, the server has not confirmed them yet. -->
                <div class="absolute inset-0 flex items-center justify-center">
                  <Spinner class="size-5 text-foreground" />
                </div>
              </div>
              <div class="space-y-0.5 p-2.5">
                <p class="truncate text-xs font-medium text-foreground" title={entry.name}>
                  {entry.name}
                </p>
                <p class="text-[11px] text-muted-foreground">Uploading…</p>
              </div>
            </li>
          {/each}
        </ul>
      </section>
    {/if}

    {#each visiblePools as pool (pool.key)}
      <section class="space-y-3">
        <div class="flex min-w-0 items-center justify-between gap-2">
          <div class="flex min-w-0 items-center gap-2">
            <h3 class="min-w-0 truncate text-sm font-semibold text-foreground">{pool.label}</h3>
            <span
              class="shrink-0 rounded-full bg-muted px-2 py-0.5 text-[11px] font-medium tabular-nums text-muted-foreground"
            >
              {pool.photos.length}
            </span>
          </div>
          {#if serverCanClear && pool.classId !== null && pool.photos.length > 0}
            <Button
              variant="ghost"
              size="icon-sm"
              class="text-muted-foreground hover:text-destructive"
              onclick={() => (clearTarget = pool)}
              aria-label={`Clear the ${pool.label} pool`}
              title="Clear this pool"
            >
              <Trash2 class="size-4" />
            </Button>
          {/if}
        </div>

        {#if pool.photos.length === 0}
          <p class="rounded-xl border border-border bg-card p-4 text-xs text-muted-foreground">
            This pool is empty.
          </p>
        {:else}
          <ul class="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">
            {#each pool.photos as photo (photo.contentHash)}
              <li
                class="group relative overflow-hidden rounded-2xl border border-border bg-card shadow-sm transition-all duration-200 hover:-translate-y-0.5 hover:border-primary/30 hover:shadow-lg focus-within:ring-2 focus-within:ring-ring/50"
              >
                <div class="relative aspect-square overflow-hidden bg-muted/40">
                  <img
                    src={photo.url}
                    alt={photo.originalName ?? "Pool photo"}
                    loading="lazy"
                    class="size-full object-cover transition-transform duration-300 ease-out group-hover:scale-105"
                  />
                  <!--
                    The action sits on the photo and fades in on hover, so a dense grid stays
                    scannable and the one thing available on a tile is obvious when you go for it.
                    On touch there is no hover, so it stays visible below `sm`.
                  -->
                  <div
                    class="pointer-events-none absolute inset-0 flex items-end justify-end bg-gradient-to-t from-black/50 via-transparent to-transparent p-2 opacity-0 transition-opacity duration-200 group-hover:opacity-100 focus-within:opacity-100 max-sm:pointer-events-auto max-sm:opacity-100 max-sm:bg-none"
                  >
                    <div class="pointer-events-auto flex items-center gap-1.5">
                      <!--
                        An unplaced photo has two possible actions and they are not the same:
                        claiming assigns it to a pupil and moves it out of the queue entirely, while
                        filing puts it in a class pool for later. A teacher sees only Claim — filing
                        is a manager decision and the endpoint refuses them.
                      -->
                      {#if serverCanClaim}
                        <Button
                          size="icon-sm"
                          variant="secondary"
                          class="shadow-md"
                          onclick={() => openClaim(photo, pool.key)}
                          aria-label={`Claim ${photo.originalName ?? "photo"} for a pupil`}
                          title="Claim for a pupil"
                        >
                          <UserCheck class="size-4" />
                        </Button>
                      {/if}
                      {#if pool.key === UNPLACED && serverCanFile}
                        <Button
                          size="icon-sm"
                          variant="secondary"
                          class="shadow-md"
                          onclick={() => openMove(photo)}
                          aria-label={`File ${photo.originalName ?? "photo"} into a class`}
                          title="File into a class"
                        >
                          <FolderInput class="size-4" />
                        </Button>
                      {/if}
                    </div>
                  </div>
                </div>
                <div class="space-y-0.5 p-2.5">
                  <p
                    class="truncate text-xs font-medium text-foreground"
                    title={photo.originalName ?? ""}
                  >
                    {photo.originalName ?? "Untitled"}
                  </p>
                  <p class="text-[11px] tabular-nums text-muted-foreground">
                    {formatSize(photo.size)}
                  </p>
                </div>
              </li>
            {/each}
          </ul>
        {/if}
      </section>
    {/each}
  {/if}
</div>

<DialogShell
  bind:open={uploadOpen}
  title="Add class photos"
  description="Photos go into that class's pool. Teachers claim them for their own pupils."
  footer={uploadFooter}
>
  {@render uploadBody()}
</DialogShell>

<DialogShell
  open={moveTarget !== null}
  onInteractOutside={() => (moveTarget = null)}
  onEscapeKeydown={() => (moveTarget = null)}
  title="File this photo"
  description={`${moveTarget?.originalName ?? "Photo"} — choose the class it belongs to.`}
  footer={moveFooter}
>
  <div class="grid gap-3 sm:grid-cols-2">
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
</DialogShell>

<DialogShell
  open={claimTarget !== null}
  onInteractOutside={() => (claimTarget = null)}
  onEscapeKeydown={() => (claimTarget = null)}
  title="Claim this photo"
  description="Pick the pupil this photo belongs to. It is removed from the pool once claimed."
  footer={claimFooter}
>
  {#if rosterLoading}
    <p class="flex items-center gap-2 py-4 text-sm text-muted-foreground">
      <Spinner class="size-4" /> Loading the class roster…
    </p>
  {:else if claimNeedsClass}
    <!--
      An admin belongs to no class, so there is nothing to resolve and they must choose. A teacher
      with several classes lands here too — one class is stated below instead of being asked about.
    -->
    <label class="flex min-w-0 flex-col gap-1">
      <span class="text-xs font-medium text-muted-foreground">Class and section</span>
      <PeopleSelect
        ariaLabel="Class and section"
        value={claimClass && claimSection ? `${claimClass}:${claimSection}` : ""}
        options={claimClasses.map((option) => ({
          value: `${option.classId}:${option.sectionId}`,
          label: `${option.className ?? "Class"} ${option.sectionName ?? ""}`.trim(),
        }))}
        placeholder="Select a class"
        onchange={(next) => void pickClaimClass(next)}
      />
    </label>
  {:else if roster.length === 0}
    <p class="rounded-lg border border-border bg-muted/40 p-3 text-xs text-muted-foreground">
      No pupils are available to claim for. Ask an administrator to add you to a class.
    </p>
  {:else}
    {#if claimResolvedLabel}
      <!-- Stated, not hidden: the class was inferred, so the clerk can see what was assumed. -->
      <p class="rounded-lg border border-border bg-muted/40 p-3 text-xs text-muted-foreground">
        Claiming for <span class="font-medium text-foreground">{claimResolvedLabel}</span>. Change
        class above if this is the wrong one.
      </p>
    {/if}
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
</DialogShell>

<DialogShell
  open={clearTarget !== null}
  onInteractOutside={() => (clearTarget = null)}
  onEscapeKeydown={() => (clearTarget = null)}
  title={`Clear ${clearTarget?.label ?? "pool"}?`}
  description="This deletes every unclaimed photo in that pool. Claimed photos are already on pupil records and are not affected."
  compact
  footer={clearFooter}
>
  <p class="text-sm text-muted-foreground">
    {clearTarget?.photos.length ?? 0} photo(s) will be removed from the pool.
  </p>
</DialogShell>
