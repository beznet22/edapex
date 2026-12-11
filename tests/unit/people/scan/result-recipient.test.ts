import { describe, expect, it } from "vitest";
import { resultRecipient } from "$lib/server/service/assessment-publisher.service";

describe("resultRecipient", () => {
  it("sends to the override when one is set, so a publish can be verified without mailing parents", () => {
    expect(resultRecipient("beznet22@gmail.com", "parent@example.com")).toBe("beznet22@gmail.com");
  });

  it("falls back to the parent when no override is configured", () => {
    expect(resultRecipient("", "parent@example.com")).toBe("parent@example.com");
    expect(resultRecipient(undefined, "parent@example.com")).toBe("parent@example.com");
    expect(resultRecipient("   ", "parent@example.com")).toBe("parent@example.com");
  });

  it("returns empty when neither exists, so the caller can refuse instead of sending nowhere", () => {
    expect(resultRecipient(undefined, null)).toBe("");
    expect(resultRecipient("   ", "")).toBe("");
  });
});
