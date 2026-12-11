// Read-only commands on projects larger than the webgme core node cache (F51).
//
// The engine ages cached nodes on every core.getChild call (coretree MAX_TICKS 2000, MAX_AGE 3):
// after ~6000 calls, subtrees not touched in between are detached, and getChild returns nodes whose
// data was never loaded. The next core call then fails with "Parameter 'node' is not a valid node."
// ALC's BlueROV seed (~6800 nodes) hit this in `tree seed` and `library list`.
import { test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { openProjectSession, closeProjectSession } from "../dist/session/project-session.js";
import { loadGmeRuntime } from "../dist/session/gme-runtime.js";
import { collectSeedNodes } from "../dist/introspection/seed-tree.js";
import { listLibrariesFromContext } from "../dist/session/libraries.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const sampleCwd = path.join(__dirname, "fixtures/sample-project");
const stateMachine = path.join(sampleCwd, "src/seeds/StateMachine/StateMachine.webgmex");
const libraryHost = path.join(__dirname, "fixtures/libraries/HostWithSharedMeta.webgmex");
const staleFixture = path.join(__dirname, "fixtures/stale/HostWithStaleRefs.webgmex");
const cli = path.join(__dirname, "..", "dist", "cli.js");

// More getChild calls than the engine needs to age a cached node out (3 x 2000).
const PAST_CACHE = 6200;

function isLoaded(core, node) {
  try {
    core.isLibraryRoot(node);
    return true;
  } catch {
    return false;
  }
}

test("tree seed lists every node of a project larger than the core node cache", async () => {
  const ctx = await openProjectSession({
    cwd: sampleCwd,
    webgmexPath: stateMachine,
    seedName: "StateMachine",
  });
  try {
    const { core } = ctx;
    const before = (await collectSeedNodes(core, ctx.rootNode, {})).length;
    const fco = core.getAllMetaNodes(ctx.rootNode)["/1"];
    // A big branch and a small one: walking the big one ages the other one out.
    const big = core.createNode({ parent: ctx.rootNode, base: fco, relid: "zzBig" });
    for (let i = 0; i < PAST_CACHE; i += 1) core.createNode({ parent: big, base: fco });
    const small = core.createNode({ parent: ctx.rootNode, base: fco, relid: "zzSmall" });
    core.createNode({ parent: small, base: fco, relid: "leaf" });

    const { bridge } = loadGmeRuntime();
    const committed = await bridge.persistProjectCommit({
      project: ctx.project,
      core,
      rootNode: ctx.rootNode,
      branchName: ctx.branchName,
      parentCommitHash: ctx.importResult.commitHash,
      message: "large project",
    });

    // First walk of a freshly loaded root: with core.getChild (before F51) this threw
    // "Parameter 'node' is not a valid node." on the evicted /zzSmall subtree.
    const root = await core.loadRoot(committed.rootHash);
    const rows = await collectSeedNodes(core, root, {});

    assert.equal(rows.length, before + PAST_CACHE + 3);
    assert.ok(rows.some((r) => r.path === "/zzSmall/leaf"));
    assert.ok(rows.some((r) => r.path === "/zzBig"));
  } finally {
    await closeProjectSession();
  }
});

test("library list finds library roots after the core node cache aged out", async () => {
  const ctx = await openProjectSession({
    cwd: sampleCwd,
    webgmexPath: libraryHost,
    seedName: "HostWithSharedMeta",
  });
  try {
    const { core } = ctx;
    const expected = await listLibrariesFromContext(ctx);
    assert.deepEqual(
      expected.libraries.map((l) => [l.name, l.path]),
      [["SharedMeta", "/R"]],
    );

    // Age the cache: cache-missing getChild calls (unique relids) detach the cached children.
    const other = core.createNode({ parent: null, base: null });
    for (let i = 0; i < PAST_CACHE; i += 1) core.getChild(other, "t" + i);
    assert.equal(isLoaded(core, core.getChild(ctx.rootNode, "R")), false);

    const after = await listLibrariesFromContext(ctx);
    assert.deepEqual(after.libraries, expected.libraries);
  } finally {
    await closeProjectSession();
  }
});

test("tree seed and library list read a project with stale references", () => {
  const tree = spawnSync(process.execPath, [cli, "tree", "seed", "--webgmex", staleFixture], {
    encoding: "utf8",
  });
  assert.equal(tree.status, 0, tree.stderr);
  assert.match(tree.stdout, /StaleLib/);
  assert.match(tree.stdout, /StaleHolder/);

  const libs = spawnSync(process.execPath, [cli, "library", "list", "--webgmex", staleFixture], {
    encoding: "utf8",
  });
  assert.equal(libs.status, 0, libs.stderr);
  assert.match(libs.stdout, /StaleLib\s+\/\w+/);
});
