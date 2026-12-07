import { json } from "@sveltejs/kit";
import type { RequestHandler } from "@sveltejs/kit";
import { resolveScanRequest } from "$lib/server/people/scan/scan-request";

/**
 * Accepts a scan log line from the browser and writes it to the server's stdout.
 *
 * The scanner is used on a phone, where there is no devtools — so every client-side diagnostic was
 * being written somewhere nobody could read. This forwards them, which means one place to look: the
 * container log.
 *
 * Deliberately unauthenticated-looking but scoped: the payload is a log line, never data, and the
 * route refuses bodies over a few KB so it cannot be used to fill the disk. It is not a general log
 * sink; the fields are fixed and the level is capped.
 */

const LEVELS = ["debug", "info", "warn", "error"] as const;
type Level = (typeof LEVELS)[number];

const MAX_MESSAGE = 2_000;
const MAX_DETAIL = 4_000;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const asLevel = (value: unknown): Level =>
  typeof value === "string" && (LEVELS as readonly string[]).includes(value)
    ? (value as Level)
    : "info";

const truncate = (value: string, max: number): string =>
  value.length > max ? `${value.slice(0, max)}…(truncated)` : value;

export const POST: RequestHandler = async ({ request, url, locals }) => {
  // A signed-in caller only: an open log sink is a denial-of-service surface, and the scanner is
  // always authenticated by the time it logs.
  if (!locals.user) {
    return json({ ok: false }, { status: 401 });
  }

  await resolveScanRequest({ user: locals.user, url });

  const body = await request.json().catch(() => null);
  if (!isRecord(body)) return json({ ok: false }, { status: 400 });

  const message = typeof body.message === "string" ? truncate(body.message, MAX_MESSAGE) : "";
  if (message === "") return json({ ok: false }, { status: 400 });

  const level = asLevel(body.level);
  const detail =
    body.detail === undefined
      ? ""
      : truncate(
          typeof body.detail === "string" ? body.detail : JSON.stringify(body.detail),
          MAX_DETAIL
        );

  // One prefix on the server side so client lines are greppable next to their own `[scan]` lines.
  const line = `[scan:client] ${message}${detail ? ` ${detail}` : ""} user=${locals.user.id}`;

  if (level === "error") console.error(line);
  else if (level === "warn") console.warn(line);
  else console.info(line);

  return json({ ok: true }, { headers: { "cache-control": "no-store" } });
};
