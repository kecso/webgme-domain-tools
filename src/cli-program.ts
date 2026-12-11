import path from "node:path";
import { Command } from "commander";
import { runLsCommand } from "./commands/ls.js";
import { runSeedMetaCommand, type SeedMetaFormat } from "./commands/seed.js";
import { runTreeCommand } from "./commands/tree.js";
import { runPluginInfoCommand, runPluginRunCommand } from "./commands/plugin.js";
import {
  formatPluginList,
  installPlugin,
  uninstallPlugin,
} from "./plugin/install.js";
import {
  runLibraryAdd,
  runLibraryList,
  runLibraryRemove,
  runLibraryUpdate,
  formatLibraryList,
} from "./commands/library.js";
import { formatStaleReport, runStaleCheck, runStaleFix } from "./commands/check.js";
import { loadSetupCatalog } from "./catalog/setup-catalog.js";
import { primaryWebgmexPath, resolveSeedSelection } from "./session/seed-resolution.js";
import {
  runSessionCheckoutCommand,
  runSessionCloseCommand,
  runSessionDiscardCommand,
  runSessionOpenCommand,
  runSessionSaveCommand,
  runSessionStatusCommand,
} from "./commands/session.js";
import {
  runBranchCreateCommand,
  runBranchDeleteCommand,
  runBranchListCommand,
  runBranchUpdateCommand,
  runHistoryLogCommand,
  runHistoryShowCommand,
  runTagCreateCommand,
  runTagDeleteCommand,
  runTagListCommand,
} from "./commands/history.js";
import { parseSelect } from "./commands/seed-tree.js";
import { AmbiguousSeedError } from "./session/seed-resolution.js";
import { SessionError } from "./session/workspace-state.js";
import { readSessionState } from "./session/workspace-state.js";
import type { RepoTreeFormat } from "./introspection/repo-tree.js";
import type { SeedTreeFormat } from "./introspection/seed-tree.js";
import { CLI_NAME } from "./cli-brand.js";
import { formatPluginMessages } from "./plugin/result-format.js";
import {
  DEFAULT_PLUGIN_ACTIVE_NODE_LABEL,
  DEFAULT_PLUGIN_SELECTION_LABEL,
} from "./plugin/run-context.js";

function optionalArg(value: string | boolean | undefined): string | undefined {
  if (typeof value !== "string") return undefined;
  return value;
}

/** The real execution directory: where a session lives (independent of -C). */
function executionCwd(): string {
  return path.resolve(process.cwd());
}

/** The -C project root if the user passed it, otherwise undefined. */
function explicitProjectCwd(cmd: Command): string | undefined {
  const raw = cmd.optsWithGlobals().cwd as string | undefined;
  return raw ? path.resolve(raw) : undefined;
}

/**
 * Project root for catalog/plugin resolution. An explicit -C always wins. Otherwise, when a
 * session is open, every command runs in that session's scope (its recorded project root) and
 * a note is emitted so the active session is visible. Falls back to the execution dir.
 */
function projectCwdFor(cmd: Command, sessionCwd: string): string {
  const explicit = explicitProjectCwd(cmd);
  if (explicit) return explicit;
  const session = readSessionState(sessionCwd);
  if (session) {
    console.error(
      'note: session open ("' +
        session.source.name +
        '") — running in its scope\n' +
        "      source:  " +
        session.source.path +
        " (" +
        session.source.kind +
        ")\n" +
        "      project: " +
        session.projectCwd +
        "\n" +
        "      use 'webdot session close' to exit, or -C <dir> to override for one command",
    );
    return session.projectCwd;
  }
  return sessionCwd;
}

export async function runCli(action: () => Promise<string>): Promise<void> {
  try {
    const out = await action();
    console.log(out);
  } catch (err) {
    if (err instanceof AmbiguousSeedError) {
      console.error(err.message);
      process.exit(2);
    }
    if (err instanceof SessionError) {
      console.error(err.message);
      process.exit(1);
    }
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  }
}

export function createProgram(): Command {
  const program = new Command();

  program
    .name(CLI_NAME)
    .description("WebGME domain tools")
    .version("0.7.0")
    .option("-C, --cwd <dir>", "WebGME project root (webgme-setup.json) [default: cwd]")
    .addHelpText(
      "after",
      `
Examples:
  $ webdot tree repo -C /path/to/studio
  $ webdot plugin run --plugin-dir ./MyPlugin --webgmex ./model.webgmex --dry-run
  $ webdot session open --seed StateMachine -C /path/to/studio
  $ webdot history log --webgmex ./repo.webgmex --branch example

Docs (tutorials + full flag reference): see the package README and docs/
  (GitHub: docs/tutorials/, docs/CLI.md). Prefer: webdot <command> --help
`,
    );

  program
    .command("tree")
    .description("Repository or seed model tree")
    .argument(
      "[scope]",
      "repo or seed [default: session model when a session is open, else repo]",
    )
    .option(
      "--seed [name]",
      "Load seed model tree [default: open session project]",
    )
    .option(
      "--webgmex <path>",
      "Direct .webgmex path for seed model tree (no catalog / -C required)",
    )
    .option(
      "--kind <kinds>",
      "Repo scope: seeds,plugins,visualizers,routers (comma-separated) [default: all kinds]",
    )
    .option(
      "--format <fmt>",
      "repo: tree|flat|json — seed: tree|tree-verbose|flat|json [default: tree]",
    )
    .option(
      "--at <path>",
      "Seed scope: subtree root (e.g. /1) [default: /]",
    )
    .option(
      "--nodes <paths>",
      "Seed scope: list only these comma-separated node paths [default: all nodes under --at]",
    )
    .action((scope: string | undefined, opts: {
      seed?: string;
      webgmex?: string;
      kind?: string;
      format?: string;
      at?: string;
      nodes?: string;
    }, cmd) => {
      const sessionCwd = executionCwd();
      const hasSession = readSessionState(sessionCwd) !== null;
      // With no explicit scope, a session means "show the session model" (seed scope).
      const seedScope =
        opts.seed !== undefined ||
        Boolean(opts.webgmex) ||
        scope === "seed" ||
        (scope === undefined && hasSession);
      if (seedScope) {
        const seedName = optionalArg(opts.seed);
        if (!seedName && !opts.webgmex && !hasSession) {
          console.error(
            "tree seed requires --seed <name>, --webgmex <path>, or an open session",
          );
          process.exit(2);
        }
        void runCli(() =>
          runTreeCommand({
            cwd: projectCwdFor(cmd, sessionCwd),
            sessionCwd,
            seed: seedName,
            webgmex: opts.webgmex,
            seedModel: true,
            kind: opts.kind,
            format: (opts.format ?? "tree") as RepoTreeFormat | SeedTreeFormat,
            at: opts.at,
            select: parseSelect(opts.nodes),
          }),
        );
        return;
      }
      void runCli(() =>
        runTreeCommand({
          cwd: projectCwdFor(cmd, sessionCwd),
          kind: opts.kind,
          format: (opts.format ?? "tree") as RepoTreeFormat | SeedTreeFormat,
          at: opts.at,
          select: parseSelect(opts.nodes),
        }),
      );
    });

  program
    .command("seed")
    .description("Seed model introspection")
    .command("meta")
    .description("MetaAspectSet IR from a file-project seed")
    .option("--seed [name]", "Seed name [default: open session project]")
    .option(
      "--webgmex <path>",
      "Direct .webgmex path (no catalog / -C required)",
    )
    .option(
      "--format <fmt>",
      "json | tree | tree-verbose | descriptor | metalang [default: json]",
    )
    .action((opts: { seed?: string | boolean; webgmex?: string; format?: string }, cmd) => {
      const sessionCwd = executionCwd();
      if (opts.seed === undefined && !opts.webgmex && !readSessionState(sessionCwd)) {
        console.error(
          "seed meta requires --seed <name>, --webgmex <path>, or an open session",
        );
        process.exit(2);
      }
      void runCli(() =>
        runSeedMetaCommand({
          cwd: projectCwdFor(cmd, sessionCwd),
          sessionCwd,
          seed: optionalArg(opts.seed),
          webgmex: opts.webgmex,
          format: opts.format as SeedMetaFormat | undefined,
        }),
      );
    });

  program
    .command("ls")
    .description("List components from webgme-setup.json")
    .argument("[kind]", "seeds | plugins | visualizers | routers | all [default: all]")
    .action((kind: string | undefined, _opts, cmd) => {
      try {
        const cwd = projectCwdFor(cmd, executionCwd());
        console.log(runLsCommand(cwd, kind));
      } catch (err) {
        console.error(err instanceof Error ? err.message : err);
        process.exit(1);
      }
    });

  const pluginCmd = program.command("plugin").description("Plugin introspection and execution");

  pluginCmd
    .command("list")
    .description("List installed plugins (and project catalog plugins when available)")
    .action((_opts, cmd) => {
      try {
        const cwd = projectCwdFor(cmd, executionCwd());
        let catalogNames: string[] | undefined;
        try {
          catalogNames = loadSetupCatalog(cwd).plugins.map((p) => p.name);
        } catch {
          catalogNames = undefined;
        }
        console.log(formatPluginList({ catalogNames }));
      } catch (err) {
        console.error(err instanceof Error ? err.message : err);
        process.exit(1);
      }
    });

  pluginCmd
    .command("install")
    .description("Install a plugin into the user registry (local path or GitHub owner/repo)")
    .argument("<target>", "Plugin directory, or owner/repo[@ref] (GitHub ref [default: HEAD])")
    .option(
      "--as <name>",
      "Dictionary name for plugin run / info [default: plugin folder basename]",
    )
    .option("--subdir <path>", "Subdirectory inside a GitHub clone that contains the plugin")
    .option("--force", "Replace an existing install with the same name")
    .action((target: string, opts: { as?: string; subdir?: string; force?: boolean }) => {
      try {
        const result = installPlugin({
          target,
          as: opts.as,
          subdir: opts.subdir,
          force: opts.force,
          cwd: executionCwd(),
        });
        const label = result.replaced ? "Replaced" : "Installed";
        console.log(
          label +
            " " +
            result.entry.name +
            " → " +
            result.entry.pluginId +
            " (" +
            result.entry.path +
            ")",
        );
        if (result.warning) console.error("warning:", result.warning);
      } catch (err) {
        console.error(err instanceof Error ? err.message : err);
        process.exit(1);
      }
    });

  pluginCmd
    .command("uninstall")
    .description("Remove a plugin from the user registry")
    .argument("<name>", "Install dictionary name")
    .action((name: string) => {
      try {
        const entry = uninstallPlugin({ name });
        console.log("Uninstalled " + entry.name);
      } catch (err) {
        console.error(err instanceof Error ? err.message : err);
        process.exit(1);
      }
    });

  pluginCmd
    .command("info")
    .description("Show plugin metadata and configStructure defaults")
    .argument("<name>", "Catalog or installed plugin name")
    .action((name: string, _opts, cmd) => {
      void runCli(() => runPluginInfoCommand({ cwd: projectCwdFor(cmd, executionCwd()), plugin: name }));
    });

  pluginCmd
    .command("run")
    .description(
      "Run a plugin headlessly. Plugin context = project + active node + selection + config.",
    )
    .argument("[name]", "Catalog or installed plugin name (or use --plugin-dir)")
    .option("--plugin-dir <path>", "Plugin directory ({dir}/{dir}.js) relative to cwd; bypasses catalog")
    .option("--seed [name]", "Project: seed name [default: open session]")
    .option("--webgmex <path>", "Project: direct .webgmex path (or use --seed / open session)")
    .option(
      "--at <path>",
      "Active (main) node path [default: " + DEFAULT_PLUGIN_ACTIVE_NODE_LABEL + "]",
    )
    .option(
      "--select <paths>",
      "Selected node paths, comma-separated [default: " + DEFAULT_PLUGIN_SELECTION_LABEL + "]",
    )
    .option("--config-file <path>", "Plugin config overrides (JSON object)")
    .option("--set <pair...>", "Plugin config override name=value (repeatable; merges over metadata defaults)")
    .option("--artifacts-out <dir>", "Directory (relative to shell cwd) for blob artifacts")
    .option(
      "--out <file>",
      "Write resulting model to this .webgmex [default: overwrite source / session working copy]",
    )
    .option("--dry-run", "Run without writing model changes back to disk")
    .option(
      "--branch <name>",
      "Branch to open [default: session branch or master]",
    )
    .addHelpText(
      "after",
      `
Plugin context (what the plugin receives):
  project     --seed <name>  or  --webgmex <path>  [default: open session]
  branch      --branch <name> [default: session branch or master]
  active node --at <path>     [default: ${DEFAULT_PLUGIN_ACTIVE_NODE_LABEL}]
  selection   --select <paths> [default: ${DEFAULT_PLUGIN_SELECTION_LABEL}]
  config      metadata.json defaults, overridden by --config-file and --set
  write-back  --out <file>    [default: overwrite source / session working copy]

Name resolution: --plugin-dir → project catalog → installed registry (WEBDOT_HOME/~/.webdot).

With an open session, plugin run edits the session working copy (not the source file)
until you run session save. Use session open / session status to manage state.
`,
    )
    .action(async (name: string | undefined, opts: {
      pluginDir?: string;
      seed?: string | boolean;
      webgmex?: string;
      at?: string;
      select?: string;
      configFile?: string;
      set?: string[];
      artifactsOut?: string;
      out?: string;
      dryRun?: boolean;
      branch?: string;
    }, cmd) => {
      const sessionCwd = executionCwd();
      if (!opts.seed && !opts.webgmex && !readSessionState(sessionCwd)) {
        console.error("plugin run requires --seed <name>, --webgmex <path>, or an open session");
        process.exit(2);
      }
      try {
        const result = await runPluginRunCommand({
          cwd: projectCwdFor(cmd, sessionCwd),
          sessionCwd,
          plugin: name,
          pluginDir: opts.pluginDir,
          seed: optionalArg(opts.seed),
          webgmex: opts.webgmex,
          at: opts.at,
          select: parseSelect(opts.select),
          configFile: opts.configFile,
          set: opts.set,
          artifactsOut: opts.artifactsOut,
          out: opts.out,
          dryRun: opts.dryRun,
          branch: opts.branch,
        });
        for (const line of formatPluginMessages(JSON.parse(result.output).result)) {
          console.error(line);
        }
        for (const warning of result.warnings) {
          console.error("warning:", warning);
        }
        if (result.persisted && result.outFile) {
          console.error("wrote model:", result.outFile);
        }
        console.log(result.output);
        if (!result.success) process.exit(1);
      } catch (err) {
        if (err instanceof AmbiguousSeedError) {
          console.error(err.message);
          process.exit(2);
        }
        if (err instanceof SessionError) {
          console.error(err.message);
          process.exit(1);
        }
        console.error(err instanceof Error ? err.message : err);
        process.exit(1);
      }
    });

  /** Library ops never use the session working copy — always the seed / --webgmex file. */
  function libraryProjectCwd(cmd: Command): string {
    return explicitProjectCwd(cmd) ?? executionCwd();
  }

  function resolveLibraryHostWebgmex(
    cwd: string,
    opts: { seed?: string; webgmex?: string },
  ): string {
    if (opts.webgmex) {
      return path.resolve(executionCwd(), opts.webgmex);
    }
    if (!opts.seed) {
      throw new Error("Provide --seed <name> or --webgmex <path>");
    }
    const catalog = loadSetupCatalog(cwd);
    const entry = resolveSeedSelection(catalog, opts.seed);
    return primaryWebgmexPath(entry);
  }

  const libraryCmd = program
    .command("library")
    .description(
      "Attach / inspect WebGME libraries on a .webgmex (always persists; not part of session)",
    );

  libraryCmd
    .command("list")
    .description("List libraries attached to a seed or .webgmex")
    .option("--seed <name>", "Seed from webgme-setup.json")
    .option("--webgmex <path>", "Direct .webgmex path (relative to shell cwd)")
    .action((opts: { seed?: string; webgmex?: string }, cmd) => {
      try {
        const cwd = libraryProjectCwd(cmd);
        const webgmex = resolveLibraryHostWebgmex(cwd, opts);
        void runCli(async () =>
          formatLibraryList(await runLibraryList({ webgmex, cwd })),
        );
      } catch (err) {
        if (err instanceof AmbiguousSeedError) {
          console.error(err.message);
          process.exit(2);
        }
        console.error(err instanceof Error ? err.message : err);
        process.exit(1);
      }
    });

  libraryCmd
    .command("add")
    .description("Attach a library .webgmex (same semantics as GUI addLibrary; writes host file)")
    .requiredOption("--from <path>", "Library .webgmex to attach")
    .requiredOption("--as <name>", "Library name / namespace")
    .option("--seed <name>", "Host seed from webgme-setup.json")
    .option("--webgmex <path>", "Host .webgmex path (relative to shell cwd)")
    .action((opts: { from: string; as: string; seed?: string; webgmex?: string }, cmd) => {
      try {
        const cwd = libraryProjectCwd(cmd);
        const webgmex = resolveLibraryHostWebgmex(cwd, opts);
        void runCli(async () => {
          const result = await runLibraryAdd({
            webgmex,
            cwd,
            from: opts.from,
            as: opts.as,
          });
          return (
            "added library " +
            result.library +
            " → " +
            result.webgmex +
            " (commit " +
            result.commitHash +
            ")"
          );
        });
      } catch (err) {
        if (err instanceof AmbiguousSeedError) {
          console.error(err.message);
          process.exit(2);
        }
        console.error(err instanceof Error ? err.message : err);
        process.exit(1);
      }
    });

  libraryCmd
    .command("update")
    .description("Replace an attached library from a .webgmex (writes host file)")
    .argument("<name>", "Attached library name")
    .requiredOption("--from <path>", "Updated library .webgmex")
    .option("--seed <name>", "Host seed from webgme-setup.json")
    .option("--webgmex <path>", "Host .webgmex path (relative to shell cwd)")
    .action((name: string, opts: { from: string; seed?: string; webgmex?: string }, cmd) => {
      try {
        const cwd = libraryProjectCwd(cmd);
        const webgmex = resolveLibraryHostWebgmex(cwd, opts);
        void runCli(async () => {
          const result = await runLibraryUpdate({
            webgmex,
            cwd,
            name,
            from: opts.from,
          });
          return (
            "updated library " +
            result.library +
            " → " +
            result.webgmex +
            " (commit " +
            result.commitHash +
            ")"
          );
        });
      } catch (err) {
        if (err instanceof AmbiguousSeedError) {
          console.error(err.message);
          process.exit(2);
        }
        console.error(err instanceof Error ? err.message : err);
        process.exit(1);
      }
    });

  libraryCmd
    .command("remove")
    .description("Detach a library (writes host file)")
    .argument("<name>", "Attached library name")
    .option("--seed <name>", "Host seed from webgme-setup.json")
    .option("--webgmex <path>", "Host .webgmex path (relative to shell cwd)")
    .action((name: string, opts: { seed?: string; webgmex?: string }, cmd) => {
      try {
        const cwd = libraryProjectCwd(cmd);
        const webgmex = resolveLibraryHostWebgmex(cwd, opts);
        void runCli(async () => {
          const result = await runLibraryRemove({ webgmex, cwd, name });
          return (
            "removed library " +
            result.library +
            " → " +
            result.webgmex +
            " (commit " +
            result.commitHash +
            ")"
          );
        });
      } catch (err) {
        if (err instanceof AmbiguousSeedError) {
          console.error(err.message);
          process.exit(2);
        }
        console.error(err instanceof Error ? err.message : err);
        process.exit(1);
      }
    });

  program
    .command("check")
    .description(
      "Find stored references whose target node does not exist (set members, META set, pointers, META rules); --fix removes them",
    )
    .option("--seed <name>", "Seed from webgme-setup.json")
    .option("--webgmex <path>", "Direct .webgmex path (relative to shell cwd)")
    .option("--branch <name>", "Branch to check [default: the file's default branch]")
    .option("--fix", "Remove the stale references the host can edit, commit, and write the file")
    .option("--out <path>", "With --fix: write the cleaned project here [default: overwrite the input]")
    .option("--format <fmt>", "text | json [default: text]")
    .addHelpText(
      "after",
      `
Exit codes:
  0  no stale references (with --fix: none left that the host can edit)
  1  stale references found (with --fix: some are inside a library and were left)
  2  ambiguous --seed

Examples:
  webdot check --webgmex model.webgmex
  webdot check --webgmex model.webgmex --fix --out model.clean.webgmex`,
    )
    .action(
      (
        opts: {
          seed?: string;
          webgmex?: string;
          branch?: string;
          fix?: boolean;
          out?: string;
          format?: string;
        },
        cmd,
      ) => {
        try {
          const format = opts.format ?? "text";
          if (format !== "text" && format !== "json") {
            throw new Error('--format must be "text" or "json"');
          }
          if (opts.out && !opts.fix) {
            throw new Error("--out is only used with --fix");
          }
          const cwd = libraryProjectCwd(cmd);
          const webgmex = resolveLibraryHostWebgmex(cwd, opts);
          void runCli(async () => {
            const result = opts.fix
              ? await runStaleFix({
                  webgmex,
                  cwd,
                  branchName: opts.branch,
                  out: opts.out ? path.resolve(executionCwd(), opts.out) : undefined,
                })
              : await runStaleCheck({ webgmex, cwd, branchName: opts.branch });
            const left = opts.fix
              ? result.stale.filter((ref) => !ref.fixable).length
              : result.stale.length;
            if (left > 0) process.exitCode = 1;
            return format === "json"
              ? JSON.stringify(result, null, 2)
              : formatStaleReport(result);
          });
        } catch (err) {
          if (err instanceof AmbiguousSeedError) {
            console.error(err.message);
            process.exit(2);
          }
          console.error(err instanceof Error ? err.message : err);
          process.exit(1);
        }
      },
    );

  const sessionCmd = program.command("session").description("Stateful project session (workspace file)");

  sessionCmd
    .command("open")
    .description("Open a session: copy model to .webdot/workspace for editing")
    .option("--seed <name>", "Seed from webgme-setup.json")
    .option("--webgmex <path>", "Direct .webgmex path")
    .option(
      "--branch <name>",
      "Branch to check out [default: master / package default]",
    )
    .option("--force", "Replace an existing session")
    .action((opts: { seed?: string; webgmex?: string; branch?: string; force?: boolean }, cmd) => {
      const sessionCwd = executionCwd();
      if (!opts.seed && !opts.webgmex) {
        console.error("session open requires --seed <name> or --webgmex <path>");
        process.exit(2);
      }
      void runCli(() =>
        Promise.resolve(
          runSessionOpenCommand({
            sessionCwd,
            projectCwd: explicitProjectCwd(cmd) ?? sessionCwd,
            seed: opts.seed,
            webgmex: opts.webgmex,
            branch: opts.branch,
            force: opts.force,
          }),
        ),
      );
    });

  sessionCmd
    .command("status")
    .description("Show open session state (from the current directory)")
    .action(() => {
      void runCli(() => Promise.resolve(runSessionStatusCommand(executionCwd())));
    });

  sessionCmd
    .command("checkout")
    .description("Switch the open session to another branch")
    .argument("<branch>", "Branch name")
    .action((branch: string) => {
      void runCli(() => Promise.resolve(runSessionCheckoutCommand(executionCwd(), branch)));
    });

  sessionCmd
    .command("save")
    .description("Write working copy to save target")
    .option(
      "--out <file>",
      "Save to this .webgmex [default: session save target / original source]",
    )
    .action((opts: { out?: string }) => {
      void runCli(() => Promise.resolve(runSessionSaveCommand({ cwd: executionCwd(), out: opts.out })));
    });

  sessionCmd
    .command("discard")
    .description("Reset working copy from the original source")
    .action(() => {
      void runCli(() => Promise.resolve(runSessionDiscardCommand(executionCwd())));
    });

  sessionCmd
    .command("close")
    .description("Close session and remove workspace")
    .option("--discard", "Close even when there are unsaved changes")
    .action((opts: { discard?: boolean }) => {
      void runCli(() => Promise.resolve(runSessionCloseCommand(executionCwd(), opts.discard)));
    });

  const historyCmd = program.command("history").description("Inspect commit history on a .webgmex");

  historyCmd
    .command("log")
    .description("List commits for a branch (newest first)")
    .option("--seed [name]", "Seed name [default: open session]")
    .option("--webgmex <path>", "Direct .webgmex path (or use --seed / open session)")
    .option("--branch <name>", "Branch to list [default: session branch or master]")
    .option("--limit <n>", "Max commits [default: 50]")
    .action((opts: { seed?: string | boolean; webgmex?: string; branch?: string; limit?: string }, cmd) => {
      const sessionCwd = executionCwd();
      if (opts.seed === undefined && !opts.webgmex && !readSessionState(sessionCwd)) {
        console.error("history log requires --seed, --webgmex, or an open session");
        process.exit(2);
      }
      void runCli(() =>
        runHistoryLogCommand({
          sessionCwd,
          projectCwd: projectCwdFor(cmd, sessionCwd),
          seed: optionalArg(opts.seed),
          webgmex: opts.webgmex,
          branch: opts.branch,
          limit: opts.limit ? Number(opts.limit) : undefined,
        }),
      );
    });

  historyCmd
    .command("show")
    .description("Show one commit by hash")
    .argument("<commit>", "Commit hash (with or without #)")
    .option("--seed [name]", "Seed name [default: open session]")
    .option("--webgmex <path>", "Direct .webgmex path (or use --seed / open session)")
    .option(
      "--branch <name>",
      "Branch used when opening the package [default: session branch or master]",
    )
    .action((commit: string, opts: { seed?: string | boolean; webgmex?: string; branch?: string }, cmd) => {
      const sessionCwd = executionCwd();
      if (opts.seed === undefined && !opts.webgmex && !readSessionState(sessionCwd)) {
        console.error("history show requires --seed, --webgmex, or an open session");
        process.exit(2);
      }
      void runCli(() =>
        runHistoryShowCommand({
          sessionCwd,
          projectCwd: projectCwdFor(cmd, sessionCwd),
          commit,
          seed: optionalArg(opts.seed),
          webgmex: opts.webgmex,
          branch: opts.branch,
        }),
      );
    });

  const branchCmd = program.command("branch").description("List and manage branches on a .webgmex");

  branchCmd
    .command("list")
    .description("List branches and head commit hashes")
    .option("--seed [name]", "Seed name [default: open session]")
    .option("--webgmex <path>", "Direct .webgmex path (or use --seed / open session)")
    .action((opts: { seed?: string | boolean; webgmex?: string }, cmd) => {
      const sessionCwd = executionCwd();
      if (opts.seed === undefined && !opts.webgmex && !readSessionState(sessionCwd)) {
        console.error("branch list requires --seed, --webgmex, or an open session");
        process.exit(2);
      }
      void runCli(() =>
        runBranchListCommand({
          sessionCwd,
          projectCwd: projectCwdFor(cmd, sessionCwd),
          seed: optionalArg(opts.seed),
          webgmex: opts.webgmex,
        }),
      );
    });

  branchCmd
    .command("create")
    .description(
      "Create a new branch (name: [0-9a-zA-Z_]+; does not overwrite an existing name — use branch update; upgrades snapshot packages to repository format)",
    )
    .argument("<name>", "New branch name (must not already exist)")
    .option("--from <ref>", "Source branch name or commit hash [default: current head]")
    .option("--seed [name]", "Seed name [default: open session]")
    .option("--webgmex <path>", "Direct .webgmex path (or use --seed / open session)")
    .action((name: string, opts: { from?: string; seed?: string | boolean; webgmex?: string }, cmd) => {
      const sessionCwd = executionCwd();
      if (opts.seed === undefined && !opts.webgmex && !readSessionState(sessionCwd)) {
        console.error("branch create requires --seed, --webgmex, or an open session");
        process.exit(2);
      }
      void runCli(() =>
        runBranchCreateCommand({
          sessionCwd,
          projectCwd: projectCwdFor(cmd, sessionCwd),
          name,
          from: opts.from,
          seed: optionalArg(opts.seed),
          webgmex: opts.webgmex,
        }),
      );
    });

  branchCmd
    .command("update")
    .description("Move an existing branch tip to --from (or the current head); create does not overwrite")
    .argument("<name>", "Existing branch name")
    .option("--from <ref>", "Target branch name or commit hash [default: current head]")
    .option("--seed [name]", "Seed name [default: open session]")
    .option("--webgmex <path>", "Direct .webgmex path (or use --seed / open session)")
    .action((name: string, opts: { from?: string; seed?: string | boolean; webgmex?: string }, cmd) => {
      const sessionCwd = executionCwd();
      if (opts.seed === undefined && !opts.webgmex && !readSessionState(sessionCwd)) {
        console.error("branch update requires --seed, --webgmex, or an open session");
        process.exit(2);
      }
      void runCli(() =>
        runBranchUpdateCommand({
          sessionCwd,
          projectCwd: projectCwdFor(cmd, sessionCwd),
          name,
          from: opts.from,
          seed: optionalArg(opts.seed),
          webgmex: opts.webgmex,
        }),
      );
    });

  branchCmd
    .command("delete")
    .description("Delete a branch pointer")
    .argument("<name>", "Branch name")
    .option("--seed [name]", "Seed name [default: open session]")
    .option("--webgmex <path>", "Direct .webgmex path (or use --seed / open session)")
    .action((name: string, opts: { seed?: string | boolean; webgmex?: string }, cmd) => {
      const sessionCwd = executionCwd();
      if (opts.seed === undefined && !opts.webgmex && !readSessionState(sessionCwd)) {
        console.error("branch delete requires --seed, --webgmex, or an open session");
        process.exit(2);
      }
      void runCli(() =>
        runBranchDeleteCommand({
          sessionCwd,
          projectCwd: projectCwdFor(cmd, sessionCwd),
          name,
          seed: optionalArg(opts.seed),
          webgmex: opts.webgmex,
        }),
      );
    });

  const tagCmd = program.command("tag").description("List and manage tags on a .webgmex");

  tagCmd
    .command("list")
    .description("List tags")
    .option("--seed [name]", "Seed name [default: open session]")
    .option("--webgmex <path>", "Direct .webgmex path (or use --seed / open session)")
    .action((opts: { seed?: string | boolean; webgmex?: string }, cmd) => {
      const sessionCwd = executionCwd();
      if (opts.seed === undefined && !opts.webgmex && !readSessionState(sessionCwd)) {
        console.error("tag list requires --seed, --webgmex, or an open session");
        process.exit(2);
      }
      void runCli(() =>
        runTagListCommand({
          sessionCwd,
          projectCwd: projectCwdFor(cmd, sessionCwd),
          seed: optionalArg(opts.seed),
          webgmex: opts.webgmex,
        }),
      );
    });

  tagCmd
    .command("create")
    .description("Create a tag at a commit (name: [0-9a-zA-Z_]+)")
    .argument("<name>", "Tag name")
    .option("--commit <hash>", "Commit hash [default: current branch head]")
    .option("--seed [name]", "Seed name [default: open session]")
    .option("--webgmex <path>", "Direct .webgmex path (or use --seed / open session)")
    .action((name: string, opts: { commit?: string; seed?: string | boolean; webgmex?: string }, cmd) => {
      const sessionCwd = executionCwd();
      if (opts.seed === undefined && !opts.webgmex && !readSessionState(sessionCwd)) {
        console.error("tag create requires --seed, --webgmex, or an open session");
        process.exit(2);
      }
      void runCli(() =>
        runTagCreateCommand({
          sessionCwd,
          projectCwd: projectCwdFor(cmd, sessionCwd),
          name,
          commit: opts.commit,
          seed: optionalArg(opts.seed),
          webgmex: opts.webgmex,
        }),
      );
    });

  tagCmd
    .command("delete")
    .description("Delete a tag")
    .argument("<name>", "Tag name")
    .option("--seed [name]", "Seed name [default: open session]")
    .option("--webgmex <path>", "Direct .webgmex path (or use --seed / open session)")
    .action((name: string, opts: { seed?: string | boolean; webgmex?: string }, cmd) => {
      const sessionCwd = executionCwd();
      if (opts.seed === undefined && !opts.webgmex && !readSessionState(sessionCwd)) {
        console.error("tag delete requires --seed, --webgmex, or an open session");
        process.exit(2);
      }
      void runCli(() =>
        runTagDeleteCommand({
          sessionCwd,
          projectCwd: projectCwdFor(cmd, sessionCwd),
          name,
          seed: optionalArg(opts.seed),
          webgmex: opts.webgmex,
        }),
      );
    });

  return program;
}
