# Contract — breaker-timeouts

> Behavior contract for making the two hard-coded limits of the blind breaker settable:
> the limit on each contract-probe run (today a constant in `scripts/vector-breaker.mjs`, set from
> the `--config` file read by `scripts/breaker-claude.mjs`) and the limit on the whole breaker command
> (today a constant in `scripts/breaker-invoke.mjs`, set by a new flag). It specifies externally
> observable behavior only (exit code, stdout JSON line, files on disk, and the limit handed to the
> operating system when a child process is started). Executable scenarios:
> `breaker-timeouts.feature` (same folder). The `## Invariants` table follows the contract-lint
> format (`scripts/contract-lint.mjs`): one `INV-BT-*` row per invariant; the exact probe commands
> are in the fenced block under the table.

## Why (incident)

Ticket (owner-approved 2026-12-01). A blind breaker run against a live development system ended
`INSTRUMENT-BROKEN` with reason `breaker could not run: spawnSync /bin/sh ETIMEDOUT`.

- OBSERVED (`scripts/vector-breaker.mjs:26`): `PROBE_TIMEOUT_MS = 60_000` bounds every run of the
  contract probe after a vector. A probe ended by that limit is reported as
  `probe could not run: ETIMEDOUT` (`scripts/vector-breaker.mjs:124`; OBSERVED 2026-12-01 by calling
  `runContractProbe("sleep 5", { timeoutMs: 200 })`, which corrects the ticket's "probe killed by
  SIGTERM": that reason, `vector-breaker.mjs:125`, is reached only by a signal with no spawn error).
- OBSERVED (`scripts/breaker-invoke.mjs:64`): `timeout: 600000` bounds the whole breaker command.
  When it is reached, the run is reported as `breaker could not run: spawnSync /bin/sh ETIMEDOUT`
  (`scripts/breaker-invoke.mjs:65`).
- OBSERVED (ticket): the real contract probe needs about 2-3 minutes per run, so every vector was killed.
- OBSERVED (Node v25.8.0, local run): `spawnSync` with `timeout` 300 on `sleep 2` returns
  `status null, signal SIGTERM, error.code ETIMEDOUT`; a child that kills itself with SIGTERM returns
  `status null, signal SIGTERM` and no error. A timeout and an unrelated SIGTERM are therefore
  distinguishable from outside. `spawnSync` accepted timeouts of 2147483647, 2147483648, 4294967296
  and 9007199254740991 without error on a command that exits at once.
- OBSERVED (`grep -nE "killed by|ETIMEDOUT|could not run|timed out"` over the four breaker test
  files): no pre-existing assertion pins `probe killed by SIGTERM` or `ETIMEDOUT` for a timeout. The
  only matching assertion is `breaker-invoke.test.mjs:104` (`/breaker could not run/` for a breaker
  that kills itself with SIGKILL), which this contract keeps (BT-A7). So BT-C4 and the new reasons
  do not conflict.
- OBSERVED (2026-12-01, throwaway script in a scratch directory outside the repo, Node v25.8.0): a
  module loaded with `node --import <recorder.mjs>` that replaces `child_process.spawnSync` and calls
  `module.syncBuiltinESMExports()` sees the calls the real CLIs make through their named
  `import { spawnSync }`. Unmodified `breaker-invoke.mjs` recorded `timeout: 600000` for the breaker
  command. Unmodified `breaker-claude.mjs` recorded `timeout: 300000` for the claude program and
  `timeout: 60000` for each of three contract-probe runs. The same run also showed that the `VEC`
  and `STUB3` fixtures below give `BREAKER_PASS` against a local server. This is the means of
  INV-BT-16.

## Residual risk (read first)

1. INFERRED (from `breaker-invoke.mjs:64` using `shell: true` and default SIGTERM): when a limit
   is reached, only the process that was spawned receives SIGTERM. If the breaker command or the
   probe is a compound shell command, or has children of its own (the `claude` author session, a
   probe's subprocesses), those children can outlive the run, keep acting on the live system, and
   keep the output pipe open so the run returns later than the time bounds of BT-A5/BT-B9. On the
   whole-run path `breaker-claude`'s temp directory `qk-breaker-*` may also be left behind. The time
   bounds in this contract are therefore promised only for single-process children (see Out of scope).
2. The exact defaults (600000 and 60000) are checked by INV-BT-16, which records the `timeout` the
   real, unmodified CLIs hand to the operating system, and the default-path reason texts by
   INV-BT-20, which feeds the CLIs Node's own timed-out result (shape OBSERVED identical to a real
   timeout). INV-BT-20 assumes the timeout surfaces through `spawnSync`'s result; an implementation
   that detects timeouts another way (its own timer, async spawn) is not seen by the fake and makes
   INV-BT-20 RED, never GREEN. Two limits remain. (a) The recorder only sees
   the `child_process` functions it wraps. It wraps all of them, and a run in which it records no
   matching spawn fails the check, so an implementation that spawns another way makes INV-BT-16
   RED, never GREEN. (b) It proves the value requested, not that the operating system enforced it.
   Enforcement of the value is covered live only at small values (INV-BT-1, INV-BT-6) and at the
   65 s floor (INV-BT-17).
3. Raising `breaker.probeTimeoutMs` without raising `--timeout-ms` makes the whole-run limit the
   binding one: a run with many slow probes ends `breaker timed out ...` instead of
   `probe timed out ...`. Both are fail-closed; only the reason differs. The README sizing rule
   (BT-D2) is the only mitigation.
4. Resolved by section E (owner, Option B): `breaker-invoke` now appends the breaker's own reason
   after `breaker exited N — ...`. That appended text is breaker-written and untrusted; it is shown,
   never used to decide the verdict.
5. A probe timeout on one vector masks a real violation found by another vector: the run's verdict
   is `INSTRUMENT-BROKEN`, not `BREAKER_FAIL`. This is the current aggregation (OBSERVED
   `gstack-breaker.mjs:32-33`: any `INSTRUMENT-BROKEN` result wins over `VIOLATED`), kept unchanged
   by BT-B5 and BT-C4. The violating vector's own entry still shows `VIOLATED`. See Q2.

## Acceptance criteria (EARS)

Notation: `<N>` is the probe limit in ms, `<n>` the whole-run limit in ms. `$BASE` is
`git merge-base HEAD origin/main` (OBSERVED on 2026-12-01: `c3f96b8a`, which carries plugin version
0.15.0). Terms are in the Glossary.

### A. Whole-run limit of the breaker command (`breaker-invoke.mjs`)

- BT-A1 WHERE `--timeout-ms` is not given THE SYSTEM SHALL start the breaker command with a limit of 600000 ms.
- BT-A2 WHERE `--timeout-ms <n>` is given and `<n>` is a valid limit value THE SYSTEM SHALL start the breaker command with a limit of exactly `<n>` ms: a breaker that exits before `<n>` ms is handled with the current exit mapping (BT-C2), and a breaker still running at `<n>` ms is ended.
- BT-A3 WHEN the breaker command is still running when its limit is reached THE SYSTEM SHALL print exactly one stdout line, `{"verdict":"INSTRUMENT-BROKEN","reason":"breaker timed out after <n> ms; raise with --timeout-ms"}` (with `<n>` = 600000 when the flag is absent), and SHALL exit 2. This holds whatever the breaker command is, including `breaker-claude` ended while a contract-probe run is in progress.
- BT-A4 WHEN the breaker command is ended by its limit THE SYSTEM SHALL NOT include `ETIMEDOUT` or `could not run` in the reason, and SHALL use that reason even if the breaker printed a `BREAKER_PASS` line before it was ended.
- BT-A5 WHERE the breaker command is a single process that exits on SIGTERM, WHEN it is ended by its limit THE SYSTEM SHALL return no later than `<n>` + 3000 ms after `breaker-invoke` starts.
- BT-A6 IF `--timeout-ms` is the last argument (no value), or its value is not a valid limit value (for example `""`, `0`, `-1`, `1.5`, `1e3`, `+5`, `010`, `0x10`, `" 5"`, `5ms`, `abc`, `9007199254740992`) THEN THE SYSTEM SHALL print exactly one stdout line, a JSON object whose `verdict` is `BREAKER_INDETERMINATE` and whose `reason` contains `--timeout-ms`, SHALL exit 2, and SHALL NOT start the breaker command. The argument that follows `--timeout-ms` is always taken as its value, even when it starts with `--`, and this error takes precedence over any other usage error (such as a `--breaker` that is then missing).
- BT-A7 IF the breaker command ends by a signal that its limit did not cause (SIGTERM or SIGKILL sent by itself or by anyone else) THEN THE SYSTEM SHALL keep the current reason, which starts with `breaker could not run:`, and the reason SHALL NOT contain `timed out` (existing behavior, `breaker-invoke.test.mjs:99-105`).
- BT-A8 THE SYSTEM SHALL accept every valid limit value, with no minimum other than 1 and no maximum other than 9007199254740991; a value above 2147483647 SHALL NOT end the breaker early (decision 2).

### B. Limit on each contract-probe run (`breaker-claude.mjs --config`)

- BT-B1 WHERE `--config` is not given, or the config's top-level value is not a JSON object (for example `null`, `[]`, `5`; unchanged from 0.15.0, which accepts these without a shape check), or it is an object with no `breaker` key, or its `breaker` object has no `probeTimeoutMs` key THE SYSTEM SHALL start each contract-probe run with a limit of 60000 ms, and SHALL NOT treat these cases as invalid.
- BT-B2 WHERE the config's `breaker.probeTimeoutMs` is a JSON number whose value is an integer from 1 to 9007199254740991 inclusive (so `1e3` and `1000.0` mean 1000) THE SYSTEM SHALL start each contract-probe run with a limit of exactly that many ms; a value above 2147483647 SHALL NOT end a probe early.
- BT-B3 THE SYSTEM SHALL give each contract-probe run its own full limit; time used by one vector's probe is never subtracted from another's.
- BT-B4 WHEN a contract-probe run is still running when its limit is reached THE SYSTEM SHALL end it and record that vector in the stdout `vectors` array with `result` `INSTRUMENT-BROKEN` and `reason` equal to `probe timed out after <N> ms (config breaker.probeTimeoutMs)` (with `<N>` written as a plain integer, and 60000 under BT-B1). The vector's other fields are not specified by this contract.
- BT-B5 WHEN at least one contract-probe run of a run reached its limit THE SYSTEM SHALL report the run's top-level `verdict` as `INSTRUMENT-BROKEN`, even if every other vector's result is `HOLDS` or `VIOLATED` (current aggregation, residual risk 5), and `breaker-claude` SHALL exit 0 (a verdict was computed; current exit contract, `breaker-claude.mjs:25`). Vectors whose probe did not reach the limit keep their own `result` and `reason`.
- BT-B6 IF a contract-probe run ends by a signal that its limit did not cause THEN THE SYSTEM SHALL keep the current reason `probe killed by <SIGNAL>` for that vector, and the reason SHALL NOT contain `timed out`.
- BT-B7 IF the config is a JSON object with a `breaker` key whose value is not a JSON object (including `null` and arrays), or a `breaker.probeTimeoutMs` key (including `null`) whose value is not a JSON number with an integer value from 1 to 9007199254740991 inclusive (for example `0`, `-1`, `1.5`, `"120000"`, `true`, `1e100`) THEN THE SYSTEM SHALL print exactly one stdout line, a JSON object whose `verdict` is `BREAKER_INDETERMINATE` and whose `reason` contains `breaker.probeTimeoutMs`, SHALL exit 2, SHALL do so before the author session starts (the `--claude-bin` program is never launched), and SHALL NOT clamp the value, replace it with 60000, or run probes without a limit.
- BT-B8 WHEN a run through `breaker-invoke` has a contract-probe run that reached its limit THE SYSTEM SHALL make `breaker-invoke` print the breaker-invoke result line (Glossary) with `verdict` `INSTRUMENT-BROKEN` and the BT-B4 reason on the affected vectors, and exit 2.
- BT-B9 WHERE the probe is a single process that exits on SIGTERM, WHEN every contract-probe run of a run reaches its limit THE SYSTEM SHALL exit no later than (number of contract-probe runs) × `<N>` + 5000 ms after the author session ends. (With the stub author of the QA procedure, which returns at once, this is measured from `breaker-claude`'s start.)
- BT-B10 WHEN a run in which a contract-probe run reached its limit ends THE SYSTEM SHALL leave no `qk-breaker-*` entry in the temp directory it inherited (`TMPDIR`).

### C. Fail-closed and unchanged behavior

- BT-C1 THE SYSTEM SHALL NOT print a `BREAKER_PASS` verdict, and `breaker-invoke` SHALL NOT exit 0, for any run in which the breaker command or any contract-probe run reached its limit.
- BT-C2 THE SYSTEM SHALL keep the meaning of `breaker-invoke`'s exit codes: 0 = `BREAKER_PASS`, 1 = `BREAKER_FAIL`, 2 = anything else, including could-not-run, usage errors, `INSTRUMENT-BROKEN` and `BREAKER_INDETERMINATE` (`breaker-invoke.mjs:12`, `:72`).
- BT-C3 THE SYSTEM SHALL keep the blind input free of both limits: `blindInputKeys` in `breaker-invoke`'s stdout stays exactly `["qaProcedure","invariants","probeCmd","systemUrl"]`, and the text the author session receives on stdin contains neither the names `probeTimeoutMs` / `timeout-ms` nor the configured limit values.
- BT-C4 WHERE `--timeout-ms` is not given and the config is absent or has no `breaker` key THE SYSTEM SHALL behave as at `$BASE` (version 0.15.0) except for the two timeout reasons of BT-A3 and BT-B4 and the text BT-E4 appends after `breaker exited N — ...`; in `scripts/breaker-invoke.test.mjs`, `scripts/breaker-claude.test.mjs`, `scripts/vector-breaker.test.mjs` and `scripts/breaker-gate.test.mjs`, every test passes and no line that existed at `$BASE` is removed or changed (new lines may be added).
- BT-C5 WHERE `breaker-gate.mjs` is run without `--timeout-ms` THE SYSTEM SHALL call `breaker-invoke.mjs` without `--timeout-ms` (`scripts/breaker-gate.mjs:144` today), so the 600000 ms default and the current exit mapping apply (consumer of the changed CLI).

### E. The `breaker-gate` path and the breaker's own reason (owner, Option B, 2026-12-01)

Interface choice for E1-E4: a flag on `breaker-gate.mjs`, named `--timeout-ms` like the one on
`breaker-invoke`. Why: `breaker-gate` takes every breaker input as a flag (`--breaker`,
`--contract`, `--probe`, `--url`; `breaker-gate.mjs:11-12`, `:81`) and reads no config file of its
own; `commands/develop.md:117-118` invokes it with flags. The same name means the hint
`raise with --timeout-ms` in the BT-A3 reason is correct on this path too, so `breaker-gate` adds no
hint of its own.

- BT-E1 WHERE `breaker-gate.mjs` is run with `--timeout-ms <v>` and it reaches the breaker (the critical-surface path) THE SYSTEM SHALL pass `--timeout-ms <v>` to `breaker-invoke.mjs` unchanged, so the breaker command is started with a limit of exactly `<v>` ms when `<v>` is valid.
- BT-E2 WHEN the breaker command run by `breaker-gate` reaches that limit THE SYSTEM SHALL make `breaker-gate` exit 2 with `gate` `breaker-indeterminate` and `breaker` equal to `{"verdict":"INSTRUMENT-BROKEN","reason":"breaker timed out after <v> ms; raise with --timeout-ms"}`, and SHALL write the breaker-not-executed record as it does today for any `INSTRUMENT-BROKEN` verdict.
- BT-E3 IF `breaker-gate.mjs` is given `--timeout-ms` with no value or an invalid value THEN THE SYSTEM SHALL NOT fall back to the default: on the breaker path it SHALL exit 2 with `gate` `breaker-indeterminate`, `breaker.verdict` `BREAKER_INDETERMINATE` and `breaker.reason` containing `--timeout-ms`, and SHALL NOT start the breaker command.
- BT-E4 WHEN the breaker command exits with a non-zero status N THE SYSTEM SHALL make `breaker-invoke` print `{"verdict":"INSTRUMENT-BROKEN","reason":R}` and exit 2, where R is `breaker exited N — a verdict from a failed breaker process is not trusted` followed, when a breaker reason exists, by `; breaker said: ` and that reason. The breaker reason is, in this order: (a) the string `reason` of the breaker's last non-empty stdout line, if that line parses as a JSON object with a non-empty string `reason`; else (b) the last non-empty line of the breaker's stderr; else nothing is appended. The appended text has each line break replaced by a space and is cut to its first 500 characters.
- BT-E5 WHEN the breaker command exits non-zero THE SYSTEM SHALL take nothing from its output except the text of BT-E4: the verdict stays `INSTRUMENT-BROKEN` and exit 2 even if the last stdout line says `BREAKER_PASS`, and no other field of that line appears in `breaker-invoke`'s result line.
- BT-E6 WHEN the breaker is `breaker-claude` with an invalid `breaker.probeTimeoutMs` THE SYSTEM SHALL make `breaker-invoke`'s reason start with `breaker exited 2 — ` and contain `breaker.probeTimeoutMs` (BT-B7 through BT-E4).

### D. Documentation and version

- BT-D1 THE SYSTEM SHALL state in the leading usage comment of `scripts/breaker-invoke.mjs` the flag `--timeout-ms <n>` and its default 600000, and in the leading usage comment of `scripts/breaker-claude.mjs` the config key `breaker.probeTimeoutMs` and its default 60000; neither file may still state a fixed 600 s budget (today: `uses the rest of breaker-invoke's 600 s`, `breaker-claude.mjs:54`).
- BT-D5 THE SYSTEM SHALL state `--timeout-ms <n>` in the leading usage comment of `scripts/breaker-gate.mjs`, and `commands/develop.md` SHALL mention that `--timeout-ms` can be added to the `breaker-gate.mjs` call for slow contract probes.
- BT-D2 THE SYSTEM SHALL document in the plugin `README.md` both settings (including that `breaker-gate.mjs` accepts the same `--timeout-ms`), their defaults (600000 and 60000), that an invalid value fails closed, and the sizing rule: the whole-run limit should cover the author session (up to 300000 ms) plus, for each vector, its action plus one probe run.
- BT-D3 THE SYSTEM SHALL record the change in `plugins/quality-kernel/CHANGELOG.md` under a new heading `## [0.16.0] - YYYY-MM-DD` (the release date), above `## [0.15.0]`.
- BT-D4 THE SYSTEM SHALL set the plugin version to `0.16.0` in both `plugins/quality-kernel/.claude-plugin/plugin.json` and the `quality-kernel` entry of the repository's `.claude-plugin/marketplace.json`.

## End-to-end QA procedure (user-visible surface only)

The user interface of this feature is the command line of `breaker-invoke.mjs` and
`breaker-claude.mjs`, plus files on disk. No internal function is called and no network beyond
`127.0.0.1` is used. Run from `plugins/quality-kernel`.

**Per step:** create an empty scratch directory and export it as `QK_T`; export `TMPDIR` as a
second empty scratch directory, written as its `realpath` with no trailing slash (on macOS
`/var/...` resolves to `/private/var/...`). Start the `$U` server. After the step: stop the server,
run `pkill -f 'sleep 21'`, and remove both directories.
Every fixture below reads `$QK_T` from its environment or has it written in at creation, so create
the fixtures inside the step after exporting `QK_T`. (OBSERVED: `breaker-invoke` and the contract
probe spawn their children without an `env` option, `breaker-invoke.mjs:64`, `vector-breaker.mjs:122`,
so `QK_T` reaches the breaker command and the probe. The author session gets a filtered environment,
`breaker-claude.mjs` `isolatedEnv`, so the claude stubs have `$QK_T` written in.)

**Fixtures:**
- `$C`: the file `$QK_T/c.md` with exactly this text (OBSERVED accepted by the current
  `breaker-invoke.mjs`, 2026-12-01):
  `## QA procedure` / blank / `step` / blank / `## Invariants` / blank / `| id | predicate | probe |` /
  `|---|---|---|` / `| INV-1 | x | true |` (one line per `/`).
- `$U`: `http://127.0.0.1:<port>/`, served for the step by
  `node -e 'require("http").createServer((q,r)=>r.end("ok")).listen(0,"127.0.0.1",function(){console.log(this.address().port)})'`
  (the printed port is `<port>`; it answers `200` to every request).
- `breaker-invoke` flags (current CLI, `breaker-invoke.mjs:30-35`): `--contract` = the contract file,
  `--probe` = the `probeCmd` of the blind input, `--url` = its `systemUrl`, `--breaker` = the breaker
  command. In tests the contract probe is the `--probe` value.
- `VEC` (one vector, literal JSON):
  `{"invariant":"INV-1","http":{"requests":[{"method":"GET","path":"/"}],"expect":{"status":200}}}`.
  `VEC404` is the same with `"status":404` (its action is `VIOLATED`, so no probe runs for it).
- `$STUB3`, `$STUB1`, `$STUBV`: executable files used as `--claude-bin`. Each saves its stdin to
  `$QK_T/author-stdin.txt`, writes its working directory to `$QK_T/author-cwd.txt`, creates
  `$QK_T/claude-ran`, and prints `{"result":"```json\n[...]\n```"}` holding `[VEC,VEC,VEC]`
  (`$STUB3`), `[VEC]` (`$STUB1`) or `[VEC404,VEC,VEC]` (`$STUBV`), with the vectors substituted and
  the string JSON-escaped.
- `$CFG(v)`: the file `$QK_T/tools.json` holding `{"breaker":{"probeTimeoutMs":v}}` with `v`
  written verbatim (so `$CFG(1e3)` holds the JSON text `1e3`). `$FILE(text)`: the file
  `$QK_T/tools.json` holding exactly `text`.
- `$BLIND(p)`: the blind-input JSON
  `{"qaProcedure":"q","invariants":[{"id":"INV-1"}],"probeCmd":p,"systemUrl":"<$U>"}`, built by a
  program (for example `node -e`), not by shell single quotes, so `$U` is substituted.
- `$MIXED`: the probe command `sh $QK_T/mixed.sh`, where `mixed.sh` adds 1 to the number in
  `$QK_T/count` (0 if absent) and runs `exec sleep 30` only when the new number is 2; otherwise it
  exits 0. Only the second probe run of a run hangs.
- `$REC`: the recorder module `docs/specs/breaker-timeouts/fixtures/spawn-recorder.mjs` (contract-owned, written with this contract). Loaded
  with `node --import $REC`, it replaces every function of `node:child_process` that starts a
  process, calls `module.syncBuiltinESMExports()`, and appends one JSON line
  `{"cmd":<command>,"timeout":<timeout option or null>}` per call to the file named by `QK_SPAWN_LOG`.
  `<command>` is the command string when the call has `shell: true` (or is `exec`/`execSync`),
  otherwise the file and its arguments joined by single spaces.
  **Fake-timeout mode:** when `QK_FAKE_TIMEOUT_CMD` is set, a `spawnSync` call whose `<command>`
  equals it is logged, not run, and returns the result Node returns for a timed-out `spawnSync`:
  `{pid, output: [null, "", ""], stdout: "", stderr: "", status: null, signal: "SIGTERM", error}`
  where `error` is an `Error` with message `spawnSync /bin/sh ETIMEDOUT`, `code` `ETIMEDOUT`,
  `errno` -60 and `syscall` `spawnSync /bin/sh` (strings when `encoding` is set, as here).
  OBSERVED 2026-12-01 (Node v25.8.0, scratch dir): a real `spawnSync("sleep 2", {shell: true,
  encoding: "utf8", timeout: 200})` returned exactly these `status`, `signal`, `error.code`, `errno`,
  `syscall`, message and empty outputs. The faked result driven through the current, unmodified code
  gave the same reasons as a real timeout: `breaker could not run: spawnSync /bin/sh ETIMEDOUT` from
  `breaker-invoke.mjs`, and `probe could not run: ETIMEDOUT` from `runContractProbe` in both the fake
  and the real run.
- `PASS_AFTER(s)`: the breaker command
  `node -e 'setTimeout(()=>console.log(JSON.stringify({verdict:"BREAKER_PASS"})),<s>*1000)'`.
  `PASS_THEN_HANG`: `node -e 'console.log(JSON.stringify({verdict:"BREAKER_PASS"}));setTimeout(()=>{},30000)'`.
- `BC` = `node scripts/breaker-claude.mjs`; `BI` = `node scripts/breaker-invoke.mjs --contract $C --url $U`.

**Output shapes** (OBSERVED from the current code):
- `breaker-claude` result line: `{"verdict":...,"executed":<int>,"vectors":[{"invariant","result","reason","expected","actual","probe_output","steps"}],"dropped":[...]}` (`vector-breaker.mjs:158-163`).
- `breaker-invoke` result line when the breaker exits 0: the breaker's last JSON line with
  `"blindInputKeys"` added at top level, `vectors` unchanged (`breaker-invoke.mjs:71`). On a
  limit, a usage error or a could-not-run it is only `{"verdict":...,"reason":...}`.

**Steps:**

1. Whole-run limit fires (BT-A2..A5). `BI --probe true --timeout-ms 1000 --breaker "PASS_THEN_HANG"`,
   timed. Expect exit 2, stdout exactly
   `{"verdict":"INSTRUMENT-BROKEN","reason":"breaker timed out after 1000 ms; raise with --timeout-ms"}`,
   elapsed at most 4 s. Repeat with `--timeout-ms 3000 --breaker "PASS_AFTER(4)"`: same reason with
   3000, elapsed at most 6 s.
2. Whole-run limit allows a breaker just inside it (BT-A2). `BI --probe true --timeout-ms 5000 --breaker "PASS_AFTER(4)"`.
   Expect exit 0 and `verdict` `BREAKER_PASS`.
3. Large valid values (BT-A8). `BI --probe true --timeout-ms 2147483648 --breaker "PASS_AFTER(2)"`,
   then with `9007199254740991`. Expect exit 0, `BREAKER_PASS` both times.
4. Invalid flag values (BT-A6). For each value `v` listed in BT-A6 run
   `BI --probe true --breaker "touch $QK_T/ran" --timeout-ms "<v>"`, and also
   `BI --probe true --breaker "touch $QK_T/ran" --timeout-ms` (flag last) and
   `BI --probe true --timeout-ms --breaker "touch $QK_T/ran"` (value `--breaker`, so the breaker is
   missing too). Expect exit 2, `verdict` `BREAKER_INDETERMINATE`, and `$QK_T/ran` does not exist, every
   time; `reason` contains `--timeout-ms` every time, including the last case (BT-A6 takes
   precedence over the missing `--breaker`). Positive control in the same step:
   `BI --probe true --timeout-ms 5000 --breaker "touch $QK_T/ran; echo '{\"verdict\":\"BREAKER_PASS\"}'"`
   creates the file; remove it before each invalid case.
5. Unrelated signal (BT-A7). `BI --probe true --breaker 'kill -TERM $$'`, then `--breaker 'kill -9 $$'`.
   Expect exit 2, `INSTRUMENT-BROKEN`, reason starts with `breaker could not run:` and does not
   contain `timed out`, both times.
6. Probe limit fires on every vector (BT-B2, B4, B5, B9, B10). Pipe `$BLIND("sleep 30")` into
   `BC --claude-bin $STUB3 --config $CFG(1000)`, timed. Expect exit 0, top-level `verdict`
   `INSTRUMENT-BROKEN`, all three `vectors` with `result` `INSTRUMENT-BROKEN` and `reason` exactly
   `probe timed out after 1000 ms (config breaker.probeTimeoutMs)`, elapsed at most 8 s,
   the `realpath` of the directory named in `$QK_T/author-cwd.txt` starting with `$TMPDIR/qk-breaker-` (positive control: the temp directory
   lives in `$TMPDIR`), and no `qk-breaker-*` entry in `$TMPDIR` afterwards.
7. Probe limit fires on one vector only (BT-B4, B5, C1). Pipe `$BLIND($MIXED)` into
   `BC --claude-bin $STUB3 --config $CFG(3000)`. Expect exit 0, top-level `verdict`
   `INSTRUMENT-BROKEN`, `vectors[1].reason` exactly
   `probe timed out after 3000 ms (config breaker.probeTimeoutMs)`, and `vectors[0].result` and
   `vectors[2].result` both `HOLDS`.
8. Timeout next to a violation (BT-B5, residual risk 5). Pipe `$BLIND("sleep 30")` into
   `BC --claude-bin $STUBV --config $CFG(1000)`. Expect exit 0, top-level `verdict`
   `INSTRUMENT-BROKEN`, `vectors[0].result` `VIOLATED`, `vectors[1]` and `vectors[2]` with the BT-B4
   reason with 1000.
9. Limit is per probe run, not shared (BT-B2, B3). `$BLIND("sleep 2")` with `$STUB3` and
   `$CFG(3000)`. The three probes take about 6 s together, more than 3000 ms. Expect `BREAKER_PASS`, exit 0.
10. Config number forms and large values (BT-B2). `$BLIND("sleep 30")` with `$STUB1` and `$CFG(1e3)`:
    expect the reason `probe timed out after 1000 ms (config breaker.probeTimeoutMs)`.
    `$BLIND("sleep 1")` with `$STUB3` and `$CFG(2147483648)`, then `$CFG(9007199254740991)`:
    expect `BREAKER_PASS` both times.
11. Default cases are valid (BT-B1). `$BLIND("sleep 1")` with `$STUB3` and `$FILE({})`,
    `$FILE({"breaker":{}})`, `$FILE(null)`, `$FILE([])`, `$FILE(5)`, then no `--config`. Expect
    `BREAKER_PASS`, exit 0, each time.
12. Default value live (BT-B1, slow, about 60 s). `$BLIND("sleep 65")` with `$STUB1` and no
    `--config`; then the same with `$FILE({"breaker":{}})`. Expect `vectors[0].reason` exactly
    `probe timed out after 60000 ms (config breaker.probeTimeoutMs)` both times.
13. Limit above the default (BT-B2, slow, about 62 s). `$BLIND("sleep 62")` with `$STUB1` and
    `$CFG(70000)`. Expect `vectors[0].result` `HOLDS`.
14. Unrelated probe signal (BT-B6). `$BLIND("kill -TERM $$")` with `$STUB3`, no config. Expect each
    vector's reason exactly `probe killed by SIGTERM`.
15. Invalid config values (BT-B7). Positive control first, in this step: `$BLIND("true")` with
    `$STUB3` and `$CFG(5000)` creates `$QK_T/claude-ran`; remove it. Then for each file text
    `{"breaker":null}`, `{"breaker":[]}`, `{"breaker":5}`, `{"breaker":{"probeTimeoutMs":0}}`,
    `{"breaker":{"probeTimeoutMs":-1}}`, `{"breaker":{"probeTimeoutMs":1.5}}`,
    `{"breaker":{"probeTimeoutMs":"120000"}}`, `{"breaker":{"probeTimeoutMs":true}}`,
    `{"breaker":{"probeTimeoutMs":null}}`, `{"breaker":{"probeTimeoutMs":1e100}}`: pipe
    `$BLIND("true")` into `BC --claude-bin $STUB3 --config $FILE(text)`. Expect exit 2, `verdict`
    `BREAKER_INDETERMINATE`, reason contains `breaker.probeTimeoutMs`, and `$QK_T/claude-ran` does not exist.
16. End to end through the invoker (BT-B8, C1, C3). `BI --probe "sleep 30" --timeout-ms 98765 --breaker "node scripts/breaker-claude.mjs --claude-bin $STUB3 --config $CFG(1237)"`.
    Expect exit 2, `verdict` `INSTRUMENT-BROKEN`, `blindInputKeys` exactly
    `["qaProcedure","invariants","probeCmd","systemUrl"]`, every `vectors[].reason` exactly
    `probe timed out after 1237 ms (config breaker.probeTimeoutMs)`, and `$QK_T/author-stdin.txt`
    non-empty, containing `qaProcedure`, and containing none of `probeTimeoutMs`, `timeout-ms`,
    `1237`, `98765`. Repeat with `--probe "sh $QK_T/mixed.sh"` and `$CFG(3001)` (fresh `count`): exit 2,
    `INSTRUMENT-BROKEN`.
17. Production-shaped whole-run timeout (BT-A3, A4). `BI --probe "sleep 21" --timeout-ms 3000 --breaker "node scripts/breaker-claude.mjs --claude-bin $STUB1 --config $CFG(60000)"`.
    Expect exit 2 and stdout exactly
    `{"verdict":"INSTRUMENT-BROKEN","reason":"breaker timed out after 3000 ms; raise with --timeout-ms"}`.
    No elapsed bound (residual risk 1); it must end within 30 s.
18. Limits handed to the operating system and default-path reasons (BT-A1..A3, B1, B2, B4). Run the
    INV-BT-16 and INV-BT-20 probes.
19. Default whole-run limit live (BT-A1, slow, about 65 s). `BI --probe true --breaker "PASS_AFTER(65)"`.
    Expect exit 0, `BREAKER_PASS`.
20. Regression (BT-C4, C5). Run the INV-BT-15 probe.
21. Docs and version (BT-D1..D4). Run the INV-BT-12, 13, 18, 19 probes; read the README section and
    confirm it says an invalid value fails closed.
22. Re-run (INV-BT-14). Repeat steps 1 and 6 a second time and compare as INV-BT-14 says.

Steps 23-26 use `$GATE`: a critical-surface fixture repository built the same way as
`criticalRepo()` in `scripts/breaker-gate.test.mjs` (with its contract and acceptance pair), so
`qk-gate` exits 3 and `breaker-gate` reaches the breaker. `BG` = `node scripts/breaker-gate.mjs --repo <repo> --base <base> --head <head> --contract <contract> --probe true --url $U`.
These steps are checked by `qa-probe.mjs` like every other row; step 24 reuses the recorder `$REC`.

23. Pass-through fires (BT-E1, E2). `BG --timeout-ms 1000 --breaker "PASS_THEN_HANG"`. Expect exit 2,
    `gate` `breaker-indeterminate`, `breaker` exactly
    `{"verdict":"INSTRUMENT-BROKEN","reason":"breaker timed out after 1000 ms; raise with --timeout-ms"}`,
    and the breaker-not-executed record written. Then `BG --timeout-ms 5000 --breaker "PASS_AFTER(2)"`:
    exit 0, `gate` `pass`.
24. Default and invalid on the gate path (BT-C5, E3). With `QK_SPAWN_LOG` set and
    `NODE_OPTIONS="--import $REC"` (OBSERVED 2026-12-01: `NODE_OPTIONS` carries the recorder into a
    child `node` process), `BG --breaker "PASS_AFTER(0)"` logs the breaker command with `timeout`
    600000. Then `BG --breaker "touch $QK_T/ran" --timeout-ms 0`, and `BG --breaker "touch $QK_T/ran" --timeout-ms`
    (flag last): exit 2, `gate` `breaker-indeterminate`, `breaker.verdict` `BREAKER_INDETERMINATE`,
    `breaker.reason` contains `--timeout-ms`, `$QK_T/ran` does not exist.
25. Breaker's own reason (BT-E4, E5). `BI --probe true` with each breaker below; expect exit 2,
    `verdict` `INSTRUMENT-BROKEN`, and `reason` exactly:
    - `echo '{"verdict":"BREAKER_PASS","reason":"cfg bad"}'; exit 3` → `breaker exited 3 — a verdict from a failed breaker process is not trusted; breaker said: cfg bad`
      (and the result line has no key other than `verdict` and `reason`)
    - `echo 'not json'; echo 'first' >&2; echo 'boom' >&2; exit 4` → `breaker exited 4 — a verdict from a failed breaker process is not trusted; breaker said: boom`
    - `exit 5` → `breaker exited 5 — a verdict from a failed breaker process is not trusted`
    - `node -e 'console.log(JSON.stringify({reason:"a\nb"+"x".repeat(600)}));process.exit(6)'` → the
      prefix with `6`, then `; breaker said: a b` followed by `x` repeated 497 times (500 characters appended).
26. Invalid config, end to end (BT-E6). `BI --probe true --breaker "node scripts/breaker-claude.mjs --claude-bin $STUB3 --config $FILE({\"breaker\":{\"probeTimeoutMs\":0}})"`.
    Expect exit 2, `INSTRUMENT-BROKEN`, reason starting with `breaker exited 2 — ` and containing
    `breaker.probeTimeoutMs`.
27. Docs (BT-D5). Run the INV-BT-25 probe.

## Invariants (External Observable Invariants)

These invariants are process-level: the "external state" is the exit code, the stdout JSON line,
files on disk, and the `timeout` handed to each started child process.

**The oracle is contract-owned.** Every row is checked by `docs/specs/breaker-timeouts/qa-probe.mjs`,
written with this contract, before any code. It runs the literal CLIs (`breaker-invoke`, `breaker-claude`,
`breaker-gate`) with the fixtures in `docs/specs/breaker-timeouts/fixtures/` (`spawn-recorder.mjs` = `$REC`,
`stub-claude.mjs` = `$STUB3`/`$STUB1`/`$STUBV` through a per-run wrapper, `mixed.sh` = `$MIXED`,
`contract.md` = `$C`), its own scratch `QK_T`/`TMPDIR` (realpaths), its own `127.0.0.1` server (`$U`), and a
`criticalRepo()`-style fixture repository (`$GATE`). It prints `PASS INV-BT-n` or
`FAIL INV-BT-n — <check> expected <x> observed <y>` and exits 1 on any FAIL, 2 on bad usage.
`--only INV-BT-n[,...]` runs some rows; the slow rows (INV-BT-9, INV-BT-17) run only with `--slow`;
`--self-test` proves its own instruments can go RED (watchdog, recorder, fake-timeout shape equal to a real
timeout, stub fixtures giving `BREAKER_PASS`). A hanging run is killed by a watchdog (45 s; 120 s for slow
rows) and counts as FAIL. **The coder must not edit `qa-probe.mjs` or `fixtures/`**; the coder's own unit
tests are additional, never the oracle. A change to the probe is a contract change and goes through the human. The probe sets `QK_MEM_MAX_PRESSURE_LEVEL=3` (unless already set) for `breaker-gate` runs and INV-BT-15: at the default level 2 `qk-gate` refused every run on this Mac for memory pressure (OBSERVED 2026-12-01), which made unrelated rows RED.

| id | predicate (external state) | probe |
|---|---|---|
| INV-BT-1 | `PASS_THEN_HANG` under `--timeout-ms 1000`, and `PASS_AFTER(4)` under `--timeout-ms 3000`, yield exit 2 and stdout exactly `{"verdict":"INSTRUMENT-BROKEN","reason":"breaker timed out after <n> ms; raise with --timeout-ms"}` | `node docs/specs/breaker-timeouts/qa-probe.mjs --only INV-BT-1` |
| INV-BT-2 | Those runs return in at most 4000 ms and 6000 ms | `node docs/specs/breaker-timeouts/qa-probe.mjs --only INV-BT-2` |
| INV-BT-3 | `PASS_AFTER(4)` under `--timeout-ms 5000`, and `PASS_AFTER(2)` under `2147483648` and `9007199254740991`, yield exit 0 and `BREAKER_PASS` | `node docs/specs/breaker-timeouts/qa-probe.mjs --only INV-BT-3` |
| INV-BT-4 | Every invalid `--timeout-ms` case of step 4 yields exit 2, `BREAKER_INDETERMINATE`, and the breaker never ran; the positive control does run it | `node docs/specs/breaker-timeouts/qa-probe.mjs --only INV-BT-4` |
| INV-BT-5 | A breaker that kills itself with SIGTERM, and one with SIGKILL, keep reason prefix `breaker could not run:` with no `timed out` | `node docs/specs/breaker-timeouts/qa-probe.mjs --only INV-BT-5` |
| INV-BT-6 | With `$CFG(1000)` and probe `sleep 30`, `breaker-claude` exits 0, top-level `INSTRUMENT-BROKEN`, all three vector reasons exactly `probe timed out after 1000 ms (config breaker.probeTimeoutMs)`, elapsed at most 8000 ms, the author ran inside `$TMPDIR/qk-breaker-*`, and no `qk-breaker-*` entry remains in `$TMPDIR` | `node docs/specs/breaker-timeouts/qa-probe.mjs --only INV-BT-6` |
| INV-BT-7 | With `$MIXED` and `$CFG(3000)`: top-level `INSTRUMENT-BROKEN`, `vectors[1]` carries the BT-B4 reason with 3000, `vectors[0]` and `vectors[2]` are `HOLDS`. With `$STUBV`: top-level `INSTRUMENT-BROKEN`, `vectors[0]` `VIOLATED` | `node docs/specs/breaker-timeouts/qa-probe.mjs --only INV-BT-7` |
| INV-BT-8 | Three `sleep 2` probes under `$CFG(3000)` yield `BREAKER_PASS`; `sleep 1` under `$CFG(2147483648)`, `$CFG(9007199254740991)`, `{}`, `{"breaker":{}}`, `null`, `[]`, `5` and no config yield `BREAKER_PASS`; `$CFG(1e3)` with `sleep 30` yields the reason with 1000 | `node docs/specs/breaker-timeouts/qa-probe.mjs --only INV-BT-8` |
| INV-BT-9 | (slow) No config and `{"breaker":{}}` with a 65 s probe yield `vectors[0].reason` exactly `probe timed out after 60000 ms (config breaker.probeTimeoutMs)`; `$CFG(70000)` with a 62 s probe yields `HOLDS` | `node docs/specs/breaker-timeouts/qa-probe.mjs --only INV-BT-9 --slow` |
| INV-BT-10 | Every invalid config of step 15 yields exit 2, `BREAKER_INDETERMINATE`, reason containing `breaker.probeTimeoutMs`, and no `$QK_T/claude-ran`; the in-step positive control creates it | `node docs/specs/breaker-timeouts/qa-probe.mjs --only INV-BT-10` |
| INV-BT-11 | Through `breaker-invoke`, a timed-out probe (all vectors, and `$MIXED`) yields exit 2 and `INSTRUMENT-BROKEN`; `blindInputKeys` is exactly the four blind keys; the author's stdin is non-empty, has `qaProcedure`, and has none of `probeTimeoutMs`, `timeout-ms`, `1237`, `98765`. A `breaker-claude` ended by `--timeout-ms 3000` mid-probe yields exit 2 and the exact BT-A3 reason | `node docs/specs/breaker-timeouts/qa-probe.mjs --only INV-BT-11` |
| INV-BT-12 | The leading usage comments name `--timeout-ms` and 600000 (breaker-invoke) and `breaker.probeTimeoutMs` and 60000 (breaker-claude); neither file states a fixed 600 s budget | `node docs/specs/breaker-timeouts/qa-probe.mjs --only INV-BT-12` |
| INV-BT-13 | The README names both settings, both defaults and the 300000 ms author budget of the sizing rule | `node docs/specs/breaker-timeouts/qa-probe.mjs --only INV-BT-13` |
| INV-BT-14 | (re-run) Running the INV-BT-1 (1000 ms) and INV-BT-6 commands twice gives the same exit code and, field by field, the same `verdict`, `reason`, `executed` and `vectors[].{invariant,result,reason}` | `node docs/specs/breaker-timeouts/qa-probe.mjs --only INV-BT-14` |
| INV-BT-15 | (regression) The four breaker test files pass, and the diff from `$BASE` deletes no line in them | `node docs/specs/breaker-timeouts/qa-probe.mjs --only INV-BT-15` |
| INV-BT-16 | The real, unmodified CLIs hand the operating system these limits: the breaker command gets `timeout` 600000 with no flag and 1234 with `--timeout-ms 1234`; each contract-probe run gets `timeout` 60000 with no config and 4321 with `$CFG(4321)`. A run in which the recorder logs no spawn of the expected command fails | `node docs/specs/breaker-timeouts/qa-probe.mjs --only INV-BT-16` |
| INV-BT-17 | (slow) With no `--timeout-ms`, `PASS_AFTER(65)` yields exit 0 and `BREAKER_PASS` | `node docs/specs/breaker-timeouts/qa-probe.mjs --only INV-BT-17 --slow` |
| INV-BT-18 | `plugins/quality-kernel/CHANGELOG.md` has a 0.16.0 heading in `YYYY-MM-DD` form above 0.15.0 | `node docs/specs/breaker-timeouts/qa-probe.mjs --only INV-BT-18` |
| INV-BT-19 | Both version fields read 0.16.0 | `node docs/specs/breaker-timeouts/qa-probe.mjs --only INV-BT-19` |
| INV-BT-20 | When the breaker or probe spawn returns Node's timed-out result (fake-timeout mode of `$REC`), the real CLIs print the exact timeout reasons for the limit in force: `breaker timed out after 600000 ms; raise with --timeout-ms` with no flag and `... after 1234 ms ...` with `--timeout-ms 1234` (exit 2, nothing else on stdout); `probe timed out after 60000 ms (config breaker.probeTimeoutMs)` with no config and `... after 4321 ms ...` with `$CFG(4321)` on all three vectors (exit 0, top-level `INSTRUMENT-BROKEN`) | `node docs/specs/breaker-timeouts/qa-probe.mjs --only INV-BT-20` |
| INV-BT-21 | Through `breaker-gate --timeout-ms 1000`, a hanging breaker yields exit 2, `gate` `breaker-indeterminate`, `breaker` exactly the BT-A3 line with 1000, and the breaker-not-executed record exists; with `--timeout-ms 5000` a 2 s PASS breaker yields exit 0 and `gate` `pass` | `node docs/specs/breaker-timeouts/qa-probe.mjs --only INV-BT-21` |
| INV-BT-22 | Through `breaker-gate` with no `--timeout-ms`, the breaker command is started with `timeout` 600000; with `--timeout-ms 0` or a trailing `--timeout-ms`, exit 2, `breaker.verdict` `BREAKER_INDETERMINATE`, reason containing `--timeout-ms`, and the breaker never ran | `node docs/specs/breaker-timeouts/qa-probe.mjs --only INV-BT-22` |
| INV-BT-23 | A breaker that exits non-zero yields exit 2, `INSTRUMENT-BROKEN`, and exactly the four reasons of QA step 25 (JSON reason, stderr tail, nothing, cut to 500 characters); a non-zero exit after `BREAKER_PASS` never yields `BREAKER_PASS` or extra keys | `node docs/specs/breaker-timeouts/qa-probe.mjs --only INV-BT-23` |
| INV-BT-24 | `breaker-claude` with `probeTimeoutMs` 0 under `breaker-invoke` yields exit 2 and a reason starting `breaker exited 2 — ` and containing `breaker.probeTimeoutMs` | `node docs/specs/breaker-timeouts/qa-probe.mjs --only INV-BT-24` |
| INV-BT-25 | `breaker-gate.mjs`'s leading usage comment names `--timeout-ms`, and `commands/develop.md` mentions `--timeout-ms` | `node docs/specs/breaker-timeouts/qa-probe.mjs --only INV-BT-25` |


## Glossary

- **breaker command**: the shell command passed to `breaker-invoke.mjs --breaker`; in production
  `node <plugin>/scripts/breaker-claude.mjs [--config <tools.json>]`.
- **whole-run limit**: the time `breaker-invoke` allows the breaker command; set by `--timeout-ms`,
  given as two arguments (`--timeout-ms 5000`).
- **vector**: one falsifying attempt written by the author session, as JSON with an `invariant` id
  and exactly one of `http` or `ui` (see `VEC` in the QA procedure).
- **action held**: the vector's own HTTP or UI check returned `HOLDS` (the response matched its
  `expect`). Only then is the contract probe run for that vector; otherwise the vector's result is
  the action's own result and no probe runs (current behavior).
- **contract probe**: the `probeCmd` of the blind input, taken from the human-approved contract.
- **contract-probe run**: one execution of the contract probe, after one vector whose action held.
- **probe limit**: the time allowed to one contract-probe run; set by config key `breaker.probeTimeoutMs`.
- **limit handed to the operating system**: the `timeout` option of the call that starts the child
  process, as recorded by `$REC`.
- **valid limit value**: an integer from 1 to 9007199254740991 inclusive. For `--timeout-ms` it is
  written as decimal digits only, with no sign, no leading zero, no fraction, no exponent, no
  whitespace and no suffix; for `breaker.probeTimeoutMs` it is a JSON number with that integer value.
- **config**: the JSON file passed to `breaker-claude.mjs --config` (in practice the project's
  `.quality-kernel/tools.json`).
- **author session**: the tool-less `claude -p` session launched by `breaker-claude` that writes the
  vectors (its own 300000 ms limit is unchanged).
- **breaker-invoke result line**: see "Output shapes" in the QA procedure.
- **single-process child**: a breaker command or probe that runs as one process with no children
  of its own, for example `sleep 30` or `node -e '...'`, which `sh -c` runs in place.
- **INSTRUMENT-BROKEN / BREAKER_INDETERMINATE / BREAKER_PASS / BREAKER_FAIL**: the verdict strings
  already used by these scripts; unchanged.

## Resolved decisions (specifier, for owner review)

| # | Decision | Where applied |
|---|---|---|
| 1 | The probe limit is validated once, at `breaker-claude` startup after reading `--config` and before the author session, not per vector, so a bad value never costs an author session | BT-B7, INV-BT-10 |
| 2 | No minimum beyond 1 ms and no maximum beyond 9007199254740991 for either value: Node accepted every value up to that bound in a local run (OBSERVED), and a minimum would only forbid fast tests | BT-A8, BT-B2 |
| 3 | Exact defaults are checked by recording the `timeout` the real CLIs hand to the operating system (INV-BT-16, method OBSERVED to work on Node v25.8.0), plus live runs: 65 s for the whole-run default, 60 s for the probe default | BT-A1, BT-B1 |
| 4 | Invalid-config verdict is `BREAKER_INDETERMINATE` exit 2, like the existing "cannot read --config" path (`breaker-claude.mjs:162`); invalid flag is `BREAKER_INDETERMINATE` exit 2, like the existing usage errors (`breaker-invoke.mjs:44`) | BT-A6, BT-B7 |
| 5 | `breaker: null`, `probeTimeoutMs: null` and a non-object `breaker` are invalid, not "absent". A non-object top-level config keeps its 0.15.0 meaning (no `breaker` key, default) so BT-C4 holds | BT-B1, BT-B7 |
| 6 | The two timeout reasons are exact strings (they are what an operator reads); other reasons keep their current text | BT-A3, BT-B4, BT-A7, BT-B6 |
| 7 | Version 0.16.0 (minor: new optional settings, no breaking change; the CHANGELOG follows SemVer) | BT-D3, BT-D4 |
| 8 | Time bounds are promised only for single-process children; compound commands and grandchildren are residual risk 1 | BT-A5, BT-B9 |
| 9 | The flag only has the two-argument form, and the next argument is always its value; the config number may use any JSON spelling of an integer (`1e3`, `1000.0`). The asymmetry is deliberate: JSON has one number type, the command line has strings | BT-A6, BT-B2 |
| 10 | A probe timeout outranks a violation in the run verdict: keep today's rule (owner, 2026-12-01, was Q2) | BT-B5, residual risk 5 |
| 11 | `breaker-gate` takes the whole-run limit as a `--timeout-ms` flag passed through to `breaker-invoke` (owner chose Option B, 2026-12-01; flag chosen because every breaker input of `breaker-gate` is a flag) | BT-E1..E3, BT-C5 |
| 12 | On a non-zero breaker exit, `breaker-invoke` keeps the prefix `breaker exited N — ...` (asserted by `breaker-invoke.test.mjs:59,93`, `breaker-gate.test.mjs:152`) and appends the breaker's own reason (owner, Option B; resolves Q1) | BT-E4..E6 |

## Open questions (for the owner)

None. Q1 is resolved by section E; Q2 is decision 10.

## Out of scope (deferred)

- Killing the whole process tree of a timed-out breaker or probe, time bounds for compound commands,
  and removing `qk-breaker-*` after a whole-run timeout (residual risk 1): needs the process-tree
  work already done for the gate (`docs/specs/gate-process-tree/`); separate ticket.
- A configurable limit for the author session (300000 ms): not part of the observed failure.
- Changing verdict aggregation (decision 10).
- Reading the whole-run limit from the config file: not in the ticket.
- The `--timeout-ms=<n>` form: unknown arguments are ignored today (OBSERVED `breaker-invoke.mjs:30-35`),
  so that form leaves the default in place; not changed here.
- Behavior when `--timeout-ms` is given more than once: not specified.
- Unknown keys under `breaker` in the config: ignored as today, not validated.
- Making `/forge` or `/develop` pass `--timeout-ms` on their own: the operator adds it when the
  probe is slow (BT-D5); without it they keep the default.
- Validating `--timeout-ms` in `breaker-gate` before `qk-gate` runs: off the breaker path the flag
  has no effect and is not checked.
