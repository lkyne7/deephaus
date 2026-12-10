import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import {
  canonicalUniversityDomain,
  findUniversityByEmailDomain,
  searchUniversities,
  universityMatchesDomain,
} from "@/lib/user/universities";

describe("university registry", () => {
  it("searches canonical names and domains", () => {
    expect(searchUniversities("McMaster", 5)[0]).toMatchObject({
      name: "McMaster University",
      domains: expect.arrayContaining(["mcmaster.ca"]),
    });
    expect(searchUniversities("utoronto.ca", 5)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          name: "University of Toronto",
        }),
      ]),
    );
  });

  it("matches student subdomains to the canonical university domain", () => {
    const university = findUniversityByEmailDomain("mail.utoronto.ca");
    expect(university).toMatchObject({ name: "University of Toronto" });
    expect(universityMatchesDomain(university!, "mail.utoronto.ca")).toBe(true);
  });

  it.each([
    ["wlu.ca", "mylaurier.ca"],
    ["uw.edu", "washington.edu"],
    ["nus.edu", "u.nus.edu"],
    ["tudelft.nl", "student.tudelft.nl"],
    ["kuleuven.be", "student.kuleuven.be"],
    ["ub.edu", "alumnes.ub.edu"],
    ["jhu.edu", "jhmi.edu"],
  ])("gives %s and %s the same canonical domain", (first, second) => {
    const [a, b] = [first, second].map((domain) =>
      canonicalUniversityDomain(findUniversityByEmailDomain(domain)!),
    );
    expect(a).toBe(b);
  });

  it("knows the schools the registry is missing", () => {
    expect(findUniversityByEmailDomain("etu.u-paris.fr")).toMatchObject({
      name: "Université Paris Cité",
    });
    expect(findUniversityByEmailDomain("rosalindfranklin.edu")).not.toBeNull();
  });
});
