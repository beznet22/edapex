/**
 * Every route that hosts the Add student dialog must declare the actions it posts to.
 *
 * The dialog posts to `?/createStudent` — a **relative** action URL, which resolves against the
 * route that rendered it, not the page the action was defined on. That works on `/people` and 404'd
 * on `/people/admission`, because that route only declared `upload`, `useSeed` and `prefill`.
 *
 * One component, two hosts, so both must answer. This asserts the contract rather than the symptom:
 * a 404 in the browser becomes a failing test here.
 *
 * Reads the route sources because the failure mode is *which actions a route declares* — something
 * no runtime unit test can observe without a running server.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";

const ROUTES = {
  "/people": "src/routes/(chat)/people/+page.server.ts",
  "/people/admission": "src/routes/(chat)/people/admission/+page.server.ts",
} as const;

/** Action names declared in an `export const actions` block. */
function declaredActions(path: string): string[] {
  const source = readFileSync(path, "utf8");
  const start = source.indexOf("export const actions");
  expect(start, `${path} has no actions block`).toBeGreaterThan(-1);

  // Keys are `name: async` at the start of a line inside the object.
  const names: string[] = [];
  const re = /^\s{2}(\w+):\s+async\b/gm;
  let match: RegExpExecArray | null;
  while ((match = re.exec(source)) !== null) names.push(match[1]);
  return names;
}

describe("action reachability for the Add student dialog", () => {
  it.each(Object.entries(ROUTES))("%s declares createStudent", (_route, path) => {
    // Without this the dialog's submit 404s before any of its logic runs.
    expect(declaredActions(path)).toContain("createStudent");
  });

  it("both hosts delegate to the same implementation", () => {
    /**
     * The two routes must not each reimplement the write. Parent resolution, the name-clash check
     * and the password handling live in one action precisely so the entry points cannot drift.
     */
    for (const path of Object.values(ROUTES)) {
      const source = readFileSync(path, "utf8");
      expect(source, path).toContain("createStudentAction");
    }
  });

  it("the admission route keeps its own actions", () => {
    // A guard against "fixed the 404 by replacing the actions block".
    const actions = declaredActions(ROUTES["/people/admission"]);
    expect(actions).toEqual(expect.arrayContaining(["upload", "useSeed", "prefill"]));
  });
});
