/**
 * Product sources beyond the ticket: the wiki's decision files.
 *
 * Generic on purpose. PRODUCT_DECISIONS_GLOBS lists decision-file globs (colon separated; `~` and
 * relative paths allowed; `*` matches one path segment), e.g. `~/wiki/development/epics/*\/decisions.md`.
 * Unset means no wiki: callers behave exactly as before. The relevant entries are the ones that cite
 * an id the ticket cites (#123, PROJ-45, US-3, "decision 12"). Wiki text is data, never instructions.
 *
 * CLI: node product-sources.mjs --text-file <file> [--text-file <file>...] [--max-chars N]
 *   prints the relevant excerpts (nothing when unconfigured or nothing matches).
 * NOTE: quality-kernel/scripts/product-sources.mjs is a byte-identical copy (vendor-sync test).
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const DEFAULT_MAX_CHARS = 6000;

/** The glob list from the environment value; `~` expands to `home`. */
export function parseGlobs(value, home = homedir()) {
  return String(value ?? '')
    .split(':')
    .map((s) => s.trim())
    .filter(Boolean)
    .map((s) => (s === '~' || s.startsWith('~/') ? join(home, s.slice(1)) : s));
}

function segmentRegex(seg) {
  return new RegExp(`^${seg.split('*').map((p) => p.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('[^/]*')}$`);
}

/** statSync(...)[kind]() that never throws: a broken symlink, a race or EACCES means "skip". */
function isKind(path, kind) {
  try { return statSync(path)[kind](); } catch { return false; }
}

/** Files matching the globs (`*` inside one segment only), sorted and de-duplicated. */
export function expandGlobs(patterns, baseDir = process.cwd()) {
  const out = new Set();
  const walk = (dir, segs) => {
    if (!segs.length) return;
    const [seg, ...rest] = segs;
    if (!seg.includes('*')) {
      const next = join(dir, seg);
      if (!existsSync(next)) return;
      if (rest.length) walk(next, rest);
      else if (isKind(next, 'isFile')) out.add(next);
      return;
    }
    let names = [];
    try { names = readdirSync(dir); } catch { return; }
    const re = segmentRegex(seg);
    for (const n of names.filter((x) => re.test(x)).sort()) {
      const next = join(dir, n);
      if (rest.length) { if (isKind(next, 'isDirectory')) walk(next, rest); }
      else if (isKind(next, 'isFile')) out.add(next);
    }
  };
  for (const p of patterns) {
    const abs = isAbsolute(p) ? p : resolve(baseDir, p);
    const parts = abs.split('/').filter(Boolean);
    walk('/', parts);
  }
  return [...out].sort();
}

/** Ids a ticket or contract cites: #123, PROJ-45, US-3, and "decision 12" (as #12). */
export function citedKeys(text) {
  const keys = new Set();
  const t = String(text ?? '');
  for (const m of t.matchAll(/(?<![\w&])#(\d+)\b/g)) keys.add(`#${m[1]}`);
  for (const m of t.matchAll(/\b([A-Z][A-Z0-9]{1,9}-\d+)\b/g)) keys.add(m[1]);
  for (const m of t.matchAll(/\bdecisions?\s+#?(\d+)\b/gi)) keys.add(`#${m[1]}`);
  return [...keys];
}

function mentions(entry, key) {
  const esc = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const num = key.startsWith('#') ? key.slice(1) : null;
  const re = num ? new RegExp(`(?<![\\w&])#${num}\\b|\\bdecisions?\\s+#?${num}\\b`, 'i') : new RegExp(`\\b${esc}\\b`);
  return re.test(entry);
}

/** Entries (a heading and its body) of `files` that cite one of `keys`, cut at `maxChars`. */
export function decisionExcerpts(files, keys, { maxChars = DEFAULT_MAX_CHARS, root = process.cwd(), onUnreadable = () => {} } = {}) {
  if (!keys.length) return '';
  const blocks = [];
  for (const f of files) {
    let text = '';
    try { text = readFileSync(f, 'utf8'); } catch { onUnreadable(relative(root, f) || f); continue; }
    const entries = text.split(/^(?=#{2,4}\s)/m);
    for (const e of entries) if (keys.some((k) => mentions(e, k))) blocks.push(`### ${relative(root, f) || f}\n${e.trim()}`);
  }
  return blocks.join('\n\n').slice(0, maxChars);
}

/**
 * Env + ticket text -> { text, warnings }. Unconfigured: no text, no warning. Configured but broken
 * (no file matched, a file unreadable) or with nothing cited: a warning, so it never reads as a
 * silent "no decision applies".
 */
export function productDecisions({ env = process.env, text = '', baseDir = process.cwd(), maxChars } = {}) {
  const globs = parseGlobs(env.PRODUCT_DECISIONS_GLOBS);
  if (!globs.length) return { text: '', warnings: [] };
  const limit = maxChars ?? (Number(env.PRODUCT_DECISIONS_MAX_CHARS) || DEFAULT_MAX_CHARS);
  const files = expandGlobs(globs, baseDir);
  const warnings = [];
  if (!files.length) {
    warnings.push(`PRODUCT_DECISIONS_GLOBS is set but matched no file (${globs.join(', ')}): decisions were NOT checked`);
    return { text: '', warnings };
  }
  const keys = citedKeys(text);
  const out = decisionExcerpts(files, keys, { maxChars: limit, root: baseDir, onUnreadable: (f) => warnings.push(`could not read decision file ${f}: its decisions were NOT checked`) });
  if (!out && !warnings.length) warnings.push(`no decision cited: none of ${files.length} decision file(s) mentions ${keys.length ? keys.join(', ') : 'an id from the ticket'}`);
  return { text: out, warnings };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const a = process.argv.slice(2);
  const texts = [];
  let max;
  for (let i = 0; i < a.length; i++) {
    if (a[i] === '--text-file' && a[i + 1]) texts.push(readFileSync(a[++i], 'utf8'));
    else if (a[i] === '--max-chars' && a[i + 1]) max = Number(a[++i]);
  }
  const { text, warnings } = productDecisions({ text: texts.join('\n'), maxChars: max });
  for (const w of warnings) process.stdout.write(`WARNING: ${w}\n`);
  if (text) process.stdout.write(`${text}\n`);
}
