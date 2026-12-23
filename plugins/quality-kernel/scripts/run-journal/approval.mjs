// Verifiable human approval of a run (spec: docs/agentic-harness/spec-verifiable-approval.v1.md, with
// the readings in spec-verifiable-approval.v1.resolutions.md, "R<n>" below). The human typed a short
// code bound to the approved files' contents; this finds that sentence in the session transcript and
// checks it, read-only. Every check returns a §3.6 reason; nothing here writes anywhere.
import { createHash } from 'node:crypto';
import { closeSync, constants as fsc, fstatSync, lstatSync, openSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { approvalShapeError, byteOrder, isApprovedPath } from './schema.mjs';

const sha256 = (b) => createHash('sha256').update(b).digest('hex');
// §3.2: SHA-256 of `<sha256>  <path>\n` lines in `files` order (= `shasum -a 256 <paths> | shasum -a 256`).
export const planHash = (files) => sha256(files.map((f) => `${f.sha256}  ${f.path}\n`).join(''));
const refusal = (reason, error) => ({ reason, error });
const SESSION_ID = /^[A-Za-z0-9-]{1,128}$/;
const isAbsent = (e) => ['ENOENT', 'ENOTDIR'].includes(e.code);

// Opens `path` without following a symlink and reads it if it is still a regular file: the bytes, or
// null when it is not a regular file. Throws what open and read throw.
function readRegularFile(path) {
  const fd = openSync(path, fsc.O_RDONLY | fsc.O_NOFOLLOW | fsc.O_NONBLOCK);
  try { return fstatSync(fd).isFile() ? readFileSync(fd) : null; } finally { closeSync(fd); }
}

// ---- §3.3 human prompts. Copied from plugins/aws-admin-guard/scripts/consent-core.mjs (humanPrompts,
// textOf) so that quality-kernel works on its own; the two copies may diverge on purpose. ----
function textOf(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content) || content.some((b) => b?.type === 'tool_result')) return null;
  const parts = content.filter((b) => b?.type === 'text').map((b) => b.text);
  return parts.length ? parts.join('\n') : null;
}
const parseJson = (line) => { try { return JSON.parse(line); } catch { return undefined; } };
const isUserEntry = (e) => e?.type === 'user' && !e.isMeta && !e.isSidechain && e.isCompactSummary !== true;
const isToolEntry = (e) => e.toolUseResult !== undefined || e.sourceToolUseID !== undefined || e.toolUseID !== undefined;
const isHumanOrigin = (e) => !e.origin || e.origin.kind === 'human';
const isHumanEntry = (e) => isUserEntry(e) && !isToolEntry(e) && isHumanOrigin(e);
// The entry's text when it is a prompt (not empty, not markup such as a command or a reminder), else null.
function promptText(e) {
  const text = textOf(e.message?.content);
  return typeof text === 'string' && text && !text.trimStart().startsWith('<') ? text : null;
}
// One transcript line -> { text, ms } when it is a human prompt with a valid timestamp, else null.
function promptOf(line) {
  const e = parseJson(line);
  if (!isHumanEntry(e)) return null;
  const text = promptText(e);
  const ms = Date.parse(e.timestamp);
  return text && Number.isFinite(ms) ? { text, ms } : null;
}
// Transcript text -> [{ text, ms }] in line order.
export const humanPrompts = (raw) => raw.split('\n').map(promptOf).filter(Boolean);

// ---- §3.4 approving wording (pure) ----
const APPROVAL_WORDS = new Set(['apruebo', 'aprobado', 'approve', 'approved', 'autorizo', 'authorize', 'si', 'yes', 'ok', 'dale', 'adelante']);
const FILLERS = new Set(['el', 'la', 'lo', 'plan', 'diseno', 'the', 'design', 'it']); // EXEMPT-ES: Spanish approval words are product data
// R13: "whitespace" is JavaScript's /\s+/.
export const tokens = (text) => text.normalize('NFD').replace(/\p{Mn}/gu, '').toLowerCase().split(/\s+/)
  .map((t) => t.replace(/^[.,;:!?¿¡]+|[.,;:!?¿¡]+$/g, '')).filter(Boolean); // EXEMPT-ES: Spanish approval words are product data
export const carriesCode = (text, code) => tokens(text).includes(code);
export function isApproving(text, code) {
  const ts = tokens(text);
  if (ts.filter((t) => t === code).length !== 1 || /[?¿]/.test(text)) return false; // EXEMPT-ES: Spanish approval words are product data
  const rest = ts.filter((t) => t !== code);
  return rest.some((t) => APPROVAL_WORDS.has(t)) && rest.every((t) => APPROVAL_WORDS.has(t) || FILLERS.has(t));
}

// ---- files (§3.2 path on disk) ----
const badPath = (error) => ({ bad: 'file_path', error });
const badRead = (error) => ({ bad: 'file_unreadable', error });

// Component `cur` of `path` (`last`: the file itself) -> null when it is a real directory (a regular
// file when last), else the bad state.
function componentState(cur, path, last) {
  let st;
  try { st = lstatSync(cur); } catch (e) {
    return isAbsent(e) ? badPath(`${path} is missing`) : badRead(`${path}: ${e.code}`);
  }
  const kindOk = last ? st.isFile() : st.isDirectory();
  return st.isSymbolicLink() || !kindOk ? badPath(`${path} is not a regular, non-symlinked file`) : null;
}

// The hash of the file at `abs` (org path `path`), read without following a symlink.
function hashState(abs, path) {
  try {
    const bytes = readRegularFile(abs);
    return bytes ? { sha256: sha256(bytes) } : badPath(`${path} is not a regular file`);
  } catch (e) {
    return ['ENOENT', 'ELOOP'].includes(e.code) ? badPath(`${path} changed while it was read`) : badRead(`${path} cannot be read: ${e.code || e.message}`);
  }
}

// -> { sha256 } | { bad: 'file_path' | 'file_unreadable', error }. No component below the org folder may
// be a symlink and the last one must be a regular file.
function fileState(org, path) {
  if (!isApprovedPath(path)) return badPath(`${JSON.stringify(path)} is not an org-relative path`);
  const segs = path.split('/');
  let cur = org;
  for (const [i, seg] of segs.entries()) {
    cur = join(cur, seg);
    const bad = componentState(cur, path, i === segs.length - 1);
    if (bad) return bad;
  }
  return hashState(cur, path);
}

// Files -> [{ path, sha256 }] in byte order, or the first refusal of check 3 (all files), then 4.
function hashAll(org, paths) {
  const states = paths.map((p) => fileState(org, p));
  const first = (kind) => states.find((s) => s.bad === kind);
  const bad = first('file_path') || first('file_unreadable');
  return bad ? refusal(bad.bad, bad.error) : { files: paths.map((path, i) => ({ path, sha256: states[i].sha256 })) };
}

// ---- transcript (D3, §3.6 checks 7-11) ----
const homeError = (env) => (env.HOME && isAbsolute(env.HOME) ? null : refusal('session_env', 'HOME is unset, empty or not absolute'));
const sessionError = (env) => (SESSION_ID.test(env.CLAUDE_CODE_SESSION_ID ?? '') ? null : refusal('session_env', 'CLAUDE_CODE_SESSION_ID is unset or not [A-Za-z0-9-]{1,128}'));
const rootOf = (env) => join(env.HOME, '.claude', 'projects');

const lstatOrNull = (p) => { try { return lstatSync(p); } catch (e) { if (isAbsent(e)) return null; throw e; } };
// lstat of the slug directory and of the transcript in it -> { dirSt, st } (null = absent) | refusal.
function transcriptStats(root, slug, path) {
  try {
    const dirSt = lstatOrNull(join(root, slug));
    return { dirSt, st: dirSt && lstatOrNull(path) };
  } catch (e) { return refusal('transcript_unreadable', `cannot inspect the transcript: ${e.code}`); }
}
const isMissing = ({ dirSt, st }) => !dirSt || (!dirSt.isSymbolicLink() && !st);
const isIrregular = ({ dirSt, st }) => dirSt.isSymbolicLink() || st.isSymbolicLink() || !st.isFile();

// The text of the transcript at `path`, once it resolves inside `root`.
function transcriptText(root, rel, path) {
  try {
    if (!realpathSync.native(path).startsWith(`${realpathSync.native(root)}/`)) return refusal('transcript_path', `${rel} resolves outside the projects root`);
    const bytes = readRegularFile(path);
    return bytes ? { text: bytes.toString('utf8') } : refusal('transcript_path', `${rel} is not a regular file`);
  } catch (e) {
    return refusal('transcript_unreadable', `cannot read the transcript ${rel}: ${e.code || e.message}`);
  }
}

// The transcript at <root>/<rel> -> { text } | refusal. R1: a path that does not exist is check 9
// (missing), never check 8; check 8 applies to what exists.
function readTranscript(root, rel) {
  const [slug, file] = rel.split('/');
  const path = join(root, slug, file);
  const stats = transcriptStats(root, slug, path);
  if (stats.reason) return stats;
  if (isMissing(stats)) return refusal('transcript_missing', `no transcript at ${rel}`);
  if (isIrregular(stats)) return refusal('transcript_path', `${rel} is a symlink or not a regular file`);
  return transcriptText(root, rel, path);
}

// The slug directories of the projects root -> { slugs } | refusal.
function listSlugs(root) {
  try { return { slugs: readdirSync(root) }; } catch (e) {
    return e.code === 'ENOENT' ? refusal('transcript_missing', 'no projects root') : refusal('transcript_unreadable', `cannot list the projects root: ${e.code}`);
  }
}

// D3: the single <root>/*/<session>.jsonl (R14: slug directories starting with "." are searched too).
function locate(env) {
  const root = rootOf(env);
  const name = `${env.CLAUDE_CODE_SESSION_ID}.jsonl`;
  const listed = listSlugs(root);
  if (listed.reason) return listed;
  let found;
  try { found = listed.slugs.filter((s) => lstatOrNull(join(root, s, name)) !== null); } catch (e) {
    return refusal('transcript_unreadable', `cannot search the projects root for ${name}: ${e.code}`);
  }
  if (found.length === 0) return refusal('transcript_missing', `no transcript ${name} under the projects root`);
  if (found.length > 1) return refusal('transcript_ambiguous', `${found.length} transcripts named ${name}`);
  const rel = `${found[0]}/${name}`;
  const t = readTranscript(root, rel);
  return t.reason ? t : { ...t, rel };
}

// ---- approve (§3.5) ----
function pathsError(paths) {
  if (paths.length === 0) return refusal('file_path', 'at least one --file is required');
  return new Set(paths).size !== paths.length ? refusal('file_path', 'a file is given twice') : null;
}

// The approval of `files` given by the latest human prompt in transcript `t` that carries their code
// (checks 13, 12, then 2), or the refusal.
function approvalIn(t, files, planRef) {
  const plan_hash = planHash(files);
  const code = plan_hash.slice(0, 8);
  const withCode = humanPrompts(t.text).filter((p) => carriesCode(p.text, code));
  if (withCode.length === 0) return refusal('quote_not_found', `no human prompt carries the code ${code}`);
  const latest = withCode[withCode.length - 1];
  if (!isApproving(latest.text, code)) return refusal('not_approving', `the latest prompt with the code ${code} is not an approval`);
  const approval = { quote: latest.text, ts: new Date(latest.ms).toISOString(), code, transcript: t.rel, files, plan_hash };
  // plan_ref is the caller's (run_started); any approved file stands in for it here.
  const shape = approvalShapeError({ plan_ref: planRef, approval });
  return shape ? refusal('shape', shape) : { approval };
}

// `approve` (§3.5). R2 order: 3, 4 (files), 7 (environment), 9, 10, 8, 11 (transcript), 13, 12 (prompt),
// then 2 (the approval it would print, e.g. a quote over 500 characters).
// -> { approval } | { reason, error }.
export function approve(org, paths, env) {
  const bad = pathsError(paths);
  if (bad) return bad;
  const sorted = [...paths].sort(byteOrder);
  const hashed = hashAll(org, sorted);
  if (hashed.reason) return hashed;
  const envBad = homeError(env) || sessionError(env);
  if (envBad) return envBad;
  const t = locate(env);
  return t.reason ? t : approvalIn(t, hashed.files, sorted[0]);
}

// ---- append and resume (§3.6) ----
// Checks 12-14 of a recorded approval against the transcript text: the reason, or null.
// R3: check 13 matches the FIRST line with text = quote at ts; check 14 looks after that line.
function quoteError(a, text) {
  if (!isApproving(a.quote, a.code)) return 'not_approving';
  const prompts = humanPrompts(text);
  const at = Date.parse(a.ts);
  const i = prompts.findIndex((p) => p.text === a.quote && p.ms === at);
  if (i < 0) return 'quote_not_found';
  return prompts.slice(i + 1).some((p) => carriesCode(p.text, a.code) && !isApproving(p.text, a.code)) ? 'revoked' : null;
}

// Checks 3, 4 (files), 5 (file hashes) and 6 (plan_hash) of a recorded approval: null or the refusal.
function filesRefusal(org, a) {
  const hashed = hashAll(org, a.files.map((f) => f.path));
  if (hashed.reason) return hashed;
  const changed = a.files.find((f, i) => hashed.files[i].sha256 !== f.sha256);
  if (changed) return refusal('file_hash', `${changed.path} changed since the approval`);
  return planHash(a.files) !== a.plan_hash ? refusal('plan_hash', 'plan_hash is not the hash of the approved files') : null;
}

// Checks 9, 10, 8, 11 (transcript), then 12-14 (quote) of a recorded approval: null or the refusal.
function transcriptRefusal(env, a) {
  const t = readTranscript(rootOf(env), a.transcript);
  if (t.reason) return t;
  const why = quoteError(a, t.text);
  return why ? refusal(why, `the approval does not hold: ${why}`) : null;
}

// `append` of run_started (§3.6, table order; R1: 9 before 8). The record already passed every
// non-approval rule. -> null | { reason, error }.
export function appendRefusal(org, record, env) {
  if (!Object.hasOwn(record, 'approval')) return refusal('missing', 'run_started needs an approval (run `approve` first)');
  const shape = approvalShapeError(record);
  if (shape) return refusal('shape', shape);
  return filesRefusal(org, record.approval) || homeError(env) || transcriptRefusal(env, record.approval);
}

// [approval_invalid] with the first failing of checks 6, 8, 9, 12, 13, 14, or [].
function invalidDivergence(approval, t) {
  const reason = [planHash(approval.files) !== approval.plan_hash ? 'plan_hash' : null, t.reason || quoteError(approval, t.text)].find(Boolean);
  return reason ? [{ kind: 'approval_invalid', reason }] : [];
}
// [plan_changed_since_approval] naming every approved file that is gone or changed, or [].
function changedDivergence(approval, states) {
  const files = approval.files.filter((f, i) => states[i].bad || states[i].sha256 !== f.sha256).map((f) => f.path);
  return files.length ? [{ kind: 'plan_changed_since_approval', files }] : [];
}

// `resume` (§3.6): every applicable check. -> { indeterminate: { reason, error } } | { divergences }.
// Exit-2 results win (table order 4, 7, 11); otherwise approval_invalid (first of 6, 8, 9, 12, 13, 14),
// then plan_changed_since_approval.
export function resumeDivergences(org, approval, env) {
  if (approval === undefined) return { divergences: [{ kind: 'approval_invalid', reason: 'missing' }] };
  const states = approval.files.map((f) => fileState(org, f.path));
  const unreadable = states.find((s) => s.bad === 'file_unreadable');
  if (unreadable) return { indeterminate: refusal('file_unreadable', unreadable.error) };
  const envBad = homeError(env);
  if (envBad) return { indeterminate: envBad };
  const t = readTranscript(rootOf(env), approval.transcript);
  if (t.reason === 'transcript_unreadable') return { indeterminate: t };
  return { divergences: [...invalidDivergence(approval, t), ...changedDivergence(approval, states)] };
}
