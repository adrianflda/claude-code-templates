# Design — breaker-timeouts

Inputs: the ticket text (owner-approved 2026-12-01, passed in by the orchestrator),
`contract.md`, `breaker-timeouts.feature`, `contract.review.md` (PASS, 0 blockers, 8 majors, 14 nits),
and the code in `scripts/`. Labels: OBSERVED = quoted from the ticket, contract or code;
INFERRED = my reading.

## Residual risk (read first)

- INFERRED: none of the options gets the ticket's own "Done when" on the `/develop` path unless
  finding F1 is resolved. `/develop` runs the breaker through `breaker-gate.mjs`, and that script
  cannot pass a whole-run limit.
- INFERRED: whichever option is chosen, a timed-out breaker or probe that has child processes can
  still leave them running. The contract already lists this as residual risk 1 and out of scope,
  and the ticket does not ask for it.

## 1. Fit to the ticket

I checked BT-A1..A8, BT-B1..B10, BT-C1..C5, BT-D1..D4, INV-BT-1..20, decisions 1-10, Q1 and Q2
against the ticket. Most criteria are the ticket's own requests stated more precisely: two settable
limits, defaults 600000 and 60000, invalid values fail closed, messages that name the limit and how
to raise it, docs, CHANGELOG and version bump. The findings below are the places that do not fit.

**F1 — The main way the breaker is run cannot reach "Done when" (gap; resolve before building).**
- Contract (Out of scope): "Changing `breaker-gate.mjs`, `/forge` or `/develop` to pass `--timeout-ms`: they keep the default." BT-C5: "`scripts/breaker-gate.mjs:144`, which calls `breaker-invoke.mjs` without `--timeout-ms`, working with the 600000 ms default".
- Ticket: "Done when: a contract probe of ~3 min per run can be driven through the breaker with suitable settings". The ticket says nothing about `breaker-gate`.
- OBSERVED: `commands/develop.md:117-118` tells the agent to run the breaker through `scripts/breaker-gate.mjs`. `breaker-gate.mjs:144` builds the `breaker-invoke` arguments itself, with no way to pass a limit. `gstack-breaker.mjs:27` requires at least 3 vectors that hold (`MIN_VECTORS = 3`), and `breaker-claude.mjs:56` gives the author session up to 300000 ms.
- INFERRED: with 3-minute probes, 3 vectors need about 540 s of probe time, plus the author session (up to 300 s) and the vectors' own actions. That is more than the 600 s default. On the `breaker-gate` path every real run would still end `INSTRUMENT-BROKEN`, now with the message "breaker timed out after 600000 ms; raise with --timeout-ms", which names a flag this path cannot take. Only a direct `breaker-invoke` run (the `/forge` path, `commands/forge.md:95`) meets "Done when".
- If dropped from the out-of-scope list: `breaker-gate.mjs` gains a pass-through of the same flag, and BT-C5 still holds for the no-flag case. If kept: "Done when" holds only for direct `breaker-invoke` runs, and the human should say so explicitly.

**F2 — Q1: an invalid config is not a "clear error" on the production path (partly contradicts the ticket).**
- Contract (residual risk 4, Q1): through `breaker-invoke`, an invalid `breaker.probeTimeoutMs` surfaces only as "`breaker exited 2 — a verdict from a failed breaker process is not trusted`; the key name is lost". The proposal is to accept this and open a follow-up.
- Ticket: "invalid = fail closed with a clear error".
- OBSERVED: the production breaker command is `breaker-invoke ... --breaker "node .../breaker-claude.mjs [--config ...]"` (`README.md:173-174`, `commands/forge.md:95`). So the clear error is visible only when `breaker-claude` is run on its own. It still fails closed.
- INFERRED: the fix is small. On a non-zero exit, `breaker-invoke` appends the breaker's own last `reason` to its message, keeps the verdict `INSTRUMENT-BROKEN` and trusts nothing else from that output. The existing assertions only match `/breaker exited/` and `/breaker exited 3/` (`breaker-invoke.test.mjs:59,93`, `breaker-gate.test.mjs:152`), so keeping that prefix keeps them green. If Q1 is accepted as proposed, the ticket's "clear error" holds only for direct `breaker-claude` runs.

**F3 — Q2: a probe timeout outranks a violation (ticket silent; no conflict).**
- Contract BT-B5 and decision 10 keep today's rule: a timeout makes the run `INSTRUMENT-BROKEN`, even next to a `VIOLATED` vector (`gstack-breaker.mjs:32-33`).
- The ticket says nothing about how results are combined. Both verdicts block the gate, and the vector's own `VIOLATED` entry is still shown. Keeping the rule changes nothing the ticket asks for. Changing it would add a behavior change the ticket does not ask for. Keep it, as the contract proposes.

**F4 — The test machinery goes beyond "defaults behave as before" (more than the ticket needs; owner choice).**
- Contract: INV-BT-16 and INV-BT-20 add a recorder module that replaces `child_process`, with a "fake-timeout mode" that copies the shape of Node's timed-out result. INV-BT-9 and INV-BT-17 are live runs of 60-65 s each. BT-A5 and BT-B9 bound elapsed time. INV-BT-14 re-runs checks. INV-BT-15 is a line-level diff rule on the four existing test files.
- Ticket: "defaults unchanged" and "defaults behave as before". It names no proof method.
- Review majors 4, 5, 6 and 8 all ask for this machinery to grow further: a minimum-value step, checks on the author's argv and environment, a skip-count baseline, and a constraint that pins how the child process is started. Major 8 notes that INV-BT-20 already forces one implementation (timeouts must be detected through `spawnSync`'s result) that no EARS line asks for.
- If dropped: the defaults are proven by a unit test of how each limit is resolved (absent gives 600000 or 60000), by fast live runs at small values, and by the existing four suites passing unchanged. Lost: proof that the exact default value reaches the operating system, and slow live confirmation of the defaults.

**F5 — Rules carried in from elsewhere (small; keep or drop at will).**
- BT-B10 (no `qk-breaker-*` temp directory left after a probe timeout), BT-A5/BT-B9 (elapsed-time bounds) and BT-A4's "even if the breaker printed `BREAKER_PASS` before it was ended" are not in the ticket. The last is fail-closed, which the ticket asks to keep ("Fail-closed preserved"), so keep it. The first two are extra checks on behavior that is already true today (INFERRED). Dropping them removes three assertions and changes no behavior.
- BT-C3 (neither limit reaches the author session) comes from the plugin's blindness rule (P5), not from this ticket. It protects an existing property and blocks nothing the ticket needs. Keep it, but as review majors 1 and 5 suggest, state it as "no key or value derived from either limit", not as a substring check.
- BT-A6 (exact list of rejected spellings, and this error comes before other usage errors) and BT-B7 (`breaker: null` or a non-object `breaker` is invalid) make "positive integer; invalid = usage error / fail closed" precise. They do not contradict the ticket.

**Review majors 2 and 3** (shell expansion in `$BLIND`; usage-comment layout written only in INV-BT-12) and **major 7** (BT-B1 top-level `null`/`[]`/`5`) are clarity fixes to the contract text. They change nothing the ticket asks for. On major 7: `breaker-claude.mjs:157-173` passes the parsed config to `runVectors`, which reads it only through `config?.` (`vector-breaker.mjs:130`), so 0.15.0 most likely accepts those values (INFERRED, not run).

## 2. Options

**Option A — Simplest that meets the ticket.**
`breaker-invoke` reads an optional `--timeout-ms`, checks it is a positive whole number (anything else is a usage error before the breaker starts), and uses it in place of the fixed 600000. On a timeout it prints "breaker timed out after N ms; raise with --timeout-ms". `breaker-claude` reads `breaker.probeTimeoutMs` from the config it already parses (absent means 60000; invalid means a `BREAKER_INDETERMINATE` error before the author session starts) and hands it to each probe run. `runVectors` already receives the config (`breaker-claude.mjs:173`). A probe timeout gets the message "probe timed out after N ms (config breaker.probeTimeoutMs)". Usage comments, the README section with the sizing rule, CHANGELOG 0.16.0 and both version fields are updated. Tests: unit tests for value checking and default resolution, fast live tests at 1-3 s limits for both timeouts, the invalid-value cases and the unrelated-signal cases, and the existing four suites unchanged.
- Effort: small, about half a day (INFERRED).
- Risk: low. The exact defaults are proven by a unit test and the existing suites, not by watching the operating system call.
- Leaves out: F1 (the `breaker-gate`/`/develop` path still cannot raise the whole-run limit), F2 (the key name is lost through the invoker), the recorder and fake-timeout invariants, slow 60-65 s runs, time bounds and the temp-directory check.

**Option B — Option A plus closing the two ticket gaps (F1, F2).**
Everything in A, plus: `breaker-gate.mjs` accepts the same `--timeout-ms` and passes it to `breaker-invoke` (no flag keeps today's call exactly), and `breaker-invoke` adds the breaker's own reason after "breaker exited N" when the breaker fails. `/develop` and the README say how to set both values for a slow probe.
- Effort: small to medium, about one day (INFERRED).
- Risk: low to medium. It touches a consumer of the changed CLI and one existing reason text, but keeps the prefix the tests match. It needs the human's yes, because the ticket does not name `breaker-gate`.
- Leaves out: the same test machinery as A.

**Option C — The contract as written, with the 8 majors fixed.**
The same behavior as A, plus the spawn recorder with fake-timeout mode (INV-BT-16/20), the slow live default checks (INV-BT-9/17), elapsed-time bounds, the temp-directory check, re-run equality, the diff-based regression rule, and the extra steps the majors ask for (minimum value 1, the upper bound in the config, author argv and environment checks, a skip-count baseline).
- Effort: large, about 2-3 days (INFERRED). Most of it is test infrastructure, not the feature.
- Risk: medium. The recorder depends on Node internals and on the exact shape of Node's timed-out result, observed only on Node v25.8.0. It also locks the implementation to synchronous spawning (major 8). The suite gains about 2 minutes of slow tests.
- Leaves out: F1 and F2 (still out of scope in the contract).

## 3. Recommendation

Resolve F1 first. If the slow-probe runs go through `/develop` (that is, `breaker-gate`), only Option B meets "Done when". Recommended: **Option B**. It is the smallest build that delivers what the ticket asks for on both documented paths, and it gives the invalid-config error the ticket asks to be clear where operators actually read it. Keep Q2 (F3) as it is. Treat the extra test machinery (F4, F5) as optional, and add it later only if a real regression shows it is needed.

## Chosen option

**Option B**, chosen by the owner on 2026-12-01 at the intention gate. Q2 (F3): keep today's rule, where a timed-out probe outranks a violation from another vector. F4/F5: the extra test machinery is optional and the coder does not build it beyond what the amended contract requires. The contract is amended to add the `breaker-gate` pass-through (F1) and the breaker's reason after "breaker exited N" (F2), then reviewed blind again.
