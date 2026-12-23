// Test support (not a test): the org gate config the run-journal suites need so that `resume` can
// re-run the real qk-gate (spec §5.3) on their fixture repos. Each fixture repo commits CHECK at its
// base; the gate's verify runs it on the materialised tree, and a `*.txt` file containing the word
// BROKEN makes it fail — the way a test breaks at a green SHA (INV-4).
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

export const CHECK_FILE = 'check.mjs';
export const CHECK = `import { readdirSync, readFileSync } from 'node:fs';
for (const f of readdirSync('.')) if (f.endsWith('.txt') && readFileSync(f, 'utf8').includes('BROKEN')) { console.error('broken: ' + f); process.exit(1); }
`;
const put = (root, p, c) => { const d = join(root, p); mkdirSync(dirname(d), { recursive: true }); writeFileSync(d, c); };

// Org guide (.claude/org-workspace/guide.json) listing `names` as apps, plus tools.json and
// critical-surface.json for each under .quality-kernel/repos/<name>/ (nothing critical: exit 0 when green).
export function writeGateConfig(org, names) {
  put(org, '.claude/org-workspace/guide.json', JSON.stringify({ version: 1, org: 'Org', repos: names.map((name) => ({ name, role: 'app', base: 'main' })), forbidden: [] }));
  for (const name of names) {
    writeRepoGateFile(org, name, 'tools.json', { verify: `node ${CHECK_FILE}`, productionGlobs: ['**/*.txt'] });
    writeRepoGateFile(org, name, 'critical-surface.json', { criticalGlobs: ['critical/**'], safeGlobs: [] });
  }
}
// One gate config file of repo `name` (tools.json or critical-surface.json), replaced.
export const writeRepoGateFile = (org, name, file, obj) => put(org, `.quality-kernel/repos/${name}/${file}`, JSON.stringify(obj));

// ---- Approval fixture (spec-verifiable-approval.v1.md §3.1 and "Hermetic tests") ----
// Every appended run_started carries an `approval` that append re-verifies against the approved files
// and the session transcript. This builds one independently of approval.mjs (its oracle is the
// contract's hashing rule, not the code under test), plus a fake HOME under os.tmpdir() — never the
// real one — whose transcript holds the human prompt "apruebo <code>". Callers pass `env` only in the
// env object of the child processes they spawn.
export const APPROVAL_SESSION = 's1';
export const APPROVAL_TS = '2026-12-22T10:00:00.000Z';
export const APPROVAL_FILES = { 'plan.md': 'plan v1\n', 'design.md': 'design v1\n' };
const sha256 = (b) => createHash('sha256').update(b).digest('hex');

// One transcript line: a human prompt `text` at `ts`, with `extra` merged over the entry.
export const humanPromptLine = (text, ts = APPROVAL_TS, extra = {}) => JSON.stringify({
  type: 'user', origin: { kind: 'human' }, timestamp: ts, message: { role: 'user', content: text }, ...extra,
});
export const projectsRoot = (home) => join(home, '.claude', 'projects');
export const transcriptPath = (home) => join(projectsRoot(home), 'proj', `${APPROVAL_SESSION}.jsonl`);
export const approvalEnv = (home) => ({ HOME: home, CLAUDE_CODE_SESSION_ID: APPROVAL_SESSION });

// The approval over the org files `paths` (already on disk); `quote` is built from the code.
export function approvalOver(org, paths, quote = (code) => `apruebo ${code}`) {
  const files = [...paths].sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)))
    .map((path) => ({ path, sha256: sha256(readFileSync(join(org, path))) }));
  const plan_hash = sha256(files.map((f) => `${f.sha256}  ${f.path}\n`).join(''));
  const code = plan_hash.slice(0, 8);
  return { quote: quote(code), ts: APPROVAL_TS, code, transcript: `proj/${APPROVAL_SESSION}.jsonl`, files, plan_hash };
}

// A fresh fake HOME whose transcript holds `lines` (one per line). The caller removes it.
export function fakeHome(lines) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'qk-va-home-')));
  put(home, join('.claude', 'projects', 'proj', `${APPROVAL_SESSION}.jsonl`), lines.map((l) => `${l}\n`).join(''));
  return home;
}

// Writes `files` into `org` and makes a fake HOME holding the approving prompt for them.
// -> { home, env, approval }. `files` must include the run's plan_ref.
export function approvalFixture(org, files = APPROVAL_FILES) {
  for (const [p, c] of Object.entries(files)) put(org, p, c);
  const approval = approvalOver(org, Object.keys(files));
  const home = fakeHome([humanPromptLine(approval.quote)]);
  return { home, env: approvalEnv(home), approval };
}
