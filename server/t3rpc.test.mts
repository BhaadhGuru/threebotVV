import assert from "node:assert/strict";
import { test } from "node:test";
import { T3Client } from "./t3rpc.mts";

test("a call on a closed socket fails instead of waiting forever", async () => {
  const client = new T3Client({ baseUrl: "http://127.0.0.1:1", token: "t" });
  const sent: string[] = [];
  // A closed WebSocket drops what is sent without throwing, as Node's does.
  client.ws = { readyState: WebSocket.CLOSED, send: (data: string) => { sent.push(data); } } as unknown as WebSocket;
  await assert.rejects(client.call("orchestration.getThreadProjection", { threadId: "T" }), /socket not open/u);
  assert.deepEqual(sent, []);
  assert.equal(client.pending.size, 0);
});
