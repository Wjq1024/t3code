// @ts-nocheck
import FS from "node:fs"; import * as P from "node:path"; import { syncBuiltinESMExports } from "node:module";
const G = (globalThis.G69650 = { hit: null, busy: null, plant: null }), WIN = process.platform === "win32"; const same = (a, b) => P.resolve(String(a)).toLowerCase() === P.resolve(String(b)).toLowerCase();
const see = (t) => { if (G.hit && G.plant && same(t, G.hit)) { const f = G.plant; G.plant = null; f(); } };
for (const n of ["rename", "link", "symlink"]) { const cb = FS[n], pr = FS.promises[n]; FS[n] = Object.assign((a, b, ...r) => { see(b); if (G.hit === "gitdir" && G.plant && String(b).endsWith("gitdir")) { const f = G.plant; G.plant = null; f(); } return cb(a, b, ...r); }, cb); FS.promises[n] = async (a, b, ...r) => { see(b); return pr(a, b, ...r); }; }
{ const m = FS.promises.mkdir; FS.promises.mkdir = async (a, ...r) => { see(a); return m(a, ...r); }; const d = FS.promises.rmdir; FS.promises.rmdir = async (a) => { if (!WIN && G.busy && same(a, G.busy)) throw Object.assign(new Error("EBUSY"), { code: "EBUSY" }); return d(a); }; } syncBuiltinESMExports();
