import { describe, expect, it } from "vitest";
import list from "../data/watchlist.json" with { type: "json" };
import { jaroWinkler, normalise, screen, type ListEntry } from "../src/screening.js";

const entries = list.entries as ListEntry[];

describe("screening", () => {
  it("normalises accents, titles, punctuation and order", () => {
    expect(normalise("Dr. Grbić, Anselm")).toEqual(["anselm", "grbic"]);
    expect(normalise("Kestrel Maritime Holdings Ltd")).toEqual(["kestrel", "maritime"]);
  });
  it("Jaro-Winkler matches the textbook values", () => {
    expect(jaroWinkler("martha", "marhta")).toBeCloseTo(0.961, 3);
    expect(jaroWinkler("dixon", "dicksonx")).toBeCloseTo(0.813, 3);
  });
  it("finds transliterations and reordered names", () => {
    const [m] = screen({ name: "Evgeniya Oriol", dob: "1985-01-30" }, entries);
    expect(m?.entry.id).toBe("SAN-1006");
    expect(m?.reasons).toContain("same date of birth");
    expect(screen({ name: "Vashkevich Dorian" }, entries)[0]?.entry.id).toBe("SAN-1001");
    expect(screen({ name: "KESTREL MARITIME" }, entries)[0]?.entry.id).toBe("SAN-1003");
  });
  it("a different year of birth lowers a borderline name match below the threshold", () => {
    expect(screen({ name: "Raphael Ondra" }, entries)[0]?.entry.id).toBe("PEP-2002");
    expect(screen({ name: "Raphael Ondra", dob: "1999-04-04" }, entries)).toEqual([]);
  });
  it("leaves unrelated names alone", () => {
    for (const name of ["Ana Ruiz", "Liam O'Connor", "Mei Lin Chen", "Olusegun Bakare", "Sofia Rossi"]) {
      expect(screen({ name }, entries), name).toEqual([]);
    }
  });
});
