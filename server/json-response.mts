// JSON answers from /api: compressed when they're big enough to gain from it, and revalidated with
// an ETag when the route asks browsers to check back ("no-cache"), so an unchanged list costs a 304.
import { createHash } from "node:crypto";
import type { OutgoingHttpHeaders, ServerResponse } from "node:http";
import { createCompressionCache, encodeBody, pickEncoding } from "./static-compression.mts";

/** Below this, the header and the encoder's own overhead cost more than they save. */
export const JSON_COMPRESS_MIN_BYTES = 1024;

/** A weak tag: the same JSON is the same tag whichever coding carries it. */
export function jsonEtag(body: Buffer): string {
  return `W/"${createHash("sha1").update(body).digest("base64url")}"`;
}

/** True when an If-None-Match header names this tag (weak comparison) or is `*`. */
export function etagMatches(ifNoneMatch: string | string[] | undefined, etag: string): boolean {
  if (!ifNoneMatch) return false;
  const opaque = (tag: string) => tag.trim().replace(/^W\//, "");
  const want = opaque(etag);
  return String(ifNoneMatch).split(",").some((tag) => tag.trim() === "*" || opaque(tag) === want);
}

const revalidates = (cacheControl: unknown) => {
  const value = String(cacheControl ?? "").toLowerCase();
  return /(?:^|,)\s*no-cache\s*(?:,|$)/.test(value) && !value.includes("no-store");
};

export function createJsonResponder({ cacheBytes = 4 * 1024 * 1024 }: { cacheBytes?: number } = {}) {
  // Encoded bodies of tagged responses: an unchanged list is compressed once, not per request.
  const encoded = createCompressionCache(cacheBytes);
  return function sendJson(res: ServerResponse, status: number, json: string | undefined, headers: OutgoingHttpHeaders = {}) {
    const req = res.req;
    const method = req?.method ?? "GET";
    const body = Buffer.from(json ?? "");
    const base: OutgoingHttpHeaders = { "content-type": "application/json", "x-content-type-options": "nosniff", ...headers };
    const compressible = body.length >= JSON_COMPRESS_MIN_BYTES && status !== 204 && status !== 304;
    if (compressible) {
      const vary = String(base.vary ?? "");
      if (!/(^|,)\s*accept-encoding\s*(,|$)/i.test(vary)) base.vary = vary ? `${vary}, Accept-Encoding` : "Accept-Encoding";
    }
    const etag = status === 200 && (method === "GET" || method === "HEAD") && revalidates(base["cache-control"]) ? jsonEtag(body) : null;
    if (etag) {
      base.etag = etag;
      if (etagMatches(req?.headers["if-none-match"], etag)) {
        const { "content-type": _type, "content-length": _length, ...notModified } = base;
        res.writeHead(304, notModified);
        return void res.end();
      }
    }
    const encoding = compressible ? pickEncoding(req?.headers["accept-encoding"]) : "identity";
    const write = (payload: Buffer, coding?: "br" | "gzip") => {
      if (res.headersSent || res.destroyed) return;
      try {
        res.writeHead(status, { ...base, ...(coding ? { "content-encoding": coding } : {}), "content-length": payload.length });
        res.end(method === "HEAD" ? undefined : payload);
      } catch (error) {
        // Only reached after compression, outside the caller's try: end the exchange instead of crashing.
        console.error("writing a JSON response failed", error);
        res.destroy();
      }
    };
    if (encoding !== "br" && encoding !== "gzip") return write(body);
    const pending = etag ? encoded.get(`${etag}:${encoding}`, () => encodeBody(body, encoding)) : encodeBody(body, encoding);
    // The answer is already decided; a failed encoder only costs the compression.
    pending.then((payload) => write(payload, encoding), () => write(body));
  };
}
