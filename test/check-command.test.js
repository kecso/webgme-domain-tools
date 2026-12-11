import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { runStaleCheck, runStaleFix, formatStaleReport } from "../dist/commands/check.js";
import { openProjectSession, closeProjectSession } from "../dist/session/project-session.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const staleFixture = path.join(__dirname, "fixtures/stale/HostWithStaleRefs.webgmex");
const cleanFixture = path.join(
  __dirname,
  "fixtures/sample-project/src/seeds/StateMachine/StateMachine.webgmex",
);
const cli = path.join(__dirname, "..", "dist", "cli.js");

function copyOf(file) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "webdot-check-"));
  const dest = path.join(dir, path.basename(file));
  fs.copyFileSync(file, dest);
  return { dir, dest };
}

// Paths in the fixture are generated, so match on names and the shape of the target instead.
function summarize(stale) {
  return stale
    .map((ref) => [
      ref.holderName,
      ref.kind,
      ref.name,
      ref.target.replace(/^\/[^/]+/, "<lib>"),
      ref.fixable,
    ])
    .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
}

const EXPECTED = [
  ["ROOT", "member", "MetaAspectSet", "<lib>/Cont", true],
  ["StaleHolder", "member", "items", "<lib>/Cont/toRemove", true],
  ["StaleHolder", "pointer", "ref", "<lib>/Cont/toRemove", true],
];

test("check finds the references a library update left behind", async () => {
  const result = await runStaleCheck({ webgmex: staleFixture });
  assert.deepEqual(summarize(result.stale), EXPECTED);
  assert.ok(result.nodesChecked > 0);

  const text = formatStaleReport(result);
  assert.match(text, /found: 3 \(member 2, pointer 1\); fixable: 3/);
  assert.match(text, /<root> \(ROOT\)  member MetaAspectSet: 1/);
  assert.match(text, /\(StaleHolder\)  pointer ref: 1/);
});

test("check reports nothing on a consistent project", async () => {
  const result = await runStaleCheck({ webgmex: cleanFixture });
  assert.deepEqual(result.stale, []);
  assert.match(formatStaleReport(result), /<none>/);
});

test("fix with --out removes the stale references and leaves the input unchanged", async () => {
  const { dir, dest } = copyOf(staleFixture);
  const out = path.join(dir, "clean.webgmex");
  const before = fs.readFileSync(dest);

  const fixed = await runStaleFix({ webgmex: dest, out });
  assert.equal(fixed.removed, 3);
  assert.equal(fixed.outFile, out);
  assert.match(fixed.commitHash, /^#/);
  assert.deepEqual(fs.readFileSync(dest), before);

  const after = await runStaleCheck({ webgmex: out });
  assert.deepEqual(after.stale, []);

  // References to nodes that still exist are kept.
  const ctx = await openProjectSession({ cwd: dir, webgmexPath: out });
  try {
    const nodes = await ctx.core.loadSubTree(ctx.rootNode);
    const holder = nodes.find((n) => ctx.core.getAttribute(n, "name") === "StaleHolder");
    const libPath = ctx.core.getPath(ctx.core.getLibraryRoot(ctx.rootNode, "StaleLib"));
    assert.deepEqual(ctx.core.getMemberPaths(holder, "items"), [libPath + "/keep"]);
    assert.equal(ctx.core.getPointerPath(holder, "keptRef"), libPath + "/keep");
    assert.ok(!ctx.core.getOwnPointerNames(holder).includes("ref"));
    assert.ok(Object.keys(ctx.core.getAllMetaNodes(ctx.rootNode)).includes(libPath + "/keep"));
  } finally {
    await closeProjectSession();
  }
});

test("fix without --out overwrites the input", async () => {
  const { dest } = copyOf(staleFixture);
  const fixed = await runStaleFix({ webgmex: dest });
  assert.equal(fixed.removed, 3);
  assert.equal(fixed.outFile, dest);
  assert.deepEqual((await runStaleCheck({ webgmex: dest })).stale, []);
  assert.match(formatStaleReport(fixed), /removed: 3 → /);
});

test("fix on a consistent project does not write the file", async () => {
  const { dest } = copyOf(cleanFixture);
  const before = fs.readFileSync(dest);
  const fixed = await runStaleFix({ webgmex: dest });
  assert.equal(fixed.removed, 0);
  assert.equal(fixed.outFile, null);
  assert.deepEqual(fs.readFileSync(dest), before);
  assert.match(formatStaleReport(fixed), /removed: 0 \(file not written\)/);
});

test("webdot check exits 1 when stale references exist and prints JSON", () => {
  const result = spawnSync(
    process.execPath,
    [cli, "check", "--webgmex", staleFixture, "--format", "json"],
    { encoding: "utf8" },
  );
  assert.equal(result.status, 1, result.stderr);
  const parsed = JSON.parse(result.stdout);
  assert.deepEqual(summarize(parsed.stale), EXPECTED);
});

test("webdot check exits 0 on a consistent project", () => {
  const result = spawnSync(process.execPath, [cli, "check", "--webgmex", cleanFixture], {
    encoding: "utf8",
  });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /<none>/);
});

test("webdot check --fix --out exits 0 once everything fixable is removed", () => {
  const { dir, dest } = copyOf(staleFixture);
  const out = path.join(dir, "clean.webgmex");
  const result = spawnSync(
    process.execPath,
    [cli, "check", "--webgmex", dest, "--fix", "--out", out],
    { encoding: "utf8" },
  );
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /removed: 3 → /);
  assert.ok(fs.existsSync(out));
});

test("webdot check rejects --out without --fix and an unknown --format", () => {
  const noFix = spawnSync(
    process.execPath,
    [cli, "check", "--webgmex", staleFixture, "--out", "x.webgmex"],
    { encoding: "utf8" },
  );
  assert.equal(noFix.status, 1);
  assert.match(noFix.stderr, /--out is only used with --fix/);

  const badFormat = spawnSync(
    process.execPath,
    [cli, "check", "--webgmex", staleFixture, "--format", "yaml"],
    { encoding: "utf8" },
  );
  assert.equal(badFormat.status, 1);
  assert.match(badFormat.stderr, /--format must be "text" or "json"/);
});
