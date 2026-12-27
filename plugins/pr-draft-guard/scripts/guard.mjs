#!/usr/bin/env node
/**
 * pr-draft-guard — Claude Code PreToolUse hook (Bash).
 *
 * Rule (see ../RULE.md): every pull request is opened as a DRAFT and Claude never
 * merges one; a human does every merge. Merging a base branch into a feature branch
 * also needs an explicit yes from the human first.
 *
 * Blocks (exit 2, reason on stderr):
 *   - `gh pr create` / `gh pr new` without --draft (or with --draft=false)
 *   - `gh pr merge` and `gh pr ready` (taking a PR out of draft), EXCEPT when GitHub reports the
 *     PR's base branch as exactly dev, develop or development (the human's standing permission,
 *     2026-12-26). Even then the command must be the only one in the call, carry no environment
 *     assignments, and have the one canonical shape of canonicalMergeOrReady (PR number, separate
 *     -R/--repo, no --auto/--admin/other flags). A base that cannot be read blocks.
 *     `gh pr ready --undo` is always allowed.
 *   - `gh api` calls that merge or mark ready (REST .../pulls/N/merge unless GET, which is
 *     gh's default when no body is passed;
 *     GraphQL mergePullRequest / markPullRequestReadyForReview / enablePullRequestAutoMerge)
 *   - `git merge <base>` / `git pull <remote> <base>` while on another branch, where
 *     <base> is one of PR_DRAFT_GUARD_BASES (default: main, master, dev, develop,
 *     development, staging, stage, production, prod). Prefix the command with
 *     ALLOW_BASE_MERGE=1 only after the human said yes to that merge.
 *
 * Only commands are inspected, not text: a PR body, commit message, echo or heredoc
 * that mentions `gh pr merge` is not blocked.
 */
import { execFileSync } from 'node:child_process';
import { simpleCommands } from './shell-words.mjs';

const DEFAULT_BASES = 'main,master,dev,develop,development,staging,stage,production,prod';
const BASES = new Set(
  (process.env.PR_DRAFT_GUARD_BASES || DEFAULT_BASES).split(',').map((s) => s.trim()).filter(Boolean),
);
/** The only base branches a PR may be merged into (or marked ready for). Fixed on purpose: no env override. */
const MERGEABLE_BASES = new Set(['dev', 'develop', 'development']);
const GRAPHQL_FORBIDDEN = /\b(mergePullRequest|markPullRequestReadyForReview|enablePullRequestAutoMerge)\b/;

function readStdin() {
  // Read until EOF, bounded three ways: size (8 MB), idle time (5 s) and total time (15 s).
  // Anything abnormal resolves to '' so the caller's JSON.parse fails and its fallback runs.
  return new Promise((res) => {
    const chunks = [];
    let size = 0;
    let done = false;
    const finish = (ok) => {
      if (done) return;
      done = true;
      clearTimeout(idle);
      clearTimeout(hard);
      res(ok ? chunks.join('') : '');
    };
    let idle = setTimeout(() => finish(false), 5_000);
    const hard = setTimeout(() => finish(false), 15_000);
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (c) => {
      size += c.length;
      if (size > 8_000_000) return finish(false);
      chunks.push(c);
      clearTimeout(idle);
      idle = setTimeout(() => finish(false), 5_000);
    });
    process.stdin.on('end', () => finish(true));
    process.stdin.on('error', () => finish(false));
  });
}

/** Positional words of a gh/git invocation, skipping flags and the values of known value flags. */
function positionals(args, valueFlags) {
  const out = [];
  for (let i = 0; i < args.length; i++) {
    const w = args[i];
    if (w === '--') { out.push(...args.slice(i + 1)); break; }
    if (w.startsWith('-')) {
      if (valueFlags.has(w)) i++;
      continue;
    }
    out.push(w);
  }
  return out;
}

const GH_VALUE_FLAGS = new Set(['-R', '--repo', '-t', '--title', '-b', '--body', '-F', '--body-file',
  '-B', '--base', '-H', '--head', '-a', '--assignee', '-l', '--label', '-m', '--milestone',
  '-p', '--project', '-r', '--reviewer', '-T', '--template', '-X', '--method', '-f', '--raw-field',
  '--field', '-H', '--header', '--input', '-q', '--jq', '--template', '--subject', '--match-head-commit',
  '-A', '--author-email']);

function isDraftCreate(args) {
  let draft = false;
  for (let i = 0; i < args.length; i++) {
    const w = args[i];
    if (GH_VALUE_FLAGS.has(w)) { i++; continue; }
    if (w === '--draft' || w === '--draft=true' || w === '-d') draft = true;
    else if (w === '--draft=false') return false;
    else if (/^-[dfwe]{2,}$/.test(w) && w.includes('d')) draft = true;
  }
  return draft;
}

/**
 * The one shape a merge/ready into a development branch may take, so the PR the guard looks up is
 * certainly the PR gh acts on:
 *   gh [-R|--repo owner/name] pr merge <number> [-R|--repo owner/name] (--merge|--squash|--rebase) [--delete-branch]
 *   gh [-R|--repo owner/name] pr ready <number> [-R|--repo owner/name]
 * Separate tokens only (no `-Rx`, `-R=x`, `--repo=x`), a PR number (no URL or branch), at most one
 * repo, no other flag. Returns { number, repo } or null.
 */
function canonicalMergeOrReady(args, sub) {
  let repo = null;
  const rest = [];
  for (let i = 0; i < args.length; i++) {
    const w = args[i];
    if (w === '-R' || w === '--repo') {
      if (repo !== null || !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(args[i + 1] || '')) return null;
      repo = args[++i];
      continue;
    }
    rest.push(w);
  }
  if (rest[0] !== 'pr' || rest[1] !== sub || !/^[1-9][0-9]*$/.test(rest[2] || '')) return null;
  const flags = rest.slice(3);
  if (sub === 'merge') {
    const methods = flags.filter((f) => f === '--merge' || f === '--squash' || f === '--rebase');
    if (methods.length !== 1) return null;
    if (flags.some((f) => !['--merge', '--squash', '--rebase', '--delete-branch', '-d'].includes(f))) return null;
  } else if (flags.length) {
    return null;
  }
  return { number: rest[2], repo };
}

/** Reads the PR's base branch from GitHub for exactly that PR number and repo. */
function prBase({ number, repo }, cwd) {
  const view = ['pr', 'view', number, ...(repo ? ['-R', repo] : []), '--json', 'baseRefName', '-q', '.baseRefName'];
  try {
    return execFileSync('gh', view, {
      cwd: cwd || process.cwd(), encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 20_000,
    }).trim();
  } catch {
    return null;
  }
}

/** null when this merge/ready may run; otherwise the reason it may not. */
function devBaseOnly(what, sub, args, ctx) {
  const deny = (why) => `${what} is allowed only into dev, develop or development: ${why} ` +
    'Staging, stg, production, prod, main and every other base are merged by the human.';
  if (ctx.commandCount !== 1) return deny('it must be the only command in the call.');
  if (Object.keys(ctx.assigns).length) return deny('it must not carry environment assignments.');
  const pr = canonicalMergeOrReady(args, sub);
  if (!pr) {
    return deny(`use exactly \`gh pr ${sub} <number> [-R owner/name]${sub === 'merge' ? ' --merge|--squash|--rebase [--delete-branch]' : ''}\` (no --auto, --admin or other flags).`);
  }
  const base = prBase(pr, ctx.cwd);
  if (!base) return deny("the guard could not read the PR's base branch from GitHub.");
  if (!MERGEABLE_BASES.has(base)) return deny(`this PR's base is "${base}".`);
  return null;
}

function checkGh(args, ctx) {
  const pos = positionals(args, GH_VALUE_FLAGS);
  if (pos[0] === 'pr') {
    const sub = pos[1];
    if ((sub === 'create' || sub === 'new') && !isDraftCreate(args)) {
      return 'gh pr create must open the PR as a draft: add --draft. Every PR is a draft; the human decides when it is ready.';
    }
    if (sub === 'merge') return devBaseOnly('gh pr merge', 'merge', args, ctx);
    if (sub === 'ready' && !args.includes('--undo')) return devBaseOnly('gh pr ready', 'ready', args, ctx);
  }
  if (pos[0] === 'api') {
    const text = args.join(' ');
    if (GRAPHQL_FORBIDDEN.test(text)) {
      return 'This gh api GraphQL call merges a PR or marks it ready. Claude never does that; the human does.';
    }
    const ep = pos.slice(1).find((w) => /(^|\/)pulls\/\d+\/merge\/?$/.test(w));
    if (ep) {
      const mi = args.findIndex((w) => w === '-X' || w === '--method');
      let method = mi !== -1 ? args[mi + 1] : (args.find((w) => w.startsWith('--method=')) || '').slice(9);
      // Like gh itself: no explicit method means GET, unless a request body is passed (then POST).
      if (!method) method = args.some((w) => /^(-[fF]|--field|--raw-field|--input)/.test(w)) ? 'POST' : 'GET';
      if (method.toUpperCase() !== 'GET') {
        return `gh api on ${ep} merges a pull request. Claude never merges PRs; the human does.`;
      }
    }
  }
  return null;
}

function git(dir, ...args) {
  try {
    return execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    return null;
  }
}

function baseName(ref, remotes) {
  const r = ref.replace(/^refs\/(heads|remotes)\//, '');
  const slash = r.indexOf('/');
  if (slash !== -1 && remotes.includes(r.slice(0, slash))) return r.slice(slash + 1);
  return r;
}

function checkGit(args, assigns, cwd) {
  let dir = cwd || process.cwd();
  let i = 0;
  while (i < args.length && args[i].startsWith('-')) {
    if (args[i] === '-C') { dir = args[i + 1]; i += 2; continue; }
    if (args[i] === '-c' || args[i] === '--git-dir' || args[i] === '--work-tree') { i += 2; continue; }
    i++;
  }
  const sub = args[i];
  if (sub !== 'merge' && sub !== 'pull') return null;
  if (assigns.ALLOW_BASE_MERGE === '1') return null;
  const rest = args.slice(i + 1);
  const pos = positionals(rest, new Set(['-m', '-s', '-X', '-F', '--strategy', '--strategy-option', '--file', '--cleanup', '--into-name']));
  const remotes = (git(dir, 'remote') || 'origin\nupstream').split('\n').filter(Boolean);
  const refs = sub === 'pull' ? pos.slice(1) : pos;
  const current = git(dir, 'branch', '--show-current');
  for (const ref of refs) {
    const name = baseName(ref, remotes);
    if (BASES.has(name) && name !== current) {
      return `git ${sub} ${ref} brings the base branch "${name}" into "${current || 'an unknown branch'}". ` +
        'Ask the user first. If they say yes, run the same command prefixed with ALLOW_BASE_MERGE=1.';
    }
  }
  return null;
}

function verdict(command, cwd) {
  const cmds = simpleCommands(command);
  for (const { assigns, argv } of cmds) {
    const [prog, ...args] = argv;
    const ctx = { cwd, assigns, commandCount: cmds.length };
    const reason = prog === 'gh' ? checkGh(args, ctx) : prog === 'git' ? checkGit(args, assigns, cwd) : null;
    if (reason) return reason;
  }
  return null;
}

async function main() {
  let input;
  try {
    input = JSON.parse(await readStdin());
  } catch (e) {
    // A guard that cannot read what it is guarding must not say yes.
    process.stderr.write(`[pr-draft-guard] BLOCKED. The hook could not read the tool call (${e.message}); retry the command.\n`);
    process.exit(2);
  }
  if (input?.tool_name !== 'Bash') process.exit(0);
  const command = String(input?.tool_input?.command ?? '');
  let reason;
  try {
    reason = verdict(command, input.cwd);
  } catch (e) {
    // Fail closed: an unparseable command could be any of the forbidden ones.
    reason = `pr-draft-guard could not parse the command (${e.message}). Split it into simpler commands.`;
  }
  if (reason) {
    process.stderr.write(`[pr-draft-guard] BLOCKED. ${reason}\n`);
    process.exit(2);
  }
  process.exit(0);
}

// This file is only ever run as the hook (never imported), so it always runs main().
// Any crash must still block: Claude Code treats exit codes other than 2 as "allow".
const failClosed = (e) => {
  process.stderr.write(`[pr-draft-guard] BLOCKED. The hook failed (${e?.message || e}); retry the command.\n`);
  process.exit(2);
};
process.on('uncaughtException', failClosed);
process.on('unhandledRejection', failClosed);
main();
