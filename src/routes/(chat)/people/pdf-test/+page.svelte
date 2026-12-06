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

  let { data } = $props();

  const pdfUrl =
    data.studentId !== null && data.examTypeId !== null
      ? `/api/people/marks/pdf/${data.studentId}?exam=${data.examTypeId}`
      : null;

  /**
   * Served from `static/pdfjs/pdfium.wasm` — copied into the image at `/app/static`.
   *
   * A package import (`@embedpdf/pdfium/pdfium.wasm?url`) resolved locally but failed inside the
   * Docker build, and a literal `/_app/immutable/assets/pdfium.<hash>.wasm` breaks whenever the hash
   * changes. A vendored copy under `static/` has one stable URL and no build-time resolution.
   */
  const wasmUrl = "/pdfjs/pdfium.wasm";

  const pdfEngine = usePdfiumEngine({ wasmUrl, worker: false });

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

  /** Every intermediate state is printed, so a stall names itself instead of spinning. */
  const stage = $derived.by(() => {
    if (!pdfUrl) return "no student/exam in the URL";
    if (pdfEngine.error) return `engine error: ${pdfEngine.error.message}`;
    if (!pdfEngine.engine) return "engine not ready";
    return "engine ready";
  });
</script>

<svelte:head>
  <title>PDF test</title>
</svelte:head>

<div class="mx-auto flex max-w-3xl flex-col gap-4 p-6">
  <div class="rounded-lg border border-border p-4 text-sm">
    <p><strong>student:</strong> {data.studentId ?? "—"} · <strong>exam:</strong> {data.examTypeId ?? "—"}</p>
    <p class="mt-1"><strong>pdf url:</strong> <code>{pdfUrl ?? "—"}</code></p>
    <p class="mt-1"><strong>wasm url:</strong> <code>{wasmUrl}</code></p>
    <p class="mt-1"><strong>stage:</strong> {stage}</p>
    <p class="mt-1">
      <a class="text-primary underline" href={pdfUrl ?? "#"} target="_blank" rel="noopener">
        Open the PDF directly
      </a>
    </p>
  </div>

  <div class="h-[70dvh] rounded-lg border border-border p-2">
    {#if !pdfEngine.engine}
      <div class="flex h-full items-center justify-center text-sm text-muted-foreground">
        {pdfEngine.error ? `Engine failed: ${pdfEngine.error.message}` : "Starting the PDF engine…"}
      </div>
    {:else}
      <EmbedPDF engine={pdfEngine.engine} {plugins}>
        {#snippet children({ activeDocumentId })}
          {#if activeDocumentId}
            {@const documentId = activeDocumentId}
            <DocumentContent {documentId}>
              {#snippet children(documentContent)}
                {#if documentContent.isLoaded}
                  {#snippet renderPage(page: RenderPageProps)}
                    {@const pageScale = 1}
                    <div
                      style:width="{page.width * pageScale}px"
                      style:height="{page.height * pageScale}px"
                    >
                      <RenderLayer {documentId} pageIndex={page.pageIndex} scale={pageScale} />
                    </div>
                  {/snippet}
                  <Viewport {documentId} class="relative h-full w-full overflow-x-hidden">
                    <Scroller {documentId} {renderPage} />
                  </Viewport>
                {:else}
                  <div class="flex h-full items-center justify-center text-sm text-muted-foreground">
                    Document loading…
                  </div>
                {/if}
              {/snippet}
            </DocumentContent>
          {:else}
            <div class="flex h-full items-center justify-center text-sm text-muted-foreground">
              No active document
            </div>
          {/if}
        {/snippet}
      </EmbedPDF>
    {/if}
  </div>
</div>
