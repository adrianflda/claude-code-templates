// Scope re-check helper: which acceptance criteria a contract revision added, removed or changed.
//
// A criterion is a list item, bold item or table row that starts with an id such as AC-1, EARS-2,
// REQ-3, FR-4 or INV-5. Deterministic: the forge gate runs it between the approved contract and
// every revised one, and every `added` / `changed` criterion goes back through the fit check
// (REQUESTED / IMPLIED / UNREQUESTED / CONTRADICTED) before it is kept.
//
// Usage: node ac-diff.mjs --old <approved.md> --new <revised.md>
//   prints JSON {added, removed, changed}; exit 0 = nothing to re-check, 3 = re-check needed.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const ROW = /^\s*(?:[-*+]\s+|\|\s*|#{2,6}\s+)?\**((?:AC|EARS|REQ|FR|INV)-[A-Za-z0-9]+(?:-[A-Za-z0-9]+)*)\**\s*[:.|)\]-]?\s*(.*)$/;
const norm = (s) => s.replace(/[|*`]/g, ' ').replace(/\s+/g, ' ').trim().toLowerCase();

/** Map id -> criterion text (first occurrence wins). */
export function parseAcs(md) {
  const acs = new Map();
  for (const line of String(md).split('\n')) {
    const m = line.match(ROW);
    if (m && !acs.has(m[1])) acs.set(m[1], m[2].replace(/\|\s*$/, '').trim());
  }
  return acs;
}

export function acDiff(oldMd, newMd) {
  const a = parseAcs(oldMd);
  const b = parseAcs(newMd);
  const added = [];
  const changed = [];
  for (const [id, text] of b) {
    if (!a.has(id)) added.push({ id, text });
    else if (norm(a.get(id)) !== norm(text)) changed.push({ id, text, was: a.get(id) });
  }
  const removed = [...a].filter(([id]) => !b.has(id)).map(([id, text]) => ({ id, text }));
  return { added, removed, changed };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const val = (f) => args[args.indexOf(f) + 1];
  if (!args.includes('--old') || !args.includes('--new')) {
    console.error('Usage: node ac-diff.mjs --old <approved.md> --new <revised.md>');
    process.exit(2);
  }
  const d = acDiff(readFileSync(val('--old'), 'utf8'), readFileSync(val('--new'), 'utf8'));
  console.log(JSON.stringify(d, null, 2));
  process.exit(d.added.length || d.changed.length ? 3 : 0);
}
