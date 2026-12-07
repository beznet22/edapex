<script lang="ts">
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
  import { Spinner } from "$lib/components/ui/spinner";
  import { Alert, AlertDescription } from "$lib/components/ui/alert";

  /**
   * One PDF viewer, used by every surface that shows a result.
   *
   * There used to be two: this one and a near-copy on a throwaway `/pdf-test` page. They had
   * drifted — the sheet checked only `isLoaded`, so a document that failed to fetch rendered a
   * spinner forever, while the test copy surfaced the error and worked. A viewer that is duplicated
   * is a viewer that diverges, and this cost several rounds of diagnosis. The test page is gone;
   * there is one copy to keep honest.
   *
   * `worker: false` and a local `wasmUrl` are both deliberate:
   *
   *   - `usePdfiumEngine()` defaults to `https://cdn.jsdelivr.net/...` for the WASM. A blocked CDN
   *     made the engine wait forever with no error, which read as "the sheet is broken".
   *   - The worker path needs a second module graph and, in some browsers, a cross-origin-isolated
   *     context. One A4 page does not need a worker.
   *
   * The file is vendored at `static/pdfjs/pdfium.wasm`; a package import failed inside the Docker
   * build and a content-hashed asset path breaks on the next build.
   */
  let {
    /** The PDF to show. When null, the caller's own empty state is used. */
    url,
    /** Container width, measured by the caller. 0 falls back to natural size. */
    width = 0,
    /** Container height. Without it an A4 page at full width overflows and scrolls. */
    height = 0,
    /** Where to send the user when the document itself fails. */
    onretry,
  }: {
    url: string | null;
    width?: number;
    height?: number;
    onretry?: () => void;
  } = $props();

  /**
   * Fit, don't crop.
   *
   * Scaling by width alone makes an A4 page taller than a 70dvh sheet, so the viewer grows a
   * horizontal *and* a vertical scrollbar and reads as broken rather than zoomed out. The smaller
   * ratio is the largest scale at which the whole page fits.
   */
  function fitScale(
    pageWidth: number,
    pageHeight: number,
    containerWidth: number,
    containerHeight: number
  ): number {
    if (!containerWidth) return 1;
    if (!containerHeight) return containerWidth / pageWidth;
    return Math.min(containerWidth / pageWidth, containerHeight / pageHeight);
  }

  const WASM_URL = "/pdfjs/pdfium.wasm";

  const engine = usePdfiumEngine({ wasmUrl: WASM_URL, worker: false });

  /**
   * The document is fetched here first, before the engine sees it.
   *
   * PDFium reports a bare `FPDF_LoadMemDocument failed` for any bytes it cannot parse, so handing it
   * an endpoint response directly turns every server-side fault into the same opaque message. The
   * endpoint answers `{"error": "…"}` with a 403 or 500 when a report cannot be produced, and that
   * JSON was reaching PDFium as if it were a PDF.
   *
   * Pre-fetching converts all of that into the actual status and message. The bytes are then handed
   * to the engine as a blob, so there is no second request.
   */
  type Source = {
    loading: boolean;
    url: string | null;
    error: string | null;
  };

  let source = $state<Source>({ loading: false, url: null, error: null });

  $effect(() => {
    const requested = url;
    if (!requested) {
      source = { loading: false, url: null, error: null };
      return;
    }

    let cancelled = false;
    source = { loading: true, url: null, error: null };

    void (async () => {
      try {
        const response = await fetch(requested, { headers: { accept: "application/pdf" } });
        if (cancelled) return;

        if (!response.ok) {
          // The route returns JSON on failure; surface its message rather than a parse error.
          const detail = await response
            .clone()
            .json()
            .then((body: unknown) =>
              typeof body === "object" && body !== null && "error" in body
                ? String((body as { error: unknown }).error)
                : ""
            )
            .catch(() => "");
          source = {
            loading: false,
            url: null,
            error: detail || `The server returned ${response.status}`,
          };
          return;
        }

        const contentType = response.headers.get("content-type") ?? "";
        if (!contentType.includes("application/pdf")) {
          source = {
            loading: false,
            url: null,
            error: `The server did not return a PDF (got ${contentType || "no content type"})`,
          };
          return;
        }

        /**
         * A `blob:` URL keeps the engine's own fetch away from the session cookie, the redirect
         * handling and any auth middleware — the bytes are already here.
         */
        const blob = await response.blob();
        if (cancelled) return;
        source = { loading: false, url: URL.createObjectURL(blob), error: null };
      } catch (cause) {
        if (cancelled) return;
        source = {
          loading: false,
          url: null,
          error: cause instanceof Error ? cause.message : "The result sheet could not be fetched",
        };
      }
    })();

    return () => {
      cancelled = true;
    };
  });

  /** Release the blob when it is replaced or the component goes away. */
  $effect(() => {
    const current = source.url;
    if (!current || !current.startsWith("blob:")) return;
    return () => URL.revokeObjectURL(current);
  });

  const plugins = $derived([
    createPluginRegistration(DocumentManagerPluginPackage, {
      initialDocuments: source.url ? [{ url: source.url }] : [],
    }),
    createPluginRegistration(ViewportPluginPackage),
    createPluginRegistration(ScrollPluginPackage),
    createPluginRegistration(RenderPluginPackage),
  ]);
</script>

{#if source.error}
  <div class="flex h-full items-center justify-center p-6 text-center">
    <Alert variant="destructive">
      <AlertDescription>The result sheet could not be loaded: {source.error}</AlertDescription>
    </Alert>
  </div>
{:else if engine.error}
  <div class="flex h-full items-center justify-center p-6 text-center">
    <Alert variant="destructive">
      <AlertDescription>
        The PDF engine could not start: {engine.error.message}
      </AlertDescription>
    </Alert>
  </div>
{:else if !engine.engine}
  <div class="flex h-full items-center justify-center gap-2 text-sm text-muted-foreground">
    <Spinner class="size-4" />
    Loading the PDF engine…
  </div>
{:else if !url}
  <div class="flex h-full items-center justify-center text-sm text-muted-foreground">
    No document to show.
  </div>
{:else}
  <EmbedPDF engine={engine.engine} {plugins}>
    {#snippet children({ activeDocumentId })}
      {#if activeDocumentId}
        {@const documentId = activeDocumentId}
        <DocumentContent {documentId}>
          {#snippet children(documentContent)}
            {#if documentContent.isError}
              <!--
                The failure the sheet used to swallow: the document was created but could not be
                fetched or parsed, and `isLoaded` simply stayed false forever.
              -->
              <div class="flex h-full items-center justify-center p-6 text-center">
                <Alert variant="destructive">
                  <AlertDescription>
                    The result sheet could not be loaded
                    {documentContent.documentState.error
                      ? `: ${documentContent.documentState.error}`
                      : ""}.
                    {#if onretry}
                      <button class="ml-1 underline" type="button" onclick={onretry}>
                        Try again
                      </button>
                    {/if}
                  </AlertDescription>
                </Alert>
              </div>
            {:else if documentContent.isLoaded}
              {#snippet renderPage(page: RenderPageProps)}
                {@const pageScale = fitScale(page.width, page.height, width, height)}
                <div
                  style:width="{page.width * pageScale}px"
                  style:height="{page.height * pageScale}px"
                  class="origin-top"
                >
                  <RenderLayer {documentId} pageIndex={page.pageIndex} scale={pageScale} />
                </div>
              {/snippet}
              <!--
                Explicit height on the viewport. `size-full` inside a flex parent whose height comes
                from `flex-1` in a `dvh` box can resolve to zero, and a zero-height viewport renders
                nothing while every other part of the sheet still paints.
              -->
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
          No active document was created.
        </div>
      {/if}
    {/snippet}
  </EmbedPDF>
{/if}
