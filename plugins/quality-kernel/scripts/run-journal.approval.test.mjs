import './hermetic-git.mjs';
import { test, after } from 'node:test';
import assert from 'node:assert';
import { spawnSync } from 'node:child_process';
import { chmodSync, cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, truncateSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { APPROVAL_TS, CHECK, CHECK_FILE, approvalOver, fakeHome, humanPromptLine, projectsRoot, transcriptPath, approvalEnv, writeGateConfig } from './run-journal/test-fixture.mjs';

// Contract: docs/agentic-harness/spec-verifiable-approval.v1.md (§3 data and interface, §4 VA-01..VA-12,
// §5 Gherkin, External Observable Invariants INV-VA-1..11) and its resolutions file
// (spec-verifiable-approval.v1.resolutions.md, "R<n>" below). Scenario titles are the Gherkin's verbatim;
// expected values (hashes, reasons, exit codes, divergence shapes) are copied from the contract, never
// computed by the code under test. HOME and CLAUDE_CODE_SESSION_ID are set only in the env object of the
// spawned CLI; every HOME is a temporary directory.
const here = dirname(fileURLToPath(import.meta.url));
const CLI = join(here, 'run-journal.mjs');
const DEVELOP = join(here, '..', 'commands', 'develop.md');
const RUN = '0123456789abcdef';
const CODE = '8e5b4f65';
const PLAN_HASH = '8e5b4f657cba9721d16f2b260fcba0f8e16c3effed9a399684049be0bad2e77d';
const DESIGN_SHA = 'a67f40f22dbb4093323c90265661f90b4aa46ff80b63fc798c923db900edd0c9';
const PLAN_SHA = '310c3b1f10b8964468e6710b4f9eebc5024dc0ceb6c6f0713ba13bfdec23f629';
const EXPECTED_APPROVAL = {
  quote: 'apruebo 8e5b4f65', ts: '2026-12-22T10:00:00.000Z', code: '8e5b4f65', transcript: 'proj/s1.jsonl',
  files: [{ path: 'design.md', sha256: DESIGN_SHA }, { path: 'plan.md', sha256: PLAN_SHA }], plan_hash: PLAN_HASH,
};
const ROOT = process.getuid?.() === 0; // mode 000 does not stop root from reading
const dirs = [];
after(() => { for (const d of dirs) { try { chmodSync(d, 0o700); } catch { /* gone */ } rmSync(d, { recursive: true, force: true }); } });
const tmp = (p) => { const d = realpathSync(mkdtempSync(join(tmpdir(), p))); dirs.push(d); return d; };

// Background: a temporary HOME, CLAUDE_CODE_SESSION_ID "s1" and an org folder with repo "app" and its
// gate config; plan.md "plan v1\n", design.md "design v1\n"; the transcript holds "apruebo 8e5b4f65".
function bg() {
  const org = tmp('qk-va-org-');
  const app = join(org, 'app'); mkdirSync(app);
  const g = (...a) => spawnSync('git', ['-C', app, ...a], { encoding: 'utf8' });
  g('init', '-q', '-b', 'main'); g('config', 'user.email', 't@t'); g('config', 'user.name', 't');
  writeFileSync(join(app, CHECK_FILE), CHECK); g('add', '-A'); g('commit', '-qm', 'init');
  writeGateConfig(org, ['app']);
  writeFileSync(join(org, 'plan.md'), 'plan v1\n');
  writeFileSync(join(org, 'design.md'), 'design v1\n');
  const home = fakeHome([humanPromptLine(`apruebo ${CODE}`)]); dirs.push(home);
  return { org, app, home, env: approvalEnv(home), base: g('rev-parse', 'HEAD').stdout.trim(), P: transcriptPath(home) };
}
const envOf = (f, over = {}) => {
  const e = { ...process.env, ...f.env, ...over };
  for (const k of Object.keys(e)) if (e[k] === undefined) delete e[k];
  return e;
};
const cli = (f, args, over) => spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8', timeout: 30000, env: envOf(f, over) });
const out = (r) => JSON.parse(r.stdout);
const approve = (f, files = ['plan.md', 'design.md'], over) => cli(f, ['approve', '--org', f.org, ...files.flatMap((p) => ['--file', p])], over);
// The approval `approve` prints, asserting that it printed one.
const approved = (f) => { const r = approve(f); assert.strictEqual(r.status, 0, r.stdout + r.stderr); return out(r).approval; };
const record = (f, approval) => ({ v: 1, type: 'run_started', run_id: RUN, plan_ref: 'plan.md', repos: [{ name: 'app', base_sha: f.base }], ...(approval === undefined ? {} : { approval }) });
const goodRecord = (f) => record(f, approvalOver(f.org, ['plan.md', 'design.md']));
const append = (f, seq, rec, over) => cli(f, ['append', '--org', f.org, '--run', RUN, '--expect-seq', String(seq), '--record', typeof rec === 'string' ? rec : JSON.stringify(rec)], over);
const resume = (f, over) => cli(f, ['resume', '--org', f.org, '--run', RUN], over);
const runDir = (f) => join(f.org, '.quality-kernel', 'runs', RUN);
const journal = (f) => join(runDir(f), 'journal.jsonl');
const lines = (f, ...ls) => writeFileSync(f.P, ls.map((l) => `${l}\n`).join(''));
const prompt = (text, ts, extra) => humanPromptLine(text, ts, extra);
const AT = (hhmm, s = '00') => `2026-12-22T${hhmm}:${s}.000Z`;
// A journal written directly (append would refuse it): line 1 is `rec`.
const plantJournal = (f, rec) => { mkdirSync(runDir(f), { recursive: true }); writeFileSync(journal(f), `${typeof rec === 'string' ? rec : JSON.stringify(rec)}\n`); };
const editJournalLine1 = (f, edit) => {
  const [first, ...rest] = readFileSync(journal(f), 'utf8').split('\n');
  writeFileSync(journal(f), [JSON.stringify(edit(JSON.parse(first))), ...rest].join('\n'));
};
const expectReason = (r, exit, reason, msg) => {
  assert.strictEqual(r.status, exit, `${msg}: ${r.stdout}${r.stderr}`);
  if (reason) assert.strictEqual(out(r).reason, reason, `${msg}: ${r.stdout}`);
};

// ---- Scenario: approve finds the typed approval (VA-01) ----

test('approve finds the typed approval', () => {
  const f = bg();
  const r = approve(f);
  assert.strictEqual(r.status, 0, r.stdout + r.stderr);
  assert.deepStrictEqual(out(r), { ok: true, approval: EXPECTED_APPROVAL });
  assert.strictEqual(r.stdout, `${JSON.stringify({ ok: true, approval: EXPECTED_APPROVAL })}\n`, 'field order is the §3.1 order');
});

// ---- Scenario Outline: approve accepts only an approving human prompt (VA-02, VA-03) ----

const base = { type: 'user', origin: { kind: 'human' }, timestamp: APPROVAL_TS };
const raw = (o) => JSON.stringify(o);
const PROMPT_ROWS = [
  ['a human prompt "Sí, apruebo el plan 8e5b4f65."', [prompt('Sí, apruebo el plan 8e5b4f65.')], 0, '', 'Sí, apruebo el plan 8e5b4f65.'], // EXEMPT-ES: Spanish approval words are product data
  ['a human prompt "ok dale 8e5b4f65" with no origin field', [raw({ type: 'user', timestamp: APPROVAL_TS, message: { role: 'user', content: 'ok dale 8e5b4f65' } })], 0, '', 'ok dale 8e5b4f65'],
  ['a human prompt "apruebo 36c741a1"', [prompt('apruebo 36c741a1')], 2, 'quote_not_found'],
  ['a human prompt "8e5b4f65"', [prompt('8e5b4f65')], 2, 'not_approving'],
  ['a human prompt "apruebo 8e5b4f65?"', [prompt('apruebo 8e5b4f65?')], 2, 'not_approving'],
  ['a human prompt "no apruebo 8e5b4f65"', [prompt('no apruebo 8e5b4f65')], 2, 'not_approving'],
  ['a human prompt "si 8e5b4f65 pero cambia el diseno"', [prompt('si 8e5b4f65 pero cambia el diseno')], 2, 'not_approving'], // EXEMPT-ES: Spanish approval words are product data
  ['an "assistant" entry "apruebo 8e5b4f65"', [raw({ type: 'assistant', timestamp: APPROVAL_TS, message: { role: 'assistant', content: 'apruebo 8e5b4f65' } })], 2, 'quote_not_found'],
  ['a user entry "apruebo 8e5b4f65" whose content has a tool_result', [raw({ ...base, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'x', content: 'apruebo 8e5b4f65' }, { type: 'text', text: 'apruebo 8e5b4f65' }] } })], 2, 'quote_not_found'],
  ['a user entry "apruebo 8e5b4f65" with toolUseID null', [prompt('apruebo 8e5b4f65', APPROVAL_TS, { toolUseID: null })], 2, 'quote_not_found'],
  ['a user entry "apruebo 8e5b4f65" with isMeta true', [prompt('apruebo 8e5b4f65', APPROVAL_TS, { isMeta: true })], 2, 'quote_not_found'],
  ['a user entry "apruebo 8e5b4f65" with origin kind "peer"', [prompt('apruebo 8e5b4f65', APPROVAL_TS, { origin: { kind: 'peer' } })], 2, 'quote_not_found'],
  ['human prompts "apruebo 8e5b4f65", then "no apruebo 8e5b4f65"', [prompt('apruebo 8e5b4f65'), prompt('no apruebo 8e5b4f65', AT('10:01'))], 2, 'not_approving'],
  ['"no apruebo 8e5b4f65" at 10:05, then "apruebo 8e5b4f65" at 10:00', [prompt('no apruebo 8e5b4f65', AT('10:05')), prompt('apruebo 8e5b4f65', AT('10:00'))], 0, '', 'apruebo 8e5b4f65', AT('10:00')],
  ['"apruebo 8e5b4f65", then "no apruebo 8e5b4f65", both at 10:00', [prompt('apruebo 8e5b4f65'), prompt('no apruebo 8e5b4f65')], 2, 'not_approving'],
  ['a human prompt "¡dale 8e5b4f65"', [prompt('¡dale 8e5b4f65')], 0, '', '¡dale 8e5b4f65'], // EXEMPT-ES: Spanish approval words are product data
  // VA-02 "the latest human prompt that carries the code": a later prompt without the code is not it.
  ['"apruebo 8e5b4f65" at 10:00, then "now add login" at 10:05', [prompt('apruebo 8e5b4f65'), prompt('now add login', AT('10:05'))], 0, '', 'apruebo 8e5b4f65'],
];
for (const [name, ls, exit, reason, quote, ts = APPROVAL_TS] of PROMPT_ROWS) {
  test(`approve accepts only an approving human prompt: ${name}`, () => {
    const f = bg();
    lines(f, ...ls);
    const r = approve(f);
    expectReason(r, exit, reason, name);
    if (exit === 0) {
      assert.strictEqual(out(r).reason, undefined);
      assert.deepStrictEqual(out(r).approval, { ...EXPECTED_APPROVAL, quote, ts });
    } else assert.strictEqual(out(r).ok, false);
  });
}

// VA-03 §3.3: the rest of the human-prompt rules, each against a positive control in the same transcript shape.
test('VA-03 §3.3: sidechain, compact summary, tool metadata, a "<" text and a bad timestamp are not human prompts', () => {
  const f = bg();
  const notHuman = {
    isSidechain: prompt('apruebo 8e5b4f65', APPROVAL_TS, { isSidechain: true }),
    isCompactSummary: prompt('apruebo 8e5b4f65', APPROVAL_TS, { isCompactSummary: true }),
    toolUseResult: prompt('apruebo 8e5b4f65', APPROVAL_TS, { toolUseResult: 'x' }),
    sourceToolUseID: prompt('apruebo 8e5b4f65', APPROVAL_TS, { sourceToolUseID: 'x' }),
    angle: prompt('<command-name>apruebo 8e5b4f65', APPROVAL_TS),
    badTs: prompt('apruebo 8e5b4f65', 'not a date'),
    noText: raw({ ...base, message: { role: 'user', content: [{ type: 'image' }] } }),
  };
  for (const [name, line] of Object.entries(notHuman)) {
    lines(f, line);
    expectReason(approve(f), 2, 'quote_not_found', name);
  }
  // Positive controls: blank and non-JSON lines are skipped; an array's text elements are joined by "\n";
  // a falsy isMeta / origin, and a non-UTC timestamp normalised to toISOString.
  lines(f, '', 'not json', raw({ ...base, isMeta: false, origin: null, timestamp: '2026-12-22T11:00:00+01:00', message: { role: 'user', content: [{ type: 'text', text: 'apruebo' }, { type: 'text', text: '8e5b4f65' }] } }));
  const r = approve(f);
  assert.strictEqual(r.status, 0, r.stdout);
  assert.strictEqual(out(r).approval.quote, 'apruebo\n8e5b4f65');
  assert.strictEqual(out(r).approval.ts, '2026-12-22T10:00:00.000Z');
});

test('VA-03 §3.4: only approval words and fillers may surround the one code token', () => {
  const f = bg();
  const cases = {
    'APRUEBO 8E5B4F65': 0, 'Adelante, el diseño 8e5b4f65': 0, 'yes, approve it: 8e5b4f65!': 0, // EXEMPT-ES: Spanish approval words are product data
    'apruebo 8e5b4f65 8e5b4f65': 2, 'apruebo ¿8e5b4f65': 2, 'apruebo el plan 8e5b4f65 mañana': 2, 'el plan 8e5b4f65': 2, // EXEMPT-ES: Spanish approval words are product data
  };
  for (const [text, exit] of Object.entries(cases)) {
    lines(f, prompt(text));
    expectReason(approve(f), exit, exit ? 'not_approving' : '', text);
  }
});

// ---- Scenario Outline: approve needs one real transcript and sound files (VA-02) ----

const outside = () => { const d = tmp('qk-va-out-'); writeFileSync(join(d, 's1.jsonl'), `${prompt('apruebo 8e5b4f65')}\n`); return d; };
const SETUP_ROWS = [
  ['CLAUDE_CODE_SESSION_ID is "../s1"', (f) => ({ CLAUDE_CODE_SESSION_ID: '../s1' }), ['plan.md'], 'session_env'],
  ['the transcript is deleted', (f) => { rmSync(f.P); }, ['plan.md'], 'transcript_missing'],
  ['the projects root is deleted', (f) => { rmSync(projectsRoot(f.home), { recursive: true }); }, ['plan.md'], 'transcript_missing'],
  ['a copy of the transcript exists at "other/s1.jsonl"', (f) => { mkdirSync(join(projectsRoot(f.home), 'other')); cpSync(f.P, join(projectsRoot(f.home), 'other', 's1.jsonl')); }, ['plan.md'], 'transcript_ambiguous'],
  ['the transcript is a symlink to a file outside HOME', (f) => { rmSync(f.P); symlinkSync(join(outside(), 's1.jsonl'), f.P); }, ['plan.md'], 'transcript_path'],
  ['nothing else', () => {}, ['plan.md', 'plan.md'], 'file_path'],
  ['nothing else', () => {}, ['../plan.md'], 'file_path'],
];
for (const [setup, act, files, reason] of SETUP_ROWS) {
  test(`approve needs one real transcript and sound files: ${setup} / ${files.join(' ')}`, () => {
    const f = bg();
    const over = act(f) || {};
    expectReason(approve(f, files, over), 2, reason, setup);
  });
}

test('VA-02 §3.6 checks 3, 4, 7, 8 at approve: missing, symlinked or unreadable files; bad HOME; symlinked slug dir', () => {
  const f = bg();
  expectReason(approve(f, ['nope.md']), 2, 'file_path', 'missing file');
  expectReason(approve(f, []), 2, 'file_path', 'no --file at all');
  mkdirSync(join(f.org, 'sub'));
  expectReason(approve(f, ['sub']), 2, 'file_path', 'a directory is not a regular file');
  symlinkSync(join(f.org, 'design.md'), join(f.org, 'link.md'));
  expectReason(approve(f, ['plan.md', 'link.md']), 2, 'file_path', 'a symlinked file');
  symlinkSync(join(f.org, 'sub'), join(f.org, 'sublink')); writeFileSync(join(f.org, 'sub', 'x.md'), 'x');
  expectReason(approve(f, ['sublink/x.md']), 2, 'file_path', 'a symlinked directory component');
  expectReason(approve(f, ['plan.md'], { HOME: undefined }), 2, 'session_env', 'HOME unset');
  expectReason(approve(f, ['plan.md'], { HOME: '' }), 2, 'session_env', 'HOME empty');
  expectReason(approve(f, ['plan.md'], { HOME: 'rel/home' }), 2, 'session_env', 'HOME relative');
  expectReason(approve(f, ['plan.md'], { CLAUDE_CODE_SESSION_ID: undefined }), 2, 'session_env', 'session id unset');
  expectReason(approve(f, ['plan.md'], { CLAUDE_CODE_SESSION_ID: 'x'.repeat(129) }), 2, 'session_env', 'session id too long');
  const real = join(outside());
  rmSync(join(projectsRoot(f.home), 'proj'), { recursive: true });
  symlinkSync(real, join(projectsRoot(f.home), 'proj'));
  expectReason(approve(f), 2, 'transcript_path', 'a symlinked slug directory');
});

test('VA-02 §3.6 check 4 at approve: an approved file that exists but cannot be read is file_unreadable', { skip: ROOT && 'root reads mode 000 files' }, () => {
  const f = bg();
  chmodSync(join(f.org, 'design.md'), 0o000);
  try { expectReason(approve(f), 2, 'file_unreadable', 'mode 000'); } finally { chmodSync(join(f.org, 'design.md'), 0o644); }
});

test('VA-02 §3.6 check 11 at approve: an unreadable transcript is transcript_unreadable', { skip: ROOT && 'root reads mode 000 files' }, () => {
  const f = bg();
  chmodSync(f.P, 0o000);
  try { expectReason(approve(f), 2, 'transcript_unreadable', 'mode 000'); } finally { chmodSync(f.P, 0o600); }
});

test('VA-02 §3.6 check 11 at approve: a projects root that cannot be listed is transcript_unreadable', { skip: ROOT && 'root reads mode 000 files' }, () => {
  const f = bg();
  chmodSync(projectsRoot(f.home), 0o000);
  try { expectReason(approve(f), 2, 'transcript_unreadable', 'mode 000 projects root'); } finally { chmodSync(projectsRoot(f.home), 0o700); }
});

test('R2: approve checks files, then the environment, then the transcript, then the prompt, then its length', () => {
  const f = bg();
  const long = `apruebo ${CODE}${' ok'.repeat(200)}`;
  lines(f, prompt(long));
  expectReason(approve(f), 2, 'shape', 'an approving prompt over 500 characters');
  expectReason(approve(f, ['../plan.md']), 2, 'file_path', 'bad files are reported before the long quote');
  expectReason(approve(f, ['../plan.md'], { CLAUDE_CODE_SESSION_ID: '../s1' }), 2, 'file_path', 'files before session_env');
  rmSync(f.P);
  expectReason(approve(f, ['plan.md', 'design.md'], { CLAUDE_CODE_SESSION_ID: '../s1' }), 2, 'session_env', 'session_env before transcript_missing');
  lines(f, prompt(`apruebo ${CODE}${' ok'.repeat(161)} `)); // 16 + 483 + 1 = 500
  assert.strictEqual(approve(f).status, 0, 'exactly 500 characters is accepted');
});

test('R14: a slug directory whose name starts with "." is searched too (ambiguity fails closed)', () => {
  const f = bg();
  mkdirSync(join(projectsRoot(f.home), '.hidden'));
  cpSync(f.P, join(projectsRoot(f.home), '.hidden', 's1.jsonl'));
  expectReason(approve(f), 2, 'transcript_ambiguous', 'dot directory');
});

// ---- Scenario: a valid approval starts the run (VA-04) ----

test('a valid approval starts the run', () => {
  const f = bg();
  const rec = record(f, approved(f));
  const r = append(f, 0, rec);
  assert.strictEqual(r.status, 0, r.stdout);
  assert.strictEqual(readFileSync(journal(f), 'utf8'), `${JSON.stringify(rec)}\n`, 'VA-04: written byte-for-byte as given, 1 record');
});

// ---- Scenario Outline: append re-verifies the approval (VA-05) ----

const otherHash = `36c741a1${PLAN_HASH.slice(8)}`;
const APPEND_ROWS = [
  ['the approval field removed', (f, rec) => { delete rec.approval; }, 'missing'],
  ['"design.md" rewritten to "design v2\\n"', (f) => { writeFileSync(join(f.org, 'design.md'), 'design v2\n'); }, 'file_hash'],
  ['plan_hash and code changed to 36c741a1b880...', (f, rec) => { rec.approval.plan_hash = otherHash; rec.approval.code = '36c741a1'; }, 'plan_hash'],
  ['ts moved one second later', (f, rec) => { rec.approval.ts = '2026-12-22T10:00:01.000Z'; }, 'quote_not_found'],
  ['a later human prompt "no apruebo 8e5b4f65"', (f) => { lines(f, prompt('apruebo 8e5b4f65'), prompt('no apruebo 8e5b4f65', AT('10:02'))); }, 'revoked'],
  ['"no apruebo 8e5b4f65" on the next line, same ts', (f) => { lines(f, prompt('apruebo 8e5b4f65'), prompt('no apruebo 8e5b4f65')); }, 'revoked'],
];
for (const [change, act, reason] of APPEND_ROWS) {
  test(`append re-verifies the approval: ${change}`, () => {
    const f = bg();
    const rec = record(f, approved(f));
    act(f, rec);
    expectReason(append(f, 0, rec), 2, reason, change);
    assert.strictEqual(existsSync(runDir(f)), false, 'no run directory exists');
  });
}

// Review majors 8 and 3/9 (R8, R3): check 12 and check 8 at append; the reference line of check 14.
const APPEND_EXTRA = [
  ['R8: the quote and the transcript prompt are both "no apruebo 8e5b4f65"', (f, rec) => { lines(f, prompt('no apruebo 8e5b4f65')); rec.approval.quote = 'no apruebo 8e5b4f65'; }, 'not_approving'],
  ['R8: the recorded slug directory is a symlink', (f) => { const d = outside(); rmSync(join(projectsRoot(f.home), 'proj'), { recursive: true }); symlinkSync(d, join(projectsRoot(f.home), 'proj')); }, 'transcript_path'],
  ['R8: the recorded transcript is a symlink', (f) => { rmSync(f.P); symlinkSync(join(outside(), 's1.jsonl'), f.P); }, 'transcript_path'],
  ['R3: "apruebo"@ts, "no apruebo", then "apruebo"@ts again (the first matching line is the reference)', (f) => { lines(f, prompt('apruebo 8e5b4f65'), prompt('no apruebo 8e5b4f65', AT('10:01')), prompt('apruebo 8e5b4f65')); }, 'revoked'],
  ['check 9: the transcript is deleted', (f) => { rmSync(f.P); }, 'transcript_missing'],
  ['check 9: the slug directory is deleted', (f) => { rmSync(join(projectsRoot(f.home), 'proj'), { recursive: true }); }, 'transcript_missing'],
  ['check 7: HOME unset', () => ({ HOME: undefined }), 'session_env'],
  ['check 7: HOME relative', () => ({ HOME: 'home' }), 'session_env'],
  ['check 3: an approved file was deleted', (f) => { rmSync(join(f.org, 'design.md')); }, 'file_path'],
  ['check 3: an approved file is now a symlink', (f) => { const d = tmp('qk-va-cp-'); cpSync(join(f.org, 'design.md'), join(d, 'design.md')); rmSync(join(f.org, 'design.md')); symlinkSync(join(d, 'design.md'), join(f.org, 'design.md')); }, 'file_path'],
  ['check 2: quote over 500 characters', (f, rec) => { rec.approval.quote = 'x'.repeat(501); }, 'shape'],
  ['check 2: quote empty', (f, rec) => { rec.approval.quote = ''; }, 'shape'],
  ['check 2: ts without milliseconds', (f, rec) => { rec.approval.ts = '2026-12-22T10:00:00Z'; }, 'shape'],
  ['check 2: ts not a calendar instant', (f, rec) => { rec.approval.ts = '2026-02-30T10:00:00.000Z'; }, 'shape'],
  ['check 2: ts with month 13 (matches the pattern, not a date)', (f, rec) => { rec.approval.ts = '2026-13-01T00:00:00.000Z'; }, 'shape'],
  ['check 2: ts with hour 25 (matches the pattern, not a date)', (f, rec) => { rec.approval.ts = '2026-12-22T25:00:00.000Z'; }, 'shape'],
  ['check 2: code is not the first 8 characters of plan_hash', (f, rec) => { rec.approval.code = '00000000'; }, 'shape'],
  ['check 2: plan_hash upper case', (f, rec) => { rec.approval.plan_hash = rec.approval.plan_hash.toUpperCase(); rec.approval.code = rec.approval.code.toUpperCase(); }, 'shape'],
  ['check 2: an extra approval field', (f, rec) => { rec.approval.extra = 1; }, 'shape'],
  ['check 2: a missing approval field', (f, rec) => { delete rec.approval.transcript; }, 'shape'],
  ['check 2: files out of byte order', (f, rec) => { rec.approval.files.reverse(); }, 'shape'],
  ['check 2: a duplicated file', (f, rec) => { rec.approval.files.push(rec.approval.files[1]); }, 'shape'],
  ['check 2: files without plan_ref', (f, rec) => { rec.approval.files = rec.approval.files.filter((x) => x.path !== 'plan.md'); }, 'shape'],
  ['check 2: a file entry with an extra key', (f, rec) => { rec.approval.files[0].x = 1; }, 'shape'],
  ['check 2: a file sha256 that is an array, not a string', (f, rec) => { rec.approval.files[0].sha256 = [rec.approval.files[0].sha256]; }, 'shape'],
  ['check 2: a file path with ".."', (f, rec) => { rec.approval.files[0].path = '../design.md'; }, 'shape'],
  ['check 2: transcript with three segments', (f, rec) => { rec.approval.transcript = 'a/proj/s1.jsonl'; }, 'shape'],
  ['check 2: transcript with a ".." segment', (f, rec) => { rec.approval.transcript = '../s1.jsonl'; }, 'shape'],
  ['check 2: approval is not an object', (f, rec) => { rec.approval = 'yes'; }, 'shape'],
];
for (const [change, act, reason] of APPEND_EXTRA) {
  test(`append re-verifies the approval: ${change}`, () => {
    const f = bg();
    const rec = goodRecord(f);
    const over = act(f, rec) || {};
    expectReason(append(f, 0, rec, over), 2, reason, change);
    assert.strictEqual(existsSync(runDir(f)), false, 'no run directory exists');
  });
}

// The run-directory-exists path (an empty run directory left by a crash, INV-VA-9) re-verifies the
// approval under the lock exactly as the first-append path does, and writes no journal.
const LOCKED_ROWS = [
  ['ts moved one second later', (f, rec) => { rec.approval.ts = '2026-12-22T10:00:01.000Z'; }, 'quote_not_found'],
  ['"design.md" rewritten to "design v2\\n"', (f) => { writeFileSync(join(f.org, 'design.md'), 'design v2\n'); }, 'file_hash'],
  ['the approval field removed', (f, rec) => { delete rec.approval; }, 'missing'],
  ['a later human prompt "no apruebo 8e5b4f65"', (f) => { lines(f, prompt('apruebo 8e5b4f65'), prompt('no apruebo 8e5b4f65', AT('10:02'))); }, 'revoked'],
];
for (const [change, act, reason] of LOCKED_ROWS) {
  test(`append re-verifies the approval when the run directory already exists: ${change}`, () => {
    const f = bg();
    mkdirSync(runDir(f), { recursive: true });
    const rec = goodRecord(f);
    act(f, rec);
    expectReason(append(f, 0, rec), 2, reason, change);
    assert.strictEqual(existsSync(journal(f)), false, 'no journal is written');
  });
}

// §3.6 check 14 is "a LATER human prompt that carries the code and is not approving": an ordinary
// later prompt without the code is not a revocation, at append or at resume.
test('append re-verifies the approval: a later human prompt "now add login" (no code) does not revoke', () => {
  const f = bg();
  lines(f, prompt('apruebo 8e5b4f65'), prompt('now add login', AT('10:05')));
  const rec = goodRecord(f);
  const r = append(f, 0, rec);
  assert.strictEqual(r.status, 0, r.stdout);
  assert.strictEqual(readFileSync(journal(f), 'utf8'), `${JSON.stringify(rec)}\n`);
});

test('resume accepts an approval followed by a later human prompt "now add login" (no code)', () => {
  const f = bg();
  started(f);
  lines(f, prompt('apruebo 8e5b4f65'), prompt('now add login', AT('11:00')));
  const r = resume(f);
  assert.strictEqual(r.status, 0, r.stdout + r.stderr);
  assert.deepStrictEqual(out(r).divergences, []);
});

// §3.6 check 3 at approve: a `--file` with no path breaks §3.2 (a refusal, never a crash).
test('approve: a trailing --file with no path is file_path', () => {
  const f = bg();
  expectReason(cli(f, ['approve', '--org', f.org, '--file', 'plan.md', '--file']), 2, 'file_path', 'trailing --file after one');
  expectReason(cli(f, ['approve', '--org', f.org, '--file']), 2, 'file_path', 'a lone trailing --file');
});

// §3.6 check 11 at approve (D3 search): a slug directory that cannot be searched is not "absent".
test('approve: a slug directory that cannot be searched is transcript_unreadable', { skip: ROOT && 'root reads mode 000 directories' }, () => {
  const f = bg();
  const other = join(projectsRoot(f.home), 'other');
  mkdirSync(other); cpSync(f.P, join(other, 's1.jsonl'));
  chmodSync(other, 0o000);
  try { expectReason(approve(f), 2, 'transcript_unreadable', 'a second copy behind mode 000'); } finally { chmodSync(other, 0o700); }
  rmSync(other, { recursive: true });
  const proj = join(projectsRoot(f.home), 'proj');
  chmodSync(proj, 0o000);
  try { expectReason(approve(f), 2, 'transcript_unreadable', 'the only copy behind mode 000'); } finally { chmodSync(proj, 0o700); }
});

test('append check 11: an unreadable transcript is transcript_unreadable', { skip: ROOT && 'root reads mode 000 files' }, () => {
  const f = bg();
  chmodSync(f.P, 0o000);
  try { expectReason(append(f, 0, goodRecord(f)), 2, 'transcript_unreadable', 'mode 000'); } finally { chmodSync(f.P, 0o600); }
  assert.strictEqual(existsSync(runDir(f)), false);
});

test('§3.6: append reports a stale --expect-seq (3) and an invalid non-approval field (2, no reason) first', () => {
  const f = bg();
  const bad = { ...goodRecord(f), approval: undefined };
  delete bad.approval;
  const r = append(f, 0, { ...bad, repos: [] });
  assert.strictEqual(r.status, 2, r.stdout);
  assert.strictEqual(out(r).reason, undefined, 'a non-approval field error has no reason');
  assert.strictEqual(append(f, 1, bad).status, 3, 'stale seq on an absent journal');
  assert.strictEqual(existsSync(runDir(f)), false);
});

test('§3.6: CLAUDE_CODE_SESSION_ID is not checked by append or resume (only HOME)', () => {
  const f = bg();
  assert.strictEqual(append(f, 0, goodRecord(f), { CLAUDE_CODE_SESSION_ID: undefined }).status, 0);
  assert.strictEqual(resume(f, { CLAUDE_CODE_SESSION_ID: '../x' }).status, 0);
});

// ---- Scenario Outline: resume stops when the approval no longer holds (VA-06, VA-07) ----

const started = (f) => { const r = append(f, 0, goodRecord(f)); assert.strictEqual(r.status, 0, r.stdout); };
const RESUME_ROWS = [
  ['"design.md" now contains "design v2\\n"', (f) => { writeFileSync(join(f.org, 'design.md'), 'design v2\n'); }, [{ kind: 'plan_changed_since_approval', files: ['design.md'] }]],
  ['the transcript is deleted', (f) => { rmSync(f.P); }, [{ kind: 'approval_invalid', reason: 'transcript_missing' }]],
  ['design.md replaced by a symlink to an identical copy', (f) => { const d = tmp('qk-va-cp-'); cpSync(join(f.org, 'design.md'), join(d, 'design.md')); rmSync(join(f.org, 'design.md')); symlinkSync(join(d, 'design.md'), join(f.org, 'design.md')); }, [{ kind: 'plan_changed_since_approval', files: ['design.md'] }]],
  ['design.md holds v2 and journal line 1 lists its v2 digest', (f) => {
    writeFileSync(join(f.org, 'design.md'), 'design v2\n');
    const v2 = approvalOver(f.org, ['design.md']).files[0].sha256;
    editJournalLine1(f, (r) => { r.approval.files[0].sha256 = v2; return r; });
  }, [{ kind: 'approval_invalid', reason: 'plan_hash' }]],
  ['journal line 1\'s quote is "si apruebo 8e5b4f65"', (f) => { editJournalLine1(f, (r) => { r.approval.quote = 'si apruebo 8e5b4f65'; return r; }); }, [{ kind: 'approval_invalid', reason: 'quote_not_found' }]],
  ['the human later typed "no apruebo 8e5b4f65"', (f) => { lines(f, prompt('apruebo 8e5b4f65'), prompt('no apruebo 8e5b4f65', AT('11:00'))); }, [{ kind: 'approval_invalid', reason: 'revoked' }]],
  ['a journal whose run_started has no approval', (f) => { rmSync(runDir(f), { recursive: true }); plantJournal(f, record(f)); }, [{ kind: 'approval_invalid', reason: 'missing' }]],
  // R8 and the rest of VA-06's checks at resume.
  ['R8: the quote and the prompt are both "no apruebo 8e5b4f65"', (f) => { lines(f, prompt('no apruebo 8e5b4f65')); editJournalLine1(f, (r) => { r.approval.quote = 'no apruebo 8e5b4f65'; return r; }); }, [{ kind: 'approval_invalid', reason: 'not_approving' }]],
  ['R8: the slug directory is now a symlink', (f) => { const d = outside(); rmSync(join(projectsRoot(f.home), 'proj'), { recursive: true }); symlinkSync(d, join(projectsRoot(f.home), 'proj')); }, [{ kind: 'approval_invalid', reason: 'transcript_path' }]],
  ['check 3: an approved file is gone and another changed (sorted)', (f) => { rmSync(join(f.org, 'plan.md')); writeFileSync(join(f.org, 'design.md'), 'x'); }, [{ kind: 'plan_changed_since_approval', files: ['design.md', 'plan.md'] }]],
  ['§3.6 order: approval_invalid before plan_changed_since_approval', (f) => { rmSync(f.P); writeFileSync(join(f.org, 'design.md'), 'x'); }, [{ kind: 'approval_invalid', reason: 'transcript_missing' }, { kind: 'plan_changed_since_approval', files: ['design.md'] }]],
  ['§3.6: the first failure among 6, 8, 9, 12, 13, 14 is the reason', (f) => { rmSync(f.P); editJournalLine1(f, (r) => { r.approval.plan_hash = otherHash; r.approval.code = '36c741a1'; return r; }); }, [{ kind: 'approval_invalid', reason: 'plan_hash' }]],
  ['§3.6 order: approval divergences before task divergences', (f) => {
    rmSync(f.P);
    const t = { v: 1, type: 'task', task_id: 't1', repo: 'app', branch: 'feat/gone', worktree: 'app-wt' };
    writeFileSync(journal(f), `${readFileSync(journal(f), 'utf8')}${JSON.stringify({ ...t, state: 'pending' })}\n${JSON.stringify({ ...t, state: 'in_progress' })}\n`);
  }, [{ kind: 'approval_invalid', reason: 'transcript_missing' }, { task_id: 't1', kind: 'branch_missing', branch: 'feat/gone' }]],
];
for (const [change, act, divergences] of RESUME_ROWS) {
  test(`resume stops when the approval no longer holds: ${change}`, () => {
    const f = bg();
    started(f);
    act(f);
    const r = resume(f);
    assert.strictEqual(r.status, 1, r.stdout + r.stderr);
    assert.deepStrictEqual(out(r).divergences, divergences);
    assert.strictEqual(out(r).regate, null);
  });
}

test('VA-07: fold accepts a run_started without approval', () => {
  const f = bg();
  plantJournal(f, record(f));
  const r = cli(f, ['fold', '--org', f.org, '--run', RUN]);
  assert.strictEqual(r.status, 0, r.stdout);
});

test('§3.6 check 2 at resume: a journal whose approval breaks the shape is corrupt (exit 2)', () => {
  const f = bg();
  started(f);
  editJournalLine1(f, (r) => { r.approval.code = '00000000'; return r; });
  assert.strictEqual(cli(f, ['fold', '--org', f.org, '--run', RUN]).status, 2);
  const r = resume(f);
  assert.strictEqual(r.status, 2, r.stdout);
});

test('an unreadable approved file is indeterminate', { skip: ROOT && 'root reads mode 000 files' }, () => {
  const f = bg();
  started(f);
  chmodSync(join(f.org, 'design.md'), 0o000);
  try {
    const r = resume(f);
    expectReason(r, 2, 'file_unreadable', 'mode 000');
    assert.strictEqual(out(r).ok, false);
    assert.strictEqual(typeof out(r).error, 'string');
    rmSync(f.P); // an exit-2 result wins over a divergence (§3.6)
    expectReason(resume(f), 2, 'file_unreadable', 'exit 2 wins');
  } finally { chmodSync(join(f.org, 'design.md'), 0o644); }
});

test('§3.6 checks 7 and 11 at resume are indeterminate (exit 2)', { skip: ROOT && 'root reads mode 000 files' }, () => {
  const f = bg();
  started(f);
  expectReason(resume(f, { HOME: undefined }), 2, 'session_env', 'HOME unset');
  chmodSync(f.P, 0o000);
  try { expectReason(resume(f), 2, 'transcript_unreadable', 'mode 000'); } finally { chmodSync(f.P, 0o600); }
});

// ---- External Observable Invariants (run as node tests: the probe script exports HOME in a shell) ----

test('INV-VA-1: a valid approval starts the run and resume accepts it', () => {
  const f = bg();
  assert.strictEqual(append(f, 0, goodRecord(f)).status, 0);
  assert.strictEqual(readFileSync(journal(f), 'utf8').split('\n').length - 1, 1);
  const r = resume(f);
  assert.strictEqual(r.status, 0, r.stdout);
});

test('INV-VA-2: without a matching human prompt, nothing is written and the reason is named (run dir too, R10)', () => {
  const f = bg();
  writeFileSync(f.P, '');
  expectReason(append(f, 0, goodRecord(f)), 2, 'quote_not_found', 'empty transcript');
  assert.strictEqual(existsSync(journal(f)), false);
  assert.strictEqual(existsSync(runDir(f)), false);
});

test('INV-VA-3: approve\'s plan hash is the one shasum recomputes', () => {
  const f = bg();
  const sh = spawnSync('sh', ['-c', 'shasum -a 256 design.md plan.md | shasum -a 256 | cut -d" " -f1'], { cwd: f.org, encoding: 'utf8' });
  assert.strictEqual(sh.stdout.trim(), PLAN_HASH);
  assert.strictEqual(out(approve(f)).approval.plan_hash, PLAN_HASH);
});

test('INV-VA-4 / 4b: a wrong code prefix is a shape error, a wrong remainder is plan_hash; neither creates anything', () => {
  for (const [hash, reason] of [[`00000000${PLAN_HASH.slice(8)}`, 'shape'], [`8e5b4f650000${PLAN_HASH.slice(12)}`, 'plan_hash']]) {
    const f = bg();
    const rec = goodRecord(f); rec.approval.plan_hash = hash;
    expectReason(append(f, 0, rec), 2, reason, hash);
    assert.strictEqual(existsSync(runDir(f)), false);
  }
});

test('INV-VA-5: an approval edited in the journal stops resume', () => {
  const f = bg();
  started(f);
  editJournalLine1(f, (r) => { r.approval.quote = 'si apruebo 8e5b4f65'; return r; });
  const r = resume(f);
  assert.strictEqual(r.status, 1);
  assert.match(r.stdout, /"reason":"quote_not_found"/);
});

test('INV-VA-6: any byte change to an approved file stops resume, naming the file', () => {
  const f = bg();
  started(f);
  writeFileSync(join(f.org, 'design.md'), 'design v1\nx');
  const r = resume(f);
  assert.strictEqual(r.status, 1);
  assert.match(r.stdout, /"kind":"plan_changed_since_approval","files":\["design.md"\]/);
});

test('INV-VA-7: appending the same run_started twice leaves one record', () => {
  const f = bg();
  started(f);
  assert.strictEqual(append(f, 0, goodRecord(f)).status, 3);
  assert.strictEqual(readFileSync(journal(f), 'utf8').split('\n').length - 1, 1);
});

test('INV-VA-8: after a crash mid-write, the retry leaves exactly one record', () => {
  const f = bg();
  started(f);
  truncateSync(journal(f), 40);
  assert.strictEqual(append(f, 0, goodRecord(f)).status, 0);
  assert.strictEqual(readFileSync(journal(f), 'utf8'), `${JSON.stringify(goodRecord(f))}\n`);
});

test('INV-VA-9: an empty run directory left by a crash does not block the retry', () => {
  const f = bg();
  mkdirSync(runDir(f), { recursive: true });
  assert.strictEqual(append(f, 0, goodRecord(f)).status, 0);
  assert.strictEqual(readFileSync(journal(f), 'utf8').split('\n').length - 1, 1);
});

// VA-08: approve and resume change nothing (R12 adds approve). Every entry of the org folder and HOME,
// with mode, size, mtime and content digest.
function tree(...roots) {
  const snap = {};
  const walk = (d) => {
    for (const n of readdirSync(d).sort()) {
      const p = join(d, n); const st = lstatSync(p);
      snap[p] = `${st.mode}:${st.size}:${st.mtimeMs}:${st.isFile() ? readFileSync(p).toString('base64') : ''}`;
      if (st.isDirectory()) walk(p);
    }
  };
  for (const r of roots) walk(r);
  return snap;
}
test('INV-VA-10 / VA-08: resuming twice and approving change no journal, transcript, repo or approved file', () => {
  const f = bg();
  const before0 = tree(f.org, f.home);
  assert.strictEqual(approve(f).status, 0);
  assert.deepStrictEqual(tree(f.org, f.home), before0, 'a successful approve wrote something');
  lines(f, prompt('8e5b4f65')); // a failing approve must not write either
  const before1 = tree(f.org, f.home);
  assert.strictEqual(approve(f).status, 2);
  assert.deepStrictEqual(tree(f.org, f.home), before1, 'a refusing approve wrote something');
  lines(f, prompt('apruebo 8e5b4f65'));
  assert.deepStrictEqual(Object.keys(tree(f.org, f.home)), Object.keys(before0), 'approve created or removed an entry');
  started(f);
  const before = tree(f.org, f.home);
  assert.strictEqual(resume(f).status, 0);
  assert.strictEqual(resume(f).status, 0);
  assert.deepStrictEqual(tree(f.org, f.home), before);
});

// ---- develop.md (VA-09..VA-12): the orchestrator's text is the only thing that governs it ----

const developText = () => readFileSync(DEVELOP, 'utf8');
const section = (text, heading) => { const i = text.indexOf(heading); assert.ok(i >= 0, `missing ${heading}`); const j = text.indexOf('\n## ', i + 1); return text.slice(i, j < 0 ? undefined : j); };

test('INV-VA-11 / VA-12: the Task brief points to the record and contains none of the claim words', () => {
  const awk = spawnSync('awk', ['/^#+ .*Task brief/{f=1;next} f&&/^```/{n++; if(n==2) exit; next} f&&n==1', DEVELOP], { encoding: 'utf8' });
  const brief = awk.stdout;
  assert.ok(brief.trim().length > 0, 'a Task brief block exists');
  assert.ok(brief.split('\n').filter((l) => l.includes('see run_started of run <run-id>')).length >= 1);
  const words = /(?<![\p{L}\p{N}_])(approved|approves|approval granted|aprobado|aprobó|apruebo|autorizado|authorized)(?![\p{L}\p{N}_])/iu;
  assert.doesNotMatch(brief, words);
});

test('VA-09: Phase 2 shows the files and the code and asks for a typed message, with no button or dialog', () => {
  const p2 = section(developText(), '## Phase 2');
  assert.doesNotMatch(p2, /ExitPlanMode|AskUserQuestion/);
  assert.match(p2, /## Chosen option/);
  assert.match(p2, /shasum -a 256 .*\| shasum -a 256 \| cut -c1-8/);
  assert.match(p2, /ask the human, in a plain message, to type an approving message that contains the\s+code/);
  assert.match(p2, /Offer no button, menu or\s+question-dialog option for this approval/);
});

// spec-run-journal.v1.md §append: an fsync that fails after the write is exit 2 "written but not
// confirmed durable — fold before retrying". So exit 2 without a reason is not "nothing written".
test('VA-10 / run-journal: the Start rule folds before treating an exit 2 without a reason as nothing written', () => {
  const t = developText();
  const i = t.indexOf('- **Start**');
  const start = t.slice(i, t.indexOf('- **Every task transition**', i));
  assert.match(start, /Exit 2 with a\s+`reason`[^]*ask the human again/);
  assert.match(start, /Exit 2 without a\s+`reason`[^]*`fold`/);
  assert.doesNotMatch(start, /Exit 2: show the/);
});

// spec-run-journal.v1.md §append: exit 3 is also "journal lock busy" and "lock was lost before
// writing — nothing written". A resume then finds no run_started, so exit 3 must fold first too.
test('VA-10 / run-journal: the Start rule folds before treating an exit 3 as written', () => {
  const t = developText();
  const i = t.indexOf('- **Start**');
  const start = t.slice(i, t.indexOf('- **Every task transition**', i));
  const e3 = start.slice(start.indexOf('Exit 3'));
  assert.ok(e3.length > 0, 'the Start rule names exit 3');
  assert.match(e3, /^Exit 3[^]*?`fold`[^]*?`resume`/);
  assert.match(e3, /`seq` 0[^]*?append\s+again\s+on\s+that\s+same\s+run\s+id/);
});

test('VA-10 / VA-11: Phase 3 runs approve before run_started; resume stops on the two approval kinds', () => {
  const t = developText();
  const i = t.indexOf('node "$J" approve --org');
  const j = t.indexOf('"type":"run_started"');
  assert.ok(i > 0 && j > i, 'approve is documented before the run_started append');
  assert.match(t, /"approval":/);
  const resumeSection = section(t, '### Resuming a run');
  assert.match(resumeSection, /approval_invalid/);
  assert.match(resumeSection, /plan_changed_since_approval/);
  assert.match(resumeSection, /new run/);
});
