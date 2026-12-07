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
   * One PDF viewer, used by the result sheet and by `/pdf-test`.
   *
   * The two had drifted: the sheet checked only `isLoaded`, so a document that failed to fetch
   * rendered a spinner forever, while the test page surfaced the error and worked. A viewer that is
   * duplicated is a viewer that diverges, and this cost several rounds of diagnosis.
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
    /** Width the page is scaled to; 0 falls back to natural size. */
    width = 0,
    /** Where to send the user when the document itself fails. */
    onretry,
  }: {
    url: string | null;
    width?: number;
    onretry?: () => void;
  } = $props();

  const WASM_URL = "/pdfjs/pdfium.wasm";

  const engine = usePdfiumEngine({ wasmUrl: WASM_URL, worker: false });

  const plugins = $derived([
    createPluginRegistration(DocumentManagerPluginPackage, {
      initialDocuments: url ? [{ url }] : [],
    }),
    createPluginRegistration(ViewportPluginPackage),
    createPluginRegistration(ScrollPluginPackage),
    createPluginRegistration(RenderPluginPackage),
  ]);
</script>

{#if engine.error}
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
                {@const pageScale = width ? width / page.width : 1}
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
