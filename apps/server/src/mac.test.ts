// @ts-nocheck -- throwaway macOS check: PowerShell terminals nobody has open, after a resize
import * as CP from "node:child_process"; import * as FS from "node:fs"; import * as OS from "node:os"; import * as P from "node:path"; import { it } from "vite-plus/test";
it("mac", async () => {
  const here = import.meta.dirname, W = FS.realpathSync(FS.mkdtempSync(P.join(OS.tmpdir(), "pw-"))), what = FS.readFileSync(P.join(here, "e2eWhat.txt"), "utf8").trim(), out = (s) => { for (const l of s.trim().split("\n")) console.log(`E2E ${what} ${l}`); };
  FS.symlinkSync(P.resolve(here, "../../.."), P.join(W, "t")); FS.mkdirSync(P.join(W, "xt")); FS.mkdirSync(P.join(W, "pw")); FS.writeFileSync(P.join(W, "xt/package.json"), "{}");
  CP.execSync("npm i --no-audit --no-fund @xterm/headless", { cwd: P.join(W, "xt") }); CP.execSync(`curl -fsSL https://github.com/PowerShell/PowerShell/releases/download/v7.6.5/powershell-7.6.5-osx-arm64.tar.gz | tar xz -C '${W}/pw' && chmod +x '${W}/pw/pwsh'`);
  const pw = P.join(W, "pw/pwsh"), env = { ...process.env, W }; for (const k of Object.keys(env)) if (/^(XDG_|GIT_|VITEST|NODE_ENV|T3CODE_)/.test(k)) delete env[k];
  out(`${OS.version()} ${CP.execFileSync(pw, ["--version"], { encoding: "utf8" })}`);
  const jobs = what === "pty" ? ["answered-resize-late", "answered-late", "noanswer-resize"].map((k) => ["python3", ["e2ePty.py", pw, k, "18"]]) : ["seenresize", "seen", "startresize", "start"].map((k) => [process.execPath, ["e2eTerm.mjs", "t", k, pw, "18"]]);
  for (const [c, a] of jobs) await new Promise((r) => CP.execFile(c, a, { cwd: here, env, encoding: "utf8", timeout: 240000, maxBuffer: 1e8 }, (e, o, x) => { out(`${o}${o.trim() ? "" : x}`.slice(-2500) || "no output"); r(); }));
}, 1_500_000);
