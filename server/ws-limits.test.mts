import assert from "node:assert/strict";
import { once } from "node:events";
import { test } from "node:test";
import { WebSocket, WebSocketServer } from "ws";
import { createPendingQueue, messageBytes, sendWithin } from "./ws-limits.mts";

test("sendWithin sends while the backlog is under the cap and terminates past it", () => {
  const sent: unknown[] = [];
  let terminated = 0;
  const socket = { readyState: 1, bufferedAmount: 0, send(data: unknown) { sent.push(data); }, terminate() { terminated++; } };
  assert.equal(sendWithin(socket, "a", 10), true);
  socket.bufferedAmount = 10;
  assert.equal(sendWithin(socket, "b", 10), true, "exactly at the cap still sends");
  socket.bufferedAmount = 11;
  assert.equal(sendWithin(socket, "c", 10), false);
  assert.deepEqual(sent, ["a", "b"]);
  assert.equal(terminated, 1);
  socket.readyState = 3;
  assert.equal(sendWithin(socket, "d", 10), false, "a closed socket is skipped, not terminated again");
  assert.equal(terminated, 1);
});

test("messageBytes counts strings, buffers and fragment lists", () => {
  assert.equal(messageBytes("é"), 2);
  assert.equal(messageBytes(Buffer.alloc(5)), 5);
  assert.equal(messageBytes(new ArrayBuffer(7)), 7);
  assert.equal(messageBytes([Buffer.alloc(2), Buffer.alloc(3)]), 5);
});

test("the pending queue holds messages in order and gives up past its cap, counting empty frames too", () => {
  const queue = createPendingQueue<string>(10_000);
  assert.equal(queue.push("a", 1), true);
  assert.equal(queue.push("b", 1), true);
  assert.deepEqual(queue.drain(), ["a", "b"]);
  assert.deepEqual(queue.drain(), []);
  let held = 0;
  while (queue.push("", 0)) if (++held > 100) assert.fail("empty frames were never counted");
  assert.ok(held >= 5, `a few empty frames fit (${held})`);
  assert.deepEqual(queue.drain(), [], "an overflow drops what was held");
  assert.equal(queue.push("c", 1), true, "a drained queue starts over");
  assert.equal(queue.push("big", 20_000), false);
});

test("a real peer that stops reading is dropped once its backlog passes the cap", async () => {
  const cap = 4 * 1024 * 1024;
  const wss = new WebSocketServer({ port: 0, host: "127.0.0.1" });
  await once(wss, "listening");
  const { port } = wss.address() as { port: number };
  const peer = new WebSocket(`ws://127.0.0.1:${port}`);
  const [server] = (await once(wss, "connection")) as [WebSocket];
  await once(peer, "open");
  peer.pause(); // stop reading, like a slow or hostile browser
  const chunk = Buffer.alloc(256 * 1024);
  let peak = 0;
  let sends = 0;
  try {
    while (sendWithin(server, chunk, cap, { binary: true })) {
      peak = Math.max(peak, server.bufferedAmount);
      if (++sends > 1000) assert.fail("the backlog never reached the cap");
      await new Promise((resolve) => setImmediate(resolve));
    }
    assert.ok(peak <= cap + chunk.length + 16, `backlog stayed near the cap (peak ${peak})`);
    if (server.readyState !== WebSocket.CLOSED) await once(server, "close");
    assert.equal(server.readyState, WebSocket.CLOSED);
  } finally {
    peer.terminate();
    wss.close();
  }
});
