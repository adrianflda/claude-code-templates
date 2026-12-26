import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const GUARD = join(dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'guard.mjs');

function repoOn(branch) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'prdg-')));
  const g = (...a) => execFileSync('git', ['-C', dir, ...a], { stdio: 'pipe' });
  g('init', '-q', '-b', branch);
  g('-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-q', '--allow-empty', '-m', 'init');
  g('remote', 'add', 'origin', 'https://example.invalid/r.git');
  return dir;
}

const FEATURE = repoOn('feature/x');
const MAIN = repoOn('main');

function run(command, { cwd = FEATURE, tool = 'Bash', env = {} } = {}) {
  const r = spawnSync(process.execPath, [GUARD], {
    input: JSON.stringify({ tool_name: tool, tool_input: { command }, cwd }),
    encoding: 'utf8',
    env: { ...process.env, ...env },
  });
  return { code: r.status, stderr: r.stderr };
}
const blocked = (cmd, opts) => {
  const r = run(cmd, opts);
  assert.equal(r.code, 2, `expected BLOCK for: ${cmd}\n${r.stderr}`);
  return r;
};
const allowed = (cmd, opts) => {
  const r = run(cmd, opts);
  assert.equal(r.code, 0, `expected ALLOW for: ${cmd}\n${r.stderr}`);
};

test('gh pr create without --draft is blocked, with the reason', () => {
  const r = blocked('gh pr create --base development --title "x" --body "y"');
  assert.match(r.stderr, /--draft/);
});

test('gh pr create as a draft is allowed in every spelling', () => {
  allowed('gh pr create --draft --base development --title x --body y');
  allowed('gh pr create -d -t x -b y');
  allowed('gh pr create --draft=true --fill');
  allowed('gh pr create -fd');
  allowed('gh pr new --draft --fill');
});

test('--draft=false and the alias `gh pr new` without draft are blocked', () => {
  blocked('gh pr create --draft=false --fill');
  blocked('gh pr new --fill');
});

test('a draft flag that only appears inside the body text does not count', () => {
  blocked('gh pr create --title x --body "remember to pass --draft"');
});

test('gh pr create without --draft is caught inside compound commands and wrappers', () => {
  blocked('cd repo && gh pr create --fill');
  blocked('git push -u origin feature/x; gh pr create --fill');
  blocked('GH_TOKEN=abc gh pr create --fill');
  blocked('env -u GH_HOST command gh pr create --fill');
  blocked('/opt/homebrew/bin/gh pr create --fill');
  blocked('bash -c "gh pr create --fill"');
  blocked('timeout 60 gh pr create --fill');
});

test('wrapper options that take no value, or a value, do not hide gh', () => {
  blocked('sudo -n gh pr merge 1');
  blocked('sudo -u root -n gh pr merge 1');
  blocked('xargs -P 4 gh pr merge');
  blocked('xargs -0 -n 1 gh pr merge');
  blocked('nice -n 10 gh pr merge 1');
  blocked('exec -a name gh pr ready 3');
  blocked('caffeinate -t 60 gh pr merge 1');
  allowed('sudo -n ls');
  allowed('nice -n 10 gh pr view 1');
});

test('command substitutions inside double quotes are read as commands', () => {
  blocked('echo "$(gh pr merge 1 --squash)"');
  blocked('x="`gh pr ready 3`"');
  blocked('echo "a $(echo "$(gh pr merge 2)") b"');
  blocked('echo "$(cd x && gh pr create --fill)"');
  allowed('echo "$(gh pr view 1)"');
  allowed('echo "\\$(gh pr merge 1) is text"');
  allowed("echo '$(gh pr merge 1)'");
});

test('substitutions nested past the depth limit block instead of passing', () => {
  const deep = 'echo ' + '"$('.repeat(20) + 'ls' + ')"'.repeat(20);
  const r = blocked(deep);
  assert.match(r.stderr, /could not parse the command/);
});

test('bash -c / eval nested past the limit blocks instead of being skipped', () => {
  allowed('eval eval eval eval gh pr view 1');
  blocked('eval eval eval eval gh pr merge 1');
  const r = blocked('eval eval eval eval eval gh pr merge 1');
  assert.match(r.stderr, /could not parse the command .*nested too deep/);
  blocked('eval eval eval eval eval ls');
});

test('any gh pr merge is blocked, including auto-merge', () => {
  blocked('gh pr merge 280 --squash');
  blocked('gh pr merge --auto --merge 12');
  blocked('gh -R Matchbox-Virtual/x pr merge 1');
  blocked('gh pr merge 1 --repo Matchbox-Virtual/x');
});

test('gh pr ready is blocked, gh pr ready --undo (back to draft) is allowed', () => {
  blocked('gh pr ready 280');
  allowed('gh pr ready 280 --undo');
});

test('merging through the API is blocked; reading through it is allowed', () => {
  blocked('gh api -X PUT repos/o/r/pulls/12/merge');
  blocked('gh api repos/o/r/pulls/12/merge -f merge_method=squash');
  blocked(`gh api graphql -f query='mutation { mergePullRequest(input:{pullRequestId:"x"}) { clientMutationId } }'`);
  blocked(`gh api graphql -f query='mutation { markPullRequestReadyForReview(input:{pullRequestId:"x"}) { clientMutationId } }'`);
  allowed('gh api repos/o/r/pulls/12');
  allowed('gh api repos/o/r/pulls/12/merge'); // gh defaults to GET without body flags
  blocked('gh api repos/o/r/pulls/12/merge --input body.json');
  blocked('gh api repos/o/r/pulls/12/merge -fmerge_method=squash');
  allowed('gh api -X GET repos/o/r/pulls/12/merge');
});

test('text that only mentions the commands is not a command', () => {
  allowed('echo "never run gh pr merge"');
  allowed("git commit -m 'docs: explain why gh pr merge is blocked'");
  allowed('grep -rn "gh pr create" docs/');
  allowed(`cat > notes.md <<'EOF'\ngh pr merge 1\ngh pr create --fill\nEOF`);
  allowed('gh pr view 280 --json isDraft');
  allowed('gh pr list --state open');
});

test('merging a base branch into a feature branch is blocked unless explicitly allowed', () => {
  blocked('git merge origin/development', { cwd: FEATURE });
  blocked('git merge --no-edit origin/prod', { cwd: FEATURE });
  blocked('git -c core.editor=true merge main', { cwd: FEATURE });
  blocked('git pull origin production', { cwd: FEATURE });
  allowed('ALLOW_BASE_MERGE=1 git merge origin/development', { cwd: FEATURE });
});

test('ordinary merges and syncing a base branch with itself are allowed', () => {
  allowed('git merge feature/other', { cwd: FEATURE });
  allowed('git merge --abort', { cwd: FEATURE });
  allowed('git pull', { cwd: FEATURE });
  allowed('git merge --ff-only origin/main', { cwd: MAIN });
  allowed('git pull origin main', { cwd: MAIN });
});

test('git -C <dir> decides the current branch from that directory', () => {
  blocked(`git -C ${FEATURE} merge origin/main`, { cwd: MAIN });
  allowed(`git -C ${MAIN} merge origin/main`, { cwd: FEATURE });
});

test('the list of base branches is configurable', () => {
  allowed('git merge origin/trunk', { cwd: FEATURE });
  blocked('git merge origin/trunk', { cwd: FEATURE, env: { PR_DRAFT_GUARD_BASES: 'trunk' } });
});

test('non-Bash tools are ignored; an unreadable payload blocks (fail-closed)', () => {
  assert.equal(run('gh pr merge 1', { tool: 'Read' }).code, 0);
  const r = spawnSync(process.execPath, [GUARD], { input: 'not json', encoding: 'utf8' });
  assert.equal(r.status, 2);
  assert.match(r.stderr, /could not read/);
});

test('a payload that never ends blocks within the time bound (fail-closed)', async () => {
  const { spawn } = await import('node:child_process');
  const child = spawn(process.execPath, [GUARD], { stdio: ['pipe', 'ignore', 'pipe'] });
  child.stdin.write('{"tool_name":"Bash",'); // and never end it
  const started = Date.now();
  const code = await new Promise((res) => child.on('exit', res));
  assert.equal(code, 2);
  assert.ok(Date.now() - started < 9000, 'blocked by the idle bound, not hung');
});

test('it still blocks when Claude Code runs it through a symlinked plugin directory', async () => {
  const { mkdtempSync, symlinkSync, realpathSync: real } = await import('node:fs');
  const { tmpdir: tmp } = await import('node:os');
  const { join: j, dirname: d } = await import('node:path');
  const { spawnSync: sp } = await import('node:child_process');
  const link = j(real(mkdtempSync(j(tmp(), 'lnk-'))), 'plugin');
  symlinkSync(j(d(GUARD), '..'), link);
  const r = sp(process.execPath, [j(link, 'scripts', 'guard.mjs')], {
    input: JSON.stringify({ tool_name: 'Bash', tool_input: { command: 'gh pr merge 1' }, cwd: '/tmp' }), encoding: 'utf8',
  });
  assert.equal(r.status, 2, r.stderr);
});

// --- Merges into the development branches only (dev, develop, development) ---------------------
// A fake `gh` first on PATH answers `gh pr view <sel> [-R repo] --json baseRefName -q .baseRefName`
// from FAKE_GH_BASES ({"<repo>#<sel>": "<base>"}, repo "" when no -R; sel "" for the current branch).
const FAKE_BIN = realpathSync(mkdtempSync(join(tmpdir(), 'prdg-gh-')));
writeFileSync(
  join(FAKE_BIN, 'gh'),
  `#!/usr/bin/env node
const a = process.argv.slice(2);
const bases = JSON.parse(process.env.FAKE_GH_BASES || '{}');
if (a[0] !== 'pr' || a[1] !== 'view' || !a.includes('baseRefName')) process.exit(3);
let repo = '', sel = '';
for (let i = 2; i < a.length; i++) {
  if (a[i] === '-R' || a[i] === '--repo') { repo = a[++i]; continue; }
  if (a[i] === '--json' || a[i] === '-q' || a[i] === '--jq') { i++; continue; }
  if (!a[i].startsWith('-')) sel = a[i];
}
const b = bases[repo + '#' + sel];
if (b === undefined) { process.stderr.write('no pull requests found'); process.exit(1); }
process.stdout.write(b + '\\n');
`,
);
chmodSync(join(FAKE_BIN, 'gh'), 0o755);
const BASES_MAP = {
  '#1': 'development', '#2': 'dev', '#3': 'develop', '#': 'development',
  '#10': 'staging', '#11': 'stg', '#12': 'production', '#13': 'prod', '#14': 'main',
  '#15': 'release/landing', '#16': 'Development', '#17': 'developer',
  // Repo-qualified keys answer differently from the same number without -R, so a lost -R shows.
  '#20': 'staging', 'Matchbox-Virtual/x#20': 'development',
  '#21': 'development', 'Matchbox-Virtual/x#21': 'staging',
};
const withGh = { env: { PATH: `${FAKE_BIN}:${process.env.PATH}`, FAKE_GH_BASES: JSON.stringify(BASES_MAP) } };

test('gh pr merge is allowed only when GitHub says the base is dev, develop or development', () => {
  allowed('gh pr merge 1 --merge', withGh);
  allowed('gh pr merge 2 --squash --delete-branch', withGh);
  allowed('gh pr merge 3 --merge', withGh);
  allowed('gh pr merge 20 -R Matchbox-Virtual/x --merge', withGh);
  allowed('gh -R Matchbox-Virtual/x pr merge 20 --merge', withGh);
  allowed('gh pr merge 20 --repo Matchbox-Virtual/x --squash -d', withGh);
});

test('gh pr merge into staging, stg, production, prod, main or any other base is blocked', () => {
  for (const n of [10, 11, 12, 13, 14, 15, 16, 17]) {
    const r = blocked(`gh pr merge ${n} --merge`, withGh);
    assert.match(r.stderr, /dev, develop or development/);
  }
  blocked('gh pr merge 21 -R Matchbox-Virtual/x --merge', withGh);
  blocked('gh -R Matchbox-Virtual/x pr merge 21 --merge', withGh);
});

test('gh pr merge is blocked when the base cannot be read (fail closed)', () => {
  const r = blocked('gh pr merge 99 --merge', withGh);
  assert.match(r.stderr, /could not read/);
});

test('gh pr merge to development is still blocked with --auto, --admin or extra commands around it', () => {
  blocked('gh pr merge 1 --auto --merge', withGh);
  blocked('gh pr merge 1 --admin --merge', withGh);
  blocked('gh pr edit 1 --base staging && gh pr merge 1 --merge', withGh);
  blocked('gh pr merge 1 --merge; gh pr merge 10 --merge', withGh);
  blocked('GH_REPO=o/other gh pr merge 1 --merge', withGh);
  blocked('GH_HOST=evil.example gh pr merge 1 --merge', withGh);
});

test('gh pr ready follows the same base rule; --undo is always allowed', () => {
  allowed('gh pr ready 1', withGh);
  blocked('gh pr ready 10', withGh);
  blocked('gh pr ready 12', withGh);
  allowed('gh pr ready 10 --undo', withGh);
});

test('API merges stay blocked even into development', () => {
  blocked('gh api -X PUT repos/o/r/pulls/1/merge', withGh);
  blocked(`gh api graphql -f query='mutation { mergePullRequest(input:{pullRequestId:"x"}) { clientMutationId } }'`, withGh);
});

test('only the canonical merge/ready shape is trusted: other spellings that could change the PR are blocked', () => {
  blocked('gh pr merge 21 -RMatchbox-Virtual/x --merge', withGh);
  blocked('gh pr merge 21 -R=Matchbox-Virtual/x --merge', withGh);
  blocked('gh pr merge 21 --repo=Matchbox-Virtual/x --merge', withGh);
  blocked('gh pr merge 1 -R Matchbox-Virtual/x -R o/other --merge', withGh);
  blocked('gh pr merge --merge', withGh); // no PR number
  blocked('gh pr merge https://github.com/o/r/pull/1 --merge', withGh);
  blocked('gh pr merge feature/x --merge', withGh);
  blocked('gh pr merge 1', withGh); // no method
  blocked('gh pr merge 1 --merge --squash', withGh);
  blocked('gh pr merge 1 --merge --subject x', withGh);
  blocked('gh pr merge 1 --merge --match-head-commit abc', withGh);
  blocked('gh pr merge 1 --merge -b body', withGh);
  blocked('gh pr ready 1 --repo=Matchbox-Virtual/x', withGh);
});
