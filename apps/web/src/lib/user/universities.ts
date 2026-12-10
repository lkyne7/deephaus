import "server-only";

import registryData from "./data/world-universities.json";

type RegistryUniversity = {
  name: string;
  country: string;
  alpha_two_code: string;
  domains: string[];
};

export type UniversityOption = {
  id: string;
  name: string;
  country: string;
  country_code: string;
  domains: string[];
};

const normalizeText = (value: string) =>
  value
    .normalize("NFKD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase()
    .trim();

const normalizeDomain = (value: string) =>
  value.trim().toLowerCase().replace(/^@/, "").replace(/\.$/, "");

/** Schools and domains the registry is missing, or lists apart from their university. */
const REGISTRY_ADDITIONS: RegistryUniversity[] = [
  { name: "Université Paris Cité", country: "France", alpha_two_code: "FR", domains: ["u-paris.fr"] },
  {
    name: "Rosalind Franklin University of Medicine and Science",
    country: "United States",
    alpha_two_code: "US",
    domains: ["rosalindfranklin.edu"],
  },
  { name: "Universitat de Barcelona", country: "Spain", alpha_two_code: "ES", domains: ["ub.edu"] },
];
const EXTRA_DOMAINS: Record<string, string[]> = {
  "jhu.edu": ["jhmi.edu"],
  "kuleuven.be": ["student.kuleuven.be"],
  "ub.edu": ["alumnes.ub.edu"],
};
const extraDomains = new Set(Object.values(EXTRA_DOMAINS).flat());

const universities: UniversityOption[] = [
  // An entry that only holds a domain merged into its university is dropped.
  ...(registryData as RegistryUniversity[]).filter(
    (entry) => !entry.domains.every((domain) => extraDomains.has(normalizeDomain(domain))),
  ),
  ...REGISTRY_ADDITIONS,
]
  .map((entry) => {
    const listed = entry.domains.map(normalizeDomain).filter(Boolean);
    const domains = [
      ...new Set([...listed, ...listed.flatMap((domain) => EXTRA_DOMAINS[domain] ?? [])]),
    ];
    return {
      id: `${entry.alpha_two_code}:${entry.name}:${domains[0] ?? ""}`,
      name: entry.name.trim(),
      country: entry.country.trim(),
      country_code: entry.alpha_two_code.toUpperCase(),
      domains,
    };
  })
  .filter((entry) => entry.name && entry.domains.length > 0);

const universitiesById = new Map(universities.map((entry) => [entry.id, entry]));
const domainEntries = universities
  .flatMap((university) => university.domains.map((domain) => ({ domain, university })))
  .sort((a, b) => b.domain.length - a.domain.length);

export function getUniversityById(id: string): UniversityOption | null {
  return universitiesById.get(id) ?? null;
}

export function universityMatchesDomain(
  university: UniversityOption,
  emailDomain: string,
): boolean {
  const normalized = normalizeDomain(emailDomain);
  return university.domains.some(
    (domain) => normalized === domain || normalized.endsWith(`.${domain}`),
  );
}

/**
 * The one domain that stands for a university, whichever of its domains an
 * email uses. University decks compare this, so `wlu.ca` and `mylaurier.ca`
 * must give the same answer.
 */
export function canonicalUniversityDomain(university: UniversityOption): string {
  return university.domains[0]!;
}

export function findUniversityByEmailDomain(emailDomain: string): UniversityOption | null {
  const normalized = normalizeDomain(emailDomain);
  return (
    domainEntries.find(
      ({ domain }) => normalized === domain || normalized.endsWith(`.${domain}`),
    )?.university ?? null
  );
}

export function searchUniversities(query: string, limit = 12): UniversityOption[] {
  const normalizedQuery = normalizeText(query);
  if (normalizedQuery.length < 2) return [];

  return universities
    .map((university) => {
      const name = normalizeText(university.name);
      const country = normalizeText(university.country);
      const exactDomain = university.domains.some((domain) => domain === normalizedQuery);
      const domainPrefix = university.domains.some((domain) => domain.startsWith(normalizedQuery));

      let score = Number.POSITIVE_INFINITY;
      if (exactDomain) score = 0;
      else if (name === normalizedQuery) score = 1;
      else if (name.startsWith(normalizedQuery)) score = 2;
      else if (domainPrefix) score = 3;
      else if (name.includes(normalizedQuery)) score = 4;
      else if (university.domains.some((domain) => domain.includes(normalizedQuery))) score = 5;
      else if (country.includes(normalizedQuery)) score = 6;

      return { university, score };
    })
    .filter(({ score }) => Number.isFinite(score))
    .sort(
      (a, b) =>
        a.score - b.score ||
        a.university.name.localeCompare(b.university.name) ||
        a.university.country.localeCompare(b.university.country),
    )
    .slice(0, Math.min(Math.max(limit, 1), 25))
    .map(({ university }) => university);
}
