# Backlog

Open decisions about the agentic toolset. The fork has GitHub issues turned off, so they live
here. Each item says what to measure, the rule that decides it, and when to look again. Close an
item by moving it to "Decided" with the date, the numbers and the outcome.

Context: on 2026-12-11 two Anthropic videos were checked against this toolset. One was on
prompting a harness: verify at the end instead of at every step, let one agent delegate, use
budgets and effort instead of more rules. The other was on Code Review: show only what is worth
acting on, find then verify. PRs #106 and #107 took the cheap parts. What is below needs data
first.

## 1. pre-push-review: hide low findings by default

- **Question.** Should findings at `low` severity be a count on screen, like refuted ones since
  1.10.0, instead of a full list?
- **Data so far** (`stats --days 45`, 2026-12-11). 1683 runs. Lows reported per role:
  - tests: 1377
  - maintainability: 811
  - ticket: 596
  - reliability: 458
  - performance: 225
  - correctness: 190
  - security: 59

  Lows never block and never go to the verifier.
- **Measure.** Over the next weeks, how many low findings lead to a change in the same branch.
  Look for a follow-up commit touching the cited `file:line`.
- **Rule.** Hide by default (count on screen; detail in the run log and in the PR `<details>`
  block) if under about 10% are acted on. A role whose lows are acted on more often keeps them
  visible.
- **Also consider.** Not sending `medium` findings of roles that never reach `high`
  (maintainability: 0 highs in 45 days) to the verifier.
- **Look again.** 2026-12-25.

## 2. quality-kernel: fewer fixed stages

- **Question.** Can `cleaner`, `architect` and `hardener` become one stage with a stated goal
  (behavior kept, CRAP and mutation limits met) instead of three agents in a fixed order? The
  RED-then-code order of `coder` stays: TDD needs it.
- **Why.** `/forge` runs up to six agents in order (`commands/forge.md`, Step 1), plus the gate,
  the critic, the blind breaker and the pre-push panel. Each agent is a separate context. Most
  subagent cost on this machine is quality-kernel runs with many calls (see the usage-guard per
  agent type table).
- **Measure.** For a few T1 tasks, the cost and wall time of `/forge` as it is. Then the same
  tasks with the three stages merged. Count defects found later (gate, breaker, pre-push panel,
  human review) in both.
- **Rule.** Merge if cost drops clearly and defects found later do not rise.
- **Look again.** 2026-12-25, with step 5 of the toolset plan (cost of a full `/develop`).

## 3. A token budget per run instead of a spawn count

- **Question.** Should `/develop` and `/forge` get a token (or time) budget that the model spends
  as it sees fit, next to or instead of `USAGE_GUARD_SPAWN_BUDGET`?
- **Constraint.** `USAGE_GUARD_SPAWN_BUDGET=600` stays where it is. It was raised on purpose,
  because a lower limit kept stopping sessions.
- **Measure.** Tokens per `/develop` and `/forge` run from `usage-guard report`, by tier. A budget
  needs a known normal range first.
- **Rule.** Add a budget only if the spread shows runaway runs (say p95 above 3x the median) that
  a budget would have cut without cutting normal runs.
- **Look again.** 2026-12-25.

## Decided

- 2026-12-11. Verify every finding, lows included: **no**. In 45 days the verifier refuted 669 of
  3011 claims, and only 17 of those would have blocked. It already cost $148 of the $924 total.
  Verifying lows too would more than double that for findings that never block. The cheap part
  shipped in pre-push-review 1.10.0 (#107): refuted findings are hidden behind a count, and the
  known non-issues come from `REVIEW.md`.
- 2026-12-11. Long skill descriptions: `usage-guard audit` lists the ones the model sees that are
  over 500 characters (#106, usage-guard 0.7.0). The two vendored `agent-skills` over the limit
  stay verbatim.
