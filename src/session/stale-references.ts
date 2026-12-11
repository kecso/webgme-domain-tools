import path from "node:path";
import {
  createSessionLogger,
  loadGmeConfigForProject,
  loadGmeRuntime,
  type GmeCore,
  type GmeNode,
} from "./gme-runtime.js";
import {
  closeProjectSession,
  openProjectSession,
  type LoadedSeedContext,
} from "./project-session.js";
import { shouldExportWithHistory } from "./exchange-format.js";

/**
 * A stored reference whose target path does not lead to a node.
 *
 * WebGME stores pointers, set members (the global META set included) and META rule targets as
 * paths. Normal edits remove references to a deleted node, but some operations leave them behind
 * (for example a library update before webgme-engine fixed `removeLibraryRelations`). The engine
 * skips such entries silently; tools that load every target fail on them.
 */
export interface StaleReference {
  /** Path of the node that stores the reference. */
  holder: string;
  /** Fully qualified name of the holder, when it has one. */
  holderName: string | null;
  kind: "member" | "mixin" | "pointer" | "children-meta" | "pointer-meta" | "aspect-meta";
  /** Set, pointer or aspect name; empty for children META. */
  name: string;
  /** The path that does not resolve. */
  target: string;
  /** False when the holder is inside a library, which the host cannot edit. */
  fixable: boolean;
}

export interface StaleCheckResult {
  webgmex: string;
  branchName: string;
  nodesChecked: number;
  stale: StaleReference[];
}

export interface StaleFixResult extends StaleCheckResult {
  removed: number;
  /** Output file written, or null when nothing was removed. */
  outFile: string | null;
  commitHash: string | null;
}

export interface StaleCheckOptions {
  webgmex: string;
  cwd?: string;
  branchName?: string;
}

export interface StaleFixOptions extends StaleCheckOptions {
  /** Where to write the cleaned project. Default: overwrite --webgmex. */
  out?: string;
}

type StaleCore = GmeCore & {
  getOwnSetNames: (node: GmeNode) => string[];
  getOwnMemberPaths: (node: GmeNode, name: string) => string[];
  getOwnPointerNames: (node: GmeNode) => string[];
  getPointerPath: (node: GmeNode, name: string) => string | null | undefined;
  deletePointer: (node: GmeNode, name: string) => void;
  delMember: (node: GmeNode, name: string, memberPath: string) => void;
  getMixinPaths: (node: GmeNode) => string[];
  delMixin: (node: GmeNode, mixinPath: string) => void;
  getOwnJsonMeta: (node: GmeNode) => {
    children?: { items?: string[] };
    pointers?: Record<string, { items?: string[] }>;
    aspects?: Record<string, string[]>;
  };
  delChildMeta: (node: GmeNode, childPath: string) => void;
  delPointerMetaTarget: (node: GmeNode, name: string, targetPath: string) => void;
  delAspectMetaTarget: (node: GmeNode, name: string, targetPath: string) => void;
};

const MIXIN_SET = "_mixins";

function holderName(core: StaleCore, node: GmeNode): string | null {
  if (typeof core.getFullyQualifiedName === "function") {
    try {
      return core.getFullyQualifiedName(node);
    } catch {
      // fall through to the plain name
    }
  }
  const name = core.getAttribute(node, "name");
  return typeof name === "string" ? name : null;
}

function isEditable(core: StaleCore, node: GmeNode): boolean {
  const inLibrary =
    (typeof core.isLibraryElement === "function" && core.isLibraryElement(node)) ||
    (typeof core.isLibraryRoot === "function" && core.isLibraryRoot(node));
  return !inLibrary;
}

/** Finds every stored reference in the loaded project whose target path does not resolve. */
export async function findStaleReferences(
  ctx: Pick<LoadedSeedContext, "core" | "rootNode">,
): Promise<{ nodesChecked: number; stale: StaleReference[] }> {
  const core = ctx.core as StaleCore;
  const nodes = await core.loadSubTree(ctx.rootNode);
  const exists = new Map<string, Promise<boolean>>();
  const resolves = (target: string): Promise<boolean> => {
    let known = exists.get(target);
    if (!known) {
      known = core.loadByPath(ctx.rootNode, target).then((node) => node !== null);
      exists.set(target, known);
    }
    return known;
  };

  const stale: StaleReference[] = [];
  for (const node of nodes) {
    const candidates: Array<Pick<StaleReference, "kind" | "name" | "target">> = [];

    for (const setName of core.getOwnSetNames(node)) {
      // Mixins are stored as the internal set "_mixins", which the set API does not accept.
      if (setName === MIXIN_SET) continue;
      for (const target of core.getOwnMemberPaths(node, setName)) {
        candidates.push({ kind: "member", name: setName, target });
      }
    }
    for (const target of core.getMixinPaths(node)) {
      candidates.push({ kind: "mixin", name: "", target });
    }

    for (const name of core.getOwnPointerNames(node)) {
      if (name === "base") continue;
      const target = core.getPointerPath(node, name);
      if (typeof target === "string" && target !== "") {
        candidates.push({ kind: "pointer", name, target });
      }
    }

    if (core.isMetaNode(node)) {
      const meta = core.getOwnJsonMeta(node) ?? {};
      for (const target of meta.children?.items ?? []) {
        candidates.push({ kind: "children-meta", name: "", target });
      }
      for (const [name, rule] of Object.entries(meta.pointers ?? {})) {
        for (const target of rule?.items ?? []) {
          candidates.push({ kind: "pointer-meta", name, target });
        }
      }
      for (const [name, targets] of Object.entries(meta.aspects ?? {})) {
        for (const target of targets ?? []) {
          candidates.push({ kind: "aspect-meta", name, target });
        }
      }
    }

    if (candidates.length === 0) continue;
    const found = await Promise.all(candidates.map((c) => resolves(c.target)));
    const holder = core.getPath(node);
    candidates.forEach((candidate, index) => {
      if (found[index]) return;
      stale.push({
        holder,
        holderName: holderName(core, node),
        ...candidate,
        fixable: isEditable(core, node),
      });
    });
  }

  return { nodesChecked: nodes.length, stale };
}

/** Removes the fixable stale references; returns how many were removed. */
export async function removeStaleReferences(
  ctx: Pick<LoadedSeedContext, "core" | "rootNode">,
  stale: StaleReference[],
): Promise<number> {
  const core = ctx.core as StaleCore;
  let removed = 0;
  for (const ref of stale) {
    if (!ref.fixable) continue;
    const node = await core.loadByPath(ctx.rootNode, ref.holder);
    if (!node) continue;
    switch (ref.kind) {
      case "member":
        core.delMember(node, ref.name, ref.target);
        break;
      case "mixin":
        core.delMixin(node, ref.target);
        break;
      case "pointer":
        core.deletePointer(node, ref.name);
        break;
      case "children-meta":
        core.delChildMeta(node, ref.target);
        break;
      case "pointer-meta":
        core.delPointerMetaTarget(node, ref.name, ref.target);
        break;
      case "aspect-meta":
        core.delAspectMetaTarget(node, ref.name, ref.target);
        break;
    }
    removed += 1;
  }
  return removed;
}

async function withProject<T>(
  options: StaleCheckOptions,
  fn: (ctx: LoadedSeedContext, gmeConfig: Record<string, unknown>) => Promise<T>,
): Promise<T> {
  const cwd = options.cwd ?? process.cwd();
  const webgmexPath = path.resolve(cwd, options.webgmex);
  const gmeConfig = loadGmeConfigForProject(cwd);
  const ctx = await openProjectSession({
    cwd,
    webgmexPath,
    seedName: path.basename(webgmexPath).replace(/\.webgmex$/i, ""),
    branchName: options.branchName,
  });
  try {
    return await fn(ctx, gmeConfig);
  } finally {
    await closeProjectSession();
  }
}

export async function runStaleCheck(options: StaleCheckOptions): Promise<StaleCheckResult> {
  return withProject(options, async (ctx) => {
    const { nodesChecked, stale } = await findStaleReferences(ctx);
    return { webgmex: ctx.webgmexPath, branchName: ctx.branchName, nodesChecked, stale };
  });
}

export async function runStaleFix(options: StaleFixOptions): Promise<StaleFixResult> {
  const cwd = options.cwd ?? process.cwd();
  return withProject(options, async (ctx, gmeConfig) => {
    const { nodesChecked, stale } = await findStaleReferences(ctx);
    const removed = await removeStaleReferences(ctx, stale);
    const base = { webgmex: ctx.webgmexPath, branchName: ctx.branchName, nodesChecked, stale };
    if (removed === 0) {
      return { ...base, removed, outFile: null, commitHash: null };
    }

    const { bridge } = loadGmeRuntime();
    if (!bridge.persistProjectCommit) {
      throw new Error("persistProjectCommit is not available on the GME bridge");
    }
    const committed = await bridge.persistProjectCommit({
      project: ctx.project,
      core: ctx.core,
      rootNode: ctx.rootNode,
      branchName: ctx.branchName,
      parentCommitHash: ctx.importResult.commitHash,
      message: "removes " + removed + " stale reference(s)",
    });
    const outFile = options.out ? path.resolve(cwd, options.out) : ctx.webgmexPath;
    await bridge.exportProjectToFile({
      project: ctx.project,
      branchName: ctx.branchName,
      gmeConfig,
      logger: createSessionLogger(gmeConfig),
      outFile,
      withHistory: shouldExportWithHistory(ctx.exchangeFormat),
    });
    return {
      ...base,
      removed,
      outFile,
      commitHash: String(committed.commitHash),
    };
  });
}

const KIND_ORDER: StaleReference["kind"][] = [
  "member",
  "mixin",
  "pointer",
  "children-meta",
  "pointer-meta",
  "aspect-meta",
];

export function formatStaleReport(result: StaleCheckResult | StaleFixResult): string {
  const lines = [
    "stale references (" + result.webgmex + ", branch " + result.branchName + "):",
    "  nodes checked: " + result.nodesChecked,
  ];
  if (result.stale.length === 0) {
    lines.push("  <none>");
  } else {
    const byKind = new Map<string, number>();
    for (const ref of result.stale) byKind.set(ref.kind, (byKind.get(ref.kind) ?? 0) + 1);
    const fixable = result.stale.filter((ref) => ref.fixable).length;
    lines.push(
      "  found: " +
        result.stale.length +
        " (" +
        KIND_ORDER.filter((k) => byKind.has(k))
          .map((k) => k + " " + byKind.get(k))
          .join(", ") +
        "); fixable: " +
        fixable,
    );

    // Group by holder + kind + name so a set with hundreds of stale members stays readable.
    const groups = new Map<string, StaleReference[]>();
    for (const ref of result.stale) {
      const key = ref.holder + "\u0000" + ref.kind + "\u0000" + ref.name;
      const list = groups.get(key) ?? [];
      list.push(ref);
      groups.set(key, list);
    }
    for (const refs of groups.values()) {
      const first = refs[0];
      const label =
        (first.holder === "" ? "<root>" : first.holder) +
        (first.holderName ? " (" + first.holderName + ")" : "") +
        "  " +
        first.kind +
        (first.name ? " " + first.name : "") +
        (first.fixable ? "" : "  [in library, not fixable here]");
      lines.push("  " + label + ": " + refs.length);
      const shown = refs.slice(0, 5).map((ref) => "    → " + ref.target);
      lines.push(...shown);
      if (refs.length > shown.length) lines.push("    … " + (refs.length - shown.length) + " more");
    }
  }
  if ("removed" in result) {
    lines.push(
      result.removed === 0
        ? "  removed: 0 (file not written)"
        : "  removed: " +
            result.removed +
            " → " +
            result.outFile +
            " (commit " +
            result.commitHash +
            ")",
    );
  }
  return lines.join("\n");
}
