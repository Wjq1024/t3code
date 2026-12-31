// d.mjs <tree> <case> <shell> <tries>: real server from source, terminals over the WebSocket API, xterm as the viewer
import * as CP from "node:child_process"; import * as FS from "node:fs"; import * as P from "node:path"; import * as Net from "node:net"; import { randomUUID as uid } from "node:crypto"; import { createRequire } from "node:module";
const W = process.env.W, XT = createRequire(`${W}/xt/`)("@xterm/headless"); const [, , tree, kase, shell, count] = process.argv;
const bin = `${W}/${tree}/apps/server/src/bin.ts`, sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const root = FS.mkdtempSync(`${W}/out-`), home = P.join(root, "t3"), uhome = P.join(root, "home"), proj = P.join(root, "acme"); for (const d of [P.join(home, "userdata"), uhome, proj]) FS.mkdirSync(d, { recursive: true });
FS.writeFileSync(P.join(uhome, ".zshrc"), "# empty\n"); FS.writeFileSync(P.join(uhome, ".zshenv"), "skip_global_compinit=1\n");
if (process.env.PROF) { const pd = P.join(uhome, ".config/powershell"); FS.mkdirSync(pd, { recursive: true }); FS.copyFileSync(process.env.PROF, P.join(pd, "profile.ps1")); }
const C0 = Number(process.env.C0 ?? 120), R0 = Number(process.env.R0 ?? 30), RESIZE = process.env.RESIZE ? Number(process.env.RESIZE) : 0;
const env = { PATH: process.env.PATH, HOME: uhome, SHELL: shell, TERM: "xterm-256color", LANG: process.platform === "darwin" ? "en_US.UTF-8" : "C.UTF-8", T3CODE_TELEMETRY_ENABLED: "0", DO_NOT_TRACK: "1", POWERSHELL_UPDATECHECK: "Off" };
// q.py asks for the cursor and records everything it is sent for 4 s after the viewer comes
FS.writeFileSync(P.join(root, "q.py"), `import os,sys,time,select,tty\ntty.setraw(0)\nos.write(1,b"ask \\x1b[6n")\ng=b""\nt=time.time()\nwhile time.time()-t<9:\n  if select.select([0],[],[],.1)[0]: g+=os.read(0,999)\nopen(sys.argv[1],"w").write(repr(g))\n`);
const port = await new Promise((res) => { const s = Net.createServer().listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => res(p)); }); });
let text = "", srv; const boot = () => { srv = CP.spawn(process.execPath, [bin, "--base-dir", home, "--host", "127.0.0.1", "--port", String(port), "--no-browser", "--log-level", "info"], { env, cwd: root, stdio: ["ignore", "pipe", "pipe"] }); srv.stdout.on("data", (d) => (text += d)); srv.stderr.on("data", (d) => (text += d)); }; boot();
const stop = async (c) => { srv.kill("SIGTERM"); await sleep(500); srv.kill("SIGKILL"); process.exit(c); }; setTimeout(() => { console.log(tree, kase, shell, "TIME LIMIT"); void stop(1); }, 170000);
const connect = async (cookie) => { let n = 0; const live = new Map(); const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?orchestrationProtocol=2`, { headers: { cookie } }); const send = (m) => ws.send(JSON.stringify(m)); await new Promise((r, x) => { ws.onopen = r; ws.onerror = (e) => x(new Error("ws " + e.message)); });
  ws.onmessage = (e) => { for (const m of [JSON.parse(String(e.data))].flat()) { if (m._tag === "Ping") { send({ _tag: "Pong" }); continue; } const h = live.get(String(m.requestId)); if (!h) continue; if (m._tag === "Chunk") { h.chunk?.(m.values); send({ _tag: "Ack", requestId: m.requestId }); } else if (m._tag === "Exit") { live.delete(String(m.requestId)); m.exit._tag === "Success" ? h.res(m.exit.value) : h.no(new Error(JSON.stringify(m.exit).slice(0, 500))); } } };
  const call = (tag, payload, chunk) => { const id = String(++n); const p = new Promise((res, no) => { live.set(id, { res, no, chunk }); send({ _tag: "Request", id, tag, payload, headers: [] }); }); p.id = id; return p; };
  // marked replies, as web sends them; unmarked, as native mobile sends them
  const attach = (at, marked = true) => { const xt = new XT.Terminal({ cols: 120, rows: 30, allowProposedApi: true }); const v = { xt, replies: 0, first: true }; xt.onData((data) => { v.replies++; call("terminal.write", { ...at, data, ...(marked ? { reply: true } : {}) }).catch(() => {}); }); const p = call("terminal.attach", { ...at, cwd: root, cols: 120, rows: 30, supportsSnapshotSequenceState: true }, (es) => { for (const e of es) xt.write(e.data ?? e.snapshot?.history ?? ""); }); p.catch((x) => { if (!v.left) console.log("attach", x.message); }); v.leave = () => { v.left = true; send({ _tag: "Interrupt", requestId: p.id }); }; v.screen = () => { const b = xt.buffer.active; return Array.from({ length: b.length }, (_, y) => b.getLine(y).translateToString(true)).filter(Boolean); }; return v; };
  return { call, attach }; };
try {
  const enter = async () => { for (let i = 0; ; i++) { if (srv.exitCode !== null || i > 160) throw new Error("no server " + text.slice(-1500)); try { if ((await fetch(`http://127.0.0.1:${port}/.well-known/t3/environment`)).ok) break; } catch {} await sleep(250); }
  const pair = CP.spawnSync(process.execPath, [bin, "pair", "--base-dir", home], { env, cwd: root, encoding: "utf8" }); const token = /#token=([^\s\x1b]+)/.exec(pair.stdout + pair.stderr)?.[1];
  const s = await fetch(`http://127.0.0.1:${port}/api/auth/browser-session`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ credential: decodeURIComponent(token) }) }); const cookie = s.headers.get("set-cookie").split(";")[0];
  return cookie; };
  let cookie = await enter(); let A = await connect(cookie); const B = null; const threadId = uid();
  const n = Number(count), ats = Array.from({ length: n }, (_, i) => ({ threadId, terminalId: `term-${i + 1}` })), size = { cwd: root, cols: 120, rows: 30 };
  if (kase === "reopen") { await Promise.all(ats.map(async (at) => { await A.call("terminal.open", { ...at, ...size }); const v = A.attach(at); await sleep(6000); await A.call("terminal.write", { ...at, data: "exit\r" }); await sleep(3000); v.leave(); await sleep(500); })); }
  if (kase.startsWith("server")) { for (let k = 0; k < (kase === "server2" ? 2 : 1); k++) { await Promise.all(ats.map(async (at) => { await A.call("terminal.open", { ...at, ...size }); if (kase === "servertyped") { const v = A.attach(at); await sleep(5000); await A.call("terminal.write", { ...at, data: "echo hi\r" }); await sleep(1500); v.leave(); } else await sleep(5000); })); await sleep(1000); const gone = new Promise((r) => srv.once("exit", r)); srv.kill("SIGTERM"); await gone; boot(); cookie = await enter(); A = await connect(cookie); } }

  const one = async (i) => { await sleep(i * 200); const at = { threadId, terminalId: `term-${i + 1}` }, f = (k) => P.join(root, `c${i}-${k}`), ps = /pwsh/.test(shell);
    const run = async (k, ms) => { const t = Date.now(); await A.call("terminal.write", { ...at, data: ps ? `Set-Content ${f(k)} x\r` : `echo x > ${f(k)}\r` }).catch((e) => console.log("write", e.message)); while (Date.now() - t < ms && !FS.existsSync(f(k))) await sleep(20); await sleep(200); return FS.existsSync(f(k)); };
    await A.call("terminal.open", { ...at, cwd: root, cols: 120, rows: 30 }); let v, warm = "-";
    if (kase.startsWith("seen")) { v = A.attach(at); await sleep(7000); warm = await run("w", 6000); await sleep(500); v.leave(); await sleep(800); } else await sleep(15000);
    if (kase.endsWith("resize")) { await A.call("terminal.resize", { ...at, cols: 90, rows: 24 }); await sleep(1000); }
    const u = [await run("a", 9000), await run("b", 4000)]; v = A.attach(at); await sleep(3000); const o = [await run("c", 6000), await run("d", 4000)]; await A.call("terminal.write", { ...at, data: "\x03" }); await sleep(500); o.push(await run("e", 4000));
    return `watched ${warm} | unwatched ${u} | opened again ${o}`; };
  const rs = await Promise.all(Array.from({ length: Number(count) }, (_, i) => one(i))); const name = `${tree} ${kase} ${P.basename(shell)}`;
  if (Array.isArray(rs[0])) { const all = rs.filter((r) => r.every((x) => x !== null)).length, first = rs.map((r) => r[0]).filter((x) => x !== null).sort((a, b) => a - b); console.log(`${name}: all 4 commands ran in ${all} of ${rs.length}; first command ran in ${first.length}, median ${first[first.length >> 1] ?? "-"} ms; lost per try ${rs.map((r) => r.filter((x) => x === null).length).join(",")}`); }
  else { const m = {}; for (const r of rs) m[r] = (m[r] ?? 0) + 1; console.log(`${name}: ${JSON.stringify(m)}`); }
  await stop(0);
} catch (e) { console.log(tree, kase, shell, "STOPPED", String(e.stack ?? e).slice(0, 900)); await stop(1); }
