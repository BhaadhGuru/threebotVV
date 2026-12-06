import type { IncomingMessage } from "node:http";
import type { Vault, VaultInput } from "../vault.mts";
import { createRouter, type SendFn } from "./router.mts";

export function createVaultRoutes({ vault, send, readBody, requireJson }: {
  vault: Vault;
  send: SendFn;
  readBody: (req: IncomingMessage, limit?: number) => Promise<VaultInput>;
  requireJson: (req: IncomingMessage) => void;
}) {
  const router = createRouter();
  const itemPath = /^\/api\/vault\/([\w-]+)$/;
  router.get("/api/vault", async ({ res }) => send(res, 200, { items: await vault.list() }, { "cache-control": "no-store" }));
  router.post("/api/vault", async ({ req, res }) => {
    requireJson(req);
    return send(res, 200, await vault.create(await readBody(req)));
  });
  router.post("/api/vault/import", async ({ req, res }) => {
    requireJson(req);
    const body = await readBody(req, 8 << 20);
    const result = await vault.importItems(body.items);
    console.log(`vault: imported ${result.added} added, ${result.updated} updated, ${result.skipped} skipped`);
    return send(res, 200, result);
  });
  router.get("/api/vault/export.csv", async ({ res, url }) => {
    const type = url.searchParams.get("type") === "contact" ? "contact" : "login";
    console.log(`vault: exported ${type}s as CSV`);
    const name = type === "contact" ? "bot-vault-contacts.csv" : "bot-vault-logins.csv";
    return send(res, 200, await vault.exportCsv(type), { "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="${name}"`, "cache-control": "no-store" });
  });
  router.get(itemPath, async ({ res, url, match }) => {
    const reveal = url.searchParams.get("reveal") === "1";
    const item = await vault.get(match![1], { reveal });
    if (!item) return send(res, 404, { error: "not found" });
    if (reveal) console.log(`vault: revealed item ${match![1]} in the app`);
    return send(res, 200, item, { "cache-control": "no-store" });
  });
  router.put(itemPath, async ({ req, res, match }) => {
    requireJson(req);
    return send(res, 200, await vault.update(match![1], await readBody(req)));
  });
  router.delete(itemPath, async ({ res, match }) => send(res, 200, await vault.remove(match![1])));
  router.any(/^\/api\/vault(?:\/|$)/, ({ res }) => send(res, 404, { error: "not found" }));
  return { handle: router.handle };
}
