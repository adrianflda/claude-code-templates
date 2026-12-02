#!/usr/bin/env node
// Contract-owned QA probe for docs/specs/breaker-timeouts/contract.md. The coder must not edit this
// file or fixtures/; the coder's own unit tests are additional, never the oracle.
//
// Runs the literal CLIs (breaker-invoke, breaker-claude, breaker-gate) with the contract fixtures
// and checks exit codes, stdout JSON fields, exact reasons and files. Prints one line per
// invariant: "PASS INV-BT-n" or "FAIL INV-BT-n — <what> expected <x> observed <y>".
//
// Usage: node qa-probe.mjs [--only INV-BT-n[,INV-BT-m]] [--slow] [--self-test]
// Exit:  0 = every selected invariant passed · 1 = at least one FAIL · 2 = bad usage
// Slow invariants (INV-BT-9, INV-BT-17: 60-65 s runs) run only with --slow.

import { spawn, spawnSync } from "node:child_process";
import { createServer } from "node:http";
import { chmodSync, existsSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const FIX = join(HERE, "fixtures");
const PLUGIN = join(HERE, "..", "..", "..");
const S = (f) => join(PLUGIN, "scripts", f);
const REC = join(FIX, "spawn-recorder.mjs");
const C = join(FIX, "contract.md");
const GATE_CONTRACT = join(PLUGIN, "scripts", "fixtures", "m2", "contracts", "example.md");
const WATCHDOG_MS = 45_000;
const WATCHDOG_SLOW_MS = 120_000;
// qk-gate refuses to start at macOS memory pressure level >= 2 by default (OBSERVED 2026-12-01: every
// breaker-gate test went indeterminate for that reason alone). Level 3 = refuse only at critical pressure.
const MEM_ENV = { QK_MEM_MAX_PRESSURE_LEVEL: process.env.QK_MEM_MAX_PRESSURE_LEVEL ?? "3" };

const PASS_THEN_HANG = `node -e 'console.log(JSON.stringify({verdict:"BREAKER_PASS"}));setTimeout(()=>{},30000)'`;
const PASS_AFTER = (s) => `node -e 'setTimeout(()=>console.log(JSON.stringify({verdict:"BREAKER_PASS"})),${s * 1000})'`;
const TO = (n) => `breaker timed out after ${n} ms; raise with --timeout-ms`;
const PTO = (n) => `probe timed out after ${n} ms (config breaker.probeTimeoutMs)`;
const EXITED = (n) => `breaker exited ${n} — a verdict from a failed breaker process is not trusted`;
const BLIND_KEYS = ["qaProcedure", "invariants", "probeCmd", "systemUrl"];

// ---------- check accumulation ----------
class Check {
  constructor() { this.fails = []; }
  eq(what, expected, observed) {
    const e = JSON.stringify(expected), o = JSON.stringify(observed);
    if (e !== o) this.fails.push(`${what} expected ${e} observed ${o}`);
  }
  ok(what, cond, observed) { if (!cond) this.fails.push(`${what} observed ${JSON.stringify(observed)}`); }
}

// ---------- scratch, server, processes ----------
let server, U;
async function startServer() {
  server = createServer((q, r) => r.end("ok"));
  await new Promise((res) => server.listen(0, "127.0.0.1", res));
  U = `http://127.0.0.1:${server.address().port}/`;
}

function scratch() {
  const T = realpathSync(mkdtempSync(join(tmpdir(), "qkbt-t-")));
  const TMP = realpathSync(mkdtempSync(join(tmpdir(), "qkbt-tmp-")));
  const stub = (mode) => {
    const p = join(T, `stub-${mode}.sh`);
    writeFileSync(p, `#!/bin/sh\nexport QK_T='${T}'\nexport QK_STUB='${mode}'\nexec node '${join(FIX, "stub-claude.mjs")}' "$@"\n`);
    chmodSync(p, 0o755);
    return p;
  };
  const cfg = (text) => { const p = join(T, "tools.json"); writeFileSync(p, text); return p; };
  return { T, TMP, STUB3: stub("3"), STUB1: stub("1"), STUBV: stub("V"), cfg, MIXED: `sh '${join(FIX, "mixed.sh")}'` };
}
const cleanup = (sc) => { for (const d of [sc.T, sc.TMP]) rmSync(d, { recursive: true, force: true }); };

function baseEnv(sc, extra = {}) {
  const env = { ...process.env, QK_T: sc.T, TMPDIR: sc.TMP, ...extra };
  for (const k of Object.keys(env)) if (k.startsWith("GIT_")) delete env[k];
  delete env.NODE_OPTIONS;
  if (extra.NODE_OPTIONS) env.NODE_OPTIONS = extra.NODE_OPTIONS;
  return env;
}

// Runs node with args; resolves {status, signal, stdout, stderr, ms, last}. Own process group, killed
// by a watchdog so a hanging run (current code ignoring a limit) becomes a FAIL, not a hang.
function run(args, { env, input = "", watchdog = WATCHDOG_MS } = {}) {
  return new Promise((resolve) => {
    const t0 = Date.now();
    const p = spawn("node", args, { cwd: PLUGIN, env, detached: true });
    let out = "", err = "", dog = false;
    p.stdout.on("data", (d) => (out += d));
    p.stderr.on("data", (d) => (err += d));
    const timer = setTimeout(() => { dog = true; try { process.kill(-p.pid, "SIGKILL"); } catch {} }, watchdog);
    p.on("close", (status, signal) => {
      clearTimeout(timer);
      try { process.kill(-p.pid, "SIGKILL"); } catch {}
      const lines = out.trim().split("\n").filter(Boolean);
      let last = null;
      try { last = JSON.parse(lines[lines.length - 1]); } catch {}
      resolve({ status, signal, stdout: out, stderr: err, ms: Date.now() - t0, last, lines, watchdog: dog });
    });
    p.stdin.on("error", () => {});
    p.stdin.end(input);
  });
}

const BI = (sc, extra, opts = {}) => run([S("breaker-invoke.mjs"), "--contract", C, "--url", U, ...extra], { env: baseEnv(sc, opts.env), watchdog: opts.watchdog });
const blind = (p) => JSON.stringify({ qaProcedure: "q", invariants: [{ id: "INV-1" }], probeCmd: p, systemUrl: U });
const BC = (sc, stub, probe, cfgArgs = [], opts = {}) =>
  run([...(opts.pre ?? []), S("breaker-claude.mjs"), "--claude-bin", stub, ...cfgArgs], { env: baseEnv(sc, opts.env), input: blind(probe), watchdog: opts.watchdog });
const cfgFlag = (sc, text) => ["--config", sc.cfg(text)];
const CFG = (sc, v) => cfgFlag(sc, `{"breaker":{"probeTimeoutMs":${v}}}`);
const reasons = (r) => (r.last?.vectors ?? []).map((v) => v.reason);
const results = (r) => (r.last?.vectors ?? []).map((v) => v.result);
const readLog = (p) => (existsSync(p) ? readFileSync(p, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);
const header = (file) => { const lines = readFileSync(file, "utf8").split("\n"); const end = lines.indexOf("", 1); return lines.slice(1, end < 0 ? lines.length : end).join("\n"); };
const word = (text, w) => new RegExp(`(^|[^0-9A-Za-z])${w}([^0-9A-Za-z]|$)`).test(text);

function criticalRepo() {
  const tmp = realpathSync(mkdtempSync(join(tmpdir(), "qkbt-gate-")));
  const env = { ...process.env }; for (const k of Object.keys(env)) if (k.startsWith("GIT_")) delete env[k];
  const git = (...a) => spawnSync("git", ["-C", tmp, ...a], { encoding: "utf8", env });
  const w = (p, c) => { const d = join(tmp, p); spawnSync("mkdir", ["-p", dirname(d)]); writeFileSync(d, c); };
  git("init", "-q"); git("config", "user.email", "t@t"); git("config", "user.name", "t");
  w(".quality-kernel/tools.json", JSON.stringify({ verify: "node --test x.test.mjs", productionGlobs: ["src/**"] }));
  w(".quality-kernel/critical-surface.json", JSON.stringify({ criticalGlobs: ["**/auth/**"], safeGlobs: ["**/*.md"] }));
  w("x.test.mjs", "import { test } from 'node:test'; import a from 'node:assert'; test('ok', () => a.ok(true));");
  w("src/auth/thing.ts", "export const x = 1;");
  git("add", "-A"); git("commit", "-qm", "base"); const base = git("rev-parse", "HEAD").stdout.trim();
  w("src/auth/thing.ts", "export const x = 2;");
  git("add", "-A"); git("commit", "-qm", "change"); const head = git("rev-parse", "HEAD").stdout.trim();
  return { tmp, base, head };
}
const BG = (sc, repo, extra, opts = {}) =>
  run([S("breaker-gate.mjs"), "--repo", repo.tmp, "--base", repo.base, "--head", repo.head, "--contract", GATE_CONTRACT, "--probe", "true", "--url", U, ...extra],
    { env: baseEnv(sc, { ...MEM_ENV, ...opts.env }), watchdog: opts.watchdog ?? 90_000 });

// ---------- invariants ----------
const INV = {};

INV["INV-BT-1"] = async (c, sc) => {
  let r = await BI(sc, ["--probe", "true", "--timeout-ms", "1000", "--breaker", PASS_THEN_HANG]);
  c.eq("[1000] exit", 2, r.status); c.eq("[1000] stdout", [JSON.stringify({ verdict: "INSTRUMENT-BROKEN", reason: TO(1000) })], r.lines);
  r = await BI(sc, ["--probe", "true", "--timeout-ms", "3000", "--breaker", PASS_AFTER(4)]);
  c.eq("[3000] exit", 2, r.status); c.eq("[3000] stdout", [JSON.stringify({ verdict: "INSTRUMENT-BROKEN", reason: TO(3000) })], r.lines);
};
INV["INV-BT-2"] = async (c, sc) => {
  let r = await BI(sc, ["--probe", "true", "--timeout-ms", "1000", "--breaker", PASS_THEN_HANG]);
  c.ok("[1000] elapsed <= 4000 ms", r.ms <= 4000, r.ms);
  r = await BI(sc, ["--probe", "true", "--timeout-ms", "3000", "--breaker", PASS_AFTER(4)]);
  c.ok("[3000] elapsed <= 6000 ms", r.ms <= 6000, r.ms);
};
INV["INV-BT-3"] = async (c, sc) => {
  for (const [t, n] of [[4, "5000"], [2, "2147483648"], [2, "9007199254740991"]]) {
    const r = await BI(sc, ["--probe", "true", "--timeout-ms", n, "--breaker", PASS_AFTER(t)]);
    c.eq(`[${n}] exit`, 0, r.status); c.eq(`[${n}] verdict`, "BREAKER_PASS", r.last?.verdict);
  }
};
INV["INV-BT-4"] = async (c, sc) => {
  const ran = join(sc.T, "ran");
  const touch = `touch '${ran}'`;
  const cases = ["", "0", "-1", "1.5", "1e3", "+5", "010", "0x10", " 5", "5ms", "abc", "9007199254740992"].map((v) => [JSON.stringify(v), ["--breaker", touch, "--timeout-ms", v]]);
  cases.push(["(flag last)", ["--breaker", touch, "--timeout-ms"]], ["(value --breaker)", ["--timeout-ms", "--breaker", touch]]);
  for (const [label, args] of cases) {
    rmSync(ran, { force: true });
    const r = await BI(sc, ["--probe", "true", ...args]);
    c.eq(`[${label}] exit`, 2, r.status); c.eq(`[${label}] verdict`, "BREAKER_INDETERMINATE", r.last?.verdict);
    c.ok(`[${label}] reason contains --timeout-ms`, String(r.last?.reason).includes("--timeout-ms"), r.last?.reason);
    c.ok(`[${label}] breaker did not run`, !existsSync(ran), "QK_T/ran exists");
  }
  rmSync(ran, { force: true });
  await BI(sc, ["--probe", "true", "--timeout-ms", "5000", "--breaker", `${touch}; echo '{"verdict":"BREAKER_PASS"}'`]);
  c.ok("[positive control] breaker ran", existsSync(ran), "QK_T/ran missing");
};
INV["INV-BT-5"] = async (c, sc) => {
  for (const cmd of ["kill -TERM $$", "kill -9 $$"]) {
    const r = await BI(sc, ["--probe", "true", "--breaker", cmd]);
    c.eq(`[${cmd}] exit`, 2, r.status); c.eq(`[${cmd}] verdict`, "INSTRUMENT-BROKEN", r.last?.verdict);
    c.ok(`[${cmd}] reason starts "breaker could not run:"`, String(r.last?.reason).startsWith("breaker could not run:"), r.last?.reason);
    c.ok(`[${cmd}] reason has no "timed out"`, !String(r.last?.reason).includes("timed out"), r.last?.reason);
  }
};
INV["INV-BT-6"] = async (c, sc) => {
  const r = await BC(sc, sc.STUB3, "sleep 30", CFG(sc, 1000));
  c.eq("exit", 0, r.status); c.eq("verdict", "INSTRUMENT-BROKEN", r.last?.verdict);
  c.eq("results", Array(3).fill("INSTRUMENT-BROKEN"), results(r)); c.eq("reasons", Array(3).fill(PTO(1000)), reasons(r));
  c.ok("elapsed <= 8000 ms", r.ms <= 8000, r.ms);
  const cwdFile = join(sc.T, "author-cwd.txt");
  const cwd = existsSync(cwdFile) ? readFileSync(cwdFile, "utf8") : "";
  c.ok("author ran in TMPDIR/qk-breaker-*", cwd.startsWith(join(sc.TMP, "qk-breaker-")), cwd);
  c.eq("qk-breaker-* left in TMPDIR", [], readdirSync(sc.TMP).filter((f) => f.startsWith("qk-breaker-")));
};
INV["INV-BT-7"] = async (c, sc) => {
  let r = await BC(sc, sc.STUB3, sc.MIXED, CFG(sc, 3000));
  c.eq("[mixed] exit", 0, r.status); c.eq("[mixed] verdict", "INSTRUMENT-BROKEN", r.last?.verdict);
  c.eq("[mixed] vectors[1].reason", PTO(3000), reasons(r)[1]); c.eq("[mixed] results[0,2]", ["HOLDS", "HOLDS"], [results(r)[0], results(r)[2]]);
  r = await BC(sc, sc.STUBV, "sleep 30", CFG(sc, 1000));
  c.eq("[violation] verdict", "INSTRUMENT-BROKEN", r.last?.verdict); c.eq("[violation] vectors[0].result", "VIOLATED", results(r)[0]);
  c.eq("[violation] vectors[1,2].reason", [PTO(1000), PTO(1000)], reasons(r).slice(1));
};
INV["INV-BT-8"] = async (c, sc) => {
  let r = await BC(sc, sc.STUB3, "sleep 2", CFG(sc, 3000));
  c.eq("[3 x sleep 2 under 3000] verdict", "BREAKER_PASS", r.last?.verdict);
  for (const [label, args] of [["CFG(2147483648)", CFG(sc, 2147483648)], ["CFG(9007199254740991)", CFG(sc, "9007199254740991")], ["{}", cfgFlag(sc, "{}")],
    ['{"breaker":{}}', cfgFlag(sc, '{"breaker":{}}')], ["null", cfgFlag(sc, "null")], ["[]", cfgFlag(sc, "[]")], ["5", cfgFlag(sc, "5")], ["no config", []]]) {
    r = await BC(sc, sc.STUB3, "sleep 1", args);
    c.eq(`[${label}] exit`, 0, r.status); c.eq(`[${label}] verdict`, "BREAKER_PASS", r.last?.verdict);
  }
  r = await BC(sc, sc.STUB1, "sleep 30", cfgFlag(sc, '{"breaker":{"probeTimeoutMs":1e3}}'));
  c.eq("[1e3] vectors[0].reason", PTO(1000), reasons(r)[0]);
};
INV["INV-BT-9"] = async (c, sc) => {
  for (const [label, args] of [["no config", []], ['{"breaker":{}}', cfgFlag(sc, '{"breaker":{}}')]]) {
    const r = await BC(sc, sc.STUB1, "sleep 65", args, { watchdog: WATCHDOG_SLOW_MS });
    c.eq(`[${label}] vectors[0].reason`, PTO(60000), reasons(r)[0]);
  }
  const r = await BC(sc, sc.STUB1, "sleep 62", CFG(sc, 70000), { watchdog: WATCHDOG_SLOW_MS });
  c.eq("[CFG(70000), sleep 62] vectors[0].result", "HOLDS", results(r)[0]);
};
INV["INV-BT-10"] = async (c, sc) => {
  const ran = join(sc.T, "claude-ran");
  await BC(sc, sc.STUB3, "true", CFG(sc, 5000));
  c.ok("[positive control] claude stub ran", existsSync(ran), "QK_T/claude-ran missing");
  for (const text of ['{"breaker":null}', '{"breaker":[]}', '{"breaker":5}', '{"breaker":{"probeTimeoutMs":0}}', '{"breaker":{"probeTimeoutMs":-1}}',
    '{"breaker":{"probeTimeoutMs":1.5}}', '{"breaker":{"probeTimeoutMs":"120000"}}', '{"breaker":{"probeTimeoutMs":true}}',
    '{"breaker":{"probeTimeoutMs":null}}', '{"breaker":{"probeTimeoutMs":1e100}}']) {
    rmSync(ran, { force: true });
    const r = await BC(sc, sc.STUB3, "true", cfgFlag(sc, text));
    c.eq(`[${text}] exit`, 2, r.status); c.eq(`[${text}] verdict`, "BREAKER_INDETERMINATE", r.last?.verdict);
    c.ok(`[${text}] reason contains breaker.probeTimeoutMs`, String(r.last?.reason).includes("breaker.probeTimeoutMs"), r.last?.reason);
    c.ok(`[${text}] author session not launched`, !existsSync(ran), "QK_T/claude-ran exists");
  }
};
INV["INV-BT-11"] = async (c, sc) => {
  const bc = (stub, cfgText) => `node '${S("breaker-claude.mjs")}' --claude-bin '${stub}' --config '${sc.cfg(cfgText)}'`;
  let r = await BI(sc, ["--probe", "sleep 30", "--timeout-ms", "98765", "--breaker", bc(sc.STUB3, '{"breaker":{"probeTimeoutMs":1237}}')], { watchdog: 60_000 });
  c.eq("[all] exit", 2, r.status); c.eq("[all] verdict", "INSTRUMENT-BROKEN", r.last?.verdict);
  c.eq("[all] blindInputKeys", BLIND_KEYS, r.last?.blindInputKeys); c.eq("[all] reasons", Array(3).fill(PTO(1237)), reasons(r));
  const stdinFile = join(sc.T, "author-stdin.txt");
  const stdin = existsSync(stdinFile) ? readFileSync(stdinFile, "utf8") : "";
  c.ok("[all] author stdin non-empty with qaProcedure", stdin.includes("qaProcedure"), stdin.slice(0, 80));
  for (const s of ["probeTimeoutMs", "timeout-ms", "1237", "98765"]) c.ok(`[all] author stdin lacks ${s}`, !stdin.includes(s), s);
  rmSync(join(sc.T, "count"), { force: true });
  r = await BI(sc, ["--probe", sc.MIXED, "--breaker", bc(sc.STUB3, '{"breaker":{"probeTimeoutMs":3001}}')], { watchdog: 60_000 });
  c.eq("[mixed] exit", 2, r.status); c.eq("[mixed] verdict", "INSTRUMENT-BROKEN", r.last?.verdict);
  r = await BI(sc, ["--probe", "sleep 21", "--timeout-ms", "3000", "--breaker", bc(sc.STUB1, '{"breaker":{"probeTimeoutMs":60000}}')], { watchdog: 40_000 });
  c.eq("[breaker-claude killed mid-probe] exit", 2, r.status);
  c.eq("[breaker-claude killed mid-probe] stdout", [JSON.stringify({ verdict: "INSTRUMENT-BROKEN", reason: TO(3000) })], r.lines);
  c.ok("[breaker-claude killed mid-probe] ended within 30 s", r.ms <= 30_000, r.ms);
  spawnSync("pkill", ["-f", "sleep 21"]);
};
INV["INV-BT-12"] = async (c) => {
  const hi = header(S("breaker-invoke.mjs")), hc = header(S("breaker-claude.mjs"));
  c.ok("breaker-invoke usage names --timeout-ms", hi.includes("--timeout-ms"), "absent");
  c.ok("breaker-invoke usage names 600000", word(hi, "600000"), "absent");
  c.ok("breaker-claude usage names breaker.probeTimeoutMs", hc.includes("breaker.probeTimeoutMs"), "absent");
  c.ok("breaker-claude usage names 60000", word(hc, "60000"), "absent");
  for (const f of ["breaker-invoke.mjs", "breaker-claude.mjs"]) {
    const m = readFileSync(S(f), "utf8").match(/\b600 ?s\b|600 seconds|600-second|10 minutes/i);
    c.ok(`${f} states no fixed 600 s budget`, !m, m && m[0]);
  }
};
INV["INV-BT-13"] = async (c) => {
  const md = readFileSync(join(PLUGIN, "README.md"), "utf8");
  for (const s of ["--timeout-ms", "breaker.probeTimeoutMs"]) c.ok(`README names ${s}`, md.includes(s), "absent");
  for (const w of ["600000", "60000", "300000"]) c.ok(`README names ${w}`, word(md, w), "absent");
};
const fields = (r) => ({ status: r.status, verdict: r.last?.verdict, reason: r.last?.reason, executed: r.last?.executed,
  vectors: (r.last?.vectors ?? []).map((v) => ({ invariant: v.invariant, result: v.result, reason: v.reason })) });
INV["INV-BT-14"] = async (c) => {
  for (const [label, go] of [["INV-BT-1 command", (sc) => BI(sc, ["--probe", "true", "--timeout-ms", "1000", "--breaker", PASS_THEN_HANG])],
    ["INV-BT-6 command", (sc) => BC(sc, sc.STUB3, "sleep 30", CFG(sc, 1000))]]) {
    const out = [];
    for (let i = 0; i < 2; i++) { const sc = scratch(); try { out.push(fields(await go(sc))); } finally { cleanup(sc); } }
    c.eq(`[${label}] second run equals first`, out[0], out[1]);
  }
};
INV["INV-BT-15"] = async (c) => {
  const files = ["breaker-invoke.test.mjs", "breaker-claude.test.mjs", "vector-breaker.test.mjs", "breaker-gate.test.mjs"].map((f) => join("scripts", f));
  const env = { ...process.env, ...MEM_ENV }; for (const k of Object.keys(env)) if (k.startsWith("GIT_")) delete env[k];
  const t = spawnSync("node", ["--test", ...files], { cwd: PLUGIN, encoding: "utf8", env });
  c.eq("node --test exit", 0, t.status);
  const base = spawnSync("git", ["merge-base", "HEAD", "origin/main"], { cwd: PLUGIN, encoding: "utf8", env }).stdout.trim();
  c.ok("merge-base found", /^[0-9a-f]{40}$/.test(base), base);
  const ns = spawnSync("git", ["diff", "--numstat", base, "--", ...files], { cwd: PLUGIN, encoding: "utf8", env }).stdout.trim();
  const deleting = ns.split("\n").filter(Boolean).filter((l) => l.split("\t")[1] !== "0");
  c.eq("files with deleted lines since merge-base", [], deleting);
};
INV["INV-BT-16"] = async (c, sc) => {
  const log = join(sc.T, "spawn.log");
  const pre = ["--import", REC];
  const breaker = `echo '{"verdict":"BREAKER_PASS"}'`;
  for (const [label, extra, want] of [["no flag", [], 600000], ["--timeout-ms 1234", ["--timeout-ms", "1234"], 1234]]) {
    rmSync(log, { force: true });
    await run([...pre, S("breaker-invoke.mjs"), "--contract", C, "--url", U, "--probe", "true", ...extra, "--breaker", breaker], { env: baseEnv(sc, { QK_SPAWN_LOG: log }) });
    const hits = readLog(log).filter((l) => l.cmd === breaker);
    c.eq(`[breaker-invoke ${label}] timeouts of the breaker spawn`, [want], hits.map((h) => h.timeout));
  }
  for (const [label, args, want] of [["no config", [], 60000], ["CFG(4321)", CFG(sc, 4321), 4321]]) {
    rmSync(log, { force: true });
    await BC(sc, sc.STUB3, "true # qk-probe", args, { pre, env: { QK_SPAWN_LOG: log } });
    const hits = readLog(log).filter((l) => l.cmd === "true # qk-probe");
    c.eq(`[breaker-claude ${label}] timeouts of the probe spawns`, [want, want, want], hits.map((h) => h.timeout));
  }
};
INV["INV-BT-17"] = async (c, sc) => {
  const r = await BI(sc, ["--probe", "true", "--breaker", PASS_AFTER(65)], { watchdog: WATCHDOG_SLOW_MS });
  c.eq("exit", 0, r.status); c.eq("verdict", "BREAKER_PASS", r.last?.verdict);
};
INV["INV-BT-18"] = async (c) => {
  const lines = readFileSync(join(PLUGIN, "CHANGELOG.md"), "utf8").split("\n");
  const nu = lines.findIndex((l) => /^## \[0\.16\.0\] - \d{4}-\d{2}-\d{2}$/.test(l));
  const old = lines.findIndex((l) => l.startsWith("## [0.15.0]"));
  c.ok("0.16.0 heading (YYYY-MM-DD) above 0.15.0", nu >= 0 && nu < old, { nu, old });
};
INV["INV-BT-19"] = async (c) => {
  const p = JSON.parse(readFileSync(join(PLUGIN, ".claude-plugin", "plugin.json"), "utf8"));
  const m = JSON.parse(readFileSync(join(PLUGIN, "..", "..", ".claude-plugin", "marketplace.json"), "utf8"));
  c.eq("plugin.json version", "0.16.0", p.version);
  c.eq("marketplace quality-kernel version", "0.16.0", m.plugins.find((x) => x.name === "quality-kernel")?.version);
};
INV["INV-BT-20"] = async (c, sc) => {
  const log = join(sc.T, "spawn.log");
  for (const [label, extra, n] of [["no flag", [], 600000], ["--timeout-ms 1234", ["--timeout-ms", "1234"], 1234]]) {
    rmSync(log, { force: true });
    const r = await run(["--import", REC, S("breaker-invoke.mjs"), "--contract", C, "--url", U, "--probe", "true", ...extra, "--breaker", "echo hi"],
      { env: baseEnv(sc, { QK_SPAWN_LOG: log, QK_FAKE_TIMEOUT_CMD: "echo hi" }) });
    c.ok(`[breaker-invoke ${label}] fake intercepted`, readLog(log).some((l) => l.faked), "no faked spawn");
    c.eq(`[breaker-invoke ${label}] exit`, 2, r.status);
    c.eq(`[breaker-invoke ${label}] stdout`, [JSON.stringify({ verdict: "INSTRUMENT-BROKEN", reason: TO(n) })], r.lines);
  }
  for (const [label, args, n] of [["no config", [], 60000], ["CFG(4321)", CFG(sc, 4321), 4321]]) {
    rmSync(log, { force: true });
    const r = await BC(sc, sc.STUB3, "true # qk-probe", args, { pre: ["--import", REC], env: { QK_SPAWN_LOG: log, QK_FAKE_TIMEOUT_CMD: "true # qk-probe" } });
    c.ok(`[breaker-claude ${label}] fake intercepted`, readLog(log).some((l) => l.faked), "no faked spawn");
    c.eq(`[breaker-claude ${label}] exit`, 0, r.status); c.eq(`[breaker-claude ${label}] verdict`, "INSTRUMENT-BROKEN", r.last?.verdict);
    c.eq(`[breaker-claude ${label}] reasons`, Array(3).fill(PTO(n)), reasons(r));
  }
};
INV["INV-BT-21"] = async (c, sc) => {
  const repo = criticalRepo();
  try {
    let r = await BG(sc, repo, ["--timeout-ms", "1000", "--breaker", PASS_THEN_HANG]);
    c.eq("[1000] exit", 2, r.status); c.eq("[1000] gate", "breaker-indeterminate", r.last?.gate);
    c.eq("[1000] breaker", { verdict: "INSTRUMENT-BROKEN", reason: TO(1000) }, r.last?.breaker);
    c.ok("[1000] breaker-not-executed record written", existsSync(join(repo.tmp, ".quality-kernel", "breaker-not-executed.json")), "absent");
    r = await BG(sc, repo, ["--timeout-ms", "5000", "--breaker", PASS_AFTER(2)]);
    c.eq("[5000] exit", 0, r.status); c.eq("[5000] gate", "pass", r.last?.gate);
  } finally { rmSync(repo.tmp, { recursive: true, force: true }); }
};
INV["INV-BT-22"] = async (c, sc) => {
  const repo = criticalRepo();
  const log = join(sc.T, "spawn.log"), ran = join(sc.T, "ran");
  try {
    const breaker = PASS_AFTER(0);
    await BG(sc, repo, ["--breaker", breaker], { env: { QK_SPAWN_LOG: log, NODE_OPTIONS: `--import ${REC}` } });
    c.eq("[no flag] timeouts of the breaker spawn", [600000], readLog(log).filter((l) => l.cmd === breaker).map((h) => h.timeout));
    for (const [label, args] of [["--timeout-ms 0", ["--breaker", `touch '${ran}'`, "--timeout-ms", "0"]], ["trailing --timeout-ms", ["--breaker", `touch '${ran}'`, "--timeout-ms"]]]) {
      rmSync(ran, { force: true });
      const r = await BG(sc, repo, args);
      c.eq(`[${label}] exit`, 2, r.status); c.eq(`[${label}] gate`, "breaker-indeterminate", r.last?.gate);
      c.eq(`[${label}] breaker.verdict`, "BREAKER_INDETERMINATE", r.last?.breaker?.verdict);
      c.ok(`[${label}] breaker.reason contains --timeout-ms`, String(r.last?.breaker?.reason).includes("--timeout-ms"), r.last?.breaker?.reason);
      c.ok(`[${label}] breaker did not run`, !existsSync(ran), "QK_T/ran exists");
    }
  } finally { rmSync(repo.tmp, { recursive: true, force: true }); }
};
INV["INV-BT-23"] = async (c, sc) => {
  const long = `node -e 'console.log(JSON.stringify({reason:"a\\nb"+"x".repeat(600)}));process.exit(6)'`;
  for (const [cmd, want, onlyKeys] of [
    [`echo '{"verdict":"BREAKER_PASS","reason":"cfg bad"}'; exit 3`, `${EXITED(3)}; breaker said: cfg bad`, true],
    [`echo 'not json'; echo 'first' >&2; echo 'boom' >&2; exit 4`, `${EXITED(4)}; breaker said: boom`, false],
    ["exit 5", EXITED(5), false],
    [long, `${EXITED(6)}; breaker said: a b${"x".repeat(497)}`, false],
  ]) {
    const r = await BI(sc, ["--probe", "true", "--breaker", cmd]);
    c.eq(`[${cmd.slice(0, 30)}] exit`, 2, r.status); c.eq(`[${cmd.slice(0, 30)}] verdict`, "INSTRUMENT-BROKEN", r.last?.verdict);
    c.eq(`[${cmd.slice(0, 30)}] reason`, want, r.last?.reason);
    if (onlyKeys) c.eq(`[${cmd.slice(0, 30)}] keys`, ["verdict", "reason"], Object.keys(r.last ?? {}));
  }
};
INV["INV-BT-24"] = async (c, sc) => {
  const bc = `node '${S("breaker-claude.mjs")}' --claude-bin '${sc.STUB3}' --config '${sc.cfg('{"breaker":{"probeTimeoutMs":0}}')}'`;
  const r = await BI(sc, ["--probe", "true", "--breaker", bc]);
  c.eq("exit", 2, r.status); c.eq("verdict", "INSTRUMENT-BROKEN", r.last?.verdict);
  c.ok('reason starts "breaker exited 2 — "', String(r.last?.reason).startsWith("breaker exited 2 — "), r.last?.reason);
  c.ok("reason contains breaker.probeTimeoutMs", String(r.last?.reason).includes("breaker.probeTimeoutMs"), r.last?.reason);
};
INV["INV-BT-25"] = async (c) => {
  c.ok("breaker-gate usage names --timeout-ms", header(S("breaker-gate.mjs")).includes("--timeout-ms"), "absent");
  c.ok("commands/develop.md mentions --timeout-ms", readFileSync(join(PLUGIN, "commands", "develop.md"), "utf8").includes("--timeout-ms"), "absent");
};

const SLOW = new Set(["INV-BT-9", "INV-BT-17"]);

// ---------- self-test: the probe's own instruments must be able to go RED ----------
async function selfTest() {
  const c = new Check(); const sc = scratch();
  try {
    const k = new Check(); k.eq("x", 1, 2); c.eq("Check.eq records a FAIL", 1, k.fails.length);
    const r = await run(["-e", "setTimeout(()=>{},60000)"], { env: baseEnv(sc), watchdog: 500 });
    c.ok("watchdog kills a hanging run", r.watchdog && r.ms < 5000, r.ms);
    const log = join(sc.T, "spawn.log");
    await run(["--import", REC, "-e", "require('node:child_process').spawnSync('true',{shell:true,timeout:777})"], { env: baseEnv(sc, { QK_SPAWN_LOG: log }) });
    c.eq("recorder logs a spawnSync timeout", [777], readLog(log).filter((l) => l.cmd === "true").map((l) => l.timeout));
    const f = await run(["--import", REC, "-e", "const r=require('node:child_process').spawnSync('true',{shell:true});console.log(JSON.stringify([r.status,r.signal,r.error&&r.error.code]))"],
      { env: baseEnv(sc, { QK_FAKE_TIMEOUT_CMD: "true" }) });
    c.eq("fake mode returns the timed-out shape", [null, "SIGTERM", "ETIMEDOUT"], f.last);
    const real = await run(["-e", "const r=require('node:child_process').spawnSync('sleep 2',{shell:true,timeout:200});console.log(JSON.stringify([r.status,r.signal,r.error&&r.error.code]))"], { env: baseEnv(sc) });
    c.eq("fake shape equals a real timeout", real.last, f.last);
    const s = await BC(sc, sc.STUB3, "true", []);
    c.eq("stub fixtures + local server give BREAKER_PASS on current code", "BREAKER_PASS", s.last?.verdict);
  } finally { cleanup(sc); }
  return c;
}

// ---------- main ----------
async function main() {
  const argv = process.argv.slice(2);
  const onlyIdx = argv.indexOf("--only");
  const slow = argv.includes("--slow");
  if (argv.includes("--self-test")) {
    await startServer();
    const c = await selfTest(); server.close();
    if (c.fails.length) { for (const f of c.fails) console.log(`FAIL self-test — ${f}`); process.exit(1); }
    console.log("PASS self-test"); process.exit(0);
  }
  let ids = Object.keys(INV);
  if (onlyIdx >= 0) {
    const want = String(argv[onlyIdx + 1] ?? "").split(",").filter(Boolean);
    const bad = want.filter((w) => !INV[w]);
    if (!want.length || bad.length) { console.error(`unknown or missing --only id(s): ${bad.join(", ") || "(none)"}`); process.exit(2); }
    ids = want;
  } else if (!slow) ids = ids.filter((i) => !SLOW.has(i));
  if (onlyIdx >= 0 && !slow && ids.some((i) => SLOW.has(i))) { console.error("slow invariant selected: add --slow"); process.exit(2); }
  await startServer();
  let failed = 0;
  for (const id of ids) {
    const c = new Check(); const sc = scratch();
    try { await INV[id](c, sc); } catch (e) { c.fails.push(`probe crashed: ${e && e.message ? e.message : e}`); } finally { cleanup(sc); }
    if (c.fails.length) { failed++; console.log(`FAIL ${id} — ${c.fails.join(" · ")}`); } else console.log(`PASS ${id}`);
  }
  server.close();
  process.exit(failed ? 1 : 0);
}
main();
