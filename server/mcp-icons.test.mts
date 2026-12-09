import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMcpIcons, iconDataUrl, mcpIconImage, mcpIconSites } from './mcp-icons.mts';

const PNG = { type: 'image/png', bytes: Buffer.from('89504e470d0a1a0a', 'hex') };

test('an MCP server on an API host gets its product site', () => {
  const cases: [string, string[]][] = [
    ['https://gmailmcp.googleapis.com/mcp/v1', ['mail.google.com']],
    ['https://drivemcp.googleapis.com/mcp/v1', ['drive.google.com']],
    ['https://calendarmcp.googleapis.com/mcp/v1', ['calendar.google.com']],
    ['https://docsmcp.googleapis.com/mcp/v1', ['docs.google.com']],
    ['https://sheetsmcp.googleapis.com/mcp/v1', ['sheets.google.com']],
    ['https://workspacemcp.googleapis.com/mcp/v1', ['workspace.google.com']],
    ['https://api.githubcopilot.com/mcp/', ['github.com']],
    ['https://sample.metabaseapp.com/api/metabase-mcp', ['metabase.com']],
    ['https://mcp.notion.com/mcp', ['notion.so']],
    ['https://mcp.slack.com/mcp', ['slack.com']],
    ['https://mcp.linear.app/mcp', ['linear.app']],
    ['https://mcp.figma.com/mcp', ['figma.com']],
    ['https://mcp.stripe.com', ['stripe.com']],
    ['https://mcp.intercom.com/mcp', ['intercom.com']],
    ['https://mcp.ramp.com/mcp', ['ramp.com']],
    ['https://mcp.cloudflare.com/mcp', ['cloudflare.com']],
    ['https://bindings.mcp.cloudflare.com/sse', ['cloudflare.com']],
    ['https://mcp.betterstack.com', ['betterstack.com']],
    ['https://mcp.expo.dev/mcp', ['expo.dev']],
    ['https://appsignal.com/api/mcp', ['appsignal.com']],
    ['https://api.example.com/v1/mcp', ['example.com']],
    ['https://mcp.example.co.uk/mcp', ['example.co.uk']],
    // A company's own servers: that host's icon, then its domain's.
    ['https://support.example.dev/mcp', ['support.example.dev', 'example.dev']],
    ['https://HQ.Example.dev./agent/mcp', ['hq.example.dev', 'example.dev']],
    // A shared hosting platform's own icon would stand for every app on it.
    ['https://my-tools.vercel.app/mcp', ['my-tools.vercel.app']],
    ['https://tools.example.workers.dev/mcp', ['tools.example.workers.dev']],
  ];
  for (const [address, sites] of cases) assert.deepEqual(mcpIconSites(address), sites, address);
});

test('an address the gateway must not look up from here gets no site', () => {
  for (const address of ['http://mcp.slack.com/mcp', 'https://127.0.0.1/mcp', 'https://[::1]/mcp', 'https://10.0.0.5/mcp', 'https://localhost:3000/mcp',
    'https://intranet/mcp', 'https://user:pass@mcp.slack.com/mcp', 'javascript:alert(1)', 'file:///etc/passwd', 'not a url', '']) {
    assert.deepEqual(mcpIconSites(address), [], address);
  }
});

test('a found icon becomes an image data URL; an empty or oversized one does not', () => {
  assert.equal(iconDataUrl(PNG), `data:image/png;base64,${PNG.bytes.toString('base64')}`);
  assert.equal(iconDataUrl({ type: 'image/x-icon', bytes: Buffer.from([0, 0, 1, 0, 1, 0]) }), 'data:image/x-icon;base64,AAABAAEA');
  assert.equal(iconDataUrl(null), undefined);
  assert.equal(iconDataUrl({ type: 'text/html', bytes: Buffer.from('<script>') }), undefined);
  assert.equal(iconDataUrl({ type: 'image/png', bytes: Buffer.alloc(70_000) }), undefined, 'too large to send with every list');
});

test('servers are looked up by their product site, trying the next site when one has no icon', async () => {
  const asked: string[] = [];
  const resolve = createMcpIcons({ siteIcons: { get: async (domain) => { asked.push(String(domain)); return domain === 'example.dev' || domain === 'mail.google.com' ? PNG : null; } } });
  const icons = await resolve({ gmail: 'https://gmailmcp.googleapis.com/mcp/v1', hq: 'https://hq.example.dev/mcp', local: 'http://localhost:8080/mcp', gone: 'https://gone.example.org/mcp' });
  assert.deepEqual(Object.keys(icons).sort(), ['gmail', 'hq']);
  assert.match(icons.gmail, /^data:image\/png;base64,/);
  assert.ok(!asked.includes('localhost'), 'a local address is never looked up');
  assert.deepEqual(asked.filter((domain) => domain.includes('example.dev')), ['hq.example.dev', 'example.dev']);
});

test('a slow site never holds up the answer, and its icon is there next time', async () => {
  let release!: () => void;
  const slow = new Promise<void>((resolve) => { release = resolve; });
  let ready = false;
  const siteIcons = { get: async (domain: unknown) => {
    if (domain === 'slow.example.com') { if (!ready) await slow; return PNG; }
    return domain === 'fast.example.com' ? PNG : null;
  } };
  const resolve = createMcpIcons({ siteIcons, budgetMs: 50 });
  const started = Date.now();
  const first = await resolve({ fast: 'https://fast.example.com/mcp', slow: 'https://slow.example.com/mcp' });
  assert.ok(Date.now() - started < 1000, 'answers within its budget');
  assert.deepEqual(Object.keys(first), ['fast']);
  ready = true; release();
  assert.deepEqual(Object.keys(await resolve({ fast: 'https://fast.example.com/mcp', slow: 'https://slow.example.com/mcp' })).sort(), ['fast', 'slow']);
});

test('a lookup that fails is no icon, not a failed list', async () => {
  const resolve = createMcpIcons({ siteIcons: { get: async () => { throw new Error('boom'); } } });
  assert.deepEqual(await resolve({ docs: 'https://docs.example.com/mcp' }), {});
});

test("Google's MCP hosts use each product's own icon, since their sites send a visitor to a sign-in page", async () => {
  for (const [host, product] of [['gmailmcp', 'gmail'], ['drivemcp', 'drive'], ['calendarmcp', 'calendar'], ['docsmcp', 'docs'], ['sheetsmcp', 'sheets'], ['slidesmcp', 'slides']]) {
    assert.equal(mcpIconImage(`https://${host}.googleapis.com/mcp/v1`), `https://ssl.gstatic.com/images/branding/product/2x/${product}_2020q4_48dp.png`);
  }
  assert.equal(mcpIconImage('https://mcp.slack.com/mcp'), null);
  assert.equal(mcpIconImage('not a url'), null);
  const asked: string[] = [];
  const siteIcons = {
    get: async (domain: unknown) => { asked.push(`site:${domain}`); return PNG; },
    image: async (address: string) => { asked.push(`image:${address}`); return address.includes('/sheets_') ? null : PNG; },
  };
  const icons = await createMcpIcons({ siteIcons })({ gmail: 'https://gmailmcp.googleapis.com/mcp/v1', sheets: 'https://sheetsmcp.googleapis.com/mcp/v1' });
  assert.deepEqual(Object.keys(icons).sort(), ['gmail', 'sheets']);
  assert.ok(!asked.includes('site:mail.google.com'), 'the product icon answered first');
  assert.ok(asked.includes('site:sheets.google.com'), 'without it, the product site is still tried');
});
