# Executable scenarios for contract.md (same folder). Tags cite the EARS criteria they falsify.
# The oracle for every scenario is the contract-owned qa-probe.mjs (same folder); the coder must not edit it or fixtures/.
# Fixtures (C, U, VEC, VEC404, STUB3, STUB1, STUBV, CFG, FILE, BLIND, MIXED, REC, PASS_AFTER,
# PASS_THEN_HANG) are defined in contract.md, QA procedure.
# BT-C4/C5 and BT-D1..D4 are proven by INV-BT-12, 13, 15, 18, 19 (fenced probe block in contract.md).
# Every breaker command and probe here is a single-process child (contract decision 8),
# except the production-shaped scenario, which has no tight time bound.
Feature: The blind breaker's time limits are settable and fail closed

  Background:
    Given an empty scratch directory exported as QK_T
    And an empty scratch directory exported as TMPDIR
    And a contract file C with a non-empty QA procedure and an Invariants table with one row "INV-1"
    And a local HTTP server on 127.0.0.1 answering 200 to "GET /", at URL U
    And claude stubs STUB3, STUB1 and STUBV that save stdin to "QK_T/author-stdin.txt", their working directory to "QK_T/author-cwd.txt", create "QK_T/claude-ran" and return [VEC,VEC,VEC], [VEC] and [VEC404,VEC,VEC]

  # ---------- A. Whole-run limit (breaker-invoke) ----------

  @BT-A2 @BT-A3 @BT-A4 @BT-A5 @BT-C1
  Scenario Outline: a breaker still running at its limit is ended with the timeout reason
    Given the breaker command <breaker>
    When breaker-invoke runs with probe "true", URL U and "--timeout-ms <n>"
    Then the exit code is 2
    And stdout is exactly {"verdict":"INSTRUMENT-BROKEN","reason":"breaker timed out after <n> ms; raise with --timeout-ms"}
    And breaker-invoke returns within <n> + 3000 ms

    Examples:
      | breaker        | n    |
      | PASS_THEN_HANG | 1000 |
      | PASS_AFTER(4)  | 3000 |

  @BT-A3 @BT-A4
  Scenario: breaker-claude ended by the whole-run limit during a probe gets the timeout reason
    When breaker-invoke runs with probe "sleep 21", URL U, "--timeout-ms 3000" and breaker "node scripts/breaker-claude.mjs --claude-bin STUB1 --config CFG(60000)"
    Then the exit code is 2
    And stdout is exactly {"verdict":"INSTRUMENT-BROKEN","reason":"breaker timed out after 3000 ms; raise with --timeout-ms"}
    And breaker-invoke returns within 30 s

  @BT-A1 @BT-A2 @BT-B1 @BT-B2
  Scenario Outline: the real CLIs hand the operating system the expected limits
    Given QK_SPAWN_LOG names an empty file and the recorder REC is preloaded with "node --import"
    When <cli> runs with <arguments>
    Then the log has <count> line(s) whose "cmd" is <command>
    And every log line whose "cmd" is <command> has "timeout" <timeout>

    Examples:
      | cli            | arguments                                                            | command             | count | timeout |
      | breaker-invoke | probe "true", URL U, breaker "echo '{\"verdict\":\"BREAKER_PASS\"}'" | the breaker command | 1     | 600000  |
      | breaker-invoke | the same and "--timeout-ms 1234"                                     | the breaker command | 1     | 1234    |
      | breaker-claude | "--claude-bin STUB3" and BLIND("true # qk-probe")                    | "true # qk-probe"   | 3     | 60000   |
      | breaker-claude | "--claude-bin STUB3", CFG(4321) and BLIND("true # qk-probe")         | "true # qk-probe"   | 3     | 4321    |

  @BT-A1 @BT-A3 @BT-B1 @BT-B4
  Scenario Outline: the timeout reasons name the limit in force, including the defaults
    Given the recorder REC is preloaded in fake-timeout mode for the command <command>
    When <cli> runs with <arguments>
    Then the exit code is <exit>
    And <where> equals "<reason>"
    And the log shows the faked command was intercepted

    Examples:
      | cli            | arguments                                                    | command           | exit | where                           | reason                                                          |
      | breaker-invoke | probe "true", URL U, breaker "echo hi"                       | "echo hi"         | 2    | stdout "reason"                 | breaker timed out after 600000 ms; raise with --timeout-ms      |
      | breaker-invoke | the same and "--timeout-ms 1234"                             | "echo hi"         | 2    | stdout "reason"                 | breaker timed out after 1234 ms; raise with --timeout-ms        |
      | breaker-claude | "--claude-bin STUB3" and BLIND("true # qk-probe")            | "true # qk-probe" | 0    | every stdout "vectors[].reason" | probe timed out after 60000 ms (config breaker.probeTimeoutMs)  |
      | breaker-claude | "--claude-bin STUB3", CFG(4321) and BLIND("true # qk-probe") | "true # qk-probe" | 0    | every stdout "vectors[].reason" | probe timed out after 4321 ms (config breaker.probeTimeoutMs)   |

  @BT-A2 @BT-A8
  Scenario Outline: a breaker that finishes before its limit keeps its verdict
    Given the breaker command PASS_AFTER(<t>)
    When breaker-invoke runs with probe "true", URL U and "--timeout-ms <n>"
    Then the exit code is 0
    And stdout "verdict" equals "BREAKER_PASS"

    Examples:
      | t | n                |
      | 4 | 5000             |
      | 2 | 2147483648       |
      | 2 | 9007199254740991 |

  @BT-A1 @slow
  Scenario: without --timeout-ms a breaker may run longer than 65 s
    Given the breaker command PASS_AFTER(65)
    When breaker-invoke runs with probe "true" and URL U and no "--timeout-ms"
    Then the exit code is 0
    And stdout "verdict" equals "BREAKER_PASS"

  @BT-A6
  Scenario Outline: an invalid --timeout-ms is a usage error and the breaker never runs
    Given the file "QK_T/ran" does not exist
    When breaker-invoke runs with the argv <argv>
    Then the exit code is 2
    And stdout "verdict" equals "BREAKER_INDETERMINATE"
    And stdout "reason" contains "--timeout-ms"
    And the file "QK_T/ran" does not exist

    Examples:
      | argv                                                                            |
      | --probe true --url U --contract C --breaker "touch $QK_T/ran" --timeout-ms 0    |
      | ... --timeout-ms -1                                                             |
      | ... --timeout-ms 1.5                                                            |
      | ... --timeout-ms 1e3                                                            |
      | ... --timeout-ms +5                                                             |
      | ... --timeout-ms 010                                                            |
      | ... --timeout-ms 0x10                                                           |
      | ... --timeout-ms " 5"                                                           |
      | ... --timeout-ms 5ms                                                            |
      | ... --timeout-ms abc                                                            |
      | ... --timeout-ms 9007199254740992                                               |
      | ... --timeout-ms ""                                                             |
      | --probe true --url U --contract C --breaker "touch $QK_T/ran" --timeout-ms      |

  @BT-A6
  Scenario: the argument after --timeout-ms is always its value
    When breaker-invoke runs with the argv --probe true --url U --contract C --timeout-ms --breaker "touch $QK_T/ran"
    Then the exit code is 2
    And stdout "verdict" equals "BREAKER_INDETERMINATE"
    And the file "QK_T/ran" does not exist

  @BT-A6
  Scenario: positive control, a valid --timeout-ms runs the breaker
    When breaker-invoke runs with probe "true", URL U, "--timeout-ms 5000" and a breaker that creates "QK_T/ran" then prints {"verdict":"BREAKER_PASS"}
    Then the file "QK_T/ran" exists

  @BT-A7
  Scenario Outline: a breaker killed by a signal its limit did not cause keeps the could-not-run reason
    Given the breaker command "<command>"
    When breaker-invoke runs with probe "true" and URL U
    Then the exit code is 2
    And stdout "verdict" equals "INSTRUMENT-BROKEN"
    And stdout "reason" starts with "breaker could not run:"
    And stdout "reason" does not contain "timed out"

    Examples:
      | command       |
      | kill -TERM $$ |
      | kill -9 $$    |

  # ---------- B. Probe limit (breaker-claude --config) ----------

  @BT-B2 @BT-B4 @BT-B5 @BT-B9 @BT-B10 @BT-C1
  Scenario Outline: a probe still running at the configured limit is ended with the timeout reason
    When breaker-claude runs with "--claude-bin STUB3", config CFG(<N>) and BLIND("sleep 30")
    Then the exit code is 0
    And stdout "verdict" equals "INSTRUMENT-BROKEN"
    And all 3 entries of stdout "vectors" have "result" "INSTRUMENT-BROKEN"
    And all 3 entries of stdout "vectors" have "reason" "probe timed out after <N> ms (config breaker.probeTimeoutMs)"
    And breaker-claude returns within 3 * <N> + 5000 ms
    And "QK_T/author-cwd.txt" starts with "TMPDIR/qk-breaker-"
    And "TMPDIR" holds no "qk-breaker-*" entry

    Examples:
      | N    |
      | 1000 |
      | 1500 |

  @BT-B4 @BT-B5 @BT-C1
  Scenario: one probe timing out makes the whole run INSTRUMENT-BROKEN
    When breaker-claude runs with "--claude-bin STUB3", config CFG(3000) and BLIND(MIXED)
    Then the exit code is 0
    And stdout "verdict" equals "INSTRUMENT-BROKEN"
    And stdout "vectors[1].reason" equals "probe timed out after 3000 ms (config breaker.probeTimeoutMs)"
    And stdout "vectors[0].result" equals "HOLDS"
    And stdout "vectors[2].result" equals "HOLDS"

  @BT-B5
  Scenario: a probe timeout outranks a violation found by another vector
    When breaker-claude runs with "--claude-bin STUBV", config CFG(1000) and BLIND("sleep 30")
    Then the exit code is 0
    And stdout "verdict" equals "INSTRUMENT-BROKEN"
    And stdout "vectors[0].result" equals "VIOLATED"
    And stdout "vectors[1].reason" equals "probe timed out after 1000 ms (config breaker.probeTimeoutMs)"
    And stdout "vectors[2].reason" equals "probe timed out after 1000 ms (config breaker.probeTimeoutMs)"

  @BT-B1 @BT-B2 @BT-B3
  Scenario Outline: probes that finish inside their own limit hold
    When breaker-claude runs with "--claude-bin STUB3", config <config> and BLIND("<probe>")
    Then the exit code is 0
    And stdout "verdict" equals "BREAKER_PASS"

    Examples:
      | config                  | probe   |
      | CFG(3000)               | sleep 2 |
      | CFG(2147483648)         | sleep 1 |
      | CFG(9007199254740991)   | sleep 1 |
      | FILE({})                | sleep 1 |
      | FILE({"breaker":{}})    | sleep 1 |
      | FILE(null)              | sleep 1 |
      | FILE([])                | sleep 1 |
      | FILE(5)                 | sleep 1 |
      | none (no --config flag) | sleep 1 |

  @BT-B2
  Scenario: the config limit may use any JSON spelling of an integer
    When breaker-claude runs with "--claude-bin STUB1", config CFG(1e3) and BLIND("sleep 30")
    Then stdout "vectors[0].reason" equals "probe timed out after 1000 ms (config breaker.probeTimeoutMs)"

  @BT-B1 @slow
  Scenario Outline: the default probe limit is 60000 ms
    When breaker-claude runs with "--claude-bin STUB1", config <config> and BLIND("sleep 65")
    Then stdout "vectors[0].reason" equals "probe timed out after 60000 ms (config breaker.probeTimeoutMs)"

    Examples:
      | config                  |
      | none (no --config flag) |
      | FILE({"breaker":{}})    |

  @BT-B2 @slow
  Scenario: a configured limit above the default lets a slow probe hold
    When breaker-claude runs with "--claude-bin STUB1", config CFG(70000) and BLIND("sleep 62")
    Then stdout "vectors[0].result" equals "HOLDS"

  @BT-B6
  Scenario: a probe killed by a signal its limit did not cause keeps its signal reason
    When breaker-claude runs with "--claude-bin STUB3", no config and BLIND("kill -TERM $$")
    Then all 3 entries of stdout "vectors" have "reason" "probe killed by SIGTERM"

  @BT-B7
  Scenario Outline: an invalid probe limit fails closed before the author session
    Given breaker-claude with "--claude-bin STUB3", CFG(5000) and BLIND("true") created "QK_T/claude-ran"
    And the file "QK_T/claude-ran" is removed
    When breaker-claude runs with "--claude-bin STUB3", config FILE(<text>) and BLIND("true")
    Then the exit code is 2
    And stdout "verdict" equals "BREAKER_INDETERMINATE"
    And stdout "reason" contains "breaker.probeTimeoutMs"
    And the file "QK_T/claude-ran" does not exist

    Examples:
      | text                                    |
      | {"breaker":null}                        |
      | {"breaker":[]}                          |
      | {"breaker":5}                           |
      | {"breaker":{"probeTimeoutMs":0}}        |
      | {"breaker":{"probeTimeoutMs":-1}}       |
      | {"breaker":{"probeTimeoutMs":1.5}}      |
      | {"breaker":{"probeTimeoutMs":"120000"}} |
      | {"breaker":{"probeTimeoutMs":true}}     |
      | {"breaker":{"probeTimeoutMs":null}}     |
      | {"breaker":{"probeTimeoutMs":1e100}}    |

  # ---------- C. End to end, fail-closed, re-run ----------

  @BT-B8 @BT-C1 @BT-C2 @BT-C3
  Scenario Outline: a probe timeout through breaker-invoke is INSTRUMENT-BROKEN and the limits stay out of the blind input
    When breaker-invoke runs with probe "<probe>", URL U, "--timeout-ms 98765" and breaker "node scripts/breaker-claude.mjs --claude-bin STUB3 --config CFG(<N>)"
    Then the exit code is 2
    And stdout "verdict" equals "INSTRUMENT-BROKEN"
    And stdout "blindInputKeys" equals ["qaProcedure","invariants","probeCmd","systemUrl"]
    And at least one entry of stdout "vectors" has "reason" "probe timed out after <N> ms (config breaker.probeTimeoutMs)"
    And "QK_T/author-stdin.txt" is non-empty and contains "qaProcedure"
    And "QK_T/author-stdin.txt" contains none of "probeTimeoutMs", "timeout-ms", "<N>", "98765"

    Examples:
      | probe             | N    |
      | sleep 30          | 1237 |
      | sh $QK_T/mixed.sh | 3001 |

  @BT-A3 @BT-B4
  Scenario Outline: re-running a timed-out run gives the same result
    Given the command of the scenario <which>
    When it runs twice, each time with a fresh QK_T and TMPDIR
    Then both runs have the same exit code
    And both runs have the same "verdict", "reason", "executed", "vectors[].invariant", "vectors[].result" and "vectors[].reason"

    Examples:
      | which                                                              |
      | "a breaker still running at its limit ..." with n 1000             |
      | "a probe still running at the configured limit ..." with N 1000    |

  # ---------- E. breaker-gate path and the breaker's own reason (Option B) ----------
  # GATE = a critical-surface fixture built like criticalRepo() in breaker-gate.test.mjs, so qk-gate exits 3. Checked by qa-probe.mjs.

  @BT-E1 @BT-E2
  Scenario Outline: breaker-gate passes --timeout-ms through to breaker-invoke
    When breaker-gate runs on GATE with probe "true", URL U, breaker <breaker> and "--timeout-ms <n>"
    Then the exit code is <exit>
    And stdout "gate" equals "<gate>"
    And stdout "breaker" <breaker check>

    Examples:
      | breaker        | n    | exit | gate                  | breaker check                                                                                                   |
      | PASS_THEN_HANG | 1000 | 2    | breaker-indeterminate | equals {"verdict":"INSTRUMENT-BROKEN","reason":"breaker timed out after 1000 ms; raise with --timeout-ms"}     |
      | PASS_AFTER(2)  | 5000 | 0    | pass                  | has "verdict" "BREAKER_PASS"                                                                                     |

  @BT-E2
  Scenario: a breaker-gate timeout writes the breaker-not-executed record
    When breaker-gate runs on GATE with probe "true", URL U, breaker PASS_THEN_HANG and "--timeout-ms 1000"
    Then the breaker-not-executed record exists with "verdict" "INSTRUMENT-BROKEN"

  @BT-C5
  Scenario: without --timeout-ms breaker-gate keeps the 600000 ms default
    Given QK_SPAWN_LOG names an empty file and NODE_OPTIONS is "--import REC"
    When breaker-gate runs on GATE with probe "true", URL U and breaker PASS_AFTER(0)
    Then the log has 1 line whose "cmd" is the breaker command, with "timeout" 600000

  @BT-E3
  Scenario Outline: an invalid --timeout-ms on breaker-gate never falls back to the default
    When breaker-gate runs on GATE with probe "true", URL U, breaker "touch $QK_T/ran" and <args>
    Then the exit code is 2
    And stdout "gate" equals "breaker-indeterminate"
    And stdout "breaker.verdict" equals "BREAKER_INDETERMINATE"
    And stdout "breaker.reason" contains "--timeout-ms"
    And the file "QK_T/ran" does not exist

    Examples:
      | args                              |
      | "--timeout-ms 0"                  |
      | "--timeout-ms" as the last argument |

  @BT-E4 @BT-E5
  Scenario Outline: a breaker that exits non-zero is reported with its own reason
    When breaker-invoke runs with probe "true", URL U and breaker "<breaker>"
    Then the exit code is 2
    And stdout "verdict" equals "INSTRUMENT-BROKEN"
    And stdout "reason" equals "<reason>"
    And stdout has no key other than "verdict" and "reason"

    Examples:
      | breaker                                                                    | reason                                                                                              |
      | echo '{"verdict":"BREAKER_PASS","reason":"cfg bad"}'; exit 3                | breaker exited 3 — a verdict from a failed breaker process is not trusted; breaker said: cfg bad    |
      | echo 'not json'; echo 'first' >&2; echo 'boom' >&2; exit 4                  | breaker exited 4 — a verdict from a failed breaker process is not trusted; breaker said: boom       |
      | exit 5                                                                      | breaker exited 5 — a verdict from a failed breaker process is not trusted                           |

  @BT-E4
  Scenario: the appended breaker reason is one line of at most 500 characters
    When breaker-invoke runs with probe "true", URL U and a breaker that prints {"reason": "a\nb" followed by 600 "x"} and exits 6
    Then stdout "reason" equals "breaker exited 6 — a verdict from a failed breaker process is not trusted; breaker said: a b" followed by 497 "x"

  @BT-E6
  Scenario: an invalid probe limit is named through breaker-invoke
    When breaker-invoke runs with probe "true", URL U and breaker "node scripts/breaker-claude.mjs --claude-bin STUB3 --config FILE({"breaker":{"probeTimeoutMs":0}})"
    Then the exit code is 2
    And stdout "verdict" equals "INSTRUMENT-BROKEN"
    And stdout "reason" starts with "breaker exited 2 — "
    And stdout "reason" contains "breaker.probeTimeoutMs"
