import { describe, expect, it } from "vitest";
import {
  isOpeningTerm,
  parseTermTitle,
  pickCurrentTerm,
  type TermOption,
} from "$lib/promotions/term-picker";

/** The real 2026/2027 terms, in the order they are stored. */
const TERMS_2026: TermOption[] = [
  { id: 197, title: "FIRST TERM EXAMINATION - DEC/2026" },
  { id: 198, title: "SECOND TERM EXAMINATION - MAR/2027" },
  { id: 199, title: "THIRD TERM EXAMINATION- JULY/2027" },
];

/** The real 2025/2026 terms, which use `MCH` and a stray space. */
const TERMS_2025: TermOption[] = [
  { id: 5, title: "FIRST TERM EXAMINATION - DEC/2025" },
  { id: 6, title: "SECOND TERM EXAMINATION - MCH/2026" },
  { id: 7, title: "THIRD TERM EXAMINATION- JULY/2026" },
];

const on = (iso: string) => new Date(`${iso}T12:00:00`);

/**
 * The dropdown used to default to `examTypeOptions[examTypeOptions.length - 1]` — the last term by
 * id. In December that showed July's term, so the Marks column appeared empty for the term the
 * teacher was actually teaching.
 */
describe("parseTermTitle", () => {
  it("reads the month and year from the school's title forms", () => {
    expect(parseTermTitle("FIRST TERM EXAMINATION - DEC/2026")).toMatchObject({
      year: 2026,
      month: 12,
      ordinal: "FIRST",
      date: "2026-12-01",
    });
    expect(parseTermTitle("THIRD TERM EXAMINATION- JULY/2027")).toMatchObject({
      year: 2027,
      month: 7,
      ordinal: "THIRD",
    });
    // Two spaces before the dash, and a stray space after the slash.
    expect(parseTermTitle("FIRST TERM EXAMINATION  - NOV/ 2024")).toMatchObject({
      year: 2024,
      month: 11,
    });
  });

  it("understands MCH as March", () => {
    expect(parseTermTitle("SECOND TERM EXAMINATION - MCH/2026")).toMatchObject({
      year: 2026,
      month: 3,
    });
  });

  it("returns null when there is no readable month/year", () => {
    expect(parseTermTitle(null)).toBeNull();
    expect(parseTermTitle("")).toBeNull();
    expect(parseTermTitle("FIRST TERM")).toBeNull();
    expect(parseTermTitle("TERM - XXXX/2026")).toBeNull();
  });
});

describe("pickCurrentTerm", () => {
  it("selects the term running today — not the last term by id", () => {
    // 2026-12-01 is in the first term (DEC/2026). The old code picked THIRD TERM … JULY/2027.
    const choice = pickCurrentTerm(TERMS_2026, on("2026-12-01"));

    expect(choice.ok).toBe(true);
    if (!choice.ok) return;
    expect(choice.term.id).toBe(197);
    expect(choice.reason).toBe("in-range");
  });

  it("moves to the second term once March starts", () => {
    const choice = pickCurrentTerm(TERMS_2026, on("2027-03-15"));
    expect(choice.term?.id).toBe(198);
  });

  it("moves to the third term once July starts", () => {
    const choice = pickCurrentTerm(TERMS_2026, on("2027-07-02"));
    expect(choice.term?.id).toBe(199);
  });

  it("keeps the latest started term between terms", () => {
    // April: second term started, third has not.
    expect(pickCurrentTerm(TERMS_2026, on("2027-04-20")).term?.id).toBe(198);
    // November 2027: all three have started; the third is the current one.
    expect(pickCurrentTerm(TERMS_2026, on("2027-11-01")).term?.id).toBe(199);
  });

  it("picks the opening term when today precedes every term", () => {
    // A year created ahead of time: today is September, first term is December.
    const choice = pickCurrentTerm(TERMS_2026, on("2026-09-01"));

    expect(choice.ok).toBe(true);
    if (!choice.ok) return;
    expect(choice.term.id).toBe(197);
    expect(choice.reason).toBe("upcoming");
  });

  it("handles the MCH spelling in a past year", () => {
    expect(pickCurrentTerm(TERMS_2025, on("2026-03-10")).term?.id).toBe(6);
    expect(pickCurrentTerm(TERMS_2025, on("2026-01-05")).term?.id).toBe(5);
  });

  it("returns no-terms for an empty list", () => {
    const choice = pickCurrentTerm([], on("2026-12-01"));
    expect(choice.ok).toBe(false);
    if (choice.ok) return;
    expect(choice.reason).toBe("no-terms");
  });

  it("falls back to the last term when no title is readable", () => {
    const choice = pickCurrentTerm(
      [
        { id: 1, title: "First Term" },
        { id: 2, title: "Second Term" },
      ],
      on("2026-12-01")
    );

    expect(choice.ok).toBe(false);
    if (choice.ok) return;
    expect(choice.reason).toBe("no-title");
    expect(choice.term?.id).toBe(2);
  });

  it("does not pick an unrelated far-future term as upcoming", () => {
    // Two years ahead: too far to be "the next term", so the latest is used instead.
    const choice = pickCurrentTerm(
      [
        { id: 1, title: "FIRST TERM EXAMINATION - DEC/2025" },
        { id: 2, title: "FIRST TERM EXAMINATION - DEC/2028" },
      ],
      on("2026-12-01")
    );

    expect(choice.term?.id).toBe(1);
  });
});

describe("isOpeningTerm", () => {
  it("recognises the first term by ordinal or by autumn month", () => {
    expect(isOpeningTerm("FIRST TERM EXAMINATION - DEC/2026")).toBe(true);
    expect(isOpeningTerm("SECOND TERM EXAMINATION - MAR/2027")).toBe(false);
    expect(isOpeningTerm(null)).toBe(false);
  });
});
