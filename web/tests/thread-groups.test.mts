import assert from "node:assert/strict";
import { test } from "node:test";
import type { Bot, ThreadShell } from "../src/lib/types.ts";
import { groupedList, isThreadGroup, placeDifferences, placeOf, threadGroupOf, threadGroupsSetting } from "../src/lib/threadGroups.ts";
import { botGroups, workOwner, workRoots } from "../src/lib/workOverview.ts";

// T3 Code's Thread groups (pingdotgg/t3code#51000): the contract Threebot reads and the Bot ownership it
// derives. Rendering and actions are in thread-groups-ui.test.mts.
const at = "2026-12-08T12:00:00.000Z";
const G = { id: "release-checks", name: "Release checks" };
const shell = (id: string, overrides: Partial<ThreadShell> = {}): ThreadShell => ({
  id, title: id, projectId: "alpha", status: "idle", latestRunId: null, activeRunId: null,
  pendingRuntimeRequest: null, latestVisibleMessage: null, latestUserMessageAt: null, lastVisitedAt: null,
  modelSelection: { instanceId: "codex", model: "gpt" }, runtimeMode: "auto", lineage: { parentThreadId: null, rootThreadId: id, relationshipToParent: null },
  createdAt: at, updatedAt: at, archivedAt: null, ...overrides,
});
const bot = (slug: string, mainThreadId: string, extra: Partial<Bot> = {}): Bot => ({ slug, name: slug, shape: "sphere", color: "blue", mainThreadId, projectId: slug, workspaceRoot: "/x", label: "", section: null, pinned: false, hidden: false, primary: false, notifications: false, createdAt: at, ...extra });
const key = (environmentId: string, threadId: string) => environmentId === "local" ? threadId : `environment:${environmentId}:${threadId}`;

test("a group decodes only in T3's shape: a safe id and a one-line name of up to 80 characters", () => {
  assert.equal(isThreadGroup(G), true);
  assert.equal(isThreadGroup({ id: "a".repeat(64), name: "x".repeat(80) }), true);
  for (const bad of [null, "release", { id: "has space", name: "x" }, { id: "a".repeat(65), name: "x" }, { id: "ok", name: "" }, { id: "ok", name: " padded " }, { id: "ok", name: "two\nlines" }, { id: "ok", name: "x".repeat(81) }, { id: 1, name: "x" }]) {
    assert.equal(isThreadGroup(bad), false, JSON.stringify(bad));
  }
});

test("each machine's own setting decides: on, off, absent (older T3 Code) and mixed machines", () => {
  assert.equal(threadGroupsSetting({ threadGroupsEnabled: true }), true);
  for (const settings of [{ threadGroupsEnabled: false }, {}, null, undefined, { threadGroupsEnabled: "true" }]) assert.equal(threadGroupsSetting(settings), false);
  const local = shell("local", { group: G });
  const studio = shell(key("studio", "x"), { environmentId: "studio", group: G });
  const attic = shell(key("attic", "y"), { environmentId: "attic", group: G });
  const machines = { local: true, studio: true, attic: false };
  assert.deepEqual([local, studio, attic].map((thread) => threadGroupOf(thread, machines)?.id ?? null), ["release-checks", "release-checks", null]);
  assert.equal(threadGroupOf(shell("old", { environmentId: "legacy", group: G }), machines), null, "a machine never read reads as off");
  assert.equal(threadGroupOf(shell("ungrouped", { group: null }), machines), null);
  assert.equal(threadGroupOf(shell("bad", { group: { id: "no spaces allowed", name: "x" } }), machines), null);
  assert.equal(threadGroupOf(local, {}), null, "before any setting loads, nothing is grouped");
});

test("rows gather at their group's first row, and each shows only what differs from its siblings", () => {
  const rows = ["a", "b", "c", "d", "e"].map((id) => ({ id, group: id === "b" || id === "d" ? G : id === "e" ? { id: "other", name: "Other" } : null }));
  assert.deepEqual(groupedList(rows, (row) => row.group).map((entry) => entry.kind === "row" ? entry.row.id : `${entry.group.id}:${entry.rows.map((row) => row.id)}`), ["a", "release-checks:b,d", "c", "other:e"]);
  const here = placeOf(shell("one", { projectId: "alpha" }));
  const there = placeOf(shell("two", { projectId: "alpha", environmentId: "studio", modelSelection: { instanceId: "claude", model: "opus" } }));
  assert.deepEqual(placeDifferences([here, here]), { machine: false, project: false, model: false });
  assert.deepEqual(placeDifferences([here, there]), { machine: true, project: true, model: true }, "the same project id on another machine is another project");
  assert.deepEqual(placeDifferences([here, placeOf(shell("three", { projectId: "beta" }))]), { machine: false, project: true, model: false });
});

test("a Bot's group brings its threads in other projects and on other machines into its work", () => {
  const alpha = bot("alpha", "main");
  const threads = {
    main: shell("main", { group: G }),
    docs: shell("docs", { projectId: "beta", group: G }),
    [key("studio", "ios")]: shell(key("studio", "ios"), { environmentId: "studio", group: G }),
    // A child of a group member has no group of its own; it follows its parent.
    [key("studio", "ios-child")]: shell(key("studio", "ios-child"), { environmentId: "studio", lineage: { parentThreadId: key("studio", "ios"), rootThreadId: key("studio", "ios"), relationshipToParent: "subagent" } }),
    [key("attic", "backup")]: shell(key("attic", "backup"), { environmentId: "attic", group: G }),
    stranger: shell("stranger", { group: { id: "unrelated", name: "Unrelated" } }),
  };
  const ancestry = { threads, environmentKey: key, delegates: new Map<string, string>() };
  const { roots } = workRoots([alpha], [], {});
  const groups = botGroups([alpha], ancestry, { local: true, studio: true, attic: false });
  assert.equal(workOwner("docs", ancestry, roots, groups), alpha);
  assert.equal(workOwner(key("studio", "ios"), ancestry, roots, groups), alpha);
  assert.equal(workOwner(key("studio", "ios-child"), ancestry, roots, groups), alpha);
  assert.equal(workOwner(key("attic", "backup"), ancestry, roots, groups), undefined, "a machine with Thread groups off keeps its threads ungrouped");
  assert.equal(workOwner("stranger", ancestry, roots, groups), undefined);
  assert.equal(workOwner("docs", ancestry, roots), undefined, "without groups, ownership is family and links only");
  assert.equal(workOwner("docs", ancestry, roots, botGroups([alpha], ancestry, { local: false, studio: true })), undefined, "the main thread's own machine must have groups on");
});

test("a group never takes another Bot's main thread or a thread another Bot started", () => {
  const alpha = bot("alpha", "main"), beta = bot("beta", "beta-main");
  const threads = {
    main: shell("main", { group: G }),
    "beta-main": shell("beta-main", { projectId: "beta", group: G }),
    "beta-child": shell("beta-child", { group: G, lineage: { parentThreadId: "beta-main", rootThreadId: "beta-main", relationshipToParent: "subagent" } }),
    loose: shell("loose", { group: G }),
  };
  const ancestry = { threads, environmentKey: key, delegates: new Map<string, string>() };
  const { roots } = workRoots([alpha, beta], [], {});
  // Beta's main thread was grouped with Alpha's by hand: the group is ambiguous and belongs to neither.
  const shared = botGroups([alpha, beta], ancestry, { local: true });
  assert.equal(shared.owners.size, 0);
  assert.equal(workOwner("beta-main", ancestry, roots, shared), beta);
  assert.equal(workOwner("loose", ancestry, roots, shared), undefined);
  // Only Alpha's main is in the group: Beta's main and Beta's child stay Beta's.
  const own = { ...threads, "beta-main": shell("beta-main", { projectId: "beta" }) };
  const alphaOnly = { threads: own, environmentKey: key, delegates: new Map<string, string>() };
  const groups = botGroups([alpha, beta], alphaOnly, { local: true });
  assert.equal(workOwner("beta-main", alphaOnly, roots, groups), beta);
  assert.equal(workOwner("beta-child", alphaOnly, roots, groups), beta, "family decides before a group");
  assert.equal(workOwner("loose", alphaOnly, roots, groups), alpha);
});

test("a Bot active on another machine owns the group of its main thread there", () => {
  const roaming = bot("roam", "remote-main", { activeEnvironmentId: "studio" });
  const threads = {
    [key("studio", "remote-main")]: shell(key("studio", "remote-main"), { environmentId: "studio", group: G }),
    local: shell("local", { group: G }),
  };
  const ancestry = { threads, environmentKey: key, delegates: new Map<string, string>() };
  const groups = botGroups([roaming], ancestry, { local: true, studio: true });
  assert.equal(groups.owners.get(G.id), roaming);
  assert.equal(workOwner("local", ancestry, new Map(), groups), roaming);
});
