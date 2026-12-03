// Contract-owned fixture (docs/specs/breaker-timeouts/contract.md, $REC). The coder must not edit it.
// Loaded with `node --import <this file>` (or NODE_OPTIONS="--import <this file>"), it wraps every
// process-starting function of node:child_process, logs {"cmd","timeout"} per call to $QK_SPAWN_LOG,
// and, for a spawnSync whose command equals $QK_FAKE_TIMEOUT_CMD, returns Node's timed-out result
// instead of running it (shape OBSERVED from a real timed-out spawnSync on Node v25.8.0).
import cp from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
import { appendFileSync } from "node:fs";

const LOG = process.env.QK_SPAWN_LOG;
const FAKE = process.env.QK_FAKE_TIMEOUT_CMD;
const isArr = Array.isArray;

function describe(name, file, a, b) {
  const args = isArr(a) ? a : [];
  const opts = (isArr(a) ? b : a) || {};
  const shell = name === "exec" || name === "execSync" || opts.shell;
  const cmd = shell && args.length === 0 ? String(file) : [String(file), ...args.map(String)].join(" ");
  return { cmd, timeout: opts.timeout ?? null };
}

for (const name of ["spawnSync", "spawn", "execSync", "exec", "execFileSync", "execFile", "fork"]) {
  const orig = cp[name];
  if (typeof orig !== "function") continue;
  cp[name] = function (file, a, b, ...rest) {
    const d = describe(name, file, a, b);
    if (LOG) appendFileSync(LOG, JSON.stringify({ fn: name, ...d, faked: name === "spawnSync" && FAKE === d.cmd }) + "\n");
    if (name === "spawnSync" && FAKE !== undefined && FAKE === d.cmd) {
      const error = Object.assign(new Error("spawnSync /bin/sh ETIMEDOUT"), { code: "ETIMEDOUT", errno: -60, syscall: "spawnSync /bin/sh" });
      return { pid: 0, output: [null, "", ""], stdout: "", stderr: "", status: null, signal: "SIGTERM", error };
    }
    return orig.call(this, file, a, b, ...rest);
  };
}
syncBuiltinESMExports();
