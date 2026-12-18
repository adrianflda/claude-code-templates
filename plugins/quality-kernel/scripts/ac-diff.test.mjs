// ac-diff: which acceptance criteria a contract revision added, removed or changed.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { acDiff, parseAcs } from './ac-diff.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const V1 = `## Acceptance criteria
- AC-1: WHEN a label is wrong THE SYSTEM SHALL refuse the join link.
- AC-2: THE SYSTEM SHALL keep valid labels.
| AC-3 | THE SYSTEM SHALL log refusals |
`;
const V2 = `## Acceptance criteria
- AC-1: WHEN a label is wrong THE SYSTEM SHALL refuse the join link.
- AC-2: THE SYSTEM SHALL keep valid labels unchanged.
- **AC-4**: THE SYSTEM SHALL parse raw HTML entities.
`;

test('parseAcs reads list, bold and table-row ids', () => {
  assert.deepEqual([...parseAcs(V1).keys()], ['AC-1', 'AC-2', 'AC-3']);
  assert.ok(parseAcs(V2).has('AC-4'));
});

test('acDiff: added, removed, changed; whitespace/case-only edits are not changes', () => {
  const d = acDiff(V1, V2);
  assert.deepEqual(d.added.map((a) => a.id), ['AC-4']);
  assert.deepEqual(d.removed.map((a) => a.id), ['AC-3']);
  assert.deepEqual(d.changed.map((a) => a.id), ['AC-2']);
  assert.deepEqual(acDiff(V1, V1.replace('refuse', '  REFUSE ')).changed, []);
});

test('CLI: exit 0 when nothing was added or changed, 3 when criteria need a scope re-check', () => {
  const dir = mkdtempSync(join(tmpdir(), 'acdiff-'));
  writeFileSync(join(dir, 'a.md'), V1);
  writeFileSync(join(dir, 'b.md'), V2);
  const run = (a, b) => spawnSync(process.execPath, [join(HERE, 'ac-diff.mjs'), '--old', join(dir, a), '--new', join(dir, b)], { encoding: 'utf8' });
  assert.equal(run('a.md', 'a.md').status, 0);
  const r = run('a.md', 'b.md');
  assert.equal(r.status, 3);
  assert.match(r.stdout, /AC-4/);
  assert.equal(JSON.parse(r.stdout).added[0].id, 'AC-4');
});

test('product-sources.mjs stays byte-identical to the pre-push-review copy', () => {
  const other = join(HERE, '..', '..', 'pre-push-review', 'scripts', 'product-sources.mjs');
  assert.equal(readFileSync(join(HERE, 'product-sources.mjs'), 'utf8'), readFileSync(other, 'utf8'));
});
