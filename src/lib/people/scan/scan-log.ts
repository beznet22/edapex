/**
 * Scan diagnostics that reach somebody.
 *
 * The scanner runs on a phone, where there is no devtools — so `console.error` was writing to a
 * console nobody could open. Every line here goes to **both** the browser console (for a desktop
 * session) and the server's stdout via `/api/people/marks/log` (for the phone), prefixed `[scan]`
 * on this side and `[scan:client]` on the server side.
 *
 * Forwarding is fire-and-forget and must never break a scan: a failed relay is swallowed, because
 * losing a diagnostic is far cheaper than losing a capture. `keepalive` lets the request outlive
 * the page when a user navigates away mid-scan.
 */

type Level = "debug" | "info" | "warn" | "error";

const forward = (level: Level, message: string, detail?: unknown): void => {
  if (typeof window === "undefined") return;
  try {
    void fetch("/api/people/marks/log", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ level, message, detail }),
      keepalive: true,
    }).catch(() => undefined);
  } catch {
    // Never let diagnostics fail a scan.
  }
};

export const scanLog = {
  debug(message: string, detail?: unknown): void {
    console.debug(`[scan] ${message}`, detail ?? "");
    forward("debug", message, detail);
  },

  info(message: string, detail?: unknown): void {
    console.info(`[scan] ${message}`, detail ?? "");
    forward("info", message, detail);
  },

  warn(message: string, detail?: unknown): void {
    console.warn(`[scan] ${message}`, detail ?? "");
    forward("warn", message, detail);
  },

  error(message: string, detail?: unknown): void {
    console.error(`[scan] ${message}`, detail ?? "");
    forward("error", message, detail);
  },
};
