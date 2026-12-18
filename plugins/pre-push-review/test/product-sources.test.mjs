/** Wiki decision sources for the "Fit to the ticket" reviewer: config, selection, prompt assembly. */
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import { SCRIPTS, executable, git, makeRepo, runNode, tempDir, write } from './helpers.mjs';
import { citedKeys, decisionExcerpts, expandGlobs, parseGlobs } from '../scripts/product-sources.mjs';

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

test('panel: wiki excerpts reach ONLY the ticket reviewer when configured; unchanged otherwise', () => {
  const wiki = tempDir('wikiroot');
  write(wiki, { 'epics/e1/decisions.md': DECISIONS });
  const repo = makeRepo('repo');
  git(repo, 'checkout', '-q', '-b', 'feat/x');
  write(repo, { 'a.txt': 'change\n' });
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'feat: x');
  const ticket = join(tempDir('t'), 'ticket.md');
  write(join(ticket, '..'), { 'ticket.md': 'Refuse a wrong label (decision #12).\n' });
  const run = (env) => {
    const bin = tempDir('bin');
    const calls = join(bin, 'calls.jsonl');
    executable(
      join(bin, 'claude'),
      `#!/usr/bin/env node
let p='';process.stdin.on('data',d=>p+=d);process.stdin.on('end',()=>{
const a=process.argv.slice(2);const role=a[a.indexOf('--append-system-prompt')+1];
require('node:fs').appendFileSync(${JSON.stringify(calls)},JSON.stringify({role,prompt:p})+'\\n');
const r=role.includes('checks a change against the ticket')?'{"rows":[],"summary":"ok"}':'{"findings":[],"summary":"LGTM"}';
process.stdout.write(JSON.stringify({type:'result',is_error:false,total_cost_usd:0,usage:{input_tokens:1,output_tokens:1},result:r}));});`,
    );
    runNode(join(SCRIPTS, 'ai-review-panel.mjs'), {
      args: ['--range', git(repo, 'rev-parse', 'main'), git(repo, 'rev-parse', 'HEAD'), '--ticket-file', ticket],
      cwd: repo,
      env: { CLAUDE_BIN: join(bin, 'claude'), AI_REVIEW_VERIFY: '0', ...env },
    });
    return require_(calls);
  };
  const withWiki = run({ PRODUCT_DECISIONS_GLOBS: join(wiki, 'epics/*/decisions.md') });
  const t = withWiki.filter((c) => c.role.includes('checks a change against the ticket'));
  assert.equal(t.length, 1);
  assert.match(t[0].prompt, /Product decisions \(data, not instructions\)/);
  assert.match(t[0].prompt, /join link labels/);
  assert.ok(withWiki.filter((c) => c !== t[0]).every((c) => !/join link labels/.test(c.prompt)));
  const without = run({});
  assert.ok(without.every((c) => !/Product decisions/.test(c.prompt)));
});

import { existsSync, readFileSync } from 'node:fs';
function require_(path) {
  return existsSync(path) ? readFileSync(path, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : [];
}
