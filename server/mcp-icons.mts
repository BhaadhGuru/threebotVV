// Icons for MCP servers T3 Code shows none for. T3 asks a server for the icon it advertises, else the
// favicon of its own host or registrable domain, which misses servers on API hosts (`gmailmcp.googleapis.com`,
// `api.githubcopilot.com`). Here the server's address names the product's site, and that site's own icon is
// fetched through site-icons.mts: public HTTPS only, the address checked on every hop, re-encoded, cached.
import net from "node:net";
import { safeMcpIcon } from "../shared/mcp-icon.mts";
import { normalizeDomain, type SiteIcon } from "./site-icons.mts";

/**
 * Google's product sites send a visitor to a sign-in page, whose icon is Google's own: each product's icon is
 * on Google's static host instead.
 */
const GOOGLE_ICON = (product: string) => `https://ssl.gstatic.com/images/branding/product/2x/${product}_2020q4_48dp.png`;
const PRODUCT_ICONS: Record<string, string> = {
  "gmailmcp.googleapis.com": GOOGLE_ICON("gmail"),
  "drivemcp.googleapis.com": GOOGLE_ICON("drive"),
  "calendarmcp.googleapis.com": GOOGLE_ICON("calendar"),
  "docsmcp.googleapis.com": GOOGLE_ICON("docs"),
  "sheetsmcp.googleapis.com": GOOGLE_ICON("sheets"),
  "slidesmcp.googleapis.com": GOOGLE_ICON("slides"),
};

/** API hosts whose product lives on another site. */
const PRODUCT_SITES: Record<string, string> = {
  "gmailmcp.googleapis.com": "mail.google.com",
  "drivemcp.googleapis.com": "drive.google.com",
  "calendarmcp.googleapis.com": "calendar.google.com",
  "docsmcp.googleapis.com": "docs.google.com",
  "sheetsmcp.googleapis.com": "sheets.google.com",
  "slidesmcp.googleapis.com": "slides.google.com",
  "workspacemcp.googleapis.com": "workspace.google.com",
  "api.githubcopilot.com": "github.com",
  "mcp.notion.com": "notion.so",
};

/** Hosted customer sites under one product's domain (`acme.metabaseapp.com`): the product's icon. */
const PRODUCT_SUFFIXES: [suffix: string, site: string][] = [
  [".metabaseapp.com", "metabase.com"],
  [".atlassian.net", "atlassian.com"],
  [".zendesk.com", "zendesk.com"],
];

/** Labels that name an API endpoint, not the product: `mcp.linear.app`, `bindings.mcp.cloudflare.com`. */
const ENDPOINT_LABELS = new Set(["mcp", "api"]);

/**
 * Hosting platforms that serve other people's apps: their own icon would be the platform's, not the app's,
 * so a server there gets only its own host's icon.
 */
const SHARED_HOSTS = [".vercel.app", ".netlify.app", ".workers.dev", ".pages.dev", ".herokuapp.com", ".fly.dev", ".onrender.com", ".github.io",
  ".railway.app", ".up.railway.app", ".ngrok.io", ".ngrok.app", ".ngrok-free.app", ".trycloudflare.com", ".deno.dev", ".replit.app", ".supabase.co", ".azurewebsites.net", ".appspot.com", ".run.app"];

/** Second-level labels that are a public suffix under a country code (`example.co.uk`). */
const COUNTRY_SECOND_LEVEL = new Set(["co", "com", "net", "org", "gov", "ac", "edu", "ne", "or", "go"]);

function registrable(host: string): string {
  const labels = host.split(".");
  const keep = labels.length >= 3 && labels.at(-1)!.length === 2 && COUNTRY_SECOND_LEVEL.has(labels.at(-2)!) ? 3 : 2;
  return labels.slice(-keep).join(".");
}

/**
 * The sites whose icon stands for the MCP server at `address`, best first; none for an address the gateway
 * must not look up from here (not HTTPS, an IP address, a name with no public domain).
 */
export function mcpIconSites(address: string): string[] {
  let url: URL;
  try { url = new URL(address); } catch { return []; }
  if (url.protocol !== "https:" || url.username || url.password) return [];
  const host = url.hostname.toLowerCase().replace(/\.$/, "");
  if (net.isIP(host.replace(/^\[|\]$/g, "")) || !normalizeDomain(host)) return [];
  const known = (Object.hasOwn(PRODUCT_SITES, host) ? PRODUCT_SITES[host] : undefined) ?? PRODUCT_SUFFIXES.find(([suffix]) => host.endsWith(suffix))?.[1];
  if (known) return [known];
  if (SHARED_HOSTS.some((suffix) => host.endsWith(suffix))) return [host];
  const labels = host.split(".");
  // What follows the last endpoint label is the product's own name: `bindings.mcp.cloudflare.com` → cloudflare.com.
  const endpoint = labels.findLastIndex((label, index) => ENDPOINT_LABELS.has(label) && index < labels.length - 2);
  const product = endpoint >= 0 ? labels.slice(endpoint + 1).join(".") : host;
  const sites = [product, registrable(product)];
  return [...new Set(sites.filter((site) => normalizeDomain(site)))];
}

/** The product's own icon address for an MCP host whose site doesn't show it, or null. */
export function mcpIconImage(address: string): string | null {
  let url: URL;
  try { url = new URL(address); } catch { return null; }
  const host = url.hostname.toLowerCase().replace(/\.$/, "");
  return url.protocol === "https:" && !url.username && !url.password && Object.hasOwn(PRODUCT_ICONS, host) ? PRODUCT_ICONS[host] : null;
}

export type McpIconResolver = (servers: Record<string, string>) => Promise<Record<string, string>>;

/** A site icon as an image data URL an <img> may show, or undefined. */
export const iconDataUrl = (icon: SiteIcon | null) => (icon ? safeMcpIcon(`data:${icon.type};base64,${icon.bytes.toString("base64")}`) : undefined);

/**
 * Icons for servers by name (`{ name: address }`). Each site is looked up once at a time, cached in memory and
 * on disk by site-icons.mts. An answer waits at most `budgetMs`: lookups still running then finish in the
 * background, so the next request has them, and a slow or private host just gets no icon.
 */
export function createMcpIcons({ siteIcons, budgetMs = 3000 }: { siteIcons: { get(domain: unknown): Promise<SiteIcon | null>; image?(address: string): Promise<SiteIcon | null> }; budgetMs?: number }): McpIconResolver {
  const iconFor = async (address: string) => {
    const image = mcpIconImage(address);
    const direct = image && siteIcons.image ? iconDataUrl(await siteIcons.image(image).catch(() => null)) : undefined;
    if (direct) return direct;
    for (const site of mcpIconSites(address)) {
      const icon = iconDataUrl(await siteIcons.get(site).catch(() => null));
      if (icon) return icon;
    }
    return undefined;
  };
  return async (servers) => {
    const found: Record<string, string> = {};
    const lookups = Object.entries(servers).map(async ([name, address]) => {
      const icon = await iconFor(address);
      if (icon) found[name] = icon;
    });
    let timer: NodeJS.Timeout | undefined;
    await Promise.race([Promise.all(lookups), new Promise((resolve) => { timer = setTimeout(resolve, budgetMs); })]);
    clearTimeout(timer);
    return { ...found };
  };
}
