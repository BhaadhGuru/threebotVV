// Copy the picture the viewer is showing, not its URL. Browsers only accept PNG on the clipboard, so
// another format is decoded and drawn onto a canvas once; a browser without that path gets a clear
// message instead of a silent failure.

export type CopyImageReason = "unsupported" | "denied" | "fetch" | "decode" | "failed";

export class CopyImageError extends Error {
  reason: CopyImageReason;
  constructor(message: string, reason: CopyImageReason) {
    super(message);
    this.name = "CopyImageError";
    this.reason = reason;
  }
}

function abortError(signal?: AbortSignal) {
  const reason: unknown = signal?.reason;
  return reason instanceof Error ? reason : new DOMException("The copy was cancelled.", "AbortError");
}

function checkAborted(signal?: AbortSignal) {
  if (signal?.aborted) throw abortError(signal);
}

type Drawable = { source: CanvasImageSource; width: number; height: number; release: () => void };

/** Decode for the canvas. Chromium's createImageBitmap rejects SVG, so SVG (and anything it refuses) goes through an <img>. */
async function decode(blob: Blob): Promise<Drawable> {
  const createBitmap = globalThis.createImageBitmap;
  if (blob.type !== "image/svg+xml" && typeof createBitmap === "function") {
    try {
      const bitmap = await createBitmap(blob);
      return { source: bitmap, width: bitmap.width, height: bitmap.height, release: () => bitmap.close?.() };
    } catch { /* try the image element below */ }
  }
  if (typeof Image !== "function" || typeof URL.createObjectURL !== "function") {
    throw new CopyImageError("This browser can't copy this image format.", "unsupported");
  }
  const url = URL.createObjectURL(blob);
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    // An SVG without its own size draws at the default replaced-element size.
    return { source: image, width: image.naturalWidth || 300, height: image.naturalHeight || 150, release: () => URL.revokeObjectURL(url) };
  } catch {
    URL.revokeObjectURL(url);
    throw new CopyImageError("This image couldn't be prepared for the clipboard.", "decode");
  }
}

async function pngBytes(blob: Blob, signal?: AbortSignal): Promise<Blob> {
  if (blob.type === "image/png") return blob;
  if (typeof document === "undefined") throw new CopyImageError("This browser can't copy this image format.", "unsupported");
  const picture = await decode(blob);
  try {
    checkAborted(signal);
    const canvas = document.createElement("canvas");
    canvas.width = picture.width;
    canvas.height = picture.height;
    const context = canvas.getContext("2d");
    if (!context) throw new CopyImageError("This image couldn't be prepared for the clipboard.", "decode");
    context.drawImage(picture.source, 0, 0, picture.width, picture.height);
    const png = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob((value) => value ? resolve(value) : reject(new CopyImageError("This image couldn't be prepared for the clipboard.", "decode")), "image/png");
    });
    checkAborted(signal);
    return png;
  } finally {
    picture.release();
  }
}

async function fetchPng(source: string, signal: AbortSignal | undefined, fetcher: typeof fetch): Promise<Blob> {
  let response: Response;
  try {
    response = await fetcher(source, { credentials: "same-origin", signal });
  } catch (error) {
    if (signal?.aborted || (error as Error)?.name === "AbortError") throw abortError(signal);
    throw new CopyImageError("Couldn't read the image.", "fetch");
  }
  if (!response.ok) throw new CopyImageError("Couldn't read the image.", "fetch");
  let blob: Blob;
  try { blob = await response.blob(); }
  catch (error) {
    if (signal?.aborted || (error as Error)?.name === "AbortError") throw abortError(signal);
    throw new CopyImageError("Couldn't read the image.", "fetch");
  }
  if (!blob.type.startsWith("image/")) throw new CopyImageError("That file isn't an image.", "decode");
  const png = await pngBytes(blob, signal);
  checkAborted(signal);
  return png;
}

/**
 * Put the picture at `source` on the clipboard. Rejects with a CopyImageError whose message can be
 * shown as-is; aborts reject with AbortError and must be ignored by the caller.
 *
 * Safari only lets a page write the clipboard inside the click that asked for it, so the write starts
 * before anything is awaited and is handed the PNG as a promise that the fetch fills in.
 */
export async function copyImage(source: string, { signal, fetcher = globalThis.fetch }: { signal?: AbortSignal; fetcher?: typeof fetch } = {}): Promise<void> {
  checkAborted(signal);
  const clipboard = typeof navigator === "undefined" ? undefined : navigator.clipboard;
  const ClipboardItemConstructor = globalThis.ClipboardItem;
  if (!clipboard?.write || typeof ClipboardItemConstructor !== "function") {
    throw new CopyImageError("Copying images isn't supported in this browser.", "unsupported");
  }
  if (typeof fetcher !== "function") throw new CopyImageError("Couldn't read the image.", "fetch");

  const png = fetchPng(source, signal, fetcher);
  const pngFailure = png.then(() => null, (error: unknown) => error);
  try {
    await clipboard.write([new ClipboardItemConstructor({ "image/png": png })]);
  } catch (error) {
    // The browser reports a failed PNG as its own error; surface the real reason instead.
    const failure = await pngFailure;
    if (failure) throw failure;
    const name = (error as Error)?.name;
    if (name === "NotAllowedError" || name === "SecurityError") {
      throw new CopyImageError("Your browser blocked clipboard access.", "denied");
    }
    throw new CopyImageError("Couldn't copy the image.", "failed");
  }
  // A write that resolved without reading the PNG (or before an abort landed) still must not count.
  const failure = await pngFailure;
  if (failure) throw failure;
}
