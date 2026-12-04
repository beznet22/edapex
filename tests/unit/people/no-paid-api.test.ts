import { describe, expect, it } from "vitest";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";

/**
 * Guards that no unit test reaches a paid API.
 *
 * `pnpm test` runs the `unit` project, and unit tests must be free and offline. An accuracy
 * rehearsal that calls DeepSeek costs real money and is nondeterministic, so it belongs in
 * `tests/integration/` behind `RUN_LIVE_E2E=1` — where `pnpm test` cannot reach it.
 *
 * This exists because that exact mistake was made: the Gate 1 rehearsal was first written into
 * `tests/unit/` and ran on every `pnpm test`, spending credit each time.
 */

const PAID_ENDPOINTS = [
  "api.deepseek.com",
  "generativelanguage.googleapis.com",
  "api.mistral.ai",
];

/**
 * Modules that actually perform a paid network call. Matched as an import target, not a substring,
 * so `scan-extraction-schema` (pure Zod, no network) is not caught by `scan-extract`.
 */
const PAID_MODULES = [
  "people/scan/scan-extract",
  "mistral-ocr.service",
];

/** This file names the endpoints it forbids, so it must exclude itself. */
const SELF = "no-paid-api.test.ts";

async function walk(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true });
  const files: string[] = [];
  for (const entry of entries) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) files.push(...(await walk(path)));
    else if (entry.name.endsWith(".test.ts")) files.push(path);
  }
  return files;
}

describe("unit tests never spend money", () => {
  it("no unit test calls a paid provider", async () => {
    const files = await walk("tests/unit");
    const offenders: string[] = [];

    for (const file of files) {
      if (file.endsWith(SELF)) continue;
      const source = await readFile(file, "utf8");

      if (PAID_ENDPOINTS.some((endpoint) => source.includes(endpoint))) {
        offenders.push(`${file} (endpoint)`);
        continue;
      }

      // Only an actual import counts: naming the module in a comment or a type import from a
      // sibling schema file is not a call.
      // Exact path ending, because `scan-extract` is a prefix of `scan-extraction-schema` —
      // a pure Zod module that makes no calls and must not be flagged.
      const importsPaidModule = [...source.matchAll(/from\s+"([^"]+)"/g)].some(([, target]) =>
        PAID_MODULES.some((module) => target.endsWith(`/${module}`))
      );
      if (importsPaidModule) offenders.push(`${file} (module)`);
    }

    expect(offenders, "move these to tests/integration/ behind RUN_LIVE_E2E=1").toEqual([]);
  });

  it("the paid rehearsal lives in the integration project", async () => {
    const integration = await readdir("tests/integration");
    expect(integration).toContain("scan-gate1-accuracy.test.ts");

    const source = await readFile("tests/integration/scan-gate1-accuracy.test.ts", "utf8");
    // Gated on the repo's existing convention, not a bespoke flag.
    expect(source).toContain('process.env.RUN_LIVE_E2E === "1"');
    expect(source).toContain("describe.skipIf(!ENABLED)");
  });

  it("the file it replaced is not still sitting in unit", async () => {
    const unit = await walk("tests/unit");
    expect(unit.some((f) => f.includes("gate1"))).toBe(false);
  });
});
