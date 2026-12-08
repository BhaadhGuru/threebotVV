import assert from 'node:assert/strict';
import { after, afterEach, beforeEach, test } from 'node:test';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { MessageChannel } from 'node:worker_threads';
import { Window } from 'happy-dom';
import { buildOnce, domWindow } from './support.mts';

// A notification's link opening the app: cold (the boot reads the address) and warm (the service
// worker hands the link to the open page). The store runs for real; the gateway is faked.
const channels = [];
globalThis.MessageChannel = class extends MessageChannel { constructor() { super(); channels.push(this); } };
const window = domWindow(new Window({ url: 'https://bot.example/', width: 390, height: 844 }));
for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'Element', 'Node', 'Event', 'localStorage', 'location', 'history', 'requestAnimationFrame', 'cancelAnimationFrame', 'IntersectionObserver', 'ResizeObserver']) Object.defineProperty(globalThis, key, { configurable: true, value: window[key] });
globalThis.matchMedia = window.matchMedia.bind(window);
const directory = await mkdtemp(join(tmpdir(), 'bot-deep-link-'));
const src = fileURLToPath(new URL('../src/', import.meta.url));
const bundle = await buildOnce({ configFile: false, logLevel: 'silent', define: { 'process.env.NODE_ENV': '"development"' }, ssr: { noExternal: true },
  plugins: [{ name: 'deep-link-test', resolveId: id => id.endsWith('virtual:deep-link') ? '\0deep-link' : undefined,
    load: id => id === '\0deep-link' ? `export { boot, openAppLink, useApp } from ${JSON.stringify(`${src}store.ts`)}; export { t3 } from ${JSON.stringify(`${src}lib/t3.ts`)};` : undefined }],
  // A fresh store per test: shared chunks would keep the first test's.
  build: { ssr: 'virtual:deep-link', write: false, rollupOptions: { output: { entryFileNames: 'entry.mjs', codeSplitting: false } } } });
for (const output of bundle.output) { const file = join(directory, output.fileName); await mkdir(dirname(file), { recursive: true }); await writeFile(file, output.type === 'chunk' ? output.code : output.source); }

class FakeEventSource { addEventListener() {} close() {} onerror = null; }
globalThis.EventSource = FakeEventSource as unknown as typeof EventSource;
const bot = (slug: string, extra = {}) => ({ slug, name: slug, mainThreadId: `${slug}-main`, color: 'teal', shape: 'blob', workspaceRoot: `/${slug}`, ...extra });
const bots = [bot('alpha', { primary: true }), bot('gamma'), bot('remote', { environmentId: 'env-2' })];
const settings = { userName: 'Sample', theme: 'light', accent: 'bot', timezone: 'UTC', sections: [], autoReview: true, rules: { alwaysAsk: [], allowWithoutAsking: [] } };
const flush = () => new Promise(resolve => setImmediate(resolve));
let serial = 0, app;

beforeEach(async () => {
  localStorage.clear();
  app = await import(`${pathToFileURL(join(directory, 'entry.mjs')).href}?test=${++serial}`);
  app.t3.onState = () => () => {}; app.t3.onReconnect = () => () => {}; app.t3.connect = () => {};
  globalThis.fetch = async (url: string) => {
    if (url === '/api/session') return Response.json({ authenticated: true, passwordRequired: false, accessLogin: true });
    if (url === '/api/config') return Response.json({ botsRoot: '/generic/bots', executorUrl: null });
    if (url === '/api/settings') return Response.json(settings);
    if (url === '/api/bots') return Response.json({ bots });
    if (url === '/api/bot-identities') return Response.json({ bots: [] });
    // Rooms, vault, machines and the rest of a launch: empty, and beside the point here.
    return Response.json(url.includes('rooms') ? { rooms: [] } : []);
  };
});
afterEach(() => history.replaceState(null, '', '/'));
after(async () => { for (const channel of channels) { channel.port1.close(); channel.port2.close(); } await window.happyDOM.close(); await rm(directory, { recursive: true }); });

const launch = async (url: string) => { history.replaceState(null, '', url); await app.boot(); await flush(); return app.useApp.getState(); };

test('a cold launch opens a child thread and remembers the request card to bring into view', async () => {
  const state = await launch('/?bot=gamma&thread=side-1&request=req-1');
  assert.equal(state.auth, 'ready');
  assert.equal(state.selected, 'gamma');
  assert.equal(state.selectedThreadId, 'side-1');
  assert.deepEqual(state.requestFocus, { thread: 'side-1', request: 'req-1' });
});

test("a cold launch on a Bot's main thread opens its plain chat, focused on the main thread", async () => {
  const state = await launch('/?bot=alpha&thread=alpha-main&request=req-main');
  assert.equal(state.selected, 'alpha');
  assert.equal(state.selectedThreadId, null, 'the main thread is the chat itself, not a thread view');
  assert.deepEqual(state.requestFocus, { thread: 'alpha-main', request: 'req-main' });
});

test('a cold launch on a thread on another machine keeps the machine in the thread key', async () => {
  const state = await launch('/?bot=alpha&thread=t-9&environment=env-2&request=req-9');
  assert.equal(state.selected, 'alpha');
  assert.equal(state.selectedThreadId, 'environment:env-2:t-9');
  assert.deepEqual(state.requestFocus, { thread: 'environment:env-2:t-9', request: 'req-9' });
});

test('a malformed link part is dropped instead of half-applied', async () => {
  const state = await launch('/?bot=gamma&thread=side-1&request=%3Cscript%3E');
  assert.equal(state.selectedThreadId, 'side-1');
  assert.equal(state.requestFocus, null);
});

test('a warm link opens in place: it closes what was over the chat and replaces the focus', async () => {
  await launch('/?bot=alpha');
  app.useApp.setState({ dialog: 'settings', page: 'map', requestFocus: { thread: 'old', request: 'stale' } });
  assert.equal(app.openAppLink('/?bot=gamma&thread=side-2&request=req-2'), true);
  let state = app.useApp.getState();
  assert.equal(state.selected, 'gamma');
  assert.equal(state.selectedThreadId, 'side-2');
  assert.equal(state.dialog, null);
  assert.equal(state.page, null);
  assert.deepEqual(state.requestFocus, { thread: 'side-2', request: 'req-2' });

  assert.equal(app.openAppLink('/?bot=alpha'), true, 'a notice with no request card');
  state = app.useApp.getState();
  assert.equal(state.selected, 'alpha');
  assert.equal(state.selectedThreadId, null);
  assert.equal(state.requestFocus, null, 'an earlier focus does not wait for a later visit');
});

test('a warm link moves and closes what covered the chat in one update, which history never reads as Back', async () => {
  await launch('/?bot=alpha');
  app.useApp.setState({ dialog: 'settings', sideChat: { parentThreadId: 'alpha-main', threadId: 'side-x' } });
  // App's history sync pushes an overlay entry for a move made under a dialog, then reads the dialog
  // closing as Back: every update must have both or neither.
  const seen: Array<[string, unknown]> = [];
  const stop = app.useApp.subscribe((s) => seen.push([s.selected, s.dialog]));
  try {
    assert.equal(app.openAppLink('/?bot=gamma&thread=side-2&request=req-2'), true);
    assert.deepEqual(seen, [['gamma', null]]);
    assert.equal(app.useApp.getState().sideChat, null);
    app.useApp.setState({ dialog: 'search' });
    const rooms: Array<[unknown, unknown]> = [];
    const stopRooms = app.useApp.subscribe((s) => rooms.push([s.selectedRoom, s.dialog]));
    assert.equal(app.openAppLink('/?room=team-room'), true);
    stopRooms();
    assert.deepEqual(rooms[0], ['team-room', null], JSON.stringify(rooms));
  } finally { stop(); }
});

test('a warm link to a remote thread and to a room opens in place', async () => {
  await launch('/?bot=alpha');
  assert.equal(app.openAppLink('https://bot.example/?bot=remote&thread=r-1&environment=env-2'), true);
  assert.equal(app.useApp.getState().selectedThreadId, 'environment:env-2:r-1');
  assert.equal(app.openAppLink('/?room=team-room'), true);
  assert.equal(app.useApp.getState().page, 'room');
  assert.equal(app.useApp.getState().selectedRoom, 'team-room');
  // A room opened from the launch address doesn't block a later notice for the same room.
  app.useApp.setState({ page: null, selectedRoom: null });
  assert.equal(app.openAppLink('/?room=team-room'), true);
  assert.equal(app.useApp.getState().selectedRoom, 'team-room');
});

test('a warm link the page cannot open is left to the service worker', async () => {
  assert.equal(app.openAppLink('/?bot=alpha'), false, 'not signed in yet');
  await launch('/?bot=alpha');
  assert.equal(app.openAppLink('https://elsewhere.example/?bot=alpha'), false, 'another origin');
  assert.equal(app.openAppLink('/?bot=missing'), false, 'a Bot this page does not know yet');
  assert.equal(app.openAppLink('http://['), false, 'not a URL');
  assert.equal(app.useApp.getState().selected, 'alpha');
});
