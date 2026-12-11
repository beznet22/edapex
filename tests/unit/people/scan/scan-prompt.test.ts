import { describe, expect, it } from "vitest";
import { buildExtractionPrompt } from "$lib/server/people/scan/scan-prompt";

const seeded = buildExtractionPrompt({
  subjects: ["BASIC SCIENCE", "BST", "CCA", "CIVIC", "CRS", "ENG", "ICT", "MATH", "PHE"],
  category: "LOWERBASIC",
  columns: [
    { title: "MTA", max: 30 },
    { title: "CA", max: 10 },
    { title: "REPORT", max: 10 },
    { title: "EXAM", max: 50 },
  ],
});

describe("buildExtractionPrompt subject list", () => {
  it("names every assigned code, so a faint row is recognised", () => {
    for (const code of ["BASIC SCIENCE", "BST", "CCA", "CIVIC", "CRS", "ENG", "ICT", "MATH", "PHE"]) {
      expect(seeded).toContain(code);
    }
  });

  it("does not demand a row for a code the page never printed", () => {
    expect(seeded).not.toContain("must never be omitted");
    expect(seeded).toContain("A code with no printed row must not be returned");
  });

  it("still says a printed row must not be dropped", () => {
    expect(seeded).toContain("Every printed row belongs to one of these codes");
  });
});
