/** A GET from Petdex, a third party: no referrer or cookies, and the whole download (headers, then the body `read` takes) gets `ms`. `cancel` lets the caller drop a download it no longer wants. */
export async function petdexGet<T>(url: string, ms: number, read: (response: Response) => Promise<T>, cancel = new AbortController(), init: RequestInit = {}) {
  const timer = setTimeout(() => cancel.abort(), ms);
  try {
    const response = await fetch(url, { ...init, referrerPolicy: "no-referrer", credentials: "omit", signal: cancel.signal });
    if (!response.ok) { cancel.abort(); throw Error("Petdex is unavailable"); } // an error body is not worth downloading
    return await read(response);
  } finally { clearTimeout(timer); }
}

const SLUG = /^[a-z0-9][a-z0-9-]{0,63}$/;

/** The slug of a pasted Petdex pet link (`https://petdex.dev/pets/boba`, with optional www, language prefix, trailing slash, query or hash), or a bare slug. Matched on the text as pasted, so nothing is repaired into a pet link. */
export function petdexSlug(text: string) {
  const value = text.trim();
  const slug = /^(?:https:\/\/)?(?:www\.)?petdex\.dev\/(?:(?:es|zh)\/)?pets\/([^/?#]+)\/?(?:[?#].*)?$/.exec(value)?.[1] ?? value;
  return SLUG.test(slug) ? slug : null;
}

/** One pet as Petdex's list describes it: who made it and under what licence travel with it to the picker. */
export type PetdexPet = { slug: string; name: string; by: string | null; licence: string | null; sheet: string };

const LICENCES: Record<string, string> = { "cc0": "CC0", "cc-by": "CC BY", "cc-by-sa": "CC BY-SA", "cc-by-nc": "CC BY-NC", "all-rights-reserved": "All rights reserved" };
const text = (value: unknown, max = 80) => typeof value === "string" && value.trim() ? value.trim().slice(0, max) : null;

/** A pet's licence as Petdex lists it (`license`, or `licence`), by its short name when Petdex uses one of its own ids. */
export function petdexLicence(pet: { license?: unknown; licence?: unknown }) {
  const value = text(pet.license ?? pet.licence, 40);
  return value ? LICENCES[value.toLowerCase()] ?? value : null;
}

let manifest: Promise<Map<string, PetdexPet>> | null = null;

/** Petdex's pet list by slug, fetched once per page load (and again after a failure). Only sheets on assets.petdex.dev are trusted. */
export function petdexManifest() {
  if (!manifest) manifest = petdexGet("https://petdex.dev/api/manifest", 30_000, response => response.json())
    .then(data => {
      if (!Array.isArray(data?.pets)) throw Error("Invalid Petdex manifest");
      const pets = new Map<string, PetdexPet>();
      for (const pet of data.pets) if (pet && typeof pet.slug === "string" && SLUG.test(pet.slug) && typeof pet.spritesheetUrl === "string" && pet.spritesheetUrl.startsWith("https://assets.petdex.dev/")) {
        pets.set(pet.slug, { slug: pet.slug, name: text(pet.displayName) ?? pet.slug, by: text(pet.submittedBy), licence: petdexLicence(pet), sheet: pet.spritesheetUrl });
      }
      return pets;
    }).catch(error => { manifest = null; throw error; });
  return manifest;
}

/** Drops the cached list, as a new page load would (the tests' clean slate). */
export function forgetPetdexManifest() { manifest = null; }

/** A pet from the list. A miss on a list fetched earlier may be a pet published since, so it fetches the list again once. */
export async function petdexPet(slug: string) {
  const cached = manifest;
  const pet = (await petdexManifest()).get(slug);
  if (pet || !cached) return pet;
  manifest = null;
  return (await petdexManifest()).get(slug);
}

/** A pet's sheet URL; see petdexPet. */
export const petdexSheetUrl = async (slug: string) => (await petdexPet(slug))?.sheet;

/** The pets matching what was typed in the picker: a pasted pet link is that pet, anything else matches name, slug or creator. */
export function petdexSearch(pets: Iterable<PetdexPet>, query: string, limit = 40) {
  const words = query.trim().toLowerCase();
  const slug = words.includes("petdex.dev/") ? petdexSlug(words) : null;
  const found: PetdexPet[] = [];
  for (const pet of pets) {
    if (found.length >= limit) break;
    if (slug ? pet.slug === slug : !words || pet.slug.includes(words) || pet.name.toLowerCase().includes(words) || !!pet.by?.toLowerCase().includes(words)) found.push(pet);
  }
  return found;
}

/** Rows in a live sheet. Petdex labels sheets 1 or 2 but not reliably, so read the pixels: 192 × 208 frames, 8 across, 9 or 11 down. */
export function petdexRows(width: number, height: number): number {
  if (width % 8 || (height * 96) % (width * 13)) throw Error("Unknown Petdex sheet layout");
  const rows = (height * 96) / (width * 13);
  if (rows !== 9 && rows !== 11) throw Error("Unknown Petdex sheet layout");
  return rows;
}

export { petdexSheetRow, petdexStateRow } from "./petdexRows";
