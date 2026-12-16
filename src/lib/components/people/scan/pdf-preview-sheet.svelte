<script lang="ts">
  import ResponsiveSheet from "$lib/components/shared/responsive-sheet.svelte";
  import { Button } from "$lib/components/ui/button";
  import { Spinner } from "$lib/components/ui/spinner";
  import { Alert, AlertDescription } from "$lib/components/ui/alert";
  import Download from "@lucide/svelte/icons/download";
  import PdfViewer from "./pdf-viewer.svelte";

  /**
   * Result PDF preview (plan Gate 4).
   *
   * `ResponsiveSheet` gives a bottom sheet on mobile and a slide-over on desktop; `dvh` keeps the
   * scroller inside the sheet so vertical panning never dismisses it.
   *
   * All engine wiring lives in `pdf-viewer.svelte`. While this component owned its own copy the two
   * drifted: this one checked only `isLoaded`, so a document that failed to fetch spun forever and
   * read as a layout bug. One viewer cannot diverge from itself.
   */
  let {
    open = $bindable(false),
    studentName = "",
    pdfUrl = null,
    loading = false,
    error = null,
    canPublish = false,
    publishLabel = "Publish",
    publishing = false,
    onpublish,
  }: {
    open: boolean;
    studentName?: string;
    pdfUrl?: string | null;
    loading?: boolean;
    error?: string | null;
    canPublish?: boolean;
    /** The preview serves a first publish and a re-send, so the label says which. */
    publishLabel?: string;
    publishing?: boolean;
    onpublish?: () => void;
  } = $props();

  let containerWidth = $state(0);
  let containerHeight = $state(0);
  let containerRef = $state<HTMLDivElement | null>(null);

  /**
   * Both dimensions are observed, not just width: the viewer fits the page inside whichever is
   * tighter. Measuring width alone made an A4 page overflow a 70dvh sheet and grow scrollbars.
   */
  $effect(() => {
    if (!containerRef) return;
    const observer = new ResizeObserver((entries) => {
      const box = entries[0]?.contentRect;
      containerWidth = box?.width ?? 0;
      containerHeight = box?.height ?? 0;
    });
    observer.observe(containerRef);
    return () => observer.disconnect();
  });

  function download(): void {
    if (!pdfUrl) return;
    const anchor = document.createElement("a");
    anchor.href = pdfUrl;
    anchor.download = `${studentName || "result"}.pdf`;
    anchor.click();
  }
</script>

<ResponsiveSheet
  bind:open
  title="Result sheet"
  description={studentName || undefined}
  contentClass="md:max-w-4xl"
>
  {#snippet footer()}
    <div class="flex flex-col gap-2 sm:flex-row sm:justify-end">
      <Button variant="outline" disabled={!pdfUrl} onclick={download}>
        <Download class="size-4" />
        Download PDF
      </Button>
      {#if canPublish && onpublish}
        <Button disabled={publishing} onclick={onpublish}>
          {publishing ? "Publishing…" : publishLabel}
        </Button>
      {/if}
    </div>
  {/snippet}

  <div class="flex h-[70dvh] flex-col overflow-hidden px-4 pb-2" bind:this={containerRef}>
    {#if error}
      <Alert variant="destructive">
        <AlertDescription>{error}</AlertDescription>
      </Alert>
    {:else if loading || !pdfUrl}
      <div class="flex flex-1 items-center justify-center gap-2 text-sm text-muted-foreground">
        <Spinner class="size-4" />
        Preparing the result sheet…
      </div>
    {:else}
      <PdfViewer url={pdfUrl} width={containerWidth} height={containerHeight} />
    {/if}
  </div>
</ResponsiveSheet>
