import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createNodeSync, isAllowedSyncPath } from "./node-sync.mts";

async function makeNode(prefix: string) {
  const root = await mkdtemp(path.join(tmpdir(), prefix));
  const appDir = path.join(root, ".botapp");
  await mkdir(appDir, { recursive: true });
  const vaultFile = path.join(root, "vault.enc");
  const vaultKeyFile = path.join(root, ".vault-key");
  const sessionSecretFile = path.join(appDir, "session-secret");
  return { root, appDir, vaultFile, vaultKeyFile, sessionSecretFile };
}

test("isAllowedSyncPath allows portable Bot/state files and blocks secrets and traversal", () => {
  assert.equal(isAllowedSyncPath("vault.enc"), true);
  assert.equal(isAllowedSyncPath(".botapp/settings.json"), true);
  assert.equal(isAllowedSyncPath("scout/.bot/bot.json"), true);
  assert.equal(isAllowedSyncPath("scout/.bot/last-context.md"), true);
  assert.equal(isAllowedSyncPath("scout/memory/MEMORY.md"), true);
  assert.equal(isAllowedSyncPath("scout/library/notes.md"), true);
  assert.equal(isAllowedSyncPath(".vault-key"), false);
  assert.equal(isAllowedSyncPath(".botapp/session-secret"), false);
  assert.equal(isAllowedSyncPath(".botapp/machines/environments.json"), false);
  assert.equal(isAllowedSyncPath("../etc/passwd"), false);
  assert.equal(isAllowedSyncPath("scout/.git/HEAD"), false);
});

test("joinPeer bootstraps vault key and bidirectional sync resolves bot.json conflicts by placementEpoch", async () => {
  const nas = await makeNode("node-nas-");
  const m5 = await makeNode("node-m5-");
  try {
    // Seed NAS with vault key, encrypted vault, session secret, and a Bot at epoch 1.
    await writeFile(nas.vaultKeyFile, Buffer.from("0123456789abcdef0123456789abcdef"));
    await writeFile(nas.vaultFile, JSON.stringify({ format: "bot-vault", version: 1, data: "cipher" }));
    await writeFile(nas.sessionSecretFile, "shared-session-secret");
    await mkdir(path.join(nas.root, "ops", ".bot"), { recursive: true });
    await mkdir(path.join(nas.root, "ops", "memory"), { recursive: true });
    await writeFile(path.join(nas.root, "ops", ".bot", "bot.json"), JSON.stringify({ name: "Ops", activeEnvironmentId: "env-nas", placementEpoch: 1 }));
    await writeFile(path.join(nas.root, "ops", "memory", "MEMORY.md"), "# NAS memory\n");

    const nasSync = createNodeSync({
      botsRoot: nas.root, appDir: nas.appDir, vaultFile: nas.vaultFile,
      vaultKeyFile: nas.vaultKeyFile, sessionSecretFile: nas.sessionSecretFile,
    });

    // In-memory HTTP bridge from M5 -> NAS.
    const fetcher = async (url: string, init: RequestInit = {}) => {
      const u = new URL(url);
      const auth = (init.headers as Record<string, string> | undefined)?.authorization;
      if (u.pathname === "/api/cluster/redeem" && init.method === "POST") {
        try { return Response.json(await nasSync.redeemJoinCode(JSON.parse(String(init.body)))); }
        catch (e: any) { return Response.json({ error: e.message }, { status: e.status ?? 400 }); }
      }
      if (!(await nasSync.verifyBearer(auth))) return Response.json({ error: "unauthorized" }, { status: 401 });
      if (u.pathname === "/api/cluster/manifest") return Response.json({ files: await nasSync.manifest() });
      if (u.pathname === "/api/cluster/file" && (!init.method || init.method === "GET")) {
        const file = await nasSync.readSyncFile(u.searchParams.get("path") ?? "");
        return file ? new Response(new Uint8Array(file.bytes)) : new Response("not found", { status: 404 });
      }
      if (u.pathname === "/api/cluster/file" && init.method === "PUT") {
        const body = JSON.parse(String(init.body));
        const applied = await nasSync.applyIncomingFile(body.path, Buffer.from(body.contentBase64, "base64"), body.mtimeMs, body.epoch);
        return Response.json({ applied });
      }
      return new Response("not found", { status: 404 });
    };

    const m5Sync = createNodeSync({
      botsRoot: m5.root, appDir: m5.appDir, vaultFile: m5.vaultFile,
      vaultKeyFile: m5.vaultKeyFile, sessionSecretFile: m5.sessionSecretFile,
      fetcher,
    });

    const { code } = await nasSync.createJoinCode();
    await m5Sync.joinPeer({ peerUrl: "https://nas.ts.net", code, self: { id: "env-m5", label: "Air M5", url: "https://m5.ts.net" } });

    // M5 received the vault key, vault ciphertext, session secret, and Ops bot!
    assert.equal((await readFile(m5.vaultKeyFile)).toString(), "0123456789abcdef0123456789abcdef");
    assert.equal(await readFile(m5.sessionSecretFile, "utf8"), "shared-session-secret");
    assert.match(await readFile(path.join(m5.root, "ops", "memory", "MEMORY.md"), "utf8"), /NAS memory/);

    // Simulate failover on M5 while NAS was offline: M5 bumps placementEpoch to 2.
    await writeFile(path.join(m5.root, "ops", ".bot", "bot.json"), JSON.stringify({ name: "Ops", activeEnvironmentId: "env-m5", placementEpoch: 2 }));
    // Even if NAS's file has a newer mtime at epoch 1, M5's epoch 2 wins on sync!
    await writeFile(path.join(nas.root, "ops", ".bot", "bot.json"), JSON.stringify({ name: "Ops", activeEnvironmentId: "env-nas", placementEpoch: 1 }));

    const res = await m5Sync.syncAll();
    assert.equal(res[0].pushed >= 1, true);
    const nasBotAfter = JSON.parse(await readFile(path.join(nas.root, "ops", ".bot", "bot.json"), "utf8"));
    assert.equal(nasBotAfter.activeEnvironmentId, "env-m5");
    assert.equal(nasBotAfter.placementEpoch, 2);
  } finally {
    await rm(nas.root, { recursive: true });
    await rm(m5.root, { recursive: true });
  }
});
