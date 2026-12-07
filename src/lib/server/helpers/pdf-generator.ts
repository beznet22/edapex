import { writeFile, mkdir, readdir, rm, stat } from "fs/promises";
import { readFileSync, existsSync } from "fs";
import { join } from "path";
import { execFile } from "child_process";
import { promisify } from "util";
import { randomUUID } from "crypto";

const execFileAsync = promisify(execFile);

/**
 * On-demand PDF generation. **Stateless: nothing survives the call.**
 *
 * A request writes HTML, runs the renderer, reads the PDF back and deletes the directory — all
 * inside a `finally`, so a throw cannot leave one behind. The scratch directory is only ever a
 * hand-off between this process and `bin/html2pdf`, which takes a file path and has no stdin
 * (`html2pdf --help`: `Usage: html2pdf [OPTIONS] <INPUT>`).
 *
 * ## Why the scratch is not in `/dev/shm`
 *
 * tmpfs would keep the bytes off the disk entirely. Measured on the staging container it is not
 * worth the memory: `/dev/shm` averaged 45 ms per render and `./temp` averaged 45 ms — the binary is
 * bound by the render engine, not by two small writes (7 KB in, 41 KB out). Memory is more precious
 * than disk here, so the guarantee comes from the `finally` rather than from where the bytes live.
 *
 * ## The leak this replaced
 *
 * `returnPath: true` handed the caller a path and deliberately skipped cleanup, so
 * `assessment-publisher.service.ts` left one uniquely-named PDF on disk per publish, forever. The
 * option is gone — every caller gets a buffer and attaches that to the mail.
 *
 * The sweep is the second line of defence: a process killed between write and delete leaves a
 * directory nothing would otherwise remove. It runs on **every** call now, not once per process —
 * the module-level latch meant a container that restarted more often than the TTL never swept.
 */
const html2pdfPath = join(process.cwd(), "bin", "html2pdf");
const baseTempDir = join(process.cwd(), "temp");
const TEMP_DIR_TTL_MS = 60 * 60 * 1000;

interface GenerationResult {
  success: boolean;
  pdfBuffer?: Buffer;
  error?: string;
}

/**
 * Removes `temp/<uuid>/` directories left by a process that died before its own cleanup. Best
 * effort — a sweep failure must never fail a render.
 */
async function sweepStaleTempDirs(): Promise<void> {
  if (!existsSync(baseTempDir)) return;
  const now = Date.now();
  try {
    const entries = await readdir(baseTempDir, { withFileTypes: true });
    await Promise.all(
      entries
        .filter((entry) => entry.isDirectory())
        .map(async (entry) => {
          const dirPath = join(baseTempDir, entry.name);
          try {
            const stats = await stat(dirPath);
            if (now - stats.mtimeMs > TEMP_DIR_TTL_MS) {
              await rm(dirPath, { recursive: true, force: true });
            }
          } catch {
            // best-effort; ignore individual failures
          }
        })
    );
  } catch {
    // best-effort; ignore sweep failures
  }
}

/** Removes a scratch directory. Exported for callers that manage their own. */
export async function cleanup(dirPath: string) {
  try {
    await rm(dirPath, { recursive: true, force: true });
  } catch (err) {
    console.error(`Failed to clean up directory ${dirPath}:`, err);
  }
}

/**
 * Generate a PDF from HTML. Always returns a buffer; the caller never sees a path.
 *
 * @param params.htmlContent - The HTML string to render
 * @param params.fileName - Base name for the scratch files (without extension)
 */
export async function generate(params: {
  htmlContent: string;
  fileName: string;
}): Promise<GenerationResult> {
  const { htmlContent, fileName } = params;

  if (!htmlContent || typeof htmlContent !== "string") {
    return { success: false, error: "Invalid HTML content provided" };
  }
  if (!fileName || typeof fileName !== "string") {
    return { success: false, error: "Invalid file name provided" };
  }
  if (!existsSync(html2pdfPath)) {
    return { success: false, error: `html2pdf binary not found at: ${html2pdfPath}` };
  }

  await sweepStaleTempDirs();

  const uniqueTempDir = join(baseTempDir, randomUUID());
  // Sanitized to prevent path traversal and argument injection.
  const sanitizedFileName = fileName.replace(/[^a-zA-Z0-9._-]/g, "_");
  const tempHtmlFile = join(uniqueTempDir, `${sanitizedFileName}.html`);
  const tempPdfFile = join(uniqueTempDir, `${sanitizedFileName}.pdf`);

  try {
    await mkdir(uniqueTempDir, { recursive: true, mode: 0o755 });
    await writeFile(tempHtmlFile, htmlContent, "utf-8");

    // Flags accepted by the deployed bin/html2pdf (verified via --help):
    //   --page-size A4                  A4, A3, A5, Letter, Legal, Tabloid, or '210mmx297mm'
    //   --page-margin "4mm 2mm 2mm 2mm" 1/2/4 values, in mm
    //   -o <PATH>                       output path; defaults to <input>.pdf alongside the input
    // The binary accepts neither --margins, --scale nor --background.
    const commandArgs = [
      "--page-size", "A4",
      "--page-margin", "4mm 2mm 2mm 2mm",
      "-o", tempPdfFile,
      tempHtmlFile,
    ];

    let stderrText = "";
    try {
      const { stderr } = await execFileAsync(html2pdfPath, commandArgs, {
        shell: false,
        timeout: 30_000,
        maxBuffer: 64 * 1024 * 1024,
      });
      stderrText = Buffer.isBuffer(stderr) ? stderr.toString("utf-8") : String(stderr ?? "");
    } catch (execError: unknown) {
      const stderr =
        typeof execError === "object" && execError !== null && "stderr" in execError
          ? Buffer.isBuffer((execError as { stderr?: unknown }).stderr)
            ? ((execError as { stderr: Buffer }).stderr.toString("utf-8"))
            : String((execError as { stderr?: unknown }).stderr ?? "")
          : "";
      const message = execError instanceof Error ? execError.message : String(execError);
      return {
        success: false,
        error: stderr
          ? `html2pdf execution failed: ${message} | stderr: ${stderr.trim()}`
          : `html2pdf execution failed: ${message}`,
      };
    }

    if (!existsSync(tempPdfFile)) {
      return {
        success: false,
        error: stderrText
          ? `html2pdf produced no output. stderr: ${stderrText.trim()}`
          : "html2pdf produced no output (no stderr captured).",
      };
    }

    return { success: true, pdfBuffer: readFileSync(tempPdfFile) };
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    return { success: false, error: `Generation failed: ${message}` };
  } finally {
    // Unconditional: every return above leaves nothing behind.
    await cleanup(uniqueTempDir);
  }
}
