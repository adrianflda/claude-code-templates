import { test } from 'node:test';
import assert from 'node:assert';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { mkdtempSync, writeFileSync, rmSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { buildBlindInput } from './breaker-invoke.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const cli = join(here, 'breaker-invoke.mjs');
const exampleMd = join(here, 'fixtures', 'm2', 'contracts', 'example.md');
const shapeMd = join(here, 'fixtures', 'qk-breaker-robust-input', 'contracts', 'contract-1045-shape.md');

test('P5 boundary — the blind input contains ONLY contract + probe, never the diff/tests/reasoning', () => {
  const input = buildBlindInput("## Invariants\n| INV-A | d | 1 |\n\n## QA procedure\n- step 1", { probeCmd: 'run', systemUrl: 'http://x' });
  assert.deepStrictEqual(Object.keys(input).sort(), ['invariants', 'probeCmd', 'qaProcedure', 'systemUrl']);
  for (const forbidden of ['diff', 'changed', 'tests', 'reasoning', 'code', 'patch']) {
    assert.ok(!(forbidden in input), `blind input must not contain "${forbidden}"`);
  }
  assert.deepStrictEqual(input.invariants, [{ id: 'INV-A', expected: '1' }]);
});

// a deterministic stub breaker: reads the blind input on stdin, returns a fixed verdict
function stub(verdict) {
  const tmp = mkdtempSync(join(tmpdir(), 'qk-brk-'));
  const p = join(tmp, 'stub.mjs');
  writeFileSync(p, `let s='';process.stdin.on('data',d=>s+=d);process.stdin.on('end',()=>{const i=JSON.parse(s);if('diff'in i||'tests'in i){console.log(JSON.stringify({verdict:'BREAKER_FAIL',reason:'leaked'}));process.exit(0);}console.log(JSON.stringify({verdict:'${verdict}'}));});`);
  return { tmp, cmd: `node ${p}` };
}

test('CLI — a stub breaker returning BREAKER_FAIL -> exit 1', () => {
  const { tmp, cmd } = stub('BREAKER_FAIL');
  try {
    const r = spawnSync('node', [cli, '--contract', exampleMd, '--probe', 'true', '--url', 'http://x', '--breaker', cmd], { encoding: 'utf8' });
    assert.strictEqual(r.status, 1);
  } finally { rmSync(tmp, { recursive: true, force: true }); }
});

test('CLI — a stub breaker returning BREAKER_PASS -> exit 0, and it received no diff', () => {
  const { tmp, cmd } = stub('BREAKER_PASS');
  try {
    const r = spawnSync('node', [cli, '--contract', exampleMd, '--probe', 'true', '--url', 'http://x', '--breaker', cmd], { encoding: 'utf8' });
    assert.strictEqual(r.status, 0);
    assert.deepStrictEqual(JSON.parse(r.stdout.trim().split('\n').pop()).blindInputKeys.sort(), ['invariants', 'probeCmd', 'qaProcedure', 'systemUrl']);
  } finally { rmSync(tmp, { recursive: true, force: true }); }
});

// EARS-M6 (decided by Adrian 2026-11-08): the breaker PROCESS itself did not run — here, the shell
// cannot find the command (exits 127) — so breaker-invoke.mjs must print INSTRUMENT-BROKEN (not
// BREAKER_INDETERMINATE), naming the failure in `reason`. --probe/--url are supplied so the run
// reaches the spawnSync call instead of bailing earlier on the argument-error path (which stays
// BREAKER_INDETERMINATE, asserted separately below).
test('CLI (EARS-M6) — a nonexistent breaker command -> exit 2, verdict INSTRUMENT-BROKEN', () => {
  const r = spawnSync('node', [cli, '--contract', exampleMd, '--probe', 'true', '--url', 'http://x', '--breaker', 'this-cmd-does-not-exist-xyz'], { encoding: 'utf8' });
  const out = JSON.parse(r.stdout.trim());
  assert.strictEqual(r.status, 2);
  assert.strictEqual(out.verdict, 'INSTRUMENT-BROKEN');
  assert.match(out.reason, /breaker exited/);
});

// --- review regression (#25): a breaker with no live target, or a failed process, cannot green ---
test('CLI (RED) — missing --probe/--url fails closed (exit 2) even with a PASSing breaker', () => {
  const { tmp, cmd } = stub('BREAKER_PASS');
  try {
    const r = spawnSync('node', [cli, '--contract', exampleMd, '--breaker', cmd], { encoding: 'utf8' });
    const out = JSON.parse(r.stdout.trim());
    assert.strictEqual(r.status, 2);
    assert.match(out.reason, /--probe/);
    // EARS-M6: an argument error (missing --probe/--url) keeps the old verdict — the breaker
    // command never even gets a chance to run, so this is not "the breaker process did not run".
    assert.strictEqual(out.verdict, 'BREAKER_INDETERMINATE');
  } finally { rmSync(tmp, { recursive: true, force: true }); }
});
// EARS-M6 regression guard: a missing --breaker argument is still an argument error, never the
// "breaker process did not run" case — it must keep BREAKER_INDETERMINATE.
test('CLI (EARS-M6 regression guard) — missing --breaker arg stays BREAKER_INDETERMINATE, exit 2', () => {
  const r = spawnSync('node', [cli, '--contract', exampleMd, '--probe', 'true', '--url', 'http://x'], { encoding: 'utf8' });
  const out = JSON.parse(r.stdout.trim());
  assert.strictEqual(r.status, 2);
  assert.strictEqual(out.verdict, 'BREAKER_INDETERMINATE');
  assert.match(out.reason, /--breaker/);
});
test('CLI (RED, EARS-M6) — a breaker printing BREAKER_PASS but exiting non-zero is INSTRUMENT-BROKEN, not BREAKER_INDETERMINATE', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'qk-brk-'));
  try {
    const p = join(tmp, 'crash.mjs');
    writeFileSync(p, "let s='';process.stdin.on('data',d=>s+=d);process.stdin.on('end',()=>{console.log(JSON.stringify({verdict:'BREAKER_PASS'}));process.exit(3);});");
    const r = spawnSync('node', [cli, '--contract', exampleMd, '--probe', 'true', '--url', 'http://x', '--breaker', `node ${p}`], { encoding: 'utf8' });
    const out = JSON.parse(r.stdout.trim());
    assert.strictEqual(r.status, 2);
    assert.strictEqual(out.verdict, 'INSTRUMENT-BROKEN');
    assert.match(out.reason, /breaker exited 3/);
  } finally { rmSync(tmp, { recursive: true, force: true }); }
});
// EARS-M6, first branch: the breaker process itself never produced an exit status at all — here,
// killed by a signal (status === null, no r.error) — the real shape of a production spawnSync
// ETIMEDOUT/kill. Distinct from the "exited non-zero" branch covered just above.
test('CLI (EARS-M6) — a breaker killed by a signal (status === null) -> exit 2, verdict INSTRUMENT-BROKEN', () => {
  const r = spawnSync('node', [cli, '--contract', exampleMd, '--probe', 'true', '--url', 'http://x', '--breaker', 'kill -9 $$'], { encoding: 'utf8' });
  const out = JSON.parse(r.stdout.trim());
  assert.strictEqual(r.status, 2);
  assert.strictEqual(out.verdict, 'INSTRUMENT-BROKEN');
  assert.match(out.reason, /breaker could not run/);
  assert.doesNotMatch(out.reason, /breaker exited/);
});

// --- EARS-H1/H2/H4/H5 (INV-1/2/3/4, carried major #4): a stub that ECHOES the parsed fields back in
// its verdict JSON, so the assertion is on breaker-invoke.mjs's own observable stdout, never an
// internal import of buildBlindInput. ---
function echoStub() {
  const tmp = mkdtempSync(join(tmpdir(), 'qk-brk-echo-'));
  const p = join(tmp, 'echo.mjs');
  writeFileSync(
    p,
    "let s='';process.stdin.on('data',d=>s+=d);process.stdin.on('end',()=>{const i=JSON.parse(s);" +
      "console.log(JSON.stringify({verdict:(i.qaProcedure&&i.invariants&&i.invariants.length?'BREAKER_PASS':'INSTRUMENT-BROKEN'),qaProcedure:i.qaProcedure,invariants:i.invariants}));});",
  );
  return { tmp, cmd: `node ${p}` };
}

test('EARS-H1 (INV-1) — numbered/parenthetical headings parse: stub observes non-empty qaProcedure/invariants', () => {
  const { tmp, cmd } = echoStub();
  try {
    const r = spawnSync('node', [cli, '--contract', shapeMd, '--probe', 'true', '--url', 'http://example.com', '--breaker', cmd], { encoding: 'utf8' });
    const out = JSON.parse(r.stdout.trim().split('\n').pop());
    assert.strictEqual(out.verdict, 'BREAKER_PASS');
    assert.match(out.qaProcedure, /Navigate to http:\/\/example\.com\/admin\/login\//);
    assert.strictEqual(r.status, 0);
  } finally { rmSync(tmp, { recursive: true, force: true }); }
});

test('EARS-H7 (INV-2) — legacy headings/ids still parse end to end through the CLI', () => {
  const { tmp, cmd } = echoStub();
  try {
    const r = spawnSync('node', [cli, '--contract', exampleMd, '--probe', 'true', '--url', 'http://example.com', '--breaker', cmd], { encoding: 'utf8' });
    const out = JSON.parse(r.stdout.trim().split('\n').pop());
    assert.strictEqual(out.verdict, 'BREAKER_PASS');
    assert.deepStrictEqual(out.invariants, [{ id: 'INV-ADD-1', expected: '5' }, { id: 'INV-ADD-2', expected: '400' }]);
    assert.strictEqual(r.status, 0);
  } finally { rmSync(tmp, { recursive: true, force: true }); }
});

test('EARS-H4 (INV-3/4) — a bold, parenthetical, non-INV- id normalizes, and a piped probe-command cell does not shift "expected"', () => {
  const { tmp, cmd } = echoStub();
  try {
    const r = spawnSync('node', [cli, '--contract', shapeMd, '--probe', 'true', '--url', 'http://example.com', '--breaker', cmd], { encoding: 'utf8' });
    const out = JSON.parse(r.stdout.trim().split('\n').pop());
    const eo6 = out.invariants.find((i) => i.id === 'EO-6');
    assert.ok(eo6, 'EO-6 missing from parsed invariants');
    assert.strictEqual(eo6.expected, 'not yet probeable');
    assert.ok(!/[`|]|jq/.test(eo6.expected), 'expected value leaked a fragment of the probe-command cell');
  } finally { rmSync(tmp, { recursive: true, force: true }); }
});

test('EARS-H2b (INV-12) — a second, genuinely-matching heading never overrides the first (dup.md)', () => {
  const { tmp, cmd } = echoStub();
  const dup = join(tmp, 'dup.md');
  writeFileSync(dup, ['## 6. External Observable Invariants', '| INV-A | d | 1 |', '## 9. Invariants (changelog)', '| INV-Z | changelog-only | 99 |', '## 5. QA procedure', '- do it'].join('\n'));
  try {
    const r = spawnSync('node', [cli, '--contract', dup, '--probe', 'true', '--url', 'http://example.com', '--breaker', cmd], { encoding: 'utf8' });
    const out = JSON.parse(r.stdout.trim().split('\n').pop());
    assert.deepStrictEqual(out.invariants, [{ id: 'INV-A', expected: '1' }]);
    assert.ok(!out.invariants.some((i) => i.id === 'INV-Z'));
  } finally { rmSync(tmp, { recursive: true, force: true }); }
});

// --- EARS-H6 (INV-5/6): an empty QA-procedure / invariants section fails closed BEFORE the breaker
// ever runs, exit 2, verdict INSTRUMENT-BROKEN naming the empty section + headings found. ---
function flagStub(tmp) {
  const flag = join(tmp, 'breaker-invoked.flag');
  return { flag, cmd: `node -e "require('fs').appendFileSync(${JSON.stringify(flag)},'x')"` };
}

test('EARS-H6 (INV-5) — an empty QA-procedure body fails closed, exit 2, breaker never runs', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'qk-brk-h6-'));
  try {
    const shape = readFileSync(shapeMd, 'utf8');
    const blanked = shape.replace(/(## 5\. End-to-end QA procedure[^\n]*\n)[\s\S]*?(\n## 6\.)/, '$1$2');
    const copy = join(tmp, 'blank-qa.md');
    writeFileSync(copy, blanked);
    const { flag, cmd } = flagStub(tmp);
    const r = spawnSync('node', [cli, '--contract', copy, '--probe', 'true', '--url', 'http://example.com', '--breaker', cmd], { encoding: 'utf8' });
    const out = JSON.parse(r.stdout.trim().split('\n').pop());
    assert.strictEqual(r.status, 2);
    assert.strictEqual(out.verdict, 'INSTRUMENT-BROKEN');
    assert.match(out.reason, /qaProcedure/);
    assert.match(out.reason, /## 5\. End-to-end QA procedure/);
    assert.ok(!existsSync(flag), 'the breaker command ran even though the input was empty');
  } finally { rmSync(tmp, { recursive: true, force: true }); }
});

test('EARS-H6 (INV-6) — an empty invariants table fails closed, exit 2, breaker never runs', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'qk-brk-h6b-'));
  try {
    const shape = readFileSync(shapeMd, 'utf8');
    const blanked = shape.replace(/(## 6\. External Observable Invariants\n)[\s\S]*?(\n## 7\.)/, '$1$2');
    const copy = join(tmp, 'blank-inv.md');
    writeFileSync(copy, blanked);
    const { flag, cmd } = flagStub(tmp);
    const r = spawnSync('node', [cli, '--contract', copy, '--probe', 'true', '--url', 'http://example.com', '--breaker', cmd], { encoding: 'utf8' });
    const out = JSON.parse(r.stdout.trim().split('\n').pop());
    assert.strictEqual(r.status, 2);
    assert.strictEqual(out.verdict, 'INSTRUMENT-BROKEN');
    assert.match(out.reason, /invariants/);
    assert.match(out.reason, /## 6\. External Observable Invariants/);
    assert.ok(!existsSync(flag), 'the breaker command ran even though the input was empty');
  } finally { rmSync(tmp, { recursive: true, force: true }); }
});

// --- breaker-timeouts (BT-A*, BT-E4/E5) ---
const invoke = (extra, breakerCmd) => spawnSync('node', [cli, '--contract', exampleMd, '--probe', 'true', '--url', 'http://x', ...extra, '--breaker', breakerCmd], { encoding: 'utf8' });
const lastJson = (r) => JSON.parse(r.stdout.trim().split('\n').filter(Boolean).pop());

test('CLI (BT-A3/A4) — a breaker still running at --timeout-ms is reported as timed out, even after printing BREAKER_PASS', () => {
  const t0 = Date.now();
  const r = invoke(['--timeout-ms', '400'], `echo '{"verdict":"BREAKER_PASS"}'; exec sleep 30`);
  assert.ok(Date.now() - t0 < 5000);
  assert.strictEqual(r.status, 2);
  assert.strictEqual(r.stdout.trim().split('\n').length, 1);
  assert.deepStrictEqual(lastJson(r), { verdict: 'INSTRUMENT-BROKEN', reason: 'breaker timed out after 400 ms; raise with --timeout-ms' });
});

test('CLI (BT-A2) — a breaker that finishes inside --timeout-ms keeps the normal exit mapping', () => {
  const { tmp, cmd } = stub('BREAKER_PASS');
  try { assert.strictEqual(invoke(['--timeout-ms', '20000'], cmd).status, 0); } finally { rmSync(tmp, { recursive: true, force: true }); }
});

test('CLI (BT-A8) — a limit above 2147483647 does not end the breaker early', () => {
  const { tmp, cmd } = stub('BREAKER_PASS');
  try { assert.strictEqual(invoke(['--timeout-ms', '9007199254740991'], cmd).status, 0); } finally { rmSync(tmp, { recursive: true, force: true }); }
});

test('CLI (BT-A6) — a missing or invalid --timeout-ms is BREAKER_INDETERMINATE, exit 2, and the breaker never starts', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'qk-brk-'));
  const marker = join(tmp, 'started');
  try {
    for (const v of ['', '0', '-1', '1.5', '1e3', '+5', '010', '0x10', ' 5', '5ms', 'abc', '9007199254740992', '--breaker']) {
      const r = spawnSync('node', [cli, '--contract', exampleMd, '--probe', 'true', '--url', 'http://x', '--breaker', `touch ${marker}`, '--timeout-ms', v], { encoding: 'utf8' });
      assert.strictEqual(r.status, 2, JSON.stringify(v));
      const out = lastJson(r);
      assert.strictEqual(out.verdict, 'BREAKER_INDETERMINATE', JSON.stringify(v));
      assert.match(out.reason, /--timeout-ms/);
    }
    const last = spawnSync('node', [cli, '--contract', exampleMd, '--probe', 'true', '--url', 'http://x', '--breaker', `touch ${marker}`, '--timeout-ms'], { encoding: 'utf8' });
    assert.strictEqual(last.status, 2);
    assert.match(lastJson(last).reason, /--timeout-ms/);
    // precedence over another usage error (missing --breaker)
    const prec = spawnSync('node', [cli, '--contract', exampleMd, '--timeout-ms', '0'], { encoding: 'utf8' });
    assert.match(lastJson(prec).reason, /--timeout-ms/);
    assert.ok(!existsSync(marker), 'the breaker command was started');
  } finally { rmSync(tmp, { recursive: true, force: true }); }
});

test('CLI (BT-A7) — a breaker that kills itself keeps `could not run`, never `timed out`', () => {
  const out = lastJson(invoke(['--timeout-ms', '20000'], 'kill -TERM $$'));
  assert.match(out.reason, /^breaker could not run:/);
  assert.doesNotMatch(out.reason, /timed out/);
});

test('CLI (BT-E4/E5) — a failed breaker`s own reason is appended after the exit text and nothing else is taken from it', () => {
  const prefix = 'breaker exited 2 — a verdict from a failed breaker process is not trusted';
  let r = invoke([], `echo '{"verdict":"BREAKER_PASS","extra":1}'; echo '{"verdict":"BREAKER_INDETERMINATE","reason":"bad probeTimeoutMs"}'; exit 2`);
  assert.deepStrictEqual(lastJson(r), { verdict: 'INSTRUMENT-BROKEN', reason: `${prefix}; breaker said: bad probeTimeoutMs` });
  r = invoke([], `echo '{"verdict":"BREAKER_PASS"}'; exit 2`);
  assert.deepStrictEqual(lastJson(r), { verdict: 'INSTRUMENT-BROKEN', reason: prefix });
  assert.strictEqual(r.status, 2);
  r = invoke([], `echo first >&2; printf 'last\\nline' >&2; exit 3`);
  assert.strictEqual(lastJson(r).reason, 'breaker exited 3 — a verdict from a failed breaker process is not trusted; breaker said: line');
  r = invoke([], `exit 3`);
  assert.strictEqual(lastJson(r).reason, 'breaker exited 3 — a verdict from a failed breaker process is not trusted');
  r = invoke([], `echo '{"reason":"${'x'.repeat(600)}"}'; exit 4`);
  assert.strictEqual(lastJson(r).reason.slice(prefix.length - 1).split('breaker said: ')[1].length, 500);
  r = invoke([], `printf '%s\\n' '{"reason":"a\\nb"}'; exit 4`);
  assert.match(lastJson(r).reason, /breaker said: a b$/);
});

// --- breaker-timeouts review: the limit actually handed to spawnSync (recorded via the contract's spawn-recorder) ---
const recorder = join(here, '..', 'docs', 'specs', 'breaker-timeouts', 'fixtures', 'spawn-recorder.mjs');
function recordedBreakerTimeout(extra) {
  const dir = mkdtempSync(join(tmpdir(), 'qk-rec-'));
  const log = join(dir, 'spawn.log');
  try {
    spawnSync('node', ['--import', recorder, cli, '--contract', exampleMd, '--probe', 'true', '--url', 'http://x', ...extra, '--breaker', 'echo qk-recorded'],
      { encoding: 'utf8', env: { ...process.env, QK_SPAWN_LOG: log } });
    const calls = readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    return calls.find((c) => c.fn === 'spawnSync' && c.cmd === 'echo qk-recorded').timeout;
  } finally { rmSync(dir, { recursive: true, force: true }); }
}
test('CLI (BT-A1) — without --timeout-ms the breaker command gets a limit of exactly 600000 ms', () => {
  assert.strictEqual(recordedBreakerTimeout([]), 600000);
});
test('CLI (BT-A2) — --timeout-ms N hands exactly N ms to the breaker command', () => {
  assert.strictEqual(recordedBreakerTimeout(['--timeout-ms', '12345']), 12345);
});
test('CLI (BT-E4) — a stderr fallback reason is used when stdout has no reason, and a CRLF in a reason becomes spaces', () => {
  let r = invoke([], `echo '{"verdict":"BREAKER_PASS"}'; echo boom >&2; exit 3`);
  assert.strictEqual(lastJson(r).reason, 'breaker exited 3 — a verdict from a failed breaker process is not trusted; breaker said: boom');
  r = invoke([], `printf '%s\\n' '{"reason":"a\\r\\nb"}'; exit 4`);
  assert.match(lastJson(r).reason, /breaker said: a  ?b$/);
  assert.doesNotMatch(lastJson(r).reason, /[\r\n]/);
});
