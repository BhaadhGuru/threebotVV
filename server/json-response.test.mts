import assert from 'node:assert/strict';
import { once } from 'node:events';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import { brotliDecompressSync, gunzipSync } from 'node:zlib';
import { createJsonResponder, etagMatches, jsonEtag } from './json-response.mts';

const big = JSON.stringify({ bots: Array.from({ length: 60 }, (_, i) => ({ slug: `bot-${i}`, name: `Generic Bot ${i}` })) });
const small = JSON.stringify({ ok: true });

async function server(t: { after: (fn: () => unknown) => void }, handler: (send: ReturnType<typeof createJsonResponder>, req: http.IncomingMessage, res: http.ServerResponse) => void) {
  const send = createJsonResponder();
  const srv = http.createServer((req, res) => handler(send, req, res)).listen(0, '127.0.0.1');
  await once(srv, 'listening');
  t.after(() => new Promise((resolve) => srv.close(resolve)));
  const port = (srv.address() as AddressInfo).port;
  return (urlPath: string, headers: Record<string, string> = {}, method = 'GET') => new Promise<{ status: number; headers: http.IncomingHttpHeaders; body: Buffer }>((resolve, reject) => {
    http.request({ host: '127.0.0.1', port, path: urlPath, method, headers }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => resolve({ status: res.statusCode!, headers: res.headers, body: Buffer.concat(chunks) }));
    }).on('error', reject).end();
  });
}

const routes = (send: ReturnType<typeof createJsonResponder>, req: http.IncomingMessage, res: http.ServerResponse) => {
  if (req.url === '/big') return send(res, 200, big, { 'cache-control': 'private, no-cache' });
  if (req.url === '/big-no-store') return send(res, 200, big, { 'cache-control': 'no-store' });
  if (req.url === '/small') return send(res, 200, small, { 'cache-control': 'private, no-cache' });
  if (req.url === '/error') return send(res, 404, big);
  if (req.url === '/vary') return send(res, 200, big, { vary: 'Origin' });
};

test('large JSON is compressed with the coding the client prefers, and decodes to the same JSON', async (t) => {
  const get = await server(t, routes);
  const br = await get('/big', { 'accept-encoding': 'gzip, br' });
  assert.equal(br.headers['content-encoding'], 'br');
  assert.equal(br.headers.vary, 'Accept-Encoding');
  assert.equal(br.headers['content-type'], 'application/json');
  assert.equal(br.headers['x-content-type-options'], 'nosniff');
  assert.equal(br.headers['cache-control'], 'private, no-cache');
  assert.equal(Number(br.headers['content-length']), br.body.length);
  assert.ok(br.body.length < big.length / 3);
  assert.equal(brotliDecompressSync(br.body).toString(), big);

  const gz = await get('/big', { 'accept-encoding': 'gzip' });
  assert.equal(gz.headers['content-encoding'], 'gzip');
  assert.equal(gunzipSync(gz.body).toString(), big);

  const plain = await get('/big');
  assert.equal(plain.headers['content-encoding'], undefined);
  assert.equal(plain.headers.vary, 'Accept-Encoding');
  assert.equal(plain.body.toString(), big);

  // An API answer never 406es: a client that refuses every coding still gets identity.
  const refused = await get('/big', { 'accept-encoding': '*;q=0' });
  assert.equal(refused.status, 200);
  assert.equal(refused.body.toString(), big);
});

test('small JSON, error bodies and existing Vary values are handled sensibly', async (t) => {
  const get = await server(t, routes);
  const tiny = await get('/small', { 'accept-encoding': 'br' });
  assert.equal(tiny.headers['content-encoding'], undefined);
  assert.equal(tiny.headers.vary, undefined);
  assert.equal(tiny.body.toString(), small);

  const error = await get('/error', { 'accept-encoding': 'br' });
  assert.equal(error.status, 404);
  assert.equal(error.headers.etag, undefined, 'only successful reads are tagged');
  assert.equal(brotliDecompressSync(error.body).toString(), big);

  const vary = await get('/vary', { 'accept-encoding': 'gzip' });
  assert.equal(vary.headers.vary, 'Origin, Accept-Encoding');
  assert.equal(vary.headers.etag, undefined, 'routes that do not ask for revalidation are not tagged');
});

test('a no-cache answer carries an ETag and an unchanged body revalidates to an empty 304', async (t) => {
  const get = await server(t, routes);
  const first = await get('/big', { 'accept-encoding': 'br' });
  const etag = String(first.headers.etag);
  assert.match(etag, /^W\/"[A-Za-z0-9_-]+"$/);
  assert.equal(etag, jsonEtag(Buffer.from(big)));
  // The tag names the JSON, whatever coding carried it.
  assert.equal((await get('/big')).headers.etag, etag);

  const again = await get('/big', { 'accept-encoding': 'br', 'if-none-match': etag });
  assert.equal(again.status, 304);
  assert.equal(again.body.length, 0);
  assert.equal(again.headers.etag, etag);
  assert.equal(again.headers['cache-control'], 'private, no-cache');
  assert.equal(again.headers.vary, 'Accept-Encoding');
  assert.equal(again.headers['x-content-type-options'], 'nosniff');

  assert.equal((await get('/big', { 'if-none-match': `"other", ${etag.slice(2)}` })).status, 304, 'strong form and lists match weakly');
  assert.equal((await get('/big', { 'if-none-match': 'W/"stale"' })).status, 200);
  assert.equal((await get('/big-no-store', { 'if-none-match': etag })).status, 200, 'no-store answers are never 304');
  assert.equal((await get('/big-no-store')).headers.etag, undefined);
});

test('HEAD reports the encoded length without a body', async (t) => {
  const get = await server(t, routes);
  const head = await get('/big', { 'accept-encoding': 'br' }, 'HEAD');
  const full = await get('/big', { 'accept-encoding': 'br' });
  assert.equal(head.status, 200);
  assert.equal(head.body.length, 0);
  assert.equal(head.headers['content-length'], full.headers['content-length']);
  assert.equal(head.headers.etag, full.headers.etag);
});

test('If-None-Match matching is weak and tolerant of lists and stars', () => {
  assert.equal(etagMatches(undefined, 'W/"a"'), false);
  assert.equal(etagMatches('W/"a"', 'W/"a"'), true);
  assert.equal(etagMatches('"a"', 'W/"a"'), true);
  assert.equal(etagMatches('W/"b", W/"a"', 'W/"a"'), true);
  assert.equal(etagMatches('*', 'W/"a"'), true);
  assert.equal(etagMatches('W/"b"', 'W/"a"'), false);
});
