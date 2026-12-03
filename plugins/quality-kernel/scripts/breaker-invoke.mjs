#!/usr/bin/env node
// Blind breaker invoker — M2 (qa-paradigms P5; constitution P3 "independence ≠ another LLM").
// Spec: docs/agentic-harness/spec-m2-plan-qa.v1.md · Plan §5 (the information boundary).
//
// Builds the breaker's input from the CONTRACT ONLY — the QA procedure + the observable invariants +
// a live probe + the system URL — and NOTHING that would collapse independence: never the diff, the
// changed files, the coder's tests, or any agent reasoning. Then it shells to a breaker command
// (in production, the host `pipeline-breaker` agent; in tests, a deterministic stub) and reads a typed
// verdict. Green requires BREAKER_PASS.
//
// Usage: breaker-invoke.mjs --contract <id>.md --probe "<cmd>" --url <systemUrl> --breaker "<cmd>"
//        [--timeout-ms <n>]   whole-run limit on the breaker command, default 600000 (an integer
//                             from 1 to 9007199254740991, decimal digits only; invalid = exit 2)
// Exit:  0 = BREAKER_PASS · 1 = BREAKER_FAIL · 2 = could-not-run (fail-closed)

import { spawnSync } from 'node:child_process';
import { readFileSync, existsSync } from 'node:fs';
import { isMain } from './is-main.mjs';
import { scanSections, emptySectionReason } from './contract-sections.mjs';

const DEFAULT_TIMEOUT_MS = 600000;
// Decimal digits only (no sign, exponent, hex, whitespace), 1 .. Number.MAX_SAFE_INTEGER; else null.
function parseTimeoutMs(text) {
  const n = Number(text);
  return /^[1-9][0-9]*$/.test(text) && Number.isSafeInteger(n) ? n : null;
}
// A non-zero breaker exit carries the breaker's own reason (last stdout line's JSON `reason`, else
// the last stderr line) after the fixed text: one line, at most 500 characters.
function breakerReason(stdout, stderr) {
  const lastLine = (t) => String(t || '').split('\n').map((l) => l.replace(/\r$/, '')).filter((l) => l.trim() !== '').pop();
  let reason;
  try {
    const parsed = JSON.parse(lastLine(stdout));
    if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed) && typeof parsed.reason === 'string' && parsed.reason !== '') reason = parsed.reason;
  } catch { /* not JSON: fall back to stderr */ }
  reason ??= lastLine(stderr);
  return reason ? reason.replace(/\r\n|\r|\n/g, ' ').slice(0, 500) : null;
}

// The ONLY things the breaker may see. Deliberately excludes diff/changed/tests/reasoning (P5).
// Heading/table parsing itself lives in contract-sections.mjs (EARS-H1/H2/H2b/H3/H4/H4b/H5), shared
// with contract-lint.mjs and gstack-breaker.mjs so the two places that read a contract can't drift.
export function buildBlindInput(md, { probeCmd = null, systemUrl = null } = {}) {
  const { qaProcedure, invariants } = scanSections(md);
  return { qaProcedure, invariants, probeCmd, systemUrl };
}

if (isMain(import.meta.url)) {
  const args = process.argv.slice(2);
  let contract = null, probe = null, url = null, breaker = null, timeoutArg = null;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--contract') contract = args[++i];
    else if (args[i] === '--probe') probe = args[++i];
    else if (args[i] === '--url') url = args[++i];
    else if (args[i] === '--breaker') breaker = args[++i];
    else if (args[i] === '--timeout-ms') timeoutArg = args[++i] ?? '';
  }
  const bail = (reason) => { process.stdout.write(JSON.stringify({ verdict: 'BREAKER_INDETERMINATE', reason }) + '\n'); process.exit(2); };
  // EARS-M6 (decided by Adrian 2026-11-08): the breaker PROCESS itself did not run — could not be
  // spawned, produced no exit status, or exited non-zero — is INSTRUMENT-BROKEN, never
  // BREAKER_INDETERMINATE. The gate layer's own record-sync step (EARS-M1/M3) keys the
  // breaker-not-executed record off this exact nested verdict string, so a reader can later tell
  // "the breaker never ran" apart from "it ran and could not decide". Exit code stays 2 either way.
  const instrumentBroken = (reason) => { process.stdout.write(JSON.stringify({ verdict: 'INSTRUMENT-BROKEN', reason }) + '\n'); process.exit(2); };
  const timeoutMs = timeoutArg === null ? DEFAULT_TIMEOUT_MS : parseTimeoutMs(timeoutArg);
  if (timeoutMs === null) bail('--timeout-ms needs an integer from 1 to 9007199254740991 (decimal digits only)');
  const given = (v) => typeof v === 'string' && v.trim() !== '';
  if (!given(contract) || !given(breaker)) bail('need --contract <md> --breaker "<cmd>"');
  // A breaker with no live target is not a breaker: without a probe and a system URL it can only
  // reason about the contract text, yet a BREAKER_PASS would still close the critical path. Both are
  // REQUIRED (P5: the verdict must come from executing against live external state).
  if (!given(probe) || !given(url)) bail('need --probe "<cmd>" and --url <systemUrl>: the breaker verdict must come from executing against the live system');
  if (!existsSync(contract)) bail(`contract not found: ${contract}`);

  const md = readFileSync(contract, 'utf8');
  // Parse the contract once and reuse the result: buildBlindInput's own scanSections(md) call
  // (above) would otherwise re-run the same heading/table scan a second time on every invocation.
  const sections = scanSections(md);
  // EARS-H6: fail closed BEFORE the breaker command ever runs when a required section is empty —
  // an empty blind input is not "the breaker found nothing wrong", it is "the breaker never ran".
  const emptyReason = emptySectionReason(sections);
  if (emptyReason) {
    process.stdout.write(JSON.stringify({ verdict: 'INSTRUMENT-BROKEN', reason: emptyReason }) + '\n');
    process.exit(2);
  }

  const input = { qaProcedure: sections.qaProcedure, invariants: sections.invariants, probeCmd: probe, systemUrl: url };
  const r = spawnSync(breaker, { input: JSON.stringify(input), shell: true, encoding: 'utf8', timeout: timeoutMs });
  if (r.error?.code === 'ETIMEDOUT') instrumentBroken(`breaker timed out after ${timeoutMs} ms; raise with --timeout-ms`);
  if (r.error || r.status === null) instrumentBroken(`breaker could not run: ${r.error ? r.error.message : 'no exit'}`);
  // A breaker that printed BREAKER_PASS but exited non-zero did not complete cleanly; trusting the
  // text over the exit status would let a crashed/killed breaker green the gate. Fail closed.
  if (r.status !== 0) {
    const said = breakerReason(r.stdout, r.stderr);
    instrumentBroken(`breaker exited ${r.status} — a verdict from a failed breaker process is not trusted${said ? `; breaker said: ${said}` : ''}`);
  }
  let verdict;
  try { verdict = JSON.parse((r.stdout || '').trim().split('\n').filter(Boolean).pop()); } catch { bail('breaker produced no JSON verdict'); }
  process.stdout.write(JSON.stringify({ ...verdict, blindInputKeys: Object.keys(input) }) + '\n');
  process.exit(verdict.verdict === 'BREAKER_PASS' ? 0 : verdict.verdict === 'BREAKER_FAIL' ? 1 : 2);
}
