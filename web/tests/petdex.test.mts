import assert from "node:assert/strict";
import { test } from "node:test";
import { buildOnce, entryChunk } from "./support.mts";
import { fileURLToPath } from "node:url";

const src = fileURLToPath(new URL("../src/", import.meta.url));
const bundle = await buildOnce({
  configFile: false,
  logLevel: "silent",
  plugins: [{
    name: "petdex-test-entry",
    resolveId: id => id.endsWith("virtual:petdex-test") ? "\0petdex-test" : undefined,
    load: id => id === "\0petdex-test" ? `export * from ${JSON.stringify(`${src}lib/petdex.ts`)};` : undefined,
  }],
  ssr: { noExternal: true },
  build: { ssr: "virtual:petdex-test", write: false },
});
const entry = entryChunk(bundle);
assert.ok(entry, "test bundle has an entry point");
const { petdexGet, petdexRows, petdexSlug, petdexStateRow, petdexSheetRow, petdexPet, petdexSearch, petdexLicence, forgetPetdexManifest } = await import(`data:text/javascript;base64,${Buffer.from(entry.code).toString("base64")}`);

test("Petdex atlas rows map bot activity onto the documented states", () => {
  assert.equal(petdexRows(1536, 1872), 9);
  assert.equal(petdexRows(1536, 2288), 11, "Boba and Nukey: labelled version 1, drawn with 11 rows");
  for (const [width, height] of [[1536, 2000], [1537, 2288], [768, 2288]]) assert.throws(() => petdexRows(width, height), /Unknown Petdex sheet layout/);
  assert.deepEqual(["idle", "happy", "orbit", "failed", "waiting", "working", "thinking"].map(petdexSheetRow), [0, 1, 2, 3, 4, 5, 6]);
  assert.equal(petdexStateRow("idle"), 0);
  assert.equal(petdexStateRow("working"), 7);
  assert.equal(petdexStateRow("waiting"), 6);
  assert.equal(petdexStateRow("happy"), 3);
  assert.equal(petdexStateRow("failed"), 5);
  assert.equal(petdexStateRow("thinking"), 8);
});

test("a Petdex pet link gives its slug, and nothing else is a pet", () => {
  for (const link of ["https://petdex.dev/pets/boba", "https://petdex.dev/pets/boba/", "  https://petdex.dev/pets/boba?utm=x#top ", "https://www.petdex.dev/pets/boba", "https://petdex.dev/es/pets/boba", "https://petdex.dev/zh/pets/boba", "petdex.dev/pets/boba", "boba"]) assert.equal(petdexSlug(link), "boba", link);
  assert.equal(petdexSlug("https://petdex.dev/pets/patamon-2"), "patamon-2");
  for (const link of ["", "   ", "https://example.com/pets/boba", "https://petdex.dev.evil.com/pets/boba", "https://evil.com/https://petdex.dev/pets/boba", "https://user@petdex.dev/pets/boba", "https://petdex.dev:8443/pets/boba", "http://petdex.dev/pets/boba", "https://petdex.dev/", "https://petdex.dev/pets", "https://petdex.dev/pets/", "https://petdex.dev/pets/boba/extra", "https://petdex.dev/fr/pets/boba", "https://petdex.dev/pets/BOBA", "https://petdex.dev/pets/-boba", "https://petdex.dev/pets/bo%2Fba", "https://assets.petdex.dev/pets/boba/sprite.webp", "https:petdex.dev/pets/boba", "https://petdex.dev/foo/../pets/boba", "https:///petdex.dev/pets/boba", "https://petdex.dev//pets/boba", "javascript:alert(1)", "BOBA", "bo ba", "a".repeat(65)]) assert.equal(petdexSlug(link), null, link);
});

const sheetOf = async (slug: string) => (await petdexPet(slug))?.sheet;

test("the pet list is fetched once, refetched after a failure or a miss, and only trusts Petdex sheets", async () => {
  const sheet = (slug: string) => `https://assets.petdex.dev/pets/${slug}/sprite.webp`;
  let pets: unknown[] = []; let fail = true; const requests: string[] = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (url: string) => { requests.push(url); return fail ? new Response("", { status: 503 }) : Response.json({ pets }); }) as typeof fetch;
  try {
    await assert.rejects(sheetOf("boba"));
    fail = false; pets = [{ slug: "boba", spritesheetUrl: sheet("boba") }, { slug: "evil", spritesheetUrl: "https://evil.example/sprite.webp" }, { slug: "Bad Slug", spritesheetUrl: sheet("bad") }, { slug: "nameless", spritesheetUrl: sheet("nameless") }];
    assert.equal(await sheetOf("boba"), sheet("boba"));
    assert.equal(requests.length, 2, "a failed list is fetched again");
    assert.equal(await sheetOf("nameless"), sheet("nameless"), "only slug and sheet matter");
    assert.equal(requests.length, 2, "a hit does not fetch again");
    for (const slug of ["evil", "bad-slug", "ghost"]) assert.equal(await sheetOf(slug), undefined, slug);
    assert.equal(requests.length, 5, "a miss fetches the list again, once");
    pets = [...pets, { slug: "newcomer", spritesheetUrl: sheet("newcomer") }];
    assert.equal(await sheetOf("newcomer"), sheet("newcomer"), "a pet published since is found");
  } finally { globalThis.fetch = realFetch; }
});

test("a Petdex download is cookie- and referrer-free, and its time limit covers the body and stops when it settles", async () => {
  const realFetch = globalThis.fetch; const sent: RequestInit[] = [];
  // A body that, like a real one, fails when the request is aborted.
  const body = (init: RequestInit) => new Promise<string>((_, reject) => init.signal!.addEventListener("abort", () => reject(Error("aborted"))));
  globalThis.fetch = (async (_url: string, init: RequestInit) => { sent.push(init); return { ok: true, text: () => body(init) }; }) as unknown as typeof fetch;
  try {
    const slow = new AbortController();
    await assert.rejects(petdexGet("https://petdex.dev/x", 50, response => response.text(), slow, { redirect: "error" }), /aborted/);
    assert.deepEqual([sent[0].redirect, sent[0].credentials, sent[0].referrerPolicy], ["error", "omit", "no-referrer"]);
    const quick = new AbortController();
    globalThis.fetch = (async () => new Response("ok")) as typeof fetch;
    await petdexGet("https://petdex.dev/x", 50, response => response.text(), quick);
    await new Promise(resolve => setTimeout(resolve, 150));
    assert.equal(quick.signal.aborted, false, "a finished download leaves no timer behind");
    const failed = new AbortController();
    globalThis.fetch = (async () => new Response("", { status: 503 })) as typeof fetch;
    await assert.rejects(petdexGet("https://petdex.dev/x", 50, response => response.text(), failed));
    assert.equal(failed.signal.aborted, true, "an error response's body isn't left downloading");
  } finally { globalThis.fetch = realFetch; }
});

test("each pet keeps its name, creator and licence from Petdex's list, and search finds a pet by name, slug, creator or pasted link", async () => {
  forgetPetdexManifest();
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async () => Response.json({ pets: [
    { slug: "boba", displayName: "Boba", submittedBy: "Ada", license: "cc-by-sa", spritesheetUrl: "https://assets.petdex.dev/pets/boba/sprite.webp" },
    { slug: "nukey", displayName: "  ", submittedBy: 7, licence: "Custom terms", spritesheetUrl: "https://assets.petdex.dev/pets/nukey/sprite.webp" },
  ] })) as typeof fetch;
  try {
    const boba = await petdexPet("boba");
    assert.deepEqual(boba, { slug: "boba", name: "Boba", by: "Ada", licence: "CC BY-SA", sheet: "https://assets.petdex.dev/pets/boba/sprite.webp" });
    assert.deepEqual(await petdexPet("nukey"), { slug: "nukey", name: "nukey", by: null, licence: "Custom terms", sheet: "https://assets.petdex.dev/pets/nukey/sprite.webp" }, "a missing name falls back to the slug, and a credit that isn't text is dropped");
    const pets = [boba, await petdexPet("nukey")];
    assert.deepEqual(petdexSearch(pets, "").map(pet => pet.slug), ["boba", "nukey"]);
    assert.deepEqual(petdexSearch(pets, "ADA").map(pet => pet.slug), ["boba"]);
    assert.deepEqual(petdexSearch(pets, "nuk").map(pet => pet.slug), ["nukey"]);
    assert.deepEqual(petdexSearch(pets, "https://petdex.dev/pets/nukey").map(pet => pet.slug), ["nukey"], "a pasted link is exactly that pet");
    assert.deepEqual(petdexSearch(pets, "", 1).map(pet => pet.slug), ["boba"], "results are capped");
    assert.equal(petdexLicence({}), null); assert.equal(petdexLicence({ license: "cc0" }), "CC0"); assert.equal(petdexLicence({ license: "all-rights-reserved" }), "All rights reserved");
  } finally { globalThis.fetch = realFetch; forgetPetdexManifest(); }
});
