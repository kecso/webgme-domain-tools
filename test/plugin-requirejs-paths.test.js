import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { runPluginRunCommand } from "../dist/plugin/plugin-runner.js";
import { loadPluginGmeConfigForProject } from "../dist/session/gme-runtime.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const fixture = path.join(__dirname, "fixtures", "requirejs-paths-project");
const stateMachineWebgmex = path.join(
  __dirname,
  "fixtures",
  "sample-project",
  "src",
  "seeds",
  "StateMachine",
  "StateMachine.webgmex",
);

test("loadPluginGmeConfigForProject resolves project requirejsPaths against the project root", () => {
  const { gmeConfig, warning } = loadPluginGmeConfigForProject(fixture);
  assert.equal(warning, undefined);
  assert.equal(gmeConfig.requirejsPaths["webdot-fixture-lib"], path.join(fixture, "src", "common"));
  // Only requirejsPaths is taken from the project config: webdot keeps memory storage.
  assert.equal(gmeConfig.storage.database.type, "memory");
});

test("plugin run -C applies the project's requirejsPaths before executing the plugin", async () => {
  const result = await runPluginRunCommand({
    cwd: fixture,
    plugin: "PathPlugin",
    webgmex: stateMachineWebgmex,
    dryRun: true,
  });
  const payload = JSON.parse(result.output);
  assert.equal(result.success, true, payload.result.error ?? "");
  assert.equal(payload.result.messages[0].message, "hello from webdot-fixture-lib");
  assert.deepEqual(result.warnings, []);
});

test("plugin run warns and continues when the project config cannot be loaded", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "webdot-rjs-"));
  try {
    fs.cpSync(fixture, tmp, { recursive: true });
    fs.writeFileSync(
      path.join(tmp, "config", "index.js"),
      'throw new Error("broken fixture config");\n',
    );
    const { gmeConfig, warning } = loadPluginGmeConfigForProject(tmp);
    assert.match(warning ?? "", /could not load project config .*broken fixture config/);
    assert.equal(gmeConfig.requirejsPaths["webdot-fixture-lib"], undefined);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
