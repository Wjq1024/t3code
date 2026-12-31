// @ts-nocheck -- throwaway proof, #69650
import "./e2ePatch.ts";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { it } from "@effect/vitest";
import { EventId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Cause from "effect/Cause";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";

import * as ServerConfig from "./config.ts";
import * as SqlitePersistence from "./persistence/Sqlite.ts";
import * as ManagedPolicy from "./policy/ManagedPolicy.ts";
import * as ProjectEnrichmentService from "./project/ProjectEnrichmentService.ts";
import * as ProjectFaviconResolver from "./project/ProjectFaviconResolver.ts";
import * as RepositoryIdentityResolver from "./project/RepositoryIdentityResolver.ts";
import * as T3ProjectFileLoader from "./project/T3ProjectFileLoader.ts";
import * as ServerSettings from "./serverSettings.ts";
import * as GitVcsDriver from "./vcs/GitVcsDriver.ts";
import * as LayoutCommandApprovals from "./workspace/LayoutCommandApprovals.ts";
import * as WorktreeRestore from "./workspace/restoreMissingWorktree.ts";
import * as TaskFolders from "./workspace/TaskFolders.ts";
import * as TaskFolderStore from "./workspace/TaskFolderStore.ts";
import * as WorkspacePaths from "./workspace/WorkspacePaths.ts";
import { withTurnStartLease } from "./workspace/workspaceLease.ts";
import * as ProjectStore from "./orchestration-v2/ProjectStore.ts";
import * as ProjectionStore from "./orchestration-v2/ProjectionStore.ts";
import { layerRealGit } from "../testkit/ProviderTurnStartFixtures.ts";
import * as RuntimeLayer from "./orchestration-v2/runtimeLayer.ts";

const layerProjectMetadata = ProjectEnrichmentService.layer.pipe(
  Layer.provide(RepositoryIdentityResolver.layer),
  Layer.provide(ProjectFaviconResolver.layer.pipe(Layer.provide(T3ProjectFileLoader.layer))),
  Layer.provideMerge(WorkspacePaths.layer),
);
const layerRestore = WorktreeRestore.layerThreadWorktreeRestore.pipe(
  Layer.provideMerge(RuntimeLayer.layerProjectService.pipe(Layer.provide(layerProjectMetadata))),
  Layer.provideMerge(
    TaskFolders.layer.pipe(
      Layer.provide(
        Layer.mergeAll(TaskFolderStore.layer, ProjectionStore.layer, LayoutCommandApprovals.layer),
      ),
      Layer.provide(ManagedPolicy.layerTest()),
    ),
  ),
);

const layerTest = layerRestore.pipe(
  Layer.provideMerge(TaskFolderStore.layer),
  Layer.provideMerge(ProjectStore.layer),
  Layer.provideMerge(layerRealGit),
  Layer.provideMerge(ServerSettings.layerTest()),
  Layer.provideMerge(SqlitePersistence.layerMemory),
  Layer.provideMerge(NodeServices.layer),
);

const registerProject = Effect.fn("WorktreeRecovery.registerProject")(function* (
  workspaceRoot: string,
) {
  const projectId = ProjectId.make(workspaceRoot);
  const projects = yield* ProjectStore.ProjectStoreV2;
  const at = "2026-03-24T00:00:00.000Z";
  yield* projects.apply({
    aggregateKind: "project",
    aggregateId: projectId,
    sequence: 1,
    occurredAt: at,
    eventId: EventId.make(`project:${projectId}`),
    commandId: null,
    causationEventId: null,
    correlationId: null,
    metadata: {},
    type: "project.created",
    payload: {
      projectId,
      title: "Workspace",
      workspaceRoot,
      defaultModelSelection: null,
      scripts: [],
      createdAt: at,
      updatedAt: at,
    },
  });
  return projectId;
});

const fixture = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const { baseDir, worktreesDir } = yield* ServerConfig.ServerConfig;
  const driver = yield* GitVcsDriver.GitVcsDriver;
  const workspaceRoot = path.join(baseDir, "project");
  const worktreePath = path.join(worktreesDir, "project", "restore");
  const git = (cwd: string, args: ReadonlyArray<string>) =>
    driver
      .execute({ operation: "test.worktreeRecovery", cwd, args })
      .pipe(Effect.map((result) => result.stdout.trim()));
  yield* fs.makeDirectory(workspaceRoot);
  yield* git(workspaceRoot, ["init", "-b", "main"]);
  yield* git(workspaceRoot, ["config", "user.name", "Test"]);
  yield* git(workspaceRoot, ["config", "user.email", "test@example.com"]);
  yield* git(workspaceRoot, ["commit", "--allow-empty", "-m", "base"]);
  const projectId = yield* registerProject(workspaceRoot);
  const restore = yield* WorktreeRestore.ThreadWorktreeRestore;
  const thread = {
    id: ThreadId.make("restore"),
    projectId,
    worktreePath,
    branch: "feature/restore",
  };
  return { fs, path, baseDir, worktreesDir, workspaceRoot, worktreePath, git, restore, thread };
});


import FS from "node:fs"; import * as P from "node:path"; import * as OS from "node:os"; import * as CP from "node:child_process"; import { syncBuiltinESMExports } from "node:module";
const WIN = process.platform === "win32", WHO = FS.readFileSync(new URL("./e2eLabel.txt", import.meta.url), "utf8").trim(), out = (s) => console.log("E2E " + WHO + " | " + s);
{ const g = P.join(FS.mkdtempSync(P.join(OS.tmpdir(), "gc-")), "gitconfig"); FS.writeFileSync(g, "[core]\n\tsymlinks = true\n[safe]\n\tdirectory = *\n"); process.env.GIT_CONFIG_GLOBAL = g; }
const G = globalThis.G69650;
const show = (p) => { let l; try { l = FS.lstatSync(p); } catch (e) { return e.code; } if (l.isSymbolicLink()) return "link"; if (l.isDirectory()) return "dir[" + FS.readdirSync(p) + "]"; return JSON.stringify(FS.readFileSync(p, "utf8").slice(0, 20)); };
const occupy = async (w) => { if (!WIN) { G.busy = w; return async () => { G.busy = null; }; } const c = CP.spawn(process.execPath, ["-e", "console.log(1);setTimeout(()=>{},6e5)"], { cwd: w, stdio: ["ignore", "pipe", "ignore"] }); await new Promise((r) => c.stdout.once("data", r)); return async () => { const g = new Promise((r) => c.once("exit", r)); c.kill(); await g; }; };
const wipe = (w, stays) => { for (const n of FS.readdirSync(w)) FS.rmSync(P.join(w, n), { recursive: true, force: true }); if (!stays) FS.rmSync(w, { recursive: true, force: true }); };
const run = (name, f, ms = 60000) => it.effect(name, () => Effect.gen(function* () { try { G.hit = G.busy = G.plant = null;
  const x = yield* fixture, { git, workspaceRoot: r, worktreePath: w } = x; const moved = { ...x.thread, branch: null };
  yield* git(r, ["worktree", "add", "--detach", w]); FS.mkdirSync(P.join(w, "src/deep"), { recursive: true }); FS.mkdirSync(P.join(w, "docs"));
  for (const n of ["a.txt", "z.txt", "src/b.ts", "src/deep/c.ts", "docs/x.md"]) FS.writeFileSync(P.join(w, n), n + "\n"); FS.writeFileSync(P.join(w, "run.sh"), "#!/bin/sh\n", { mode: 0o755 });
  if (!process.env.NOLINKS) { FS.symlinkSync("a.txt", P.join(w, "lfile"), "file"); FS.symlinkSync("docs", P.join(w, "ldir"), "dir"); FS.symlinkSync(P.join("..", "docs"), P.join(w, "src/up"), "dir"); }
  const c = { ...x, r, w, moved, parent: P.dirname(w), commit: () => git(w, ["add", "."]).pipe(Effect.andThen(git(w, ["commit", "-qm", "only here"])), Effect.andThen(git(w, ["rev-parse", "HEAD"])), Effect.tap((t) => Effect.sync(() => { c.tip = t; }))) }; yield* c.commit();
  c.copies = () => FS.readdirSync(c.parent).filter((n) => /t3-restore-[0-9a-f-]{36}$/.test(n)); c.dropCopies = () => { for (const n of c.copies()) FS.rmSync(P.join(c.parent, n), { recursive: true, force: true }); };
  c.send = x.restore.restore(moved).pipe(Effect.as("ok"), Effect.catch((e) => Effect.succeed("REFUSED " + e.message.replaceAll(c.parent, "~").replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, "<id>") + " (" + String(e.cause?.cause?.message ?? e.cause?.message ?? e.cause).replaceAll(c.parent, "~").slice(0, 90) + ")")));
  c.state = Effect.gen(function* () { if (!FS.existsSync(P.join(w, ".git"))) return "no checkout, " + show(w); const h = yield* git(w, ["rev-parse", "HEAD"]), s = yield* git(w, ["status", "--porcelain"]); let l = ""; if (!process.env.NOLINKS) try { l = ", links " + FS.readFileSync(P.join(w, "lfile"), "utf8").trim() + " " + FS.readdirSync(P.join(w, "ldir")) + " " + FS.readdirSync(P.join(w, "src/up")); } catch (e) { l = ", LINKS " + e.code; } return (h === c.tip ? "right commit" : "OTHER COMMIT") + (s ? ", STATUS " + s.replace(/\n/g, ";") : ", clean") + l; }).pipe(Effect.catch((e) => Effect.succeed("BROKEN " + e.message.slice(0, 80))));
  c.say = (what, extra = "") => Effect.gen(function* () { const t = Date.now(), r1 = yield* c.send, ms = Date.now() - t; out(`${name} | ${what} | ${r1} | ${yield* c.state} | copies ${c.copies().length}${extra ? " | " + extra() : ""}${ms > 3000 ? ` | ${ms} ms` : ""}`); return r1; });
  yield* f(c); } catch (e) { out(name + " | THREW " + e.stack.slice(0, 400)); } }).pipe(Effect.catchCause((e) => Effect.sync(() => out(name + " | FAILED " + Cause.pretty(e).slice(0, 500)))), Effect.provide(layerTest)), ms);
const P1 = (f) => Effect.promise(f);
run("folder in use", (c) => Effect.gen(function* () { for (let i = 1; i <= 3; i++) { const free = yield* P1(() => occupy(c.w)); wipe(c.w, true); yield* c.say("time " + i, () => "refs " + FS.existsSync(P.join(c.r, ".git/refs/t3/worktrees"))); yield* P1(free); } }));
for (const [n, kind, put] of [["a.txt", "a file", (t) => FS.writeFileSync(t, "mine")], ["src", "a file", (t) => FS.writeFileSync(t, "mine")], ["src", "a folder", (t) => { FS.mkdirSync(t); FS.writeFileSync(P.join(t, "mine"), "mine"); }], ["a.txt", "a broken link", (t) => FS.symlinkSync("nowhere", t, "file")], ["src", "a broken link", (t) => FS.symlinkSync("nowhere", t, "file")], ["lfile", "a file", (t) => FS.writeFileSync(t, "mine")], ["z.txt", "a file", (t) => FS.writeFileSync(t, "mine")]])
  run(`appears while filling: ${kind} named ${n}`, (c) => Effect.gen(function* () { const free = yield* P1(() => occupy(c.w)); wipe(c.w, true); const t = P.join(c.w, n); let was, planted = false; G.hit = t; G.plant = () => { put(t); was = show(t); planted = true; }; yield* c.say("message", () => `planted ${planted}, person's ${show(t) === was ? "KEPT" : "REPLACED"} ${show(t)}`); G.hit = null; yield* P1(free); }));
run("appears before the last move", (c) => Effect.gen(function* () { wipe(c.w); G.hit = "gitdir"; let ok = false; G.plant = () => { FS.writeFileSync(c.w, "mine"); ok = true; }; yield* c.say("a file in the folder's place", () => `planted ${ok}, person's ${FS.lstatSync(c.w).isFile() ? "KEPT" : "REPLACED"}`); }));
for (const [what, make] of [["a link to an empty folder", true], ["a broken link", false]]) run(what, (c) => Effect.gen(function* () { wipe(c.w); const e = P.join(c.parent, "elsewhere"); if (make) FS.mkdirSync(e); FS.symlinkSync(e, c.w, WIN ? "junction" : "dir"); const x = () => `link ${show(c.w)}, its folder ${show(e)}`; yield* c.say("message 1", x); c.dropCopies(); yield* c.say("message 2, copy moved away", x); c.dropCopies(); FS.rmSync(c.w, { force: true, recursive: false }); if (make) wipe(e, true); yield* c.say("link moved away"); }));
run("a link to a folder with only node_modules", (c) => Effect.gen(function* () { wipe(c.w); const e = P.join(c.parent, "elsewhere"); FS.mkdirSync(P.join(e, "node_modules/x"), { recursive: true }); FS.symlinkSync(e, c.w, WIN ? "junction" : "dir"); yield* c.say("message", () => "its folder " + show(e)); }));
for (const n of ["node_modules", ".next"]) for (const used of [false, true]) run(`only ${n}${used ? ", folder in use" : ""}`, (c) => Effect.gen(function* () { let free = () => {}; if (used) free = yield* P1(() => occupy(c.w)); wipe(c.w, true); FS.mkdirSync(P.join(c.w, n, "x"), { recursive: true }); for (const i of [1, 2]) { yield* c.say("message " + i); c.dropCopies(); } yield* P1(async () => free()); }));
run("only node_modules, Git holds nothing", (c) => Effect.gen(function* () { wipe(c.w); yield* c.git(c.r, ["worktree", "prune"]); FS.mkdirSync(P.join(c.w, "node_modules/x"), { recursive: true }); yield* c.say("message"); FS.rmSync(c.w, { recursive: true }); FS.symlinkSync("nowhere", c.w, WIN ? "junction" : "dir"); yield* c.say("a broken link"); }));
const P2 = (d) => { FS.mkdirSync(d, { recursive: true }); };
for (const used of [false, true]) { const u = used ? ", folder in use" : "";
  run("review: a file added beside node_modules in that moment" + u, (c) => Effect.gen(function* () { let free = () => {}; if (used) free = yield* P1(() => occupy(c.w)); wipe(c.w, true); P2(P.join(c.w, "node_modules/x")); let ok = false; G.hit = "gitdir"; G.plant = () => { FS.writeFileSync(P.join(c.w, "mine.txt"), "mine"); ok = true; }; yield* c.say("message", () => `planted ${ok}, person's file ${show(P.join(c.w, "mine.txt"))}, ${show(P.join(c.w, "node_modules"))}`); yield* P1(async () => free()); }));
  run("review: a person's file inside node_modules" + u, (c) => Effect.gen(function* () { let free = () => {}; if (used) free = yield* P1(() => occupy(c.w)); wipe(c.w, true); P2(P.join(c.w, "node_modules")); FS.writeFileSync(P.join(c.w, "node_modules/mine.txt"), "mine"); yield* c.say("message", () => `file ${show(P.join(c.w, "node_modules/mine.txt"))}`); yield* P1(async () => free()); }));
  run("review: node_modules is a link" + u, (c) => Effect.gen(function* () { let free = () => {}; if (used) free = yield* P1(() => occupy(c.w)); wipe(c.w, true); const e = P.join(c.parent, "shared"); P2(e); FS.writeFileSync(P.join(e, "pkg.txt"), "mine"); FS.symlinkSync(e, P.join(c.w, "node_modules"), WIN ? "junction" : "dir"); yield* c.say("message", () => `node_modules ${show(P.join(c.w, "node_modules"))}, its folder ${show(e)}`); yield* P1(async () => free()); }));
}
run("the commit holds node_modules", (c) => Effect.gen(function* () { P2(P.join(c.w, "node_modules")); FS.writeFileSync(P.join(c.w, "node_modules/kept.js"), "in git"); yield* c.git(c.w, ["add", "-f", "."]); yield* c.commit(); wipe(c.w, true); P2(P.join(c.w, "node_modules")); FS.writeFileSync(P.join(c.w, "node_modules/kept.js"), "mine"); yield* c.say("message", () => show(P.join(c.w, "node_modules/kept.js"))); FS.renameSync(P.join(c.w, "node_modules"), P.join(c.parent, "moved")); yield* c.say("moved away", () => show(P.join(c.w, "node_modules/kept.js"))); }));
for (const elsewhere of [false, true]) run("a tag with the branch's name" + (elsewhere ? ", branch checked out elsewhere" : ""), (c) => Effect.gen(function* () { yield* c.git(c.w, ["checkout", "-qb", "topic"]); yield* c.git(c.r, ["tag", "topic", "main"]); wipe(c.w); if (elsewhere) yield* c.git(c.r, ["worktree", "add", "--force", P.join(c.parent, "other"), "refs/heads/topic"]).pipe(Effect.andThen(c.git(P.join(c.parent, "other"), ["checkout", "--ignore-other-worktrees", "heads/topic"])), Effect.ignore); yield* c.say("message"); out("  branch now: " + (yield* c.git(c.w, ["branch", "--show-current"]))); }));
run("5,000 files, folder in use", (c) => Effect.gen(function* () { for (let i = 0; i < 5000; i++) { const d = P.join(c.w, "many", "d" + (i % 100)); if (i < 100) FS.mkdirSync(d, { recursive: true }); FS.writeFileSync(P.join(d, "f" + i), "x" + i); } yield* c.commit(); const free = yield* P1(() => occupy(c.w)); wipe(c.w, true); const t = Date.now(); yield* c.say("message"); const used = Date.now() - t; yield* P1(free); wipe(c.w); const t2 = Date.now(); yield* c.say("not in use"); out(`5,000 files | in use ${used} ms, not in use ${Date.now() - t2} ms`); }), 200000);
if (WIN) { const v = P.join(OS.tmpdir(), "ex.vhdx"), s = P.join(OS.tmpdir(), "dp.txt"), T = process.env.TEMP; FS.writeFileSync(s, `create vdisk file="${v}" maximum=600 type=expandable\r\nselect vdisk file="${v}"\r\nattach vdisk\r\ncreate partition primary\r\nformat fs=exfat quick label=EX\r\nassign letter=X\r\n`);
  it("exfat on", () => { CP.spawnSync("diskpart", ["/s", s]); FS.mkdirSync("X:\\t"); process.env.TEMP = process.env.TMP = "X:\\t"; process.env.NOLINKS = "1"; out("disk without hard links: " + OS.tmpdir()); }, 60000);
  run("exfat, not in use", (c) => Effect.gen(function* () { wipe(c.w); yield* c.say("message", () => c.w.slice(0, 2)); }));
  run("exfat, folder in use", (c) => Effect.gen(function* () { const free = yield* P1(() => occupy(c.w)); wipe(c.w, true); yield* c.say("message", () => show(c.w)); c.dropCopies(); yield* c.say("copy moved away"); yield* P1(free); wipe(c.w); c.dropCopies(); yield* c.say("program closed, both moved away"); }));
}
