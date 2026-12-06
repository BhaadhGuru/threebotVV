import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { commitBotState, ensureBotGitRepo, hasCommits, isGitRepo } from "./bot-git.mts";

test("ensureBotGitRepo initializes a Bot folder with a commit so T3 ThreadHandoff accepts it", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "bot-git-"));
  try {
    await mkdir(path.join(dir, ".bot"), { recursive: true });
    await writeFile(path.join(dir, ".bot", "bot.json"), JSON.stringify({ name: "Scout" }) + "\n");
    await writeFile(path.join(dir, "AGENTS.md"), "# Scout\n");

    const first = await ensureBotGitRepo(dir);
    assert.equal(first.initialized, true);
    assert.equal(first.committed, true);
    assert.equal(await isGitRepo(dir), true);
    assert.equal(await hasCommits(dir), true);

    // Calling again is a clean no-op.
    const second = await ensureBotGitRepo(dir);
    assert.equal(second.initialized, false);
    assert.equal(second.committed, false);

    // Editing memory and calling commitBotState commits only when dirty.
    assert.equal(await commitBotState(dir, "No-op"), false);
    await mkdir(path.join(dir, "memory"), { recursive: true });
    await writeFile(path.join(dir, "memory", "MEMORY.md"), "- Remembered fact\n");
    assert.equal(await commitBotState(dir, "Update memory"), true);
    assert.equal(await commitBotState(dir, "Clean now"), false);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
