// Limits for the WebSockets the gateway owns: browsers on one side, T3 on the other.

/** Largest message a browser, OpenAI, or the preview stream behind the Bots' typing tool may send us: well above any real one. T3's main socket keeps ws's 100 MiB default, since a large thread snapshot is legitimate. */
export const MAX_WS_PAYLOAD = 64 * 1024 * 1024;
/** Unsent bytes a browser may leave waiting before it counts as no longer reading. Checked before each send, so one large snapshot on a slow link still goes through. */
export const MAX_CLIENT_BUFFERED_BYTES = 32 * 1024 * 1024;
/** Unsent bytes allowed toward T3, or queued while its socket opens. One full-size message fits. */
export const MAX_UPSTREAM_BUFFERED_BYTES = MAX_WS_PAYLOAD;

type Sink = {
  readonly readyState: number;
  readonly bufferedAmount: number;
  send(data: unknown, options?: { binary?: boolean }): void;
  terminate(): void;
};

/**
 * Sends `data` unless the peer has stopped reading. A socket that already holds more than `cap`
 * unsent bytes is terminated instead, which fires its close handlers, so a peer that never reads
 * can't make the gateway hold its messages without limit. Returns whether it sent.
 */
export function sendWithin(ws: Sink, data: unknown, cap: number, options?: { binary?: boolean }): boolean {
  if (ws.readyState !== 1) return false;
  if (ws.bufferedAmount > cap) {
    ws.terminate();
    return false;
  }
  ws.send(data, options);
  return true;
}

/** Bytes in a message as `ws` hands it over. */
export function messageBytes(data: string | Buffer | ArrayBuffer | Buffer[]): number {
  if (typeof data === "string") return Buffer.byteLength(data);
  if (Array.isArray(data)) return data.reduce((total, part) => total + part.length, 0);
  return data.byteLength;
}

/** What one queued message costs beyond its bytes, so many empty frames still add up. */
const QUEUE_ENTRY_BYTES = 1024;

/**
 * Messages held while the upstream socket opens. `push` returns false, and drops everything held,
 * once they'd pass `cap` bytes; the caller then closes the browser.
 */
export function createPendingQueue<T>(cap: number) {
  let items: T[] = [];
  let bytes = 0;
  return {
    push(data: T, size: number) {
      bytes += size + QUEUE_ENTRY_BYTES;
      if (bytes > cap) { items = []; return false; }
      items.push(data);
      return true;
    },
    drain() { const out = items; items = []; bytes = 0; return out; },
  };
}
