// Regenerates HostWithStaleRefs.webgmex. Run from the repository root after `npm run build`:
//
//   node test/fixtures/stale/make-fixture.mjs
//
// The stale references are produced the way they appear in real projects: the host references
// library nodes, then a library update removes those nodes. This needs a webgme-engine whose
// updateLibrary leaves such references behind (2.32.0 and earlier, see webgme/webgme-engine
// `removeLibraryRelations`); with a fixed engine the script stops with an error, and the committed
// fixture stays valid because the tests only read the file.
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  closeProjectSession,
  openProjectSession,
} from "../../../dist/session/project-session.js";
import {
  createSessionLogger,
  loadGmeConfigForProject,
  loadGmeRuntime,
} from "../../../dist/session/gme-runtime.js";
import { findStaleReferences } from "../../../dist/session/stale-references.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const sampleProject = path.join(here, "..", "sample-project");
const source = path.join(sampleProject, "src/seeds/StateMachine/StateMachine.webgmex");
const outFile = path.join(here, "HostWithStaleRefs.webgmex");

const ctx = await openProjectSession({ cwd: sampleProject, webgmexPath: source });
try {
  const { core, project } = ctx;
  let root = ctx.rootNode;
  const { bridge } = loadGmeRuntime();
  const gmeConfig = loadGmeConfigForProject(sampleProject);

  // Library versions: v1 has Cont/toRemove and keep; v2 deletes Cont. Only FCO and keep are META.
  const lRoot = core.createNode();
  const lFco = core.createNode({ parent: lRoot, base: null, relid: "FCO" });
  const lCont = core.createNode({ parent: lRoot, base: lFco, relid: "Cont" });
  const lRem = core.createNode({ parent: lCont, base: lFco, relid: "toRemove" });
  const lKeep = core.createNode({ parent: lRoot, base: lFco, relid: "keep" });
  core.setAttribute(lRoot, "name", "ROOT");
  core.setAttribute(lFco, "name", "FCO");
  core.setAttribute(lCont, "name", "Container");
  core.setAttribute(lRem, "name", "Removed");
  core.setAttribute(lKeep, "name", "Kept");
  core.addMember(lRoot, "MetaAspectSet", lFco);
  core.addMember(lRoot, "MetaAspectSet", lKeep);
  // Store each version's objects as a branchless commit so addLibrary/updateLibrary can load them.
  const v1 = core.persist(lRoot);
  await project.makeCommit(null, [], v1.rootHash, v1.objects, "StaleLib v1");
  core.deleteNode(lCont);
  const v2 = core.persist(lRoot);
  await project.makeCommit(null, [], v2.rootHash, v2.objects, "StaleLib v2");

  const info = (hash) => ({ projectId: "fixture+StaleLib", branchName: "master", hash });
  await core.addLibrary(root, "StaleLib", v1.rootHash, info(v1.rootHash));
  const libPath = core.getPath(core.getLibraryRoot(root, "StaleLib"));
  const removed = await core.loadByPath(root, libPath + "/Cont/toRemove");
  const container = await core.loadByPath(root, libPath + "/Cont");
  const kept = await core.loadByPath(root, libPath + "/keep");

  const holder = core.createNode({ parent: root, base: core.getFCO(root) });
  core.setAttribute(holder, "name", "StaleHolder");
  core.setPointer(holder, "ref", removed);
  core.setPointer(holder, "keptRef", kept);
  core.createSet(holder, "items");
  core.addMember(holder, "items", removed);
  core.addMember(holder, "items", kept);
  // A global META entry for a library node the library itself does not have in its META.
  core.addMember(root, "MetaAspectSet", container);

  const first = await bridge.persistProjectCommit({
    project,
    core,
    rootNode: root,
    branchName: ctx.branchName,
    parentCommitHash: ctx.importResult.commitHash,
    message: "adds library StaleLib (v1) and references into it",
  });

  root = await core.loadRoot(first.rootHash);
  await core.updateLibrary(root, "StaleLib", v2.rootHash, info(v2.rootHash), {});
  await bridge.persistProjectCommit({
    project,
    core,
    rootNode: root,
    branchName: ctx.branchName,
    parentCommitHash: first.commitHash,
    message: "updates library StaleLib to v2 (removes Container)",
  });

  const { stale } = await findStaleReferences({ core, rootNode: root });
  if (stale.length === 0) {
    throw new Error(
      "The library update left no stale references; this webgme-engine already cleans them up.",
    );
  }

  await bridge.exportProjectToFile({
    project,
    branchName: ctx.branchName,
    gmeConfig,
    logger: createSessionLogger(gmeConfig),
    outFile,
    withHistory: false,
  });
  console.log("wrote " + outFile + " with " + stale.length + " stale reference(s):");
  for (const ref of stale) console.log("  " + ref.holder + " " + ref.kind + " " + ref.name + " -> " + ref.target);
} finally {
  await closeProjectSession();
}
