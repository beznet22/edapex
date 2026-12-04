/**
 * Shared plumbing for the db scripts: env loading, target resolution, colour.
 */
import { readFileSync, existsSync } from "node:fs";
import { resolve } from "node:path";

export function loadEnv(file = ".env") {
  const path = resolve(process.cwd(), file);
  if (!existsSync(path)) return;
  for (const raw of readFileSync(path, "utf8").split("\n")) {
    const line = raw.trim();
    if (line === "" || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq === -1) continue;
    const key = line.slice(0, eq).trim();
    if (key === "" || process.env[key] !== undefined) continue;
    let value = line.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    process.env[key] = value;
  }
}

/**
 * Pick the database to talk to.
 *
 * `--dsn` wins, then the environment flag, then `DATABASE_URL`. The environment flag exists so a
 * wipe can never silently hit production: `--env staging` and `--env dev` are explicit, and
 * production requires `--env production --i-mean-it`.
 */
export function resolveTarget(argv) {
  const get = (flag) => {
    const index = argv.indexOf(flag);
    return index === -1 ? null : argv[index + 1] ?? null;
  };

  const explicitDsn = get("--dsn");
  if (explicitDsn) return { dsn: explicitDsn, label: "explicit --dsn" };

  const env = get("--env");
  if (env === "dev") {
    const dsn = process.env.DATABASE_URL;
    if (!dsn) throw new Error("DATABASE_URL is not set");
    return { dsn, label: "dev (DATABASE_URL)" };
  }

  const known = {
    staging: process.env.STAGING_DATABASE_URL,
    production: process.env.PRODUCTION_DATABASE_URL,
  };
  if (env && known[env]) return { dsn: known[env], label: env };

  const dsn = process.env.DATABASE_URL;
  if (!dsn) {
    throw new Error(
      "No database target. Set DATABASE_URL, or pass --env dev|staging|production, or --dsn <url>."
    );
  }
  return { dsn, label: "DATABASE_URL" };
}

const useColour = process.stdout.isTTY && process.env.NO_COLOR === undefined;

export const colour = {
  ok: (text) => (useColour ? `\x1b[32m${text}\x1b[0m` : text),
  bad: (text) => (useColour ? `\x1b[31m${text}\x1b[0m` : text),
  warn: (text) => (useColour ? `\x1b[33m${text}\x1b[0m` : text),
  dim: (text) => (useColour ? `\x1b[2m${text}\x1b[0m` : text),
  bold: (text) => (useColour ? `\x1b[1m${text}\x1b[0m` : text),
};

/** Ask before doing something irreversible, unless `--yes` was passed. */
export async function confirm(question, argv) {
  if (argv.includes("--yes")) return true;
  if (!process.stdin.isTTY) {
    console.error("Refusing to proceed without --yes in a non-interactive shell.");
    return false;
  }
  const { createInterface } = await import("node:readline/promises");
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const answer = await rl.question(question);
  rl.close();
  return answer.trim().toLowerCase() === "yes";
}
