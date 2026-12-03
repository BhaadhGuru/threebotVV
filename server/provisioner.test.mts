import assert from "node:assert/strict";
import { test } from "node:test";
import { deliverBrief, launchMain, seedInstructions } from "./provisioner.mts";
import type { Bot } from "./main-bot.mts";

const bot = (extra: Partial<Bot> = {}) => ({
  slug: "helper",
  workspaceRoot: "/tmp/helper",
  name: "Helper",
  label: "",
  shape: "sphere",
  color: "teal",
  environmentId: "local",
  dataDir: "/tmp/helper",
  instructions: "## What this Bot does\n- Review code.\n",
  ...extra,
}) as Bot;

const recorder = () => {
  const saves: { slug: string; patch: unknown }[] = [];
  const logs: string[] = [];
  const errors: string[] = [];
  return {
    saves, logs, errors,
    saveBot: async (slug: string, patch: unknown) => { saves.push({ slug, patch }); },
    log: (message: string) => logs.push(message),
    error: (message: string) => errors.push(message),
  };
};

test("a valid seed is written before the field is cleared", async () => {
  const rec = recorder();
  let written = "";
  const ok = await seedInstructions(bot(), {
    writeInstructions: async (_bot, text) => { written = text; },
    saveBot: rec.saveBot, log: rec.log, error: rec.error,
  });
  assert.equal(ok, "written");
  assert.equal(written, "## What this Bot does\n- Review code.\n");
  assert.deepEqual(rec.saves, [{ slug: "helper", patch: { instructions: null } }]);
  assert.match(rec.logs[0] ?? "", /wrote instructions/u);
  assert.deepEqual(rec.errors, []);
});

test("a permanent 400 drops the seed and does not throw", async () => {
  const rec = recorder();
  const ok = await seedInstructions(bot(), {
    writeInstructions: async () => { throw Object.assign(new Error("too long"), { status: 400 }); },
    saveBot: rec.saveBot, log: rec.log, error: rec.error,
  });
  assert.equal(ok, "dropped");
  assert.deepEqual(rec.saves, [{ slug: "helper", patch: { instructions: null } }]);
  assert.match(rec.errors.join(" "), /could not write/u);
  assert.match(rec.errors.join(" "), /dropped an invalid seed|dropped an invalid instruction seed/u);
});

test("a transient write failure keeps the seed for the next tick", async () => {
  const rec = recorder();
  const ok = await seedInstructions(bot(), {
    writeInstructions: async () => { throw new Error("disk busy"); },
    saveBot: rec.saveBot, log: rec.log, error: rec.error,
  });
  assert.equal(ok, "retry", "the caller holds the Bot back so its first session doesn't miss them");
  assert.deepEqual(rec.saves, []);
  assert.match(rec.errors.join(" "), /disk busy/u);
  assert.doesNotMatch(rec.errors.join(" "), /dropped/u);
});

test("interrupted saves replay the same launch and brief command", async () => {
  let current = bot({ projectId: "project-1", brief: "Review this project" });
  let failMainSave = true;
  let failBriefSave = true;
  const receipts = new Set<string>();
  const effects: { tag: string; payload: any }[] = [];
  const attempts: { tag: string; payload: any }[] = [];
  const client = {
    call: async (tag: string, payload: any) => {
      attempts.push({ tag, payload });
      if (!receipts.has(payload.commandId)) {
        receipts.add(payload.commandId);
        effects.push({ tag, payload });
      }
    },
    dispatch(command: object) { return this.call("orchestration.dispatchCommand", command); },
  } as any;
  const saveBot = async (_slug: string, patch: any) => {
    if (patch.mainThreadId && failMainSave) { failMainSave = false; throw new Error("interrupted main save"); }
    if (patch.brief === null && failBriefSave) { failBriefSave = false; throw new Error("interrupted brief save"); }
    current = { ...current, ...patch };
  };

  await assert.rejects(launchMain(client, current, {}, undefined, saveBot), /interrupted main save/u);
  const reservedThread = (current.provisioningMain as { threadId: string }).threadId;
  await assert.rejects(launchMain(client, current, {}, undefined, saveBot), /interrupted brief save/u);
  assert.equal(current.mainThreadId, reservedThread);
  await deliverBrief(client, current, saveBot);

  assert.equal(attempts.filter(({ tag }) => tag === "orchestration.launchThread").length, 2);
  assert.equal(effects.filter(({ tag }) => tag === "orchestration.launchThread").length, 1);
  assert.equal(attempts.filter(({ payload }) => payload.type === "message.dispatch").length, 2);
  assert.equal(effects.filter(({ payload }) => payload.type === "message.dispatch").length, 1);
  assert.equal(attempts[0].payload.commandId, attempts[1].payload.commandId);
  const briefAttempts = attempts.filter(({ payload }) => payload.type === "message.dispatch");
  assert.equal(briefAttempts[0].payload.commandId, briefAttempts[1].payload.commandId);
  assert.equal(current.brief, null);
  assert.equal(current.provisioningBrief, null);
});

test("a refused command or a replaced thread gets a fresh command id", async () => {
  let current = bot({ projectId: "project-1", brief: "Review this project" });
  const ids: { tag: string; commandId: string; threadId: string }[] = [];
  const refused = new Set<string>();
  const client = {
    call: async (tag: string, payload: any) => {
      ids.push({ tag, commandId: payload.commandId, threadId: payload.threadId });
      if (!refused.has(tag)) { refused.add(tag); throw Object.assign(new Error("rejected"), { cause: [{ _tag: "Fail" }] }); }
    },
    dispatch(command: object) { return this.call("orchestration.dispatchCommand", command); },
  } as any;
  const saveBot = async (_slug: string, patch: any) => { current = { ...current, ...patch }; };

  await assert.rejects(launchMain(client, current, {}, undefined, saveBot), /rejected/u);
  assert.equal(current.provisioningMain, null);
  await assert.rejects(launchMain(client, current, {}, undefined, saveBot), /rejected/u);
  assert.equal(current.provisioningBrief, null);
  await deliverBrief(client, current, saveBot);
  assert.equal(new Set(ids.map(({ commandId }) => commandId)).size, 4);

  // Brief accepted by thread A but not cleared; the Bot then gets thread B.
  current = bot({ projectId: "project-1", mainThreadId: "A", brief: "Hi", provisioningBrief: { threadId: "A", text: "Hi", commandId: "old" } });
  ids.length = 0;
  await deliverBrief(client, { ...current, mainThreadId: "B" }, saveBot);
  assert.equal(ids[0].threadId, "B");
  assert.notEqual(ids[0].commandId, "old");
});
