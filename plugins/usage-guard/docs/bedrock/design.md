# usage-guard on Bedrock: design

Stage 2 (designer), 2026-12-06. The blind contract review did not run (spec.review.md is INDETERMINATE: both reviewers failed), so the contract is unreviewed. Plain words, no code.

## Residual risk first

1. Unreviewed contract: no independent reader has checked it. INFERRED risk of hidden ambiguity.
2. Prices are placeholders (BR-PRICE-2). Savings are only as good as a table the human must verify.
3. Whether Bedrock serves 1h cache for this model and region is unknown; the contract handles it by measuring locally.
4. "No quality loss" is enforced by structure (opt-in, Opus-tier floor, no truncating knob), not measured.

## 1. Fit to the ticket

Ticket (OBSERVED, user's words): plugin so Claude Code on Bedrock "applies token savings without losing quality"; "cannot share data or save anything anywhere in AWS or any source outside my machine".

1. Work profile (user decision). The contract has no flag to choose a config dir. It only has the process CLAUDE_CONFIG_DIR plus repeatable `--root` (BR-REP-6, Q10). Q10 says "only via --root, no hardcoded personal paths". This differs from the decision: doctor, apply and report must handle both dirs. Also: `--root` only moves transcripts, not the settings file, so `--root` alone cannot make the doctor lint or the applier change the work profile. Change: add an explicit config-dir flag to all three tools (default stays the env or ~/.claude), and let the report take several config dirs (settings and transcripts together). The revert record and backups are per dir (BR-APPLY-8/10 already say "inside the config dir"; fine). No hardcoded `~/.claude-work`.
2. Optional AWS read (BR-AWS-1 to BR-AWS-4, Q9, INV-14, QA-9). The contract passes `--profile` explicitly from `USAGE_GUARD_AWS_READONLY_PROFILE` and keeps a deny list. This contradicts the decision: call `aws` from PATH, never pass a profile, never name one. The deny-list variable, the read-only-profile variable and the "equals AWS_PROFILE" refusal all go. The gate becomes `--aws-read` only, plus the guarantee that the tool adds no `--profile` and no profile env. The wrapper picks the account by folder, so safety now depends on the working directory: the tool should print the working folder it ran from and issue read-only queries only. INV-14 becomes "the stub's argv contains no `--profile`". Residual risk (INFERRED): the tool cannot know which account the wrapper chose; the user must run it from a folder the wrapper maps to the read-only account.
3. Optional AWS read goes beyond the ticket's Done-when (the ticket asks for local measure, doctor, apply, report). Ticket is silent on any AWS call; "cannot save anything in AWS" allows reads. The simplest option drops the whole section (BR-AWS-*, Q4, Q9, QA-9, INV-14) and loses only the account-wide cost lines (spec section 9 already defers attribution). Human decides.
4. Model ids (user decision: stay configurable). The contract hardcodes ids only in docs and examples, and takes prices by family prefix (BR-REP-8); BR-MODEL-1 fix names "an Opus-tier id from the price table". Mostly fits. Gap: the Opus-tier check is by substring (`opus`, `fable`, `mythos`) and the fix id comes from the price table, so the id must be an applier argument with the table only as a suggestion. Q4 (account access) stays unchecked without an AWS call; the user's belief is accepted and BR-MODEL-5 already says "this tool does not check it". No change except making the id an explicit argument (the tests already pass `--main-model`).
5. BR-LOCAL-4 (never print AWS_PROFILE value) and the scenario "p1 not in output": fits the ticket (privacy). Keep. It is a safeguard the ticket does not literally ask for; low cost.
6. BR-MODEL-1 treats Fable as above Opus-tier and recommends moving to Opus (risk medium). Ticket: "without losing quality". The ticket gives no rule on Fable; the contract's own "main model never below Opus-tier" is a user hard constraint, but moving off Fable is a quality-affecting suggestion. Keep as an opt-in recommendation with risk stated; the ticket does not forbid it. Flag for the human.
7. Revert record (BR-APPLY-8, INV-10) and crash-safety (INV-8) go beyond "reversible, backed up" only if read strictly; the user hard constraint says reversible, so they fit. The existing applier already backs up (INFERRED from the contract; not re-read in detail).
8. Estimators beyond caching (effort saving BR-EFFORT-2, TTL rebuild model BR-TTL-1, compaction BR-COMPACT-1, before/after delta BR-REP-4, JSON output BR-REP-7): each ties to a ticket clause (savings, report shows before/after), but the ticket's Done-when needs only: doctor flags with savings, reversible apply, report with hit ratio and cost before/after. The simplest option keeps cache, main model and report; the TTL estimate, effort saving and compaction saving are extras. Cost of dropping: those rows lose their dollar figure.
9. Q8: project `.claude/settings.json` env is out of scope; the user's setup keeps Bedrock vars in the config dir (INFERRED). Fine.

## 2. Options

**Option A. Extend usage-guard with a Bedrock profile.**
- Files: scripts/doctor.py (Bedrock rows behind a detection gate), scripts/report.py (Bedrock section, `--bedrock`, `--before/--after`, repeatable config dirs), scripts/apply.py (`--fix`, `--revert`, `--config-dir`), a new price table JSON, claude_config.py (config-dir argument), the command, skill and README docs, new tests. Possibly one new helper module for Bedrock detection, prices and window math.
- Size (INFERRED): about 600-900 lines of code plus 600 of tests; existing code is 1631 lines.
- Tests reused: all existing doctor, apply, config and hook tests run unchanged as the non-Bedrock parity guard (BR-DET-2, INV-13).
- Risk to current users: medium-low. Every change sits behind the Bedrock gate, but the three entry points are edited, so parity must be proven by a byte-diff test against the pre-change commit.
- Constraints: local-only by sharing the existing offline code (no new network code except optional AWS read); opt-in via `--fix` names, dry run default, backup plus revert record; Opus floor enforced in the applier; no profile by never passing one (after finding 2).
- Leaves out: nothing in the contract; carries the optional AWS read unless dropped.

**Option B. A new small plugin (`usage-guard-bedrock`) reusing usage-guard modules.**
- Files: a new plugin folder with its own doctor, apply and report scripts, a price table, command, skill, plugin.json and marketplace entry, tests; imports from usage-guard.
- Size: about the same code as A plus packaging, about 100 lines more.
- Reuse: plugin-to-plugin imports are not an existing pattern (INFERRED: plugins install into separate cache dirs, so the import path is not guaranteed). Either copy the shared modules (drift) or depend on an install layout. Existing tests do not cover the new scripts.
- Risk to current users: lowest, since usage-guard is not edited. Risk of breaking when versions drift.
- Constraints: same as A, enforced in new code; apply must still reuse the existing backup logic, which would be copied.
- Leaves out: nothing; costs a second install, and the Bedrock doctor cannot append risk and saving to the existing `autocompact`, `effort` and `subagent-model` rows (BR-MODEL-4, BR-EFFORT-1, BR-COMPACT-1) without re-running them.

**Option C (simplest that meets the ticket). Thin Bedrock slice inside usage-guard.**
- Scope: detect Bedrock; doctor rows for caching disabled (BR-CACHE-1 to 4), Fable main model (BR-MODEL-1/2), the TTL precedence INFO, and the Haiku/alias INFO notes; `--fix cache,main-model` with dry run, backup, revert, Opus floor; report with `--bedrock` showing hit ratio, cost by model and before/after across one or more config dirs; the price table. Drop the 1h-rebuild estimator, effort and compaction savings (keep their risk text only), the ineffective-1h check, and the whole optional AWS read.
- Files: same set as A but smaller: doctor, report, apply, one helper module, price table, docs, tests.
- Size (INFERRED): about 400-550 lines of code plus 400 of tests.
- Reuse and risk: same as A for existing tests and parity; fewer branches touched. Tradeoff: fewer dollar figures in rows; the TTL fix (`ttl-1h`) is deferred.
- Constraints: same as A; by removing the AWS read the "no profile" rule is trivially met (no AWS call exists), and the no-network rule needs no exception.
- Leaves out: 1h TTL recommendation and fix, effort and compaction estimates, account-wide cost lines.

## 3. Recommendation

Option C first, then add the 1h TTL recommendation from A as a second step if the human wants it (the ticket calls caching and 1h central, so BR-TTL-* is the most likely addition). Reasons: it meets every "Done when" and all hard constraints with the least code in the shared entry points; the AWS read, the largest source of conflict with the user's wrapper decision, is not needed by the ticket. Resolve fit findings 1 (config-dir flag) and 2 (drop explicit profile) before building, whichever option is chosen. Option B is not recommended: the plugin-to-plugin import is unproven and it cannot extend the existing rows.

## Chosen option


Chosen by the human on 2026-12-06: **Option C plus model routing, all inside usage-guard.**

- Scope: option C (Bedrock detection, cache check, `--fix` with dry run by default, backup and
  revert record, and a `--bedrock` before/after report with cache hit ratio and cost by model).
  No optional AWS read. None of the extra estimators (1h TTL, effort, compaction, JSON output).
- Model routing, added by the human:
  - Main model: Fable 5.2 only when it really answers on this account; otherwise Opus 5.5.
    Observed 2026-12-06: Fable 5.2 on Bedrock refuses with "Model unavailable under current data
    retention settings" (it needs provider data sharing or AWS review, which the no-data-off-machine
    constraint forbids). Claude Code then silently served `us.anthropic.claude-sonnet-5-5` (seen in
    `modelUsage`). On this account the main model is therefore Opus 5.5.
  - Subagents: Sonnet 5.5. Background tasks (the haiku slot): Haiku 5.5, replacing a pinned Haiku 4.5.
  - The report flags a silent model swap: transcripts where the requested main model differs from
    the model that served the turns (today: requested Fable, served Sonnet), and the doctor flags a
    main-model setting whose model is unavailable.
  - Model ids stay configurable; the applier takes the main-model id as an explicit argument.
- Fit findings 1 and 2 are resolved as the designer proposed: an explicit config-dir flag on doctor,
  apply and report, with the report able to cover several config dirs (`~/.claude` and
  `~/.claude-work` stay separate profiles). Any AWS call goes through `aws` on PATH (the per-folder
  wrapper) and never passes or names a profile; this slice makes no AWS call at all.
- Fit finding 5 is superseded: Fable is not "costly, move off"; it is the preferred main model when
  available, and unavailable here.
