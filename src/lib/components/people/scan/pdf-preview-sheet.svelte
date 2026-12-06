<script lang="ts">
  import ResponsiveSheet from "$lib/components/shared/responsive-sheet.svelte";
  import { Button } from "$lib/components/ui/button";
  import { Spinner } from "$lib/components/ui/spinner";
  import { Alert, AlertDescription } from "$lib/components/ui/alert";
  import Download from "@lucide/svelte/icons/download";
  import { usePdfiumEngine } from "@embedpdf/engines/svelte";
  import { EmbedPDF } from "@embedpdf/core/svelte";
  import { createPluginRegistration } from "@embedpdf/core";
  import { ViewportPluginPackage, Viewport } from "@embedpdf/plugin-viewport/svelte";
  import {
    Scroller,
    ScrollPluginPackage,
    type RenderPageProps,
  } from "@embedpdf/plugin-scroll/svelte";
  import {
    DocumentManagerPluginPackage,
    DocumentContent,
  } from "@embedpdf/plugin-document-manager/svelte";
  import { RenderLayer, RenderPluginPackage } from "@embedpdf/plugin-render/svelte";

  /**
   * Result PDF preview (plan Gate 4).
   *
   * `ResponsiveSheet` gives a bottom sheet on mobile and a slide-over on desktop; `dvh` keeps the
   * scroller inside the sheet so vertical panning never dismisses it. Rendering uses the project's
   * existing `@embedpdf` setup, the same one `/files` uses — no new dependency and no `<iframe>`
   * (which cannot pinch-zoom and prints poorly on iOS).
   *
   * The engine is given an explicit **local** `wasmUrl`. `usePdfiumEngine()` otherwise defaults to
   * `https://cdn.jsdelivr.net/...`, and on a school network that CDN is commonly blocked or slow —
   * the engine then waits forever and the sheet shows a spinner with no way to tell why. The file is
   * served from the app's own origin, so it works offline and behind a restrictive proxy.
   */
  let {
    open = $bindable(false),
    studentName = "",
    pdfUrl = null,
    loading = false,
    error = null,
    canPublish = false,
    publishing = false,
    onpublish,
  }: {
    open: boolean;
    studentName?: string;
    pdfUrl?: string | null;
    loading?: boolean;
    error?: string | null;
    canPublish?: boolean;
    publishing?: boolean;
    onpublish?: () => void;
  } = $props();

  let containerWidth = $state(0);
  let containerRef = $state<HTMLDivElement | null>(null);

  /**
   * Vite hashes the asset, so the path is not fixed; `?url` gives the emitted URL at build time.
   * The same file is already in `build/client/_app/immutable/assets/pdfium.*.wasm`.
   */
  /**
   * Served from `static/pdfjs/pdfium.wasm` — copied into the image at `/app/static`.
   *
   * A package import (`@embedpdf/pdfium/pdfium.wasm?url`) resolved locally but failed inside the
   * Docker build, and a literal `/_app/immutable/assets/pdfium.<hash>.wasm` breaks whenever the hash
   * changes. A vendored copy under `static/` has one stable URL and no build-time resolution.
   */
  const wasmUrl = "/pdfjs/pdfium.wasm";

  const pdfEngine = usePdfiumEngine({
    wasmUrl,
    /**
     * Main thread rather than the worker. The worker path needs a second module graph and a
     * cross-origin-isolated context in some browsers; running direct removes one failure mode while
     * this is being diagnosed. A single A4 page does not need a worker.
     */
    worker: false,
  });

  const plugins = $derived(
    pdfUrl
      ? [
          createPluginRegistration(DocumentManagerPluginPackage, {
            initialDocuments: [{ url: pdfUrl }],
          }),
          createPluginRegistration(ViewportPluginPackage),
          createPluginRegistration(ScrollPluginPackage),
          createPluginRegistration(RenderPluginPackage),
        ]
      : []
  );

  $effect(() => {
    if (!containerRef) return;
    const observer = new ResizeObserver((entries) => {
      containerWidth = entries[0]?.contentRect.width ?? 0;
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
          {publishing ? "Publishing…" : "Publish"}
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
    {:else if pdfEngine.error}
      <!--
        The engine reports its own failure. Without this the sheet spun forever: `isLoading` stayed
        true while the WASM fetch silently failed, and nothing on screen said so.
      -->
      <Alert variant="destructive">
        <AlertDescription>
          The PDF engine could not start: {pdfEngine.error.message}
        </AlertDescription>
      </Alert>
    {:else if !pdfEngine.engine}
      <div class="flex flex-1 items-center justify-center gap-2 text-sm text-muted-foreground">
        <Spinner class="size-4" />
        Loading the PDF engine…
      </div>
    {:else}
      <div class="relative h-full w-full overflow-hidden">
        <EmbedPDF engine={pdfEngine.engine} {plugins}>
          {#snippet children({ activeDocumentId })}
            {#if activeDocumentId}
              {@const documentId = activeDocumentId}
              <DocumentContent {documentId}>
                {#snippet children(documentContent)}
                  {#if documentContent.isLoaded}
                    {#snippet renderPage(page: RenderPageProps)}
                      {@const pageScale = containerWidth ? containerWidth / page.width : 1}
                      <div
                        style:width="{page.width * pageScale}px"
                        style:height="{page.height * pageScale}px"
                        class="origin-top"
                      >
                        <RenderLayer {documentId} pageIndex={page.pageIndex} scale={pageScale} />
                      </div>
                    {/snippet}
                    <Viewport {documentId} class="relative h-full w-full overflow-x-hidden">
                      <Scroller {documentId} {renderPage} />
                    </Viewport>
                  {:else}
                    <div class="flex h-full items-center justify-center gap-2 text-sm text-muted-foreground">
                      <Spinner class="size-4" />
                      Loading the result sheet…
                    </div>
                  {/if}
                {/snippet}
              </DocumentContent>
            {:else}
              <div class="flex h-full items-center justify-center text-sm text-muted-foreground">
                The result sheet could not be opened.
              </div>
            {/if}
          {/snippet}
        </EmbedPDF>
      </div>
    {/if}
  </div>
</ResponsiveSheet>
