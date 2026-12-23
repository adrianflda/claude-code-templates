# Design — verifiable human approval for `/develop` (v1, minimal)

Inputs: the ticket text as relayed by the orchestrator (no issue number was given, so none was fetched), the contract `spec-verifiable-approval.v1.md`, its blind review `spec-verifiable-approval.v1.review.md`, and the code named below.

## Residual risk (read first)

- **What the mechanism really proves.** It proves that a line in this session's transcript file has the shape of a typed human prompt, carries the code of the approved files' current content, and is worded as approval. It does **not** prove that a human typed it. Any agent of the run (the orchestrator or a task subagent with a Bash tool) runs as the user and can append that line itself. On this machine only aws-admin-guard blocks that, and the contract requires the feature to work without aws-admin-guard (OBSERVED: contract §0, §3.3 note, probe preamble; INFERRED: the subagents' Bash runs as the user).
- **What it does defend against** (INFERRED from the mechanism): a subagent or a relayed message saying "the human approved"; an honest orchestrator that takes an old "sí, dale" as approval, or that approves files that changed after the code was shown; and a plan or design file edited after approval, which resume catches.
- **What it does not defend against**: an agent or process that sets out to forge the approval by writing to the transcript, setting `HOME` or `CLAUDE_CODE_SESSION_ID`, or editing the journal and the transcript together.
- **Transcript retention** (INFERRED, not checked): if Claude Code deletes old session files, a run resumed after they are deleted stops with `transcript_missing` (D4) and needs a new run.

## 1. Fit to the ticket

Ticket (as relayed): make the `/develop` human approval verifiable instead of a claim passed to subagents, following constitution v2: relayed approvals are reports, authority does not grow through delegation, and approvals are easy to verify. The human chose at the gate a typed short code (`apruebo <8 hex of plan_hash>`) and the minimal scope: one new `approve` subcommand, `run_started` requires a valid approval, resume checks it again, no re-approval during a run, forge unchanged.

I checked every decision D1–D5, every rule in §3.1–§3.6, VA-01..VA-12, the Gherkin and INV-VA-1..11 against that text. Each finding says whether it needs a **contract fix** before coding or whether **the design settles it**.

### F1 — §0 promises more than the mechanism gives (critic's §0 finding). Contract fix: wording only.
- Contract §0: "It stops what the ticket names: an agent, or a relayed message, claiming that an approval happened." Out of scope in the same paragraph: "a process with the user's own write access, which can … write a transcript line".
- Ticket: "relayed approvals are reports; authority does not expand by delegation".
- An agent of the run *is* a process with the user's write access (INFERRED). So "an agent claiming" is in scope and out of scope at once. The mechanism stops an agent that **says** approval happened (in prose, in a brief, in a relayed message). It does not stop an agent that **writes** the evidence.
- Change: §0 should say it stops claims made in words and an honest orchestrator's mistakes, not an agent that forges the transcript. It should also say that the stronger guarantee holds only where something else blocks agent writes under `$HOME/.claude/projects` (aws-admin-guard, or a permission mode that denies those writes). No new mechanism: the ticket asks that approvals be "easy to verify", not that they be tamper-proof against the user's own processes. If dropped (left as is): the contract would claim a defence it does not have, and a reviewer of the built feature would test it against the wrong threat.

### F2 — "latest" and "later than" have no order (two majors). Contract fix.
- Contract §3.5: "takes the **latest** human prompt with the code"; check 14: "a human prompt later than `ts`".
- The ticket says nothing about this, but approve and append/resume must agree on it, and the Gherkin can only be written once the order is fixed.
- Suggested rule: order by line in the file (OBSERVED: `humanPrompts` already returns prompts "oldest first" in line order, `consent-core.mjs:65`). Check 14 then means "a prompt on a later line than the one matched by `quote` and `ts`". Add one Gherkin row where line order and timestamps disagree, and one with equal timestamps. If dropped: two correct builds can disagree on `revoked`.

### F3 — Stripping of tokens other than the code (major). Contract fix: one sentence and one example.
- Contract §3.4 defines the stripping of `. , ; : ! ? ¿ ¡` only for the token that carries the code. <!-- EXEMPT-ES: Spanish approval words are product data -->
- Ticket: silent. This is about what a person types. With no stripping, "¡dale 8e5b4f65" fails. Suggested: strip every token the same way before matching it against the lists, and add the `¡dale 8e5b4f65` row with exit 0. <!-- EXEMPT-ES: Spanish approval words are product data -->

### F4 — What makes the orchestrator run `approve`, and what happens on exit 3 (two majors). Contract fix in VA-10.
- Glossary: "Phase 3 starts on a human prompt the orchestrator reads as approving". QA step 3 expects `apruebo <code>?` to be refused with `not_approving`, which only happens if `approve` runs on that reply.
- Ticket: approvals should be "easy to verify", which means the tool decides, not the orchestrator's reading. Suggested: at the gate, any human reply that contains the shown code makes the orchestrator run `approve`, and nothing else does. It shows the result in both cases.
- Exit 3 on the `run_started` append (a crash after the write) is not covered. Suggested: on exit 3, run `resume` on that run id. If it reports no approval divergence, continue that run; otherwise stop. Never re-ask and never start a second run id for the same approval. If dropped: a retry loop, or an orphan second run.

### F5 — Which files are "approved files" (major). The design settles it, with one contract sentence.
- Contract §2: "The plan file plus every contract and design file shown at the approval gate". The ticket is silent.
- The code binds whatever is passed as `--file`, so a file left out can change later without anyone noticing. Rule to write into Phase 2 of `develop.md` and as one sentence in §2: the plan file, `system.design.md`, and every contract and design file that the plan names next to a feature (OBSERVED: `develop.md` Phase 1 step 4 already makes the plan list "the design file that decides it" for each feature). The orchestrator writes each `## Chosen option` **before** it computes the code, so the human's picks are inside the hash. This needs no new mechanism.

### F6 — Shape and the on-disk path rule overlap (major). Contract fix: one sentence.
- Contract §3.1: "`path` per §3.2"; §3.2 holds both "Path syntax" and "Path on disk". If shape also checks the disk, a deleted approved file makes fold report the journal corrupt (exit 2), which contradicts §3.5 (`plan_changed_since_approval`).
- Fix: shape checks syntax only; check 3 checks the disk. Add the resume row "approved file replaced by a symlink → `plan_changed_since_approval`". This also keeps fold pure, which the code needs (see §2: `validate` runs during fold, OBSERVED `schema.mjs` `fold`).

### F7 — No invariant exercises check 6 (major). Contract fix in the invariants.
- INV-VA-4 changes the first 8 characters of `plan_hash`, so check 2 (`shape`) fires and a build that skips check 6 still passes (OBSERVED: the contract's own note under the table). Relabel INV-VA-4 as a shape probe and add one that changes a file digest while `code` still equals the prefix, expecting `"reason":"plan_hash"`.

### F8 — QA step 3 does not show "build nothing" (major). Contract fix in the QA procedure.
- Add to step 3: `git status --porcelain` is empty in every repo and no task subagent was launched. This is a check of VA-10 as written, with no new scope.

### F9 — Safeguards the ticket does not ask for. Human decides; not needed before coding.
- **Check 8 and the "no symlink" half of §3.2** (the transcript and the approved files must not be, or sit under, symlinks, and the `realpath` must stay inside the projects root). The only actor who can plant such a symlink is a process with the user's write access, which §0 places out of scope. Content is hashed in any case, and resume catches a change. Dropping them removes check 8, part of check 3 and two Gherkin rows (`transcript_path`, the symlink resume row from F6). It blocks nothing the ticket needs. Keeping them costs little (INFERRED: about 20 lines).
- **Check 14 at append and resume** (`revoked`). The ticket asks that an approval be verifiable, not that it can be withdrawn. `approve` already takes the latest prompt, and D2 excludes changes during a run. During a run, check 14 turns a later "no apruebo <code>" into a stop. That works as a way to stop a run, but nobody asked for it. Dropping it removes one reason and two Gherkin rows. It blocks nothing the ticket needs.
- **The VA-12 brief word list.** This fits the ticket ("instead of a claim passed to subagents"). Note: `develop.md` has no `Task brief` block today (OBSERVED: `grep` finds none; the per-task subagent is described in prose under "One short-lived subagent per task"). VA-12 therefore creates that block. That is in scope, but it is new text and not an edit.

### Also required by the contract but not flagged by the review (OBSERVED)
- Phase 2 of `develop.md` says "use `ExitPlanMode` or a direct approve/adjust question". That is a button, which D1 rules out. It must be rewritten (VA-09).
- The review's nits are settled in the design and need no contract change, except the 500-character quote: `approve` should refuse an over-long approving prompt with `shape` instead of printing an approval that append then rejects. That is a one-line contract fix and can go with F2–F4. Move the `consent-core.mjs` reference out of §3.3 into this design (below).

## 2. Options

Shared by all options (OBSERVED in the code):
- `schema.mjs` has a fixed key list per record type and rejects unknown fields. `run_started` must accept an optional `approval` (VA-07: fold accepts a journal without one). `apply` keeps only `run_id`, `plan_ref`, `repos` in state, so it must also keep `approval`, or resume cannot see it.
- `validate` is run by both append and fold, so it must stay free of I/O: shape checks (check 2) go there, and file and transcript checks go elsewhere.
- `store.append` validates a first record **before** it creates the run directory (`store.mjs` around line 113) and validates later records after the sequence check under the lock. The I/O checks for `run_started` go right after each of those, so that a stale `--expect-seq` is reported first and a refused approval creates no directory (VA-05).
- `reconcile` returns `divergences`. The two new kinds go at the front, and exit-2 cases throw `Indeterminate`, as today.
- Tests: `run-journal.test.mjs` already spawns the CLI with an `env` override (OBSERVED, line 30). Tests set `HOME` and `CLAUDE_CODE_SESSION_ID` in the child's environment and write the transcript fixture with Node file calls, so no shell command sets `HOME`, and aws-admin-guard has nothing to block (INFERRED: it inspects shell command text). The spawn helper must be able to **remove** a variable (for the `session_env` rows) and must always override both variables, or a test would read the real session file. The existing appends of `run_started` (5 in `run-journal.test.mjs`, 4 in `run-journal.crash.test.mjs`, OBSERVED by count) move to a fixture helper in `test-fixture.mjs` that writes the transcript and builds the approval.

### Option A — one local module, with its own copy of the prompt filter (simplest that meets the contract)
A new `run-journal/approval.mjs` holds the whole feature: hashing the files, finding the transcript, a copy of the 30-line human-prompt filter from aws-admin-guard, the approving-wording rule, and the ordered list of checks, returning the first failure or, for resume, all of them. `schema.mjs` gets the pure shape rules, `store.mjs` calls the checks for `run_started`, `reconcile.mjs` adds the two divergences, and `run-journal.mjs` adds `approve`. `develop.md` gets the new Phase 2 wording, the trigger and exit-3 rule (F4), the `run_started` step with `approve`, a `Task brief` block, and the two new resume kinds. A comment in the copy names where it comes from. One new test file covers the Gherkin and the invariants; the two existing suites switch to the fixture helper.
- Files: 6 production (1 new), `develop.md`, 3 test files (1 new). Size (INFERRED): about 200–250 new production lines, 35 changed; about 350 test lines; about 30 lines of `develop.md`.
- Effort: about one focused day (INFERRED). Risk: low. The copy can drift from aws-admin-guard, which does no harm by itself, since each plugin then decides "human prompt" for its own purpose. The main risk is the existing suites: every `run_started` fixture changes at once.
- Leaves out: any check that the two filters stay the same.

### Option B — import the filter from aws-admin-guard, with the local copy as a fallback
`approval.mjs` tries to load aws-admin-guard's `consent-core.mjs` from the sibling plugin folder at run time and uses its filter. When it is not there, it uses a local copy. Everything else is as in A.
- Files: as A, plus the loader. Size: as A plus about 20 lines.
- Effort: as A. Risk: high (INFERRED). No production script in this repo imports from another plugin today (OBSERVED: the only cross-plugin import is in an org-workspace **test**). An installed plugin may not have its sibling at a known relative path. The approval rule would then change whenever aws-admin-guard changes its own filter for its own reasons, and with two code paths the tests cover only one of them on any machine.
- Leaves out: nothing that A gives, but it adds a hidden dependency the contract forbids in spirit ("works with only quality-kernel installed").

### Option C — split modules, a parity test and property tests
Like A, but in three modules: a transcript reader (find the session file, list human prompts in line order), a wording module (the approving rule), and the approval checks. A test-only parity check runs the local filter and aws-admin-guard's filter on the same fixture lines and expects the same output; it is skipped when aws-admin-guard is not present (precedent: the org-workspace test import). A property test, with the existing `prop-kit.mjs`, checks the wording rule (for example: any token that is not on the lists makes a text not approving, and a `?` anywhere makes it not approving).
- Files: 8 production (3 new), `develop.md`, 5 test files (3 new). Size (INFERRED): production as A plus about 30 lines of module seams; tests about 500 lines.
- Effort: about 1.5 days (INFERRED). Risk: low. The parity test can fail when aws-admin-guard changes on purpose, and someone then has to decide which plugin is right.
- Leaves out: nothing in the contract; it adds drift detection that the ticket does not ask for.

## 3. Recommendation

Option A, after the contract fixes F1–F4, F6–F8 and the quote-length line. F1 changes no behaviour, but it must be fixed so the feature is judged against the threat it actually stops. A meets every criterion with the fewest moving parts and keeps quality-kernel self-contained. Of C, only the parity test is worth having, and only if the human wants the two filters to stay the same. It can be added later without changing A's structure. The F9 safeguards (check 8, the symlink rules, check 14 at append and resume) are the human's call. Dropping them makes A smaller and blocks nothing the ticket asks for.

## Chosen option

**Option A**: one new module `run-journal/approval.mjs` with its own copy of the human-prompt filter. Picked by the human at the intention gate on 2026-12-23, in this session's question dialog. Conditions:
- Apply contract fixes F1–F4, F6–F8 and the 500-character quote limit before coding, then re-run the blind contract review once.
- Keep the three extra protections from F9: the symlink/realpath check on the transcript path, the "no symlinks" rule for approved files, and revocation at append and resume. The human chose to keep them.
- A test comparing the two filter copies (from option C) may be added later without changing the structure.
