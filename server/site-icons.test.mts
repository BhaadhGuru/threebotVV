import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import sharp from "sharp";
import { createSiteIcons, iconLinks, isPublicAddress, normalizeDomain, pinnedFetch } from "./site-icons.mts";

const png = await sharp({ create: { width: 180, height: 180, channels: 4, background: "#f00" } }).png().toBuffer();
const reply = (body: BodyInit, type: string, status = 200, headers: Record<string, string> = {}) => new Response(body, { status, headers: { "content-type": type, ...headers } });
const publicDns = async () => [{ address: "93.184.216.34", family: 4 }];
const withDir = async (run: (dir: string) => Promise<void>) => { const dir = await mkdtemp(path.join(os.tmpdir(), "site-icons-")); try { await run(dir); } finally { await rm(dir, { recursive: true, force: true }); } };

test("only real public hostnames are accepted", () => {
  assert.equal(normalizeDomain(" GitHub.com. "), "github.com");
  for (const bad of ["localhost", "127.0.0.1", "http://github.com", "a b.com", "", null, "intranet"]) assert.equal(normalizeDomain(bad), null, String(bad));
});

test("private, loopback and metadata addresses are refused", () => {
  for (const address of ["10.0.0.1", "127.0.0.1", "169.254.169.254", "172.16.0.1", "192.168.1.137", "100.87.182.51", "::1", "fc00::1", "fe80::1", "::ffff:127.0.0.1",
    // IPv4 inside IPv6, old site-local, 6to4, Teredo, documentation, discard and spelled-out forms.
    "::127.0.0.1", "::7f00:1", "::", "fec0::1", "2002:7f00:1::", "2001:0::1", "2001:db8::1", "100::1", "0:0:0:0:0:0:0:1", "0:0:0:0:0:ffff:127.0.0.1", "not an address"]) assert.equal(isPublicAddress(address), false, address);
  for (const address of ["93.184.216.34", "2606:2800:220:1:248:1893:25c8:1946", "2a00:1450:4001:80b::200e", "::ffff:93.184.216.34"]) assert.equal(isPublicAddress(address), true, address);
});

test("the largest declared icon comes first", () => {
  const links = iconLinks('<link rel="icon" href="/small.png" sizes="16x16"><link href="/big.png" rel="apple-touch-icon" sizes="180x180"><link rel="stylesheet" href="/x.css">', "https://example.com/");
  assert.deepEqual(links.map(String), ["https://example.com/big.png", "https://example.com/small.png"]);
});

test("a site's own icon is re-encoded, cached and fetched once", async () => withDir(async (dir) => {
  const seen: string[] = [];
  const fetcher = async (url: URL) => { seen.push(url.pathname); return url.pathname === "/" ? reply('<link rel="icon" href="/i.png">', "text/html") : reply(png, "image/png"); };
  const icons = createSiteIcons({ dir, fetcher, resolve: publicDns });
  const icon = await icons.get("example.com");
  assert.equal(icon!.type, "image/png");
  assert.equal((await sharp(icon!.bytes).metadata()).width, 96);
  await icons.get("example.com");
  assert.deepEqual(seen, ["/", "/i.png"]);
}));

test("a redirect into the local network is not followed", async () => withDir(async (dir) => {
  const seen: string[] = [];
  const resolve = async (host: string) => [{ address: host === "example.com" ? "93.184.216.34" : "192.168.1.1", family: 4 }];
  const fetcher = async (url: URL) => { seen.push(url.hostname); return reply("", "text/plain", 302, { location: "https://router.example.org/" }); };
  assert.equal(await createSiteIcons({ dir, fetcher, resolve }).get("example.com"), null);
  assert.ok(!seen.includes("router.example.org"));
}));

test("a hostname that resolves privately is never contacted", async () => withDir(async (dir) => {
  let called = 0;
  const icon = await createSiteIcons({ dir, fetcher: async () => { called++; return reply(png, "image/png"); }, resolve: async () => [{ address: "10.0.0.5", family: 4 }] }).get("internal.example.com");
  assert.equal(icon, null);
  assert.equal(called, 0);
}));

test("files that aren't images are not served as logos", async () => withDir(async (dir) => {
  const fetcher = async () => reply("<script>alert(1)</script>", "text/html");
  assert.equal(await createSiteIcons({ dir, fetcher, resolve: publicDns }).get("example.com"), null);
}));

test("a site that fails to answer is tried again a few minutes later instead of being remembered as having no logo", async () => withDir(async (dir) => {
  let calls = 0, clock = 1_000_000;
  const fetcher = async (url: URL) => { calls++; if (calls <= 4) throw new Error("timed out"); return url.pathname === "/" ? reply("<html></html>", "text/html") : reply(png, "image/png"); };
  const icons = createSiteIcons({ dir, fetcher, resolve: publicDns, now: () => clock });
  assert.equal(await icons.get("example.com"), null);
  const asked = calls;
  assert.equal(await icons.get("example.com"), null, "not asked again on every page load");
  assert.equal(calls, asked);
  clock += 6 * 60_000;
  assert.equal((await icons.get("example.com"))!.type, "image/png");
}));

test("an answer is kept in memory: the next ask reads neither the site nor the disk", async () => withDir(async (dir) => {
  let calls = 0;
  const fetcher = async (url: URL) => { calls++; return url.pathname === "/" ? reply("<html></html>", "text/html") : reply(png, "image/png"); };
  const icons = createSiteIcons({ dir, fetcher, resolve: publicDns });
  assert.ok(await icons.get("example.com"));
  await rm(dir, { recursive: true, force: true });
  assert.ok(await icons.get("example.com"));
  assert.equal(calls, 2);
  // A fresh gateway finds it on disk only.
  const fromDisk = await mkdtemp(path.join(os.tmpdir(), "site-icons-")); 
  try {
    await createSiteIcons({ dir: fromDisk, fetcher, resolve: publicDns }).get("example.org");
    const before = calls;
    assert.ok(await createSiteIcons({ dir: fromDisk, fetcher: async () => { throw new Error("offline"); }, resolve: publicDns }).get("example.org"));
    assert.equal(calls, before);
  } finally { await rm(fromDisk, { recursive: true, force: true }); }
}));

test("with no icon link, /favicon.ico, /favicon.svg and /favicon.png are tried in turn", async () => withDir(async (dir) => {
  const seen: string[] = [];
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"><script>alert(1)</script><rect width="32" height="32" fill="#0a0"/></svg>';
  const fetcher = async (url: URL) => { seen.push(url.pathname); return url.pathname === "/" ? reply("<html><head></head></html>", "text/html") : url.pathname === "/favicon.svg" ? reply(svg, "image/svg+xml") : reply("missing", "text/plain", 404); };
  const icon = await createSiteIcons({ dir, fetcher, resolve: publicDns }).get("example.com");
  assert.deepEqual(seen, ["/", "/favicon.ico", "/favicon.svg"]);
  assert.equal(icon!.type, "image/png", "an SVG is re-encoded, so its script never reaches a browser");
  assert.ok(!icon!.bytes.toString("latin1").includes("<script"));
}));

test("an .ico must be an icon file, whatever its server calls it", async () => withDir(async (dir) => {
  const ico = Buffer.from([0, 0, 1, 0, 1, 0, 16, 16, 0, 0]);
  const page = (body: Buffer, type: string) => async (url: URL) => url.pathname === "/" ? reply("<html></html>", "text/html") : url.pathname === "/favicon.ico" ? reply(new Uint8Array(body), type) : reply("", "text/plain", 404);
  assert.equal((await createSiteIcons({ dir, fetcher: page(ico, "application/octet-stream"), resolve: publicDns }).get("a.example.com"))!.type, "image/x-icon");
  assert.equal(await createSiteIcons({ dir, fetcher: page(Buffer.from("<html><script>alert(1)</script>"), "image/x-icon"), resolve: publicDns }).get("b.example.com"), null);
  // A PNG a server calls an .ico (Cloudflare's does) is decoded as the PNG it is.
  const mislabelled = await createSiteIcons({ dir, fetcher: page(png, "image/vnd.microsoft.icon"), resolve: publicDns }).get("c.example.com");
  assert.equal(mislabelled!.type, "image/png");
  assert.equal((await sharp(mislabelled!.bytes).metadata()).width, 96);
}));

test("an .ico too big to show is passed over for the site's next icon", async () => withDir(async (dir) => {
  const big = Buffer.concat([Buffer.from([0, 0, 1, 0, 4, 0]), Buffer.alloc(60 * 1024)]);
  const fetcher = async (url: URL) => url.pathname === "/" ? reply('<link rel="icon" href="/big.ico">', "text/html")
    : url.pathname === "/big.ico" ? reply(new Uint8Array(big), "image/x-icon") : url.pathname === "/favicon.png" ? reply(png, "image/png") : reply("", "text/plain", 404);
  assert.equal((await createSiteIcons({ dir, fetcher, resolve: publicDns }).get("example.com"))!.type, "image/png");
}));

test("a product's icon at a known address is fetched once, public HTTPS only", async () => withDir(async (dir) => {
  const seen: string[] = [];
  const icons = createSiteIcons({ dir, fetcher: async (url: URL) => { seen.push(url.href); return reply(png, "image/png"); }, resolve: publicDns });
  assert.equal((await icons.image("https://static.example.com/product.png"))!.type, "image/png");
  assert.ok(await icons.image("https://static.example.com/product.png"));
  assert.deepEqual(seen, ["https://static.example.com/product.png"]);
  for (const address of ["http://static.example.com/p.png", "https://127.0.0.1/p.png", "https://localhost/p.png", "javascript:alert(1)", "not a url"]) assert.equal(await icons.image(address), null, address);
  assert.equal(seen.length, 1);
}));

test("a page or image past its size limit is cut off, never read whole", async () => withDir(async (dir) => {
  let pulled = 0;
  const huge = new ReadableStream<Uint8Array>({ pull(controller) { pulled++; controller.enqueue(new Uint8Array(64 * 1024)); if (pulled > 200) controller.close(); } });
  const fetcher = async (url: URL) => url.pathname === "/" ? new Response(huge, { headers: { "content-type": "image/png" } }) : reply("", "text/plain", 404);
  assert.equal(await createSiteIcons({ dir, fetcher, resolve: publicDns }).get("example.com"), null);
  assert.ok(pulled < 40, `stopped reading after ${pulled} chunks`);
}));

test("a redirect to a plain-HTTP or private address is not followed", async () => withDir(async (dir) => {
  for (const [index, location] of ["http://example.com/", "https://127.0.0.1/", "https://169.254.169.254/latest/meta-data/", "https://[::1]/", "https://[::7f00:1]/", "https://[fec0::1]/", "https://93.184.216.34/"].entries()) {
    // Each its own site, so no answer comes from the cache.
    const site = `site${index}.example.com`;
    const seen: string[] = [];
    const resolve = async (host: string) => [{ address: host.replace(/^\[|\]$/g, "").match(/^[\d.]+$|:/) ? host.replace(/^\[|\]$/g, "") : "93.184.216.34", family: 4 }];
    const fetcher = async (url: URL) => { seen.push(url.href); return reply("", "text/plain", 301, { location }); };
    assert.equal(await createSiteIcons({ dir, fetcher, resolve }).get(site), null, location);
    assert.ok(seen.length && seen.every((href) => href.startsWith(`https://${site}/`)), `${location}: ${seen}`);
  }
}));

test("the connection itself only goes to a public address, so DNS rebinding can't reach the local network", async () => {
  for (const address of ["127.0.0.1", "10.1.2.3", "169.254.169.254", "::1", "fd00::1", "::ffff:192.168.0.1"]) {
    await assert.rejects(pinnedFetch(async () => [{ address }])(new URL("https://rebind.example.com/"), { signal: AbortSignal.timeout(5000) }), /not a public address/, address);
  }
  // An address in the URL itself never goes through a name lookup, so it is refused outright.
  for (const href of ["https://127.0.0.1:1/", "https://[::1]:1/"]) {
    await assert.rejects(pinnedFetch(publicDns)(new URL(href), { signal: AbortSignal.timeout(5000) }), /not a public address/, href);
  }
  // A name that answers public first and private second: the first check passes, the connection is refused.
  let asked = 0;
  const flipping = async () => [{ address: asked++ === 0 ? "93.184.216.34" : "127.0.0.1", family: 4 }];
  await withDir(async (dir) => assert.equal(await createSiteIcons({ dir, resolve: flipping }).get("rebind.example.com"), null));
  assert.ok(asked >= 2, "the connection resolved the name again itself");
});
