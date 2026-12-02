// Limits for the WebSockets the gateway owns: browsers on one side, T3 on the other.

/** Largest message either side may send: well above any real message, below ws's 100 MiB default. */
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
