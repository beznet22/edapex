<script lang="ts">
  import PdfViewer from "$lib/components/people/scan/pdf-viewer.svelte";

  let { data } = $props();

  /**
   * `mode === "real"` only when the caller is signed in *and* gave a pupil and a term; every other
   * case renders the static sample, so this page is usable from a phone that is not signed in.
   */
  const pdfUrl =
    data.mode === "real" && data.studentId !== null && data.examTypeId !== null
      ? `/api/people/marks/pdf/${data.studentId}?exam=${data.examTypeId}`
      : data.sampleUrl;

  /**
   * Renders through the **same** component the result sheet uses. This page exists to diagnose that
   * sheet, so a duplicated renderer would make it diagnose something else.
   */
  const wasmUrl = "/pdfjs/pdfium.wasm";

  let containerWidth = $state(0);
  let containerHeight = $state(0);
  let containerRef = $state<HTMLDivElement | null>(null);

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
</script>

<svelte:head>
  <title>PDF viewer test</title>
</svelte:head>

<div class="mx-auto flex max-w-3xl flex-col gap-4 p-6">
  <div class="rounded-lg border border-border p-4 text-sm">
    <p><strong>mode:</strong> {data.mode}</p>
    <p class="mt-1"><strong>pdf url:</strong> <code class="break-all">{pdfUrl}</code></p>
    <p class="mt-1"><strong>wasm url:</strong> <code>{wasmUrl}</code></p>
    <p class="mt-1 flex flex-wrap gap-3">
      <a class="text-primary underline" href={pdfUrl} target="_blank" rel="noopener">
        Open the PDF directly
      </a>
      <a class="text-primary underline" href={wasmUrl} target="_blank" rel="noopener">
        Fetch the WASM
      </a>
    </p>
    <p class="mt-2 text-muted-foreground">
      If the direct link downloads a PDF but nothing renders below, the viewer is at fault. If the
      direct link itself fails, the endpoint is.
    </p>
  </div>

  <div class="h-[70dvh] rounded-lg border border-border p-2" bind:this={containerRef}>
    <PdfViewer url={pdfUrl} width={containerWidth} height={containerHeight} />
  </div>
</div>
