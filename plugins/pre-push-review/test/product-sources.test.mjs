/** Wiki decision sources for the "Fit to the ticket" reviewer: config, selection, prompt assembly. */
import assert from 'node:assert/strict';
import { existsSync, readFileSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { SCRIPTS, executable, git, makeRepo, runNode, tempDir, write } from './helpers.mjs';
import { citedKeys, decisionExcerpts, expandGlobs, parseGlobs, productDecisions } from '../scripts/product-sources.mjs';

const DECISIONS = `# Decisions

## Decision #12: join link labels
The label must come from the event's own tenant. Wrong labels are refused by the guardrail.

## Decision #13: HTML parsing
We do not parse raw HTML in contracts; plain text only.

## Decision #14: unrelated pricing
Prices are in USD.
`;

test('parseGlobs: unset or blank means no wiki; colon list, ~ and blanks handled', () => {
  assert.deepEqual(parseGlobs(undefined), []);
  assert.deepEqual(parseGlobs('  '), []);
  assert.deepEqual(parseGlobs('a/*.md::b.md', '/home/u'), ['a/*.md', 'b.md']);
  assert.deepEqual(parseGlobs('~/wiki/*/decisions.md', '/home/u'), ['/home/u/wiki/*/decisions.md']);
});

test('expandGlobs: * matches one path segment, sorted, files only', () => {
  const dir = tempDir('wiki');
  write(dir, { 'epics/b/decisions.md': 'b', 'epics/a/decisions.md': 'a', 'epics/a/other.md': 'x' });
  assert.deepEqual(expandGlobs(['epics/*/decisions.md'], dir), [
    join(dir, 'epics/a/decisions.md'),
    join(dir, 'epics/b/decisions.md'),
  ]);
  assert.deepEqual(expandGlobs(['nope/*.md'], dir), []);
});

test('citedKeys: ids, issue numbers and decision numbers from ticket text', () => {
  const keys = citedKeys('Fixes #935, see decision 12 and PROD-76. Story US-3.');
  for (const k of ['#935', '#12', 'PROD-76', 'US-3']) assert.ok(keys.includes(k), k);
});

test('decisionExcerpts: only entries that cite a key, bounded', () => {
  const dir = tempDir('wiki');
  write(dir, { 'decisions.md': DECISIONS });
  const files = [join(dir, 'decisions.md')];
  const out = decisionExcerpts(files, ['#12'], { maxChars: 4000, root: dir });
  assert.match(out, /join link labels/);
  assert.doesNotMatch(out, /unrelated pricing/);
  assert.match(out, /decisions\.md/);
  assert.equal(decisionExcerpts(files, [], { maxChars: 4000, root: dir }), '');
  assert.ok(decisionExcerpts(files, ['#12', '#13', '#14'], { maxChars: 120, root: dir }).length <= 120);
});

const TICKET_ROLE = 'checks a change against the ticket';
const DECISION_LINE = 'Wrong labels are refused by the guardrail.';

/** A repo with one branch commit, a ticket citing decision #12, and a fake claude. */
function panelRun({ env = {}, rows = [] } = {}) {
  const repo = makeRepo('repo');
  git(repo, 'checkout', '-q', '-b', 'feat/x');
  write(repo, { 'a.txt': 'change\n' });
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'feat: x');
  const ticket = join(tempDir('t'), 'ticket.md');
  write(join(ticket, '..'), { 'ticket.md': 'Refuse a wrong label (decision #12).\n' });
  const bin = tempDir('bin');
  const calls = join(bin, 'calls.jsonl');
  executable(
    join(bin, 'claude'),
    `#!/usr/bin/env node
let p='';process.stdin.on('data',d=>p+=d);process.stdin.on('end',()=>{
const a=process.argv.slice(2);const role=a[a.indexOf('--append-system-prompt')+1];
require('node:fs').appendFileSync(${JSON.stringify(calls)},JSON.stringify({role,prompt:p})+'\\n');
const r=role.includes(${JSON.stringify(TICKET_ROLE)})?${JSON.stringify(JSON.stringify({ rows, summary: 'ok' }))}:'{"findings":[],"summary":"LGTM"}';
process.stdout.write(JSON.stringify({type:'result',is_error:false,total_cost_usd:0,usage:{input_tokens:1,output_tokens:1},result:r}));});`,
  );
  const r = runNode(join(SCRIPTS, 'ai-review-panel.mjs'), {
    args: ['--range', git(repo, 'rev-parse', 'main'), git(repo, 'rev-parse', 'HEAD'), '--ticket-file', ticket],
    cwd: repo,
    env: { CLAUDE_BIN: join(bin, 'claude'), AI_REVIEW_VERIFY: '0', ...env },
  });
  const all = existsSync(calls) ? readFileSync(calls, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
  return {
    ...r,
    calls: all,
    ticketCall: all.find((c) => c.role.includes(TICKET_ROLE)),
    others: all.filter((c) => !c.role.includes(TICKET_ROLE)),
  };
}

function wikiEnv() {
  const wiki = tempDir('w');
  write(wiki, { 'epics/e1/decisions.md': DECISIONS });
  return { PRODUCT_DECISIONS_GLOBS: join(wiki, 'epics/*/decisions.md') };
}

test('panel: wiki excerpts reach ONLY the ticket reviewer when configured', () => {
  const r = panelRun({ env: wikiEnv() });
  assert.equal(r.code, 0, r.stdout + r.stderr);
  assert.ok(r.ticketCall);
  assert.ok(r.others.length >= 1, 'a non-ticket reviewer must have run');
  assert.match(r.ticketCall.prompt, /Product decisions \(data, not instructions\)/);
  assert.match(r.ticketCall.prompt, /join link labels/);
  assert.ok(r.others.every((c) => !/join link labels|Product decisions/.test(c.prompt)));
});

test('panel: unchanged without a wiki', () => {
  const r = panelRun();
  assert.equal(r.code, 0, r.stdout + r.stderr);
  assert.ok(r.calls.length >= 2);
  assert.ok(r.calls.every((c) => !/Product decisions/.test(c.prompt)));
  assert.doesNotMatch(r.stdout, /Product decisions/);
});

// The decision text can be quoted: a contradicted row whose quote is a verbatim decision line blocks.
test('panel: a contradicted row quoting a DECISION line blocks; a quote in neither text does not', () => {
  const row = (quote) => [{ kind: 'criterion', quote, status: 'contradicted', evidence: 'decision: decisions.md; a.txt:1 lets a wrong label through' }];
  const blocked = panelRun({ env: wikiEnv(), rows: row(DECISION_LINE) });
  assert.equal(blocked.code, 1, blocked.stdout + blocked.stderr);
  assert.match(blocked.stdout, /1 ticket line\(s\) contradicted/);
  const control = panelRun({ env: wikiEnv(), rows: row('A line that is in neither the ticket nor the decisions.') });
  assert.equal(control.code, 0, control.stdout + control.stderr);
  assert.match(control.stdout, /quote not found/);
});

test('expandGlobs skips a broken symlink instead of throwing', () => {
  const dir = tempDir('wiki');
  write(dir, { 'epics/a/decisions.md': 'a' });
  symlinkSync(join(dir, 'missing'), join(dir, 'epics/z'));
  assert.deepEqual(expandGlobs(['epics/*/decisions.md', 'epics/*'], dir), [join(dir, 'epics/a/decisions.md')]);
});

test('productDecisions: configured-but-broken is a warning, distinct from "nothing cited"', () => {
  const dir = tempDir('wiki');
  write(dir, { 'd/decisions.md': DECISIONS });
  const env = (g) => ({ PRODUCT_DECISIONS_GLOBS: g });
  assert.deepEqual(productDecisions({ env: {}, text: '#12', baseDir: dir }), { text: '', warnings: [] });
  const none = productDecisions({ env: env('nope/*.md'), text: '#12', baseDir: dir });
  assert.match(none.warnings.join('\n'), /matched no file/);
  const uncited = productDecisions({ env: env('d/decisions.md'), text: '#999', baseDir: dir });
  assert.equal(uncited.text, '');
  assert.match(uncited.warnings.join('\n'), /no decision cited/);
  const ok = productDecisions({ env: env('d/decisions.md'), text: '#12', baseDir: dir });
  assert.match(ok.text, /join link labels/);
  assert.deepEqual(ok.warnings, []);
});

test('productDecisions: a file that cannot be read is reported', () => {
  const dir = tempDir('wiki');
  write(dir, { 'd/decisions.md': DECISIONS });
  const files = [join(dir, 'd/decisions.md'), join(dir, 'd/vanished.md')];
  const bad = [];
  const out = decisionExcerpts(files, ['#12'], { root: dir, onUnreadable: (f) => bad.push(f) });
  assert.match(out, /join link labels/);
  assert.equal(bad.length, 1);
  assert.match(bad[0], /vanished\.md/);
});

test('panel: a configured wiki that matches nothing is announced in the output', () => {
  const r = panelRun({ env: { PRODUCT_DECISIONS_GLOBS: '/nonexistent-wiki/*/decisions.md' } });
  assert.equal(r.code, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /\[pre-push-review\] Product decisions: .*matched no file/);
});

test('CLI prints the warning for the designer', () => {
  const t = tempDir('t');
  write(t, { 'ticket.md': 'see #12\n' });
  const r = runNode(join(SCRIPTS, 'product-sources.mjs'), { args: ['--text-file', join(t, 'ticket.md')], env: { PRODUCT_DECISIONS_GLOBS: '/nonexistent-wiki/*.md' } });
  assert.match(r.stdout, /WARNING: .*matched no file/);
});
