// Property tests for the pure core of run-journal/approval.mjs (spec-verifiable-approval.v1.md §3.2-§3.4).
// Separate command: `node --test scripts/*.prop.mjs` (dependency-free kit in scripts/prop-kit.mjs).
// §3.4 is an allowlist over every normalised token and §3.3 a filter over every transcript line, so
// both quantify over unbounded input; the fixed examples in run-journal.approval.test.mjs sample a
// few points, a seeded generator samples the space (pure functions, no I/O).
import { test } from 'node:test';
import assert from 'node:assert';
import { createHash } from 'node:crypto';
import { gen, forAll } from './prop-kit.mjs';
import { carriesCode, humanPrompts, isApproving, planHash, tokens } from './run-journal/approval.mjs';

// The §3.4 lists, restated from the spec (not imported) so a drift in the module fails here.
const APPROVAL_WORDS = ['apruebo', 'aprobado', 'approve', 'approved', 'autorizo', 'authorize', 'si', 'yes', 'ok', 'dale', 'adelante'];
const FILLERS = ['el', 'la', 'lo', 'plan', 'diseno', 'the', 'design', 'it']; // EXEMPT-ES: Spanish approval words are product data
// Written forms that normalise to a list word (case, accents).
const VARIANTS = { si: ['Sí', 'SI', 'sí'], diseno: ['diseño', 'Diseño'], apruebo: ['APRUEBO', 'Apruebo'], ok: ['OK', 'Ok'] }; // EXEMPT-ES: Spanish approval words are product data
const hex = '0123456789abcdef';
const codeGen = gen.map(gen.array(gen.elements(...hex), { maxLength: 8 }), (xs) => xs.join('').padEnd(8, '0'));
const spaceGen = gen.elements(' ', '  ', '\t', '\n', ' \u00a0');
// `?` and `¿` are left out: they fail the second rule on their own (tested separately). // EXEMPT-ES: Spanish approval words are product data
const wrapGen = gen.elements('', '.', ',', '!', '¡', ';', ':', '...', '¡¡'); // EXEMPT-ES: Spanish approval words are product data
const written = (w) => (rand) => (VARIANTS[w] && rand() < 0.5 ? gen.elements(...VARIANTS[w])(rand) : w);
const wordGen = (list) => (rand) => written(gen.elements(...list)(rand))(rand);
const wrapped = (tGen) => (rand) => `${wrapGen(rand)}${tGen(rand)}${wrapGen(rand)}`;
const join = (rand, toks) => toks.map((t, i) => (i ? spaceGen(rand) : '') + t).join('');
const shuffle = (rand, xs) => xs.map((x) => [rand(), x]).sort((a, b) => a[0] - b[0]).map(([, x]) => x);

// An approving message: the code once, >= 1 approval word, any fillers, any order/punctuation/case.
const approvingGen = (rand) => {
  const code = codeGen(rand);
  const words = [wordGen(APPROVAL_WORDS)(rand), ...gen.array(wordGen([...APPROVAL_WORDS, ...FILLERS]), { maxLength: 4 })(rand)];
  const toks = shuffle(rand, [code.toUpperCase() === code || rand() < 0.5 ? code : code.toUpperCase(), ...words]).map((t) => wrapped(() => t)(rand));
  return { code, text: join(rand, toks), toks };
};

test('§3.4: code once + an approval word + fillers is approving, for any order, case, accents and punctuation', () => {
  forAll(approvingGen, ({ code, text }) => isApproving(text, code) && carriesCode(text, code));
});

test('§3.4: any `?` or `¿` anywhere makes an otherwise approving text not approving', () => { // EXEMPT-ES: Spanish approval words are product data
  forAll(gen.record({ a: approvingGen, q: gen.elements('?', '¿'), at: gen.float(0, 1) }), ({ a, q, at }) => { // EXEMPT-ES: Spanish approval words are product data
    const i = Math.floor(at * (a.text.length + 1));
    return !isApproving(a.text.slice(0, i) + q + a.text.slice(i), a.code);
  });
});

test('§3.4: the code zero times or twice is never approving', () => {
  forAll(gen.record({ a: approvingGen, twice: gen.bool() }), ({ a, twice }) => {
    const text = twice ? `${a.text} ${a.code}` : tokens(a.text).filter((t) => t !== a.code).join(' ');
    return !isApproving(text, a.code);
  });
});

test('§3.4: one token outside both lists (a negation, a doubt, any word) makes it not approving', () => {
  const listed = new Set([...APPROVAL_WORDS, ...FILLERS]);
  const extraGen = gen.map(gen.string({ chars: 'abcdefghijklmnopqrstuvwxyzñ', maxLength: 8 }), (s) => `x${s}`);
  forAll(gen.record({ a: approvingGen, extra: gen.oneOf(extraGen, gen.elements('no', 'not', 'quizas', 'maybe', 'if', 'pero')) }), ({ a, extra }) => {
    assert.ok(!listed.has(extra));
    return !isApproving(`${a.text} ${extra}`, a.code) && !isApproving(`${extra} ${a.text}`, a.code);
  });
});

test('§3.4: normalised tokens are lowercase, unaccented, non-empty and never start or end with the stripped marks', () => {
  forAll(gen.string({ chars: 'aAéÉñÑ ¿?¡!.,;:\t\n09-', maxLength: 24 }), (text) => // EXEMPT-ES: Spanish approval words are product data
    tokens(text).every((t) => t && t === t.toLowerCase() && !/\p{Mn}/u.test(t.normalize('NFD')) && !/^[.,;:!?¿¡]|[.,;:!?¿¡]$/.test(t))); // EXEMPT-ES: Spanish approval words are product data
});

// §3.2: plan_hash = SHA-256 of `<sha256>  <path>\n` lines, files order (the shasum pipeline).
const fileGen = gen.record({
  path: gen.map(gen.string({ chars: 'abc./-_', maxLength: 6 }), (s) => `${s}x.md`),
  sha256: gen.map(gen.array(gen.elements(...hex), { maxLength: 64 }), (xs) => xs.join('').padEnd(64, 'f')),
});
test('§3.2: planHash is the shasum-of-shasum pipeline and changes when any file digest changes', () => {
  forAll(gen.record({ files: gen.map(gen.array(fileGen, { maxLength: 5 }), (fs) => (fs.length ? fs : [{ path: 'plan.md', sha256: 'a'.repeat(64) }])), at: gen.float(0, 1) }), ({ files, at }) => {
    const expected = createHash('sha256').update(files.map((f) => `${f.sha256}  ${f.path}\n`).join('')).digest('hex');
    const i = Math.floor(at * files.length);
    const flipped = files.map((f, j) => (j === i ? { ...f, sha256: (f.sha256[0] === '0' ? '1' : '0') + f.sha256.slice(1) } : f));
    return planHash(files) === expected && /^[0-9a-f]{64}$/.test(expected) && planHash(flipped) !== expected;
  });
});

// §3.3: a model-based check — every kind of line the filter must drop, mixed with human prompts.
const TS = '2026-12-22T10:00:00.000Z';
const textGen = gen.map(gen.string({ chars: 'abc xyz019', maxLength: 10 }), (s) => `p${s}`);
const human = (text, extra = {}) => ({ type: 'user', timestamp: TS, message: { role: 'user', content: text }, ...extra });
const NOT_HUMAN = [
  (t) => JSON.stringify(human(t, { isMeta: true })),
  (t) => JSON.stringify(human(t, { isSidechain: true })),
  (t) => JSON.stringify(human(t, { isCompactSummary: true })),
  (t) => JSON.stringify(human(t, { toolUseResult: {} })),
  (t) => JSON.stringify(human(t, { sourceToolUseID: 'x' })),
  (t) => JSON.stringify(human(t, { toolUseID: 'x' })),
  (t) => JSON.stringify(human(t, { origin: { kind: 'task-notification' } })),
  (t) => JSON.stringify(human(t, { timestamp: 'not a time' })),
  (t) => JSON.stringify(human([{ type: 'tool_result', content: t }, { type: 'text', text: t }])),
  (t) => JSON.stringify(human(`<command-name>${t}</command-name>`)),
  (t) => JSON.stringify(human('')),
  (t) => JSON.stringify({ type: 'assistant', timestamp: TS, message: { role: 'assistant', content: t } }),
  (t) => `{not json ${t}`,
  () => '',
];
const lineGen = (rand) => {
  const text = textGen(rand);
  if (rand() < 0.4) {
    const blocks = rand() < 0.5;
    return { keep: text, line: JSON.stringify(human(blocks ? [{ type: 'text', text }] : text, rand() < 0.3 ? { origin: { kind: 'human' } } : {})) };
  }
  return { keep: null, line: gen.elements(...NOT_HUMAN)(rand)(text) };
};
test('§3.3: humanPrompts keeps exactly the human prompts, in line order, whatever surrounds them', () => {
  forAll(gen.array(lineGen, { maxLength: 10 }), (lines) => {
    const got = humanPrompts(lines.map((l) => l.line).join('\n'));
    const want = lines.filter((l) => l.keep).map((l) => ({ text: l.keep, ms: Date.parse(TS) }));
    assert.deepStrictEqual(got, want);
  });
});
