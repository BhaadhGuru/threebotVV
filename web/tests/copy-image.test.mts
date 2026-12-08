import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { copyImage } from "../src/lib/copyImage.ts";

// The browser pieces copyImage touches, stubbed at their boundaries: clipboard, decoders and the canvas.
const restore: Array<() => void> = [];
function stub(target: object, key: string, value: unknown) {
  const previous = Object.getOwnPropertyDescriptor(target, key);
  Object.defineProperty(target, key, { configurable: true, writable: true, value });
  restore.push(() => { if (previous) Object.defineProperty(target, key, previous); else Reflect.deleteProperty(target, key); });
}
afterEach(() => { while (restore.length) restore.pop()!(); });

test("an SVG, which Chromium's createImageBitmap rejects, is drawn through an image element and copied as PNG", async () => {
  const written: Blob[] = [];
  const drawn: unknown[] = [];
  const revoked: string[] = [];
  stub(globalThis, "navigator", { clipboard: { write: async (items: Array<{ items: Record<string, Promise<Blob>> }>) => { written.push(await items[0].items["image/png"]); } } });
  stub(globalThis, "ClipboardItem", class { items: unknown; constructor(items: unknown) { this.items = items; } });
  stub(globalThis, "createImageBitmap", async () => { throw new DOMException("The source image could not be decoded.", "InvalidStateError"); });
  class FakeImage { src = ""; naturalWidth = 0; naturalHeight = 0; async decode() { assert.equal(this.src, "blob:svg"); } }
  stub(globalThis, "Image", FakeImage);
  stub(URL, "createObjectURL", () => "blob:svg");
  stub(URL, "revokeObjectURL", (url: string) => { revoked.push(url); });
  const canvas = {
    width: 0, height: 0,
    getContext: () => ({ drawImage: (source: unknown, _x: number, _y: number, width: number, height: number) => { drawn.push(source, width, height); } }),
    toBlob: (done: (blob: Blob) => void, type: string) => done(new Blob([new Uint8Array([137, 80, 78, 71])], { type })),
  };
  stub(globalThis, "document", { createElement: (tag: string) => { assert.equal(tag, "canvas"); return canvas; } });

  const svg = new Blob(['<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"/>'], { type: "image/svg+xml" });
  await copyImage("/chart.svg", { fetcher: async () => new Response(svg, { status: 200 }) });

  assert.equal(written.length, 1);
  assert.equal(written[0].type, "image/png");
  assert.ok(drawn[0] instanceof FakeImage, "drawn from the decoded image element");
  assert.deepEqual([drawn[1], drawn[2]], [300, 150], "a size-less SVG draws at the default size");
  assert.deepEqual(revoked, ["blob:svg"], "the object URL is released");
});
