import { PETDEX_SHEET_ROWS } from "../../../shared/petdex-sheet.mts";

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

let manifest: Promise<Map<string, string>> | null = null;

/** Petdex's pet list as slug → sheet URL, fetched once per page load. */
export function petdexManifest() {
  if (!manifest) manifest = petdexGet("https://petdex.dev/api/manifest", 30_000, response => response.json())
    .then(data => {
      if (!Array.isArray(data.pets)) throw Error("Invalid Petdex manifest");
      const sheets = new Map<string, string>();
      for (const pet of data.pets) if (pet && typeof pet.slug === "string" && SLUG.test(pet.slug) && typeof pet.spritesheetUrl === "string" && pet.spritesheetUrl.startsWith("https://assets.petdex.dev/")) sheets.set(pet.slug, pet.spritesheetUrl);
      return sheets;
    }).catch(error => { manifest = null; throw error; });
  return manifest;
}

/** A pet's sheet URL. A miss on a list fetched earlier may be a pet published since, so it fetches the list again once. */
export async function petdexSheetUrl(slug: string) {
  const cached = manifest;
  const url = (await petdexManifest()).get(slug);
  if (url || !cached) return url;
  manifest = null;
  return (await petdexManifest()).get(slug);
}

/** Rows in a live sheet. Petdex labels sheets 1 or 2 but not reliably, so read the pixels: 192 × 208 frames, 8 across, 9 or 11 down. */
export function petdexRows(width: number, height: number): number {
  if (width % 8 || (height * 96) % (width * 13)) throw Error("Unknown Petdex sheet layout");
  const rows = (height * 96) / (width * 13);
  if (rows !== 9 && rows !== 11) throw Error("Unknown Petdex sheet layout");
  return rows;
}

/** Which row of the saved sheet (see shared/petdex-sheet.mts) plays for a state. */
export const petdexSheetRow = (state: string) => PETDEX_SHEET_ROWS.indexOf(petdexStateRow(state));

/** Rows in Petdex's stable 8x9 activity atlas, selected for Threebot avatar states. */
export function petdexStateRow(state: string): number {
  if (["failed", "angry", "alerting", "notifying", "scared", "sad"].includes(state)) return 5;
  if (["waiting", "listening", "confused", "surprised", "shy"].includes(state)) return 6;
  if (["happy", "excited", "celebrate", "laughing", "proud", "playful"].includes(state)) return 3;
  if (["thinking", "searching", "curious", "suspicious", "writing"].includes(state)) return 8;
  if (["working", "sending", "receiving", "uploading", "dictating", "spawning", "progress"].includes(state)) return 7;
  if (["orbit", "bouncing", "dragging", "waking"].includes(state)) return 4;
  return 0;
}
