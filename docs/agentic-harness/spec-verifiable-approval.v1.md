# Spec — verifiable human approval for `/develop` (v1, minimal; delta on the run journal)

Status: DRAFT, minimal scope chosen by the human at the intention gate (2026-12-22). Delta contract beside `spec-run-journal.v1.md` (the "journal spec"); fold it in when it ships.

## 0. Residual risk (read first)

This shows that a sentence the human typed, carrying a code bound to the files' contents, is in a transcript under `$HOME/.claude/projects`. It covers approvals that are only claimed or relayed in words (by an agent, a brief or a message), and an honest orchestrator's mistakes: quoting an old "sí, dale", or building from files changed after the approval. It does **not** cover an agent that forges the evidence. Every agent of the run is a process with the user's own write access [INFERRED], and such a process can set `HOME` and `CLAUDE_CODE_SESSION_ID` or write a transcript line. The stronger guarantee holds only where something else blocks agent writes under `$HOME/.claude/projects`: for example aws-admin-guard (OBSERVED blocking such writes in this session), or a permission mode that denies them.

## 1. Decisions

| # | Decision | By | Why |
|---|---|---|---|
| D1 | The human types a short code, the first 8 hex characters of the plan hash (`apruebo 8e5b4f65`). A button or question-dialog answer does not count. | human | Without a code, any earlier "sí, dale" in a transcript could be presented as approval of this plan. |
| D2 | Minimal scope: one new subcommand `approve`; `run_started` requires a valid approval; `resume` re-verifies it. No re-approval during a run; forge unchanged. | human | The full version kept growing and the blind review kept finding gaps. |
| D3 | `approve` finds the transcript itself: the single match of `$HOME/.claude/projects/*/<CLAUDE_CODE_SESSION_ID>.jsonl`; no path is passed in. | orchestrator | Claude Code sets the variable and this session's file exists at that path (OBSERVED). Honouring `HOME` keeps tests hermetic. |
| D4 | A changed approved file or a transcript gone at resume makes resume STOP; the human starts a new run. | orchestrator | Simpler than mid-run re-approval, and never wrong. |
| D5 | A relocated `CLAUDE_CONFIG_DIR` is not supported; the code binds file contents only, not the run id or `base_sha`. | orchestrator | Only `$HOME/.claude/projects` is searched; two runs over identical files would both be approved content. |

## 2. Glossary

| Term | Definition |
|---|---|
| org folder, journal, fold, `--expect-seq`, torn record, divergence, regate | As in the journal spec §2–§5. |
| approved files | The plan file, `system.design.md`, and every contract and design file the plan names next to a feature, as org-relative paths; each `## Chosen option` is written before the code is computed, so the picks are inside the hash. |
| plan hash, code | §3.2. The code is the first 8 characters of the plan hash. |
| projects root · real projects root | `$HOME/.claude/projects` · its `realpath` (symlinks above and at `projects`, e.g. macOS `/var` → `/private/var`, are resolved; see check 8). |
| orchestrator · Phase 2 (approval gate) · Phase 3 | The main Claude Code session running `/develop` (`commands/develop.md`) · its "Phase 2 — APPROVAL GATE" (the one human stop) · its "Phase 3 — Build autonomously". The intention gate is forge's own pause (`forge.md`), unchanged here. |
| `## Chosen option` | The heading in each design file (`system.design.md`, `<id>.design.md` in the contracts folder) under which the orchestrator writes the human's pick in Phase 2. At the gate, any human reply containing the shown code makes the orchestrator run `approve`, which decides (VA-10). |
| transcript | The session file `<projects root>/<slug>/<session id>.jsonl`. |
| human prompt · approving · approval | §3.3 · §3.4 · §3.1 (the object `approve` prints and `run_started` carries). |
| `Task brief` | The fenced block in `commands/develop.md`, under a heading containing `Task brief`, that the orchestrator sends to each task subagent. |

## 3. Data and interface

### 3.1 `run_started` gains `approval`

```json
{"v":1,"type":"run_started","run_id":"0123456789abcdef","plan_ref":"plan.md","repos":[{"name":"app","base_sha":"<40-hex>"}],
 "approval":{"quote":"apruebo 8e5b4f65","ts":"2026-12-22T10:00:00.000Z","code":"8e5b4f65","transcript":"proj/s1.jsonl",
   "files":[{"path":"design.md","sha256":"a67f40f22dbb4093323c90265661f90b4aa46ff80b63fc798c923db900edd0c9"},
            {"path":"plan.md","sha256":"310c3b1f10b8964468e6710b4f9eebc5024dc0ceb6c6f0713ba13bfdec23f629"}],
   "plan_hash":"8e5b4f657cba9721d16f2b260fcba0f8e16c3effed9a399684049be0bad2e77d"}}
```

Shape rules (checked by `append` and by fold; a journal line that breaks them is corrupt):

- `approval` has exactly the six fields shown.
- `quote` is 1–500 characters; `ts` is exactly `YYYY-MM-DDTHH:MM:SS.sssZ` and a real calendar instant; `plan_hash` is 64 lowercase hex and `code` equals its first 8 characters.
- `files` has 1–100 entries of exactly `{path, sha256}` (`sha256` 64 lowercase hex, `path` per §3.2 path syntax; shape checks syntax only, check 3 checks the disk), unique, in ascending byte order of `path`, including `plan_ref`.
- `transcript` is `<slug>/<id>.jsonl` relative to the projects root: two segments, neither `.` nor `..`, no `\`, no control character. It is recorded because a resumed session may have another session id [INFERRED].

### 3.2 Paths and hashing

- **Path syntax**: relative to the org folder, `/`-separated. Forbidden: leading `/`, an empty, `.` or `..` segment, `\`, control characters (U+0000–U+001F, U+007F).
- **Path on disk**: no component of `<org>/<path>` below the org folder is a symlink, and the last one is a regular file.
- **Plan hash**: SHA-256 (UTF-8) of the lines `<sha256 of the file's raw bytes><two spaces><path>\n`, concatenated in `files` order. It equals the first field of `cd <org> && shasum -a 256 <paths in byte order> | shasum -a 256`; the code is that pipeline's output cut to 8 characters (`cut -c1-8`), which is how the orchestrator shows it.

### 3.3 Human prompt

The transcript is read as UTF-8 and split on `\n`. Blank or non-JSON lines are skipped, never errors. A line is a human prompt when all hold:

1. a JSON object with `type` `"user"`; `isMeta` and `isSidechain` absent or falsy; `isCompactSummary` not `true`;
2. none of the keys `toolUseResult`, `sourceToolUseID`, `toolUseID` present, whatever the value, `null` included (question-dialog answers are tool results [INFERRED]);
3. `origin` absent or falsy, or `origin.kind` is `"human"`;
4. a text: `message.content` if it is a string. If it is an array with no `tool_result` element, its `text` elements joined by `\n`, and none means no text. Any other `content`: no text;
5. the text non-empty, and its first non-whitespace character not `<`;
6. `Date.parse(timestamp)` (JavaScript) is a finite number. Its instant, normalised with `new Date(ms).toISOString()` (`YYYY-MM-DDTHH:MM:SS.sssZ`), is what `approve` records as `ts`; matching compares `Date.parse` of both sides as millisecond instants.

`promptSource` is not read. Implementation note: this is `humanPrompts` in `plugins/aws-admin-guard/scripts/consent-core.mjs`; copy or share it so that it works with only quality-kernel installed, and do not change aws-admin-guard.

### 3.4 Approving

Normalise: Unicode NFD, remove general category Mn, lowercase, split on whitespace, then strip leading and trailing `. , ; : ! ? ¿ ¡` from every token and drop empty tokens (`¡dale` → `dale`, `8e5b4f65?` → `8e5b4f65`). A token **carries the code** when it equals the code; "a prompt with the code" means one with such a token. The text is approving for a code when:

- exactly one token carries the code;
- the raw text contains no `?` and no `¿`; <!-- EXEMPT-ES: Spanish approval words are product data -->
- at least one token is an approval word (`apruebo`, `aprobado`, `approve`, `approved`, `autorizo`, `authorize`, `si`, `yes`, `ok`, `dale`, `adelante`);
- every other token is an approval word or a filler (`el`, `la`, `lo`, `plan`, `diseno`, `the`, `design`, `it`). <!-- EXEMPT-ES: Spanish approval words are product data -->

The last rule is an allowlist: a negation, a doubt or a condition fails without its own list; a question fails the second rule.

### 3.5 CLI (`run-journal.mjs`)

- **`approve --org <dir> --file <path> [--file <path>]...`** (read-only) hashes the files (any order), locates the transcript (D3) and takes the **latest** human prompt with the code (latest = last in transcript line order, whatever the timestamps), which must be approving (a later "no apruebo <code>" overrides an earlier "apruebo <code>"). It prints `{"ok":true,"approval":{...}}`, with that prompt's exact text as `quote` and its instant as `ts`, exit 0; or `{"ok":false,"error","reason"}`, exit 2.
- **`append`** (flags unchanged) also runs §3.6 for `run_started`; a refusal prints `reason`. **`resume`** (flags unchanged) adds two divergences (exit 1, `regate: null`): `{kind:"approval_invalid", reason}` and `{kind:"plan_changed_since_approval", files}`, the sorted approved paths that are missing, no longer a regular non-symlinked file, or whose digest changed.

### 3.6 Checks, reasons, exit codes

| # | Reason | Fails when | `approve` | `append` | `resume` |
|---|---|---|---|---|---|
| 1 | `missing` | `run_started` has no `approval` | — | 2 | `approval_invalid`, rest skipped |
| 2 | `shape` | a §3.1 rule breaks (`approve`: the selected prompt's text is over 500 characters) | 2 | 2 | journal corrupt: 2 |
| 3 | `file_path` | a path breaks §3.2, is missing, or is given twice | 2 | 2 | in `plan_changed_since_approval` |
| 4 | `file_unreadable` | a file exists but cannot be read | 2 | 2 | 2 |
| 5 | `file_hash` | a digest differs from its `sha256` | — | 2 | in `plan_changed_since_approval` |
| 6 | `plan_hash` | `plan_hash` ≠ the hash of the record's own `files` | — | 2 | `approval_invalid` |
| 7 | `session_env` | `HOME` unset, empty or not absolute (all three commands); `CLAUDE_CODE_SESSION_ID` unset or not `[A-Za-z0-9-]{1,128}` (`approve` only) | 2 | 2 | 2 |
| 8 | `transcript_path` | the slug directory or the final file is a symlink, the file is not regular, or its `realpath` does not start with the real projects root + `/` | 2 | 2 | `approval_invalid` |
| 9 | `transcript_missing` | no file at the path (`approve`: no match) | 2 | 2 | `approval_invalid` |
| 10 | `transcript_ambiguous` | more than one match | 2 | — | — |
| 11 | `transcript_unreadable` | the transcript cannot be read | 2 | 2 | 2 |
| 12 | `not_approving` | `approve`: the latest prompt with the code is not approving · `append`/`resume`: `quote` is not approving for `code` | 2 | 2 | `approval_invalid` |
| 13 | `quote_not_found` | `approve`: no human prompt has the code as a token (checked before 12) · `append`/`resume`: no human prompt has text equal to `quote` (exact) at the instant `ts` (milliseconds) | 2 | 2 | `approval_invalid` |
| 14 | `revoked` | `append`/`resume`: a human prompt on a later line than the prompt matched by check 13 carries the code and is not approving (`approve` reports this case as `not_approving`) | — | 2 | `approval_invalid` |

- **`approve`, `append`** stop at the first failure in table order and report it; an append's stale `--expect-seq` (exit 3) or invalid non-approval field (exit 2, no `reason`) is reported first, as today.
- **`resume`** runs all applicable checks: 3 and 5 for every file; the first failure among 6, 8, 9, 12, 13, 14 is the one `approval_invalid` reason. Any exit-2 result wins (`{ok:false, error, reason}`) even if divergences were found; otherwise a divergence gives 1, otherwise 0. Order: `approval_invalid`, `plan_changed_since_approval`, then the task divergences in the journal spec's order.

## 4. Acceptance criteria (EARS)

- **VA-01** WHEN `approve` runs and the latest human prompt carrying the code of the given files is approving THE SYSTEM SHALL print `approval` with `files` sorted with digests, `plan_hash`, `code`, `transcript` relative to the projects root, and that prompt's exact text and instant, and exit 0.
- **VA-02** IF a check that applies to `approve` in §3.6 fails THEN THE SYSTEM SHALL exit 2 and print its `reason`.
- **VA-03** THE SYSTEM SHALL classify transcript lines only by §3.3 and wording only by §3.4.
- **VA-04** WHEN `run_started` is appended with an `approval` that passes every check of §3.6 THE SYSTEM SHALL write it byte-for-byte as given and exit 0.
- **VA-05** IF a §3.6 check fails when `run_started` is appended THEN THE SYSTEM SHALL write nothing, create no run directory, exit 2, and print the first failing reason in table order.
- **VA-06** WHEN `resume` runs THE SYSTEM SHALL re-run checks 3–9 and 11–14 on the recorded approval, report the results with the precedence and order of §3.6 together with the task divergences, and set `regate` to `null` when any divergence exists.
- **VA-07** IF a journal's `run_started` has no `approval` THEN fold SHALL accept it and `resume` SHALL report `approval_invalid` with reason `missing`, exit 1.
- **VA-08** THE SYSTEM SHALL NOT modify the journal, a transcript, a repo or an approved file during `approve`, `fold` or `resume`, and SHALL NOT change aws-admin-guard's behaviour.
- **VA-09** WHEN `/develop` reaches Phase 2 THE SYSTEM SHALL write each `## Chosen option`, show the approved files and the code (the §3.2 pipeline), and ask the human in a plain message to type an approving message containing the code, offering no button or question-dialog option for it.
- **VA-10** WHEN a human reply at the approval gate contains the shown code (a token carrying it, §3.4) THE `/develop` command SHALL run `approve` and show its result; no other reply starts Phase 3. On exit 0 it SHALL append `run_started` with the printed `approval`. IF `approve` or the append exits 2 THEN it SHALL show the reason, build nothing, and ask again. IF the append exits 3 THEN it SHALL run `resume` on that run id and continue that run only if no approval divergence is reported, else stop; it SHALL NOT ask again or start a second run id for that approval.
- **VA-11** WHEN `resume` reports `approval_invalid` or `plan_changed_since_approval` THE `/develop` command SHALL stop, report it, and tell the human that a new run is needed.
- **VA-12** THE `Task brief` SHALL contain `see run_started of run <run-id>` and SHALL NOT contain any of the approval-claim words `approved`, `approves`, `approval granted`, `aprobado`, `aprobó`, `apruebo`, `autorizado`, `authorized` (case-insensitive, whole word). Limit: other phrasings of a claim are not detected.

## 5. Gherkin

```gherkin
Feature: Verifiable human approval in the run journal

  Background:
    Given a temporary HOME, CLAUDE_CODE_SESSION_ID "s1" and an org folder with repo "app" and its gate config
    And the org file "plan.md" containing "plan v1\n" and "design.md" containing "design v1\n"
    And the transcript "$HOME/.claude/projects/proj/s1.jsonl" holds a human prompt "apruebo 8e5b4f65" at "2026-12-22T10:00:00.000Z"

  Scenario: approve finds the typed approval
    When I run approve with --file "plan.md" --file "design.md"
    Then the exit code is 0
    And approval is {"quote":"apruebo 8e5b4f65","ts":"2026-12-22T10:00:00.000Z","code":"8e5b4f65","transcript":"proj/s1.jsonl","files":[{"path":"design.md","sha256":"a67f40f22dbb4093323c90265661f90b4aa46ff80b63fc798c923db900edd0c9"},{"path":"plan.md","sha256":"310c3b1f10b8964468e6710b4f9eebc5024dc0ceb6c6f0713ba13bfdec23f629"}],"plan_hash":"8e5b4f657cba9721d16f2b260fcba0f8e16c3effed9a399684049be0bad2e77d"}

  Scenario Outline: approve accepts only an approving human prompt
    Given the transcript's only line is <line>
    When I run approve with --file "plan.md" --file "design.md"
    Then the exit code is <exit>
    And "reason" is "<reason>"

    Examples:
      | line                                                            | exit | reason          |
      | a human prompt "Sí, apruebo el plan 8e5b4f65."                  | 0    |                 |
      | a human prompt "ok dale 8e5b4f65" with no origin field          | 0    |                 |
      | a human prompt "apruebo 36c741a1"                               | 2    | quote_not_found |
      | a human prompt "8e5b4f65"                                       | 2    | not_approving   |
      | a human prompt "apruebo 8e5b4f65?"                              | 2    | not_approving   |
      | a human prompt "no apruebo 8e5b4f65"                            | 2    | not_approving   |
      | a human prompt "si 8e5b4f65 pero cambia el diseno"              | 2    | not_approving   | <!-- EXEMPT-ES: Spanish approval words are product data -->
      | an "assistant" entry "apruebo 8e5b4f65"                         | 2    | quote_not_found |
      | a user entry "apruebo 8e5b4f65" whose content has a tool_result | 2    | quote_not_found |
      | a user entry "apruebo 8e5b4f65" with toolUseID null             | 2    | quote_not_found |
      | a user entry "apruebo 8e5b4f65" with isMeta true                | 2    | quote_not_found |
      | a user entry "apruebo 8e5b4f65" with origin kind "peer"         | 2    | quote_not_found |
      | human prompts "apruebo 8e5b4f65", then "no apruebo 8e5b4f65"    | 2    | not_approving   |
      | "no apruebo 8e5b4f65" at 10:05, then "apruebo 8e5b4f65" at 10:00 | 0    |                 |
      | "apruebo 8e5b4f65", then "no apruebo 8e5b4f65", both at 10:00   | 2    | not_approving   |
      | a human prompt "¡dale 8e5b4f65"                                 | 0    |                 | <!-- EXEMPT-ES: Spanish approval words are product data -->

  Scenario Outline: approve needs one real transcript and sound files
    Given <setup>
    When I run approve with <files>
    Then the exit code is 2
    And "reason" is "<reason>"

    Examples:
      | setup                                               | files                             | reason               |
      | CLAUDE_CODE_SESSION_ID is "../s1"                   | --file "plan.md"                  | session_env          |
      | the transcript is deleted                           | --file "plan.md"                  | transcript_missing   |
      | a copy of the transcript exists at "other/s1.jsonl" | --file "plan.md"                  | transcript_ambiguous |
      | the transcript is a symlink to a file outside HOME  | --file "plan.md"                  | transcript_path      |
      | nothing else                                        | --file "plan.md" --file "plan.md" | file_path            |
      | nothing else                                        | --file "../plan.md"               | file_path            |

  Scenario: a valid approval starts the run
    When I append run_started with the approval printed by approve and --expect-seq 0
    Then the exit code is 0
    And the journal holds 1 record

  Scenario Outline: append re-verifies the approval
    Given the approval printed by approve, then <change>
    When I append run_started with it and --expect-seq 0
    Then the exit code is 2
    And "reason" is "<reason>"
    And no directory ".quality-kernel/runs/0123456789abcdef" exists

    Examples:
      | change                                        | reason          |
      | the approval field removed                    | missing         |
      | "design.md" rewritten to "design v2\n"        | file_hash       |
      | plan_hash and code changed to 36c741a1b880... | plan_hash       |
      | ts moved one second later                     | quote_not_found |
      | a later human prompt "no apruebo 8e5b4f65"     | revoked         |
      | "no apruebo 8e5b4f65" on the next line, same ts | revoked        |

  Scenario Outline: resume stops when the approval no longer holds
    Given run_started was appended with a valid approval
    And <change>
    When I run resume
    Then the exit code is 1
    And divergences is <divergences>
    And "regate" is null

    Examples:
      | change                                                    | divergences                                                    |
      | "design.md" now contains "design v2\n"                    | [{"kind":"plan_changed_since_approval","files":["design.md"]}] |
      | the transcript is deleted                                 | [{"kind":"approval_invalid","reason":"transcript_missing"}]    |
      | design.md replaced by a symlink to an identical copy      | [{"kind":"plan_changed_since_approval","files":["design.md"]}] |
      | design.md holds v2 and journal line 1 lists its v2 digest | [{"kind":"approval_invalid","reason":"plan_hash"}]             |
      | journal line 1's quote is "si apruebo 8e5b4f65"           | [{"kind":"approval_invalid","reason":"quote_not_found"}]       |
      | the human later typed "no apruebo 8e5b4f65"               | [{"kind":"approval_invalid","reason":"revoked"}]               |
      | a journal whose run_started has no approval               | [{"kind":"approval_invalid","reason":"missing"}]               |

  Scenario: an unreadable approved file is indeterminate
    Given run_started was appended with a valid approval
    And "design.md" has mode 000
    When I run resume
    Then the exit code is 2
    And "reason" is "file_unreadable"
```

Hermetic tests: set `HOME=<tmp>` and `CLAUDE_CODE_SESSION_ID=s1` in the CLI's environment and write `<tmp>/.claude/projects/proj/s1.jsonl`. No test touches the real `~/.claude`. Existing suites that append `run_started` need this fixture. The fixture line (OBSERVED: `humanPrompts` accepts it, 2026-12-22) is `{"type":"user","origin":{"kind":"human"},"timestamp":"2026-12-22T10:00:00.000Z","message":{"role":"user","content":"apruebo 8e5b4f65"}}`.

## End-to-end QA procedure

In the Claude Code chat, plus a terminal to read and edit files; use a throwaway org folder.

1. Run `/develop <a tiny system>`, answer the questions, and pick a design option.
2. At the gate, check that the reply lists the files and shows an 8-character code, and that it offers no button or dialog for this approval.
3. Type `apruebo <code>?` and press Enter. Expected: the reply refuses with reason `not_approving`; `ls <org>/.quality-kernel/runs` shows no new run; `git -C <org>/<repo> status --porcelain` is empty in every repo; and the chat shows no task subagent (Agent tool call) started [INFERRED: an Agent call is visible in the chat].
4. Type `apruebo <code>` and press Enter. Expected: a run id is reported and building starts.
5. Run `head -1 <org>/.quality-kernel/runs/<run>/journal.jsonl`. Expected: `approval.quote` is exactly what you typed, and `approval.code` is the code shown.
6. Run `cd <org> && shasum -a 256 <listed files in byte order> | shasum -a 256 | cut -c1-8`. Expected: the code.
7. Quit Claude Code and run `printf '\n' >> <org>/<a listed design file>`. Then run `node <plugin>/scripts/run-journal.mjs resume --org <org> --run <run>; echo $?` (the command develop.md "Resuming a run" documents). Expected: exit 1 and `plan_changed_since_approval` naming that file. Then start `claude` in the org folder and type `/develop continúa el run <run>`. Expected [INFERRED: develop.md tells the orchestrator to run `open` and `resume` before continuing]: the reply stops, names the divergence and says a new run is needed. <!-- EXEMPT-ES: Spanish approval words are product data -->

## External Observable Invariants

Probe script: `source` it in bash or zsh with `R` set to this repository. Each `inv_*` builds a fresh fixture. On a machine with the aws-admin-guard hooks, a Claude Code shell that sets `HOME` and writes under `.claude/projects` is blocked by that guard, so run the probes outside such a session.

```sh
RJ=$R/plugins/quality-kernel/scripts/run-journal.mjs
fx() {
  T=$(mktemp -d "${TMPDIR:-/tmp}/va.XXXXXX") || return 1
  export T HOME=$T/home ORG=$T/org CLAUDE_CODE_SESSION_ID=s1
  export P=$HOME/.claude/projects/proj/s1.jsonl J=$T/org/.quality-kernel/runs/0123456789abcdef/journal.jsonl
  mkdir -p "$(dirname "$P")" "$ORG/app"
  git -C "$ORG/app" init -qb main && git -C "$ORG/app" -c user.email=t@t -c user.name=t commit -qm init --allow-empty
  node -e "import('$R/plugins/quality-kernel/scripts/run-journal/test-fixture.mjs').then(m=>m.writeGateConfig(process.env.ORG,['app']))"
  printf 'plan v1\n' > "$ORG/plan.md"; printf 'design v1\n' > "$ORG/design.md"
  printf '{"type":"user","origin":{"kind":"human"},"timestamp":"2026-12-22T10:00:00.000Z","message":{"role":"user","content":"apruebo 8e5b4f65"}}\n' > "$P"
  REC=$(rec)
}
# run_started with an approval computed independently of the CLI.
rec() { node -e '
const fs = require("fs"), c = require("crypto"), O = process.env.ORG, h = (b) => c.createHash("sha256").update(b).digest("hex");
const files = ["design.md", "plan.md"].map((path) => ({ path, sha256: h(fs.readFileSync(O + "/" + path)) }));
const plan_hash = h(files.map((f) => f.sha256 + "  " + f.path + "\n").join("")), code = plan_hash.slice(0, 8);
const base = require("child_process").execFileSync("git", ["-C", O + "/app", "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
console.log(JSON.stringify({ v: 1, type: "run_started", run_id: "0123456789abcdef", plan_ref: "plan.md", repos: [{ name: "app", base_sha: base }],
  approval: { quote: "apruebo " + code, ts: "2026-12-22T10:00:00.000Z", code, transcript: "proj/s1.jsonl", files, plan_hash } }));'; }
ap()  { node "$RJ" append --org "$ORG" --run 0123456789abcdef --expect-seq "$1" --record "$2"; }
res() { node "$RJ" resume --org "$ORG" --run 0123456789abcdef; }
why() { grep -o '"reason":"[a-z_]*"'; }

inv_va_1() { fx; ap 0 "$REC" >/dev/null; echo $?; wc -l < "$J" | tr -d ' '; res >/dev/null; echo $?; }
inv_va_2() { fx; : > "$P"; ap 0 "$REC" | why; test -e "$J"; echo $?; }
inv_va_3() { fx; node "$RJ" approve --org "$ORG" --file plan.md --file design.md | node -pe 'JSON.parse(require("fs").readFileSync(0,"utf8")).approval.plan_hash'
             (cd "$ORG" && shasum -a 256 design.md plan.md | shasum -a 256 | cut -d' ' -f1); }
inv_va_4b() { fx; ap 0 "$(printf %s "$REC" | sed 's/"plan_hash":"8e5b4f657cba/"plan_hash":"8e5b4f650000/')" | why; test -e "$J"; echo $?; }
inv_va_4() { fx; ap 0 "$(printf %s "$REC" | sed 's/"plan_hash":"8e5b4f65/"plan_hash":"00000000/')" | why; test -e "$J"; echo $?; }
inv_va_5() { fx; ap 0 "$REC" >/dev/null; sed -i.bak 's/"quote":"apruebo 8e5b4f65"/"quote":"si apruebo 8e5b4f65"/' "$J"; res | why; res >/dev/null; echo $?; }
inv_va_6() { fx; ap 0 "$REC" >/dev/null; printf x >> "$ORG/design.md"; res | grep -o '"kind":"plan_changed_since_approval","files":\["design.md"\]'; res >/dev/null; echo $?; }
inv_va_7() { fx; ap 0 "$REC" >/dev/null; ap 0 "$REC" >/dev/null; echo $?; wc -l < "$J" | tr -d ' '; }
inv_va_8() { fx; ap 0 "$REC" >/dev/null; head -c 40 "$J" > "$T/t"; cat "$T/t" > "$J"; ap 0 "$REC" >/dev/null; echo $?; wc -l < "$J" | tr -d ' '; }
inv_va_9() { fx; mkdir -p "$(dirname "$J")"; ap 0 "$REC" >/dev/null; echo $?; wc -l < "$J" | tr -d ' '; }
inv_va_10() { fx; ap 0 "$REC" >/dev/null; shasum "$J" "$ORG"/*.md "$P" > "$T/a"; res >/dev/null; res >/dev/null; shasum "$J" "$ORG"/*.md "$P" | diff -q - "$T/a" >/dev/null; echo $?; }
inv_va_11() { B=$(mktemp "${TMPDIR:-/tmp}/brief.XXXXXX"); awk '/^#+ .*Task brief/{f=1;next} f&&/^```/{n++; if(n==2) exit; next} f&&n==1' "$R/plugins/quality-kernel/commands/develop.md" > "$B"
              grep -c 'see run_started of run <run-id>' "$B"; grep -Eiwc 'approved|approves|approval granted|aprobado|aprobó|apruebo|autorizado|authorized' "$B"; }
```

| ID | Predicate over external state | Probe | Expected output, one value per line |
|---|---|---|---|
| INV-VA-1 | Positive control: a valid approval starts the run and resume accepts it. | `inv_va_1` | `0`, `1`, `0` |
| INV-VA-2 | Without a matching human prompt, nothing is written and the reason is named. | `inv_va_2` | `"reason":"quote_not_found"`, `1` |
| INV-VA-3 | `approve`'s plan hash is the one `shasum` recomputes. | `inv_va_3` | `8e5b4f657cba9721d16f2b260fcba0f8e16c3effed9a399684049be0bad2e77d` twice |
| INV-VA-4 | A `plan_hash` whose first 8 characters differ from `code` is refused as a shape error and creates nothing. | `inv_va_4` | `"reason":"shape"`, `1` |
| INV-VA-4b | A `plan_hash` with the right code prefix but a wrong remainder is refused by check 6 and creates nothing. | `inv_va_4b` | `"reason":"plan_hash"`, `1` |
| INV-VA-5 | An approval edited in the journal stops resume. | `inv_va_5` | `"reason":"quote_not_found"`, `1` |
| INV-VA-6 | Any byte change to an approved file stops resume, naming the file. | `inv_va_6` | `"kind":"plan_changed_since_approval","files":["design.md"]`, `1` |
| INV-VA-7 (re-run) | Appending the same `run_started` twice leaves one record. | `inv_va_7` | `3`, `1` |
| INV-VA-8 (re-run) | After a crash mid-write, the retry leaves exactly one record. | `inv_va_8` | `0`, `1` |
| INV-VA-9 (re-run) | An empty run directory left by a crash does not block the retry. | `inv_va_9` | `0`, `1` |
| INV-VA-10 (re-run) | Resuming twice changes no journal, transcript or approved file. | `inv_va_10` | `0` |
| INV-VA-11 | The `Task brief` points to the record and contains none of VA-12's claim words. | `inv_va_11` | `1` or more, then `0` |

INV-VA-4 expects `shape`: changing the first 8 characters breaks "`code` = its first 8 characters" (check 2 runs before 6); INV-VA-4b reaches check 6. The probes for INV-VA-2, 4, 4b, 5 and 6 must be seen RED against a build that skips the check they test, while INV-VA-1 stays GREEN on it. Not yet run end to end (the features do not exist); the record generator and the `shasum` half of `inv_va_3` were run on 2026-12-22 (OBSERVED).

## Out of scope (deferred)

- Re-approval during a run and an `approval` record type: a new run covers it (D4). Forge changes (`--design-settled` checking a hash): a later version.
- A separate `digest` or `verify-approval` subcommand: the `shasum` pipeline shows the code. Changes to aws-admin-guard, new hooks, any UI: not requested.
- Defence against a process with the user's own write access (§0), and `CLAUDE_CONFIG_DIR` relocation (D5).

## Waivers

- **W1 (2026-12-23, typed by the human in this session's question dialog):** the critic's blocker is waived. It said no criterion forces the `--file` set that `/develop` passes to `approve` to equal the approved-file rule in the glossary. Choosing that set is orchestrator behaviour, and the only thing governing it is the text of `develop.md`; no script can check it. What *is* checked is that the passed set matches the code the human typed. Known limit: a file the orchestrator leaves out is not bound. The 12 majors from the same review are handed to the coder, who resolves them within this contract and records each resolution in the PR.
