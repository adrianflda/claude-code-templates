Feature: usage-guard on Amazon Bedrock

  Background:
    Given a temporary HOME, config dir "cfg" and the clock frozen at "2026-12-01T00:00:00Z"
    And "prices.json" is selected through USAGE_GUARD_PRICES
    And no network access and no aws binary are available to the process

  # --- Detection and config dir (BR-DET-*, BR-CLI-*) ---

  Scenario Outline: Bedrock detection by source, value and conflict
    Given the process env has CLAUDE_CODE_USE_BEDROCK="<proc>"
    And cfg/settings.json has env.CLAUDE_CODE_USE_BEDROCK="<file>"
    When I run the doctor with --config-dir cfg
    Then the output <has_row> a row starting "INFO bedrock"
    Examples:
      | proc  | file  | has_row  |
      | 1     |       | contains |
      | true  |       | contains |
      | TRUE  |       | contains |
      |       | 1     | contains |
      |       | true  | contains |
      |       |       | omits    |
      | 0     |       | omits    |
      | false |       | omits    |
      |       | 0     | omits    |
      | 1     | 0     | contains |
      | 0     | 1     | omits    |

  Scenario: Detection source and directory are named
    Given cfg/settings.json has env.CLAUDE_CODE_USE_BEDROCK="1"
    When I run the doctor with --config-dir cfg
    Then the output contains "INFO bedrock", "settings.env" and the path of cfg

  Scenario Outline: Non-Bedrock parity whatever the other knobs hold
    Given no CLAUDE_CODE_USE_BEDROCK anywhere and cfg/settings.json has env.<var>="<value>" and effortLevel "high"
    When I run the doctor, the report and the applier dry run with --config-dir cfg
    Then each output and exit code equals that of the baseline revision (the merge-base of HEAD with main) run with HOME set so that its default config dir is a copy of cfg
    Examples:
      | var                           | value |
      | CLAUDE_CODE_MAX_OUTPUT_TOKENS | 8000  |
      | MAX_THINKING_TOKENS           | 0     |
      | DISABLE_PROMPT_CACHING        | 1     |

  Scenario: Two profiles stay separate
    Given cfg and work are both Bedrock and both have env DISABLE_PROMPT_CACHING="1"
    When I run the applier with --config-dir work --apply --fix cache
    Then work/settings.json has no DISABLE_PROMPT_CACHING and cfg/settings.json still has it, byte-identical

  Scenario Outline: Bad config dir
    When I run the <tool> with --config-dir "<path>"
    Then the exit code is 2 and no file is created
    Examples:
      | tool    | path           |
      | doctor  | does-not-exist |
      | applier | a-regular-file |
      | report  | does-not-exist |

  # --- Caching (BR-CACHE-*) ---

  Scenario Outline: Caching-disable variables
    Given a Bedrock session with env.<var>="<value>"
    When I run the doctor with --config-dir cfg
    Then the output has exactly 1 row starting "<status> bedrock-cache"
    Examples:
      | var                           | value | status |
      | DISABLE_PROMPT_CACHING        | 1     | WARN   |
      | DISABLE_PROMPT_CACHING        | true  | WARN   |
      | DISABLE_PROMPT_CACHING        | 0     | PASS   |
      | DISABLE_PROMPT_CACHING_OPUS   | 1     | WARN   |
      | DISABLE_PROMPT_CACHING_SONNET | 1     | WARN   |
      | DISABLE_PROMPT_CACHING_HAIKU  | 1     | WARN   |
      | DISABLE_PROMPT_CACHING_FABLE  | 1     | WARN   |
      | DISABLE_PROMPT_CACHING_OPUS   | 0     | PASS   |

  Scenario: Several tier variables make one row
    Given a Bedrock session with DISABLE_PROMPT_CACHING_OPUS="1" and DISABLE_PROMPT_CACHING_HAIKU="1"
    When I run the doctor with --config-dir cfg
    Then the output has exactly 1 row starting "WARN bedrock-cache" and it names "opus" and "haiku"

  Scenario: The process env overrides settings.env
    Given cfg/settings.json has env.DISABLE_PROMPT_CACHING="1" and the process env has DISABLE_PROMPT_CACHING="0"
    When I run the doctor with --config-dir cfg
    Then the output contains "PASS bedrock-cache"

  Scenario: Global caching-disable estimate
    Given a Bedrock session with DISABLE_PROMPT_CACHING="1"
    And 2 main calls (claude-opus-5-5, 10000, 0, 0, 500) in the last 1 day
    When I run the doctor with --config-dir cfg --days 1
    Then the "bedrock-cache" row contains "risk: none"
    And it contains "saving: $0.0576 over 1 day ($0.0576/day)"
    # 20000 x 0.8 x (4 - 0.4) / 1e6 = 0.0576

  Scenario: Per-tier estimate counts only that tier
    Given a Bedrock session with DISABLE_PROMPT_CACHING_OPUS="1"
    And 2 main calls (claude-opus-5-5, 10000, 0, 0, 500) and 1 main call (claude-sonnet-5-5, 10000, 0, 0, 500) in the last 1 day
    When I run the doctor with --config-dir cfg --days 1
    Then the "bedrock-cache" row contains "saving: $0.0576 over 1 day"

  # --- Model routing and swaps (BR-MODEL-*, BR-SWAP-*) ---

  Scenario Outline: Canonical model id
    Given a call whose message.model is "<raw>"
    When I run the report with --bedrock --config-dir cfg
    Then the cost-by-model table has a row keyed "<canonical>"
    Examples:
      | raw                                         | canonical         |
      | claude-opus-5-5                             | claude-opus-5-5   |
      | us.anthropic.claude-opus-5-5                | claude-opus-5-5   |
      | US.Anthropic.Claude-Opus-5-5                | claude-opus-5-5   |
      | global.anthropic.claude-sonnet-5-5          | claude-sonnet-5-5 |
      | anthropic.claude-sonnet-5-5-v1:0            | claude-sonnet-5-5 |
      | eu.anthropic.claude-sonnet-5                | claude-sonnet-5   |
      | us.anthropic.claude-haiku-4-5-20251001-v1:0 | claude-haiku-4-5  |
      | claude-opus-4-8[1m]                         | claude-opus-4-8   |
      | us.anthropic.claude-3-5-haiku-20241022-v1:0 | claude-3-5-haiku  |

  Scenario: Exact key match, no prefix pricing
    Given 1 call (claude-sonnet-5-5, 1000, 0, 0, 500) and 1 call (claude-sonnet-5, 1000, 0, 0, 500)
    When I run the report with --bedrock --config-dir cfg
    Then the cost of "claude-sonnet-5-5" is "$0.0070" and the cost of "claude-sonnet-5" is "$0.0105"
    # 1000 x 2 + 500 x 10 = 7000 / 1e6 ; 1000 x 3 + 500 x 15 = 10500 / 1e6

  Scenario: Unknown or missing model is unpriced, not free
    Given 3 calls of model "claude-mystery-9", 1 line whose message.model is "<synthetic>" (not a call) and 1 call (claude-opus-5-5, 1000, 0, 0, 500)
    When I run the report with --bedrock --config-dir cfg
    Then "claude-mystery-9" is listed under unpriced with 3 calls
    And the total cost equals the cost of the opus call alone ("$0.0140")

  Scenario Outline: Main model row
    Given a Bedrock session with <setup>
    When I run the doctor with --config-dir cfg --days 30
    Then the output contains a "bedrock-main-model" row with status "<status>" and the text "<text>"
    And that row <fixline> a "fix:" line
    Examples:
      | setup                                                                              | status | text                              | fixline  |
      | no model setting                                                                   | INFO   | unset                             | has no   |
      | model "sonnet"                                                                     | INFO   | below Opus-tier: not changed      | has no   |
      | model "opusplan"                                                                   | INFO   | family unknown: not classified    | has no   |
      | model "opus" and 2 matching comparable calls, no swap                              | PASS   | bedrock-main-model                | has no   |
      | model "opus[1m]" and 2 calls requested claude-opus-4-8[1m] served claude-opus-4-8 | PASS   | bedrock-main-model                | has no   |
      | model "fable" and no comparable calls                                              | INFO   | availability not verified         | has no   |
      | model "fable" and 3 calls requested claude-fable-5-2 served claude-sonnet-5-5      | WARN   | 3 of 3 calls                      | has      |
      | model "us.anthropic.claude-fable-5-2" and the same 3 swapped calls                 | WARN   | 3 of 3 calls                      | has      |
      | model "fable", ANTHROPIC_MODEL "opus" and 2 opus calls, no swap                   | PASS   | bedrock-main-model                | has no   |
      | model "arn:aws:bedrock:us-east-1:111111111111:application-inference-profile/x"     | INFO   | family unknown: not classified    | has no   |

  Scenario: Several swapped pairs, one row
    Given a Bedrock session with model "fable" and 2 calls requested claude-fable-5-2 served claude-sonnet-5-5, 1 call requested claude-fable-5-2 served claude-haiku-5-5 and 1 call requested and served claude-fable-5-2
    When I run the doctor with --config-dir cfg --days 30
    Then the output has exactly 1 row starting "WARN bedrock-main-model"
    And it contains "served claude-sonnet-5-5 (2 of 4 calls" and "+ 1 more swapped call(s)"

  Scenario: The fallback is not offered when it is the swapped model
    Given a Bedrock session with model "opus" and 2 calls requested claude-opus-5-5 served claude-sonnet-5-5
    When I run the doctor with --config-dir cfg --days 30
    Then the "bedrock-main-model" row is WARN and its fix contains "none: the account does not serve claude-opus-5-5 either"
    And no line of the output contains "--main-model us.anthropic.claude-opus-5-5"

  Scenario: Swap row content
    Given a Bedrock session with model "fable"
    And 3 main calls requested "claude-fable-5-2" served "claude-sonnet-5-5"
    When I run the doctor with --config-dir cfg --days 30
    Then the "bedrock-main-model" row contains "requested claude-fable-5-2, served claude-sonnet-5-5 (3 of 3 calls, preferred claude-fable-5-2)"
    And it contains "risk: none" and "saving: none claimed"
    And its fix contains "--fix main-model --main-model us.anthropic.claude-opus-5-5"

  Scenario Outline: Calls that are not swaps
    Given a Bedrock session with model "opus"
    And 1 call requested "<req>" with message.model "<served>" <kind>
    When I run the doctor with --config-dir cfg --days 30
    Then the output does not contain "WARN bedrock-main-model"
    Examples:
      | req                          | served               | kind          |
      | us.anthropic.claude-opus-5-5 | claude-opus-5-5      | main          |
      | claude-opus-5-5              | claude-sonnet-5-5    | subagent-kind |
      | claude-opus-5-5              | <synthetic>          | main          |
      |                              | claude-sonnet-5-5    | main          |

  Scenario: Report lists swaps per window
    Given 3 main calls requested "claude-fable-5-2" served "claude-sonnet-5-5" and 10 comparable calls with no swap in the last 30 days
    When I run the report with --bedrock --config-dir cfg --days 30
    Then the "model swaps" table has one row: "claude-fable-5-2", "claude-sonnet-5-5", 3 calls, "23.1%"

  Scenario: No swaps
    Given 2 main calls requested and served "claude-opus-5-5"
    When I run the report with --bedrock --config-dir cfg
    Then the output contains "no swaps"

  Scenario Outline: Subagent model row
    Given a Bedrock session <value>
    And 2 subagent-kind calls (claude-opus-5-5, 1000, 0, 0, 500) in the last 1 day
    When I run the doctor with --config-dir cfg --days 1
    Then the output contains "<status> bedrock-subagent-model" and "<text>"
    Examples:
      | value                                                   | status | text                           |
      | with no CLAUDE_CODE_SUBAGENT_MODEL                      | INFO   | unset                          |
      | with CLAUDE_CODE_SUBAGENT_MODEL="opus"                  | WARN   | risk: low                      |
      | with CLAUDE_CODE_SUBAGENT_MODEL="fable"                 | WARN   | risk: low                      |
      | with CLAUDE_CODE_SUBAGENT_MODEL="sonnet"                | PASS   | bedrock-subagent-model         |
      | with CLAUDE_CODE_SUBAGENT_MODEL="us.anthropic.claude-sonnet-5" | PASS | bedrock-subagent-model     |
      | with CLAUDE_CODE_SUBAGENT_MODEL="haiku"                 | INFO   | cheaper tier                   |
      | with CLAUDE_CODE_SUBAGENT_MODEL="arn:aws:bedrock:us-east-1:111111111111:application-inference-profile/x" | INFO | family unknown: not classified |

  Scenario: Subagent saving
    Given a Bedrock session with CLAUDE_CODE_SUBAGENT_MODEL="opus"
    And 2 subagent-kind calls (claude-opus-5-5, 1000, 0, 0, 500) in the last 1 day
    When I run the doctor with --config-dir cfg --days 1
    Then the "bedrock-subagent-model" row contains "risk: low"
    And it contains "saving: $0.0140 over 1 day ($0.0140/day)"
    And its fix contains "--fix subagent-model --subagent-model us.anthropic.claude-sonnet-5-5"
    # opus: 2 x (1000 x 4 + 500 x 20) = 28000 ; sonnet-5-5: 2 x (1000 x 2 + 500 x 10) = 14000 ; difference 14000 / 1e6

  Scenario Outline: Haiku slot row
    Given a Bedrock session with <vars>
    When I run the doctor with --config-dir cfg
    Then the output contains "<status> bedrock-small-model" and "<text>"
    Examples:
      | vars                                                                                                   | status | text                       |
      | neither ANTHROPIC_DEFAULT_HAIKU_MODEL nor ANTHROPIC_SMALL_FAST_MODEL                                   | INFO   | unset                      |
      | ANTHROPIC_DEFAULT_HAIKU_MODEL="us.anthropic.claude-haiku-5-5"                                           | PASS   | bedrock-small-model        |
      | ANTHROPIC_DEFAULT_HAIKU_MODEL="claude-haiku-5-5"                                                        | PASS   | bedrock-small-model        |
      | ANTHROPIC_DEFAULT_HAIKU_MODEL="us.anthropic.claude-haiku-4-5-20251001-v1:0"                             | WARN   | risk: low                  |
      | ANTHROPIC_SMALL_FAST_MODEL="us.anthropic.claude-haiku-5-5"                                              | WARN   | deprecated                 |
      | ANTHROPIC_SMALL_FAST_MODEL="us.anthropic.claude-haiku-4-5-20251001-v1:0"                                | WARN   | deprecated                 |
      | ANTHROPIC_DEFAULT_HAIKU_MODEL="us.anthropic.claude-haiku-5-5" and ANTHROPIC_SMALL_FAST_MODEL="claude-haiku-4-5" | PASS | ANTHROPIC_SMALL_FAST_MODEL is deprecated |
      | ANTHROPIC_DEFAULT_HAIKU_MODEL="us.anthropic.claude-sonnet-5-5"                                          | INFO   | not a Haiku id             |

  Scenario: Haiku slot WARN content
    Given a Bedrock session with ANTHROPIC_DEFAULT_HAIKU_MODEL="us.anthropic.claude-haiku-4-5-20251001-v1:0"
    When I run the doctor with --config-dir cfg
    Then the "bedrock-small-model" row contains "risk: low" and "saving: none claimed"
    And its fix contains "--fix haiku-model --haiku-model us.anthropic.claude-haiku-5-5"

  Scenario: Alias without a pinned id
    Given a Bedrock session with CLAUDE_CODE_SUBAGENT_MODEL="sonnet" and no ANTHROPIC_DEFAULT_SONNET_MODEL
    When I run the doctor with --config-dir cfg
    Then the output contains "INFO bedrock-alias" and "does not check"

  Scenario Outline: Quality-sensitive knobs are reported, never fixed
    Given a Bedrock session with <knob>
    When I run the doctor with --config-dir cfg
    Then the output has exactly <rows> row(s) starting "INFO <check>"
    And no "WARN <check>" row and no "fix:" line belongs to "<check>"
    Examples:
      | knob                                                     | check              | rows |
      | env CLAUDE_CODE_MAX_OUTPUT_TOKENS=8000                   | bedrock-output-cap | 1    |
      | env MAX_THINKING_TOKENS=0                                | bedrock-thinking   | 1    |
      | setting alwaysThinkingEnabled=false                      | bedrock-thinking   | 1    |
      | env MAX_THINKING_TOKENS=8000                             | bedrock-thinking   | 1    |
      | setting alwaysThinkingEnabled=false and MAX_THINKING_TOKENS=8000 | bedrock-thinking | 2  |

  Scenario: Empty window
    Given a Bedrock session with DISABLE_PROMPT_CACHING="1" and no transcripts
    When I run the doctor with --config-dir cfg
    Then the output contains "WARN bedrock-cache" and "not estimable (no calls in the last 7 days)"

  Scenario: Prices unverified notice
    Given a Bedrock session with DISABLE_PROMPT_CACHING="1" and priced calls
    When I run the doctor with --config-dir cfg
    Then the output contains "prices unverified (as_of 2026-01-01" exactly once

  Scenario Outline: Unusable price file
    Given USAGE_GUARD_PRICES points to a file that is <defect>
    And a Bedrock session with DISABLE_PROMPT_CACHING="1" and no transcripts
    When I run the doctor with --config-dir cfg
    Then the output contains "WARN bedrock-prices", the file path and "<reason>"
    And the "bedrock-cache" row contains "saving: not estimable (price file unusable)"
    And the "bedrock-prices" row contains "fix:", "risk: none" and "saving: none claimed"
    And the output does not contain "no calls"
    Examples:
      | defect                                                          | reason               |
      | not valid JSON                                                  | not valid JSON       |
      | valid JSON with schema 2                                        | schema               |
      | valid JSON without "routing"                                    | routing              |
      | valid JSON without "source"                                     | source               |
      | a model entry (no call uses it) with a negative "input" price   | input                |
      | a model entry (no call uses it) with a non-numeric "output"     | output               |
      | a model entry whose key is "us.anthropic.claude-opus-5-5"       | canonical            |
      | routing main_fallback set to "us.anthropic.claude-sonnet-5-5"   | main_fallback family |
      | routing without "haiku"                                         | haiku                |

  Scenario: An unusable price file never yields a fix naming a bad routing id
    Given the price file of the "main_fallback" row above, model "fable" and 3 calls requested claude-fable-5-2 served claude-sonnet-5-5
    When I run the doctor with --config-dir cfg --days 30
    Then no line of the output contains "--main-model us.anthropic.claude-sonnet-5-5"
    And the "bedrock-main-model" row is WARN with fix "set a main model that the account serves (no routing id available)"
    And the "bedrock-subagent-model" and "bedrock-small-model" rows are INFO "routing unavailable (price file unusable)"

  Scenario: The values come from the price file in force (alternate file)
    Given USAGE_GUARD_PRICES points to "prices-alt.json" (section 5)
    And a Bedrock session with model "fable", DISABLE_PROMPT_CACHING="1", CLAUDE_CODE_SUBAGENT_MODEL="opus", ANTHROPIC_DEFAULT_HAIKU_MODEL="us.anthropic.claude-haiku-5-5"
    And 3 main calls requested claude-fable-5-2 served claude-sonnet-5-5, 2 main calls (claude-opus-5-5, 10000, 0, 0, 500) and 2 subagent-kind calls (claude-opus-5-5, 1000, 0, 0, 500) in the last 1 day
    When I run the doctor with --config-dir cfg --days 1
    Then the "bedrock-cache" row contains "saving: $0.1584 over 1 day ($0.1584/day)" and "3 unpriced call(s) excluded"
    And the "bedrock-main-model" fix contains "--main-model eu.anthropic.claude-opus-4-8" and the row contains "preferred claude-fable-5-1"
    And the "bedrock-subagent-model" row contains "saving: $0.0490 over 1 day ($0.0490/day)" and "--subagent-model global.anthropic.claude-sonnet-4-6"
    And the "bedrock-small-model" row is WARN and its fix contains "--haiku-model us.anthropic.claude-haiku-4-5-20251001-v1:0"
    And the output contains "prices unverified (as_of 2026-02-02, file" and the path of prices-alt.json
    # cache: priced calls are the 4 claude-opus-5-5 calls: (2 x 10000 + 2 x 1000) = 22000 tokens x 0.8 x (10 - 1) / 1e6 = 0.1584; the 3 sonnet-5-5 calls are unpriced in this table
    # subagent: own cost 2 x (1000 x 10 + 500 x 50) = 70000; at claude-sonnet-4-6 2 x (1000 x 3 + 500 x 15) = 21000; saving 49000 / 1e6 = 0.0490

  Scenario: The shipped price file is used when USAGE_GUARD_PRICES is unset
    Given USAGE_GUARD_PRICES is unset and a Bedrock session with DISABLE_PROMPT_CACHING="1"
    When I run the doctor with --config-dir cfg
    Then the output contains "prices unverified" and a file path inside the plugin directory
    And that file is valid under the section 4.1 schema and every models entry in it has verified false

  Scenario: Malformed transcript lines are skipped and counted
    Given a Bedrock session and a transcript with 2 valid calls and 1 truncated line
    When I run the doctor with --config-dir cfg
    Then the output contains "INFO bedrock-transcripts" and "skipped 1 malformed line(s)"

  # --- Applier (BR-APPLY-*) ---

  Scenario: Dry run writes nothing
    Given a Bedrock session with model "fable", env DISABLE_PROMPT_CACHING="1" and env ANTHROPIC_DEFAULT_HAIKU_MODEL="us.anthropic.claude-haiku-4-5-20251001-v1:0"
    When I run the applier with --config-dir cfg --fix cache,main-model,haiku-model --main-model us.anthropic.claude-opus-5-5 --haiku-model us.anthropic.claude-haiku-5-5
    Then the output lists "env.DISABLE_PROMPT_CACHING: 1 -> (removed)", "model: fable -> us.anthropic.claude-opus-5-5" and "env.ANTHROPIC_DEFAULT_HAIKU_MODEL: us.anthropic.claude-haiku-4-5-20251001-v1:0 -> us.anthropic.claude-haiku-5-5"
    And cfg/settings.json is byte-identical, no backup exists and the exit code is 3

  Scenario: No selection changes no Bedrock fix key
    Given a Bedrock session with env DISABLE_PROMPT_CACHING="1", model "fable", env CLAUDE_CODE_SUBAGENT_MODEL="opus" and env ANTHROPIC_DEFAULT_HAIKU_MODEL="us.anthropic.claude-haiku-4-5-20251001-v1:0"
    When I run the applier with --config-dir cfg --apply and no --fix
    Then env.DISABLE_PROMPT_CACHING is still "1", model is still "fable" and env.ANTHROPIC_DEFAULT_HAIKU_MODEL is unchanged
    And the output equals that of the baseline applier run with HOME set so that its default config dir is a copy of cfg

  Scenario: --fix runs only the named fixes
    Given a Bedrock session with env DISABLE_PROMPT_CACHING="1" and no effortLevel
    When I run the applier with --config-dir cfg --apply --fix cache
    Then effortLevel and statusLine are still absent

  Scenario Outline: Argument errors change nothing
    Given a Bedrock session with env DISABLE_PROMPT_CACHING="1"
    When I run the applier with --config-dir cfg <args>
    Then the exit code is 2 and settings.json is byte-identical
    Examples:
      | args                                                    |
      | --apply --fix foo                                       |
      | --apply --fix cache,cache                               |
      | --apply --main-model opus                               |
      | --apply --fix cache --revert                            |
      | --apply --revert                                        |
      | --apply --fix subagent-model --subagent-model ""        |
      | --apply --fix subagent-model --subagent-model mystery   |

  Scenario: The cache fix removes all five variables only
    Given a Bedrock session with all five DISABLE_PROMPT_CACHING* variables set to "1" and env.KEEP="x"
    When I run the applier with --config-dir cfg --apply --fix cache
    Then none of the five variables is in settings.json and env.KEEP is still "x"

  Scenario: Apply, backup, idempotence
    Given a Bedrock session with env DISABLE_PROMPT_CACHING="1" and an unrelated key "theme" with value "dark"
    When I run the applier with --config-dir cfg --apply --fix cache twice
    Then after the first run settings.json has no DISABLE_PROMPT_CACHING and still has theme "dark"
    And exactly 1 file matching "settings.json.*.bak" exists and equals the original bytes
    And the second run prints "0 change(s)" and creates no second backup and no second revert entry

  Scenario Outline: Main model guard
    Given a Bedrock session with settings model "fable"
    When I run the applier with --config-dir cfg --apply --fix main-model --main-model "<target>"
    Then the exit code is <code>
    And the settings model is "<result>"
    Examples:
      | target                                                  | code | result                       |
      | opus                                                    | 0    | opus                         |
      | fable                                                   | 0    | fable                        |
      | us.anthropic.claude-opus-5-5                            | 0    | us.anthropic.claude-opus-5-5 |
      | sonnet                                                  | 2    | fable                        |
      | haiku                                                   | 2    | fable                        |
      | opusplan                                                | 2    | fable                        |
      | us.anthropic.claude-sonnet-5-5                          | 2    | fable                        |
      | arn:aws:bedrock:us-east-1:111111111111:application-inference-profile/x | 2 | fable                |
      | mystery                                                 | 2    | fable                        |

  Scenario Outline: A selected fix without its value is refused
    Given a Bedrock session
    When I run the applier with --config-dir cfg --apply --fix <fix> and no value flag
    Then the exit code is 2 and settings.json is byte-identical
    Examples:
      | fix            |
      | main-model     |
      | subagent-model |
      | haiku-model    |

  Scenario: Subagent fix
    Given a Bedrock session with env CLAUDE_CODE_SUBAGENT_MODEL="opus"
    When I run the applier with --config-dir cfg --apply --fix subagent-model --subagent-model us.anthropic.claude-sonnet-5-5
    Then env.CLAUDE_CODE_SUBAGENT_MODEL is "us.anthropic.claude-sonnet-5-5"

  Scenario Outline: Haiku fix
    Given a Bedrock session with env ANTHROPIC_SMALL_FAST_MODEL="us.anthropic.claude-haiku-4-5-20251001-v1:0"
    When I run the applier with --config-dir cfg --apply --fix haiku-model --haiku-model "<value>"
    Then the exit code is <code>
    And env.ANTHROPIC_DEFAULT_HAIKU_MODEL is <written>
    And env.ANTHROPIC_SMALL_FAST_MODEL is still "us.anthropic.claude-haiku-4-5-20251001-v1:0"
    Examples:
      | value                          | code | written                          |
      | us.anthropic.claude-haiku-5-5  | 0    | "us.anthropic.claude-haiku-5-5"  |
      | haiku                          | 0    | "haiku"                          |
      | us.anthropic.claude-sonnet-5-5 | 2    | absent                           |
      | mystery                        | 2    | absent                           |

  Scenario Outline: A fix that another source overrides is not claimed
    Given a Bedrock session with <override>
    When I run the applier with --config-dir cfg --apply --fix <fix> <value_flag>
    Then the output contains "overridden by" and "has no effect"
    Examples:
      | override                                      | fix            | value_flag                                  |
      | process env DISABLE_PROMPT_CACHING="1"        | cache          |                                             |
      | settings.env ANTHROPIC_MODEL="fable"          | main-model     | --main-model opus                           |
      | process env ANTHROPIC_MODEL="fable"           | main-model     | --main-model opus                           |
      | process env CLAUDE_CODE_SUBAGENT_MODEL="opus" | subagent-model | --subagent-model sonnet                     |
      | process env ANTHROPIC_DEFAULT_HAIKU_MODEL="x" | haiku-model    | --haiku-model us.anthropic.claude-haiku-5-5 |

  Scenario: Bedrock fix refused outside Bedrock
    Given no Bedrock indicator anywhere
    When I run the applier with --config-dir cfg --apply --fix cache
    Then the exit code is 2 and settings.json is byte-identical

  Scenario: Missing settings.json is created and revert deletes it
    Given a Bedrock session through the process env only and cfg has no settings.json
    When I run the applier with --config-dir cfg --apply --fix main-model --main-model opus
    Then cfg/settings.json exists with model "opus" and no backup file exists
    When I run the applier with --config-dir cfg --revert
    Then cfg/settings.json does not exist

  Scenario: Revert undoes only the newest apply
    Given a Bedrock session with env DISABLE_PROMPT_CACHING="1" and model "fable"
    And I applied --fix cache and then --fix main-model --main-model opus
    When I run the applier with --config-dir cfg --revert
    Then the settings model is "fable" and env.DISABLE_PROMPT_CACHING is still absent
    When I run the applier with --config-dir cfg --revert
    Then env.DISABLE_PROMPT_CACHING is "1" again
    When I run the applier with --config-dir cfg --revert
    Then the output contains "nothing to revert" and the exit code is 0

  Scenario: Revert respects later user edits
    Given I applied --fix main-model --main-model opus
    And the user then edits settings model to "us.anthropic.claude-opus-5-5"
    When I run the applier with --config-dir cfg --revert
    Then the settings model stays "us.anthropic.claude-opus-5-5" and the output lists "model" as "left alone"

  Scenario: Crash after the backup
    Given a Bedrock session with env DISABLE_PROMPT_CACHING="1" and USAGE_GUARD_TEST_AFTER_BACKUP="exit"
    When I run the applier with --config-dir cfg --apply --fix cache
    Then the exit code is 99 and settings.json is byte-identical to the original and 1 backup exists
    When I run it again without USAGE_GUARD_TEST_AFTER_BACKUP
    Then settings.json has no DISABLE_PROMPT_CACHING and is valid JSON and 2 backups exist, both equal to the original

  Scenario: Concurrent modification aborts
    Given a Bedrock session with env DISABLE_PROMPT_CACHING="1" and USAGE_GUARD_TEST_AFTER_BACKUP="modify"
    When I run the applier with --config-dir cfg --apply --fix cache
    Then the exit code is 4 and settings.json still contains "x-test" and DISABLE_PROMPT_CACHING

  Scenario: Broken settings file is never overwritten
    Given cfg/settings.json contains "{not json"
    When I run the applier with --config-dir cfg --apply --fix cache
    Then the exit code is non-zero and cfg/settings.json is byte-identical

  Scenario: Writes stay inside the config dir
    Given a sentinel project .claude/settings.json and a sentinel ~/.aws/config in the temp HOME
    When I run the applier with --config-dir cfg --apply --fix cache,main-model --main-model opus
    Then both sentinel files are byte-identical

  Scenario: Quality knobs are never written
    Given a Bedrock session with env CLAUDE_CODE_MAX_OUTPUT_TOKENS="8000", MAX_THINKING_TOKENS="0" and alwaysThinkingEnabled false
    When I run the applier with --config-dir cfg --apply --fix cache,subagent-model --subagent-model sonnet
    Then those three keys are unchanged

  # --- Report (BR-REP-*, BR-CLI-3) ---

  Scenario Outline: Cache hit ratio per window
    Given <n> calls (claude-opus-5-5, <i>, <cc>, <cr>, 500) in window "<win>"
    When I run the report with --bedrock --config-dir cfg --before 2026-11-01..2026-11-08 --after 2026-11-15..2026-11-22
    Then the "<win>" column shows hit ratio "<ratio>"
    Examples:
      | win    | n | i     | cc  | cr   | ratio |
      | before | 4 | 10000 | 0   | 0    | 0.0%  |
      | after  | 4 | 100   | 900 | 9000 | 90.0% |
      | after  | 0 | 0     | 0   | 0    | n/a   |

  Scenario: Cost by model and before/after delta
    Given the before window of 4 calls (claude-opus-5-5, 10000, 0, 0, 500) and the after window of 4 calls (claude-opus-5-5, 100, 900, 9000, 500)
    When I run the report with --bedrock --config-dir cfg --before 2026-11-01..2026-11-08 --after 2026-11-15..2026-11-22
    Then the row "claude-opus-5-5" shows before "$0.2000" and after "$0.0740"
    And the delta cost is "-$0.1260", the delta hit ratio is "+90.0 pp" and the delta cost per call is "-$0.0315"
    # before: (40000 x 4 + 2000 x 20) / 1e6 = 0.2000 ; per call 0.0500
    # after: (400 x 4 + 3600 x 5 + 36000 x 0.4 + 2000 x 20) / 1e6 = 74000 / 1e6 = 0.0740 ; per call 0.0185

  Scenario: 1h and 5m cache writes are priced apart
    Given 1 call (claude-opus-5-5) with input 0, cache_creation 1000 of which ephemeral_1h 400 and ephemeral_5m 600, cache_read 0, output 0
    When I run the report with --bedrock --config-dir cfg
    Then the cost of "claude-opus-5-5" is "$0.0062"
    # 600 x 5 + 400 x 8 = 6200 / 1e6

  Scenario: Two config dirs, one call counted once
    Given the same requestId "req-1" appears under cfg/projects and under work/projects
    When I run the report with --bedrock --config-dir cfg --config-dir work
    Then the call count is 1

  Scenario Outline: Bad windows
    When I run the report with <flags>
    Then the exit code is 2 and no report is printed
    Examples:
      | flags                                                           |
      | --bedrock --before 2026-11-01..2026-11-08                       |
      | --bedrock --after 2026-11-15..2026-11-22                        |
      | --bedrock --before 2026-11-08..2026-11-01 --after 2026-11-15..2026-11-22 |
      | --bedrock --before 2026-11-01 --after 2026-11-15..2026-11-22    |

  Scenario: Empty window deltas
    Given no calls in the "after" window
    When I run the report with --bedrock --config-dir cfg --before 2026-11-01..2026-11-08 --after 2026-11-15..2026-11-22
    Then the "after" column shows "no data" and every delta involving it shows "n/a"

  Scenario: Malformed lines in the report
    Given a transcript with 2 valid calls and 1 truncated line
    When I run the report with --bedrock --config-dir cfg
    Then the output contains "skipped 1 malformed line(s)" and the call count is 2

  Scenario: Report does not touch its inputs
    When I run the report with --bedrock --config-dir cfg
    Then every transcript, the settings file and the price file have unchanged hash and mtime

  Scenario: Backup names never clash
    Given a Bedrock session with env DISABLE_PROMPT_CACHING="1" and model "fable" and USAGE_GUARD_TEST_STAMP="20260101T000000Z"
    When I run the applier with --config-dir cfg --apply --fix cache and then with --apply --fix main-model --main-model opus
    Then the files "settings.json.20260101T000000Z.bak" and "settings.json.20260101T000000Z-1.bak" exist and the first equals the original bytes

  Scenario: Revert aborts on a concurrent edit
    Given I applied --fix cache and USAGE_GUARD_TEST_AFTER_BACKUP="modify"
    When I run the applier with --config-dir cfg --revert
    Then the exit code is 4 and the revert record still holds its entry

  Scenario Outline: Settings that are not an object
    Given cfg/settings.json is <defect>
    When I run the applier with --config-dir cfg --apply --fix cache
    Then the exit code is non-zero and cfg/settings.json is byte-identical
    Examples:
      | defect                          |
      | a JSON array                    |
      | an object whose env is a string |

  Scenario: Backup cannot be written
    Given cfg is read-only for new files
    When I run the applier with --config-dir cfg --apply --fix cache
    Then the exit code is 5 and settings.json is byte-identical

  Scenario Outline: Auto-compact row
    Given a Bedrock session with <value>
    When I run the doctor with --config-dir cfg
    Then the output contains "<status> bedrock-autocompact" and has no row named "autocompact"
    Examples:
      | value                                          | status |
      | no CLAUDE_CODE_AUTO_COMPACT_WINDOW             | WARN   |
      | CLAUDE_CODE_AUTO_COMPACT_WINDOW="300000"       | PASS   |
      | CLAUDE_CODE_AUTO_COMPACT_WINDOW="300k"         | PASS   |
      | CLAUDE_CODE_AUTO_COMPACT_WINDOW="200000"       | PASS   |
      | CLAUDE_CODE_AUTO_COMPACT_WINDOW="400000"       | WARN   |
      | CLAUDE_CODE_AUTO_COMPACT_WINDOW="1M"           | WARN   |
      | CLAUDE_CODE_AUTO_COMPACT_WINDOW="50000"        | WARN   |
      | CLAUDE_CODE_AUTO_COMPACT_WINDOW="abc"          | WARN   |

  Scenario: Auto-compact row content and non-Bedrock parity
    Given a Bedrock session with CLAUDE_CODE_AUTO_COMPACT_WINDOW="400000"
    When I run the doctor with --config-dir cfg
    Then the "bedrock-autocompact" row contains "--fix autocompact --autocompact-window 300000", "risk: low - earlier compaction loses detail from long sessions" and "saving: none claimed"
    And no output line contains "200000"
    Given no Bedrock indicator and the same value, the doctor output equals the baseline's, including its existing "autocompact" row

  Scenario Outline: Auto-compact fix
    Given a Bedrock session with env CLAUDE_CODE_AUTO_COMPACT_WINDOW="400000"
    When I run the applier with --config-dir cfg --apply --fix autocompact <flag>
    Then the exit code is <code> and env.CLAUDE_CODE_AUTO_COMPACT_WINDOW is "<result>"
    Examples:
      | flag                            | code | result |
      |                                 | 0    | 300000 |
      | --autocompact-window 250000     | 0    | 250000 |
      | --autocompact-window 100000     | 0    | 100000 |
      | --autocompact-window 1000000    | 0    | 1000000 |
      | --autocompact-window 99999      | 2    | 400000 |
      | --autocompact-window 1000001    | 2    | 400000 |
      | --autocompact-window abc        | 2    | 400000 |

  Scenario: Baseline apply in Bedrock uses the same target
    Given a Bedrock session without CLAUDE_CODE_AUTO_COMPACT_WINDOW
    When I run the applier with --config-dir cfg --apply and no --fix
    Then env.CLAUDE_CODE_AUTO_COMPACT_WINDOW is "300000"
    And outside Bedrock the same run writes "200000"

  Scenario: Report with an unusable price file and detection lines
    Given USAGE_GUARD_PRICES points to a file that is not valid JSON, cfg is Bedrock and work is not
    When I run the report with --config-dir cfg --config-dir work
    Then the output contains "prices: unusable", "bedrock: process env" or "bedrock: settings.env" for cfg, "bedrock: not detected" for work, and every cost shows "n/a"

  Scenario: Occasional swaps are not a recommendation
    Given a Bedrock session with model "fable", 1 call requested claude-fable-5-2 served claude-sonnet-5-5 and 9 calls requested and served claude-fable-5-2
    When I run the doctor with --config-dir cfg --days 30
    Then the output contains "INFO bedrock-main-model" and "occasional swaps: 1 of 10 calls" and no "fix:" line follows it

  Scenario: Symlinked settings.json is refused
    Given cfg/settings.json is a symlink to another file
    When I run the applier with --config-dir cfg --apply --fix cache
    Then the exit code is 2 and the link target is byte-identical

  Scenario: Malformed revert record
    Given usage-guard-bedrock-revert.json contains "{oops"
    When I run the applier with --config-dir cfg --revert
    Then the exit code is 2 and settings.json and the record are byte-identical

  Scenario: Crash after the settings write, before the record is trimmed
    Given an apply of --fix cache whose entry is in the record and then settings.json holds the written values
    When I run the applier with --config-dir cfg --revert twice
    Then the first run restores the original keys and the second prints "nothing to revert"

  Scenario: The doctor writes nothing
    Given a Bedrock session with every warning condition
    When I run the doctor with --config-dir cfg
    Then no file under HOME is created, modified or deleted

  Scenario Outline: Unreadable settings in the doctor
    Given cfg/settings.json is <defect> and the process env has CLAUDE_CODE_USE_BEDROCK="1"
    When I run the doctor with --config-dir cfg
    Then the output contains "WARN bedrock-settings" and the file path and "INFO bedrock" and "process env"
    Examples:
      | defect                          |
      | not valid JSON                  |
      | a JSON array                    |
      | an object whose env is a string |

  Scenario Outline: Bad --days
    When I run the <tool> with --days <value>
    Then the exit code is 2
    Examples:
      | tool   | value |
      | doctor | 0     |
      | doctor | -3    |
      | doctor | 1.5   |
      | report | 0     |

  Scenario: Duplicate request lines keep the one with the most output
    Given two lines with requestId "r1", the first with output 100 and the second with output 500, both (claude-opus-5-5, 1000, 0, 0, _)
    When I run the report with --bedrock --config-dir cfg
    Then the call count is 1 and the cost of "claude-opus-5-5" is "$0.0140"

  Scenario: Lines without a timestamp are skipped
    Given a line with usage but no timestamp
    When I run the report with --bedrock --config-dir cfg
    Then it is counted in "skipped 1 malformed line(s)" and not as a call

  Scenario: Synthetic lines are excluded and counted
    Given 2 lines whose message.model is "<synthetic>" and 1 call (claude-opus-5-5, 1000, 0, 0, 500)
    When I run the report and the doctor with --config-dir cfg
    Then the report contains "excluded 2 synthetic line(s)" and the call count is 1
    And the doctor row "bedrock-transcripts" contains "excluded 2 synthetic line(s)"

  # --- Locality (BR-LOCAL-*) ---

  Scenario: No network attempt, no process spawn, no AWS call
    Given a connection recorder that logs every connect, name lookup and socket creation attempt to a file and then lets the call fail
    And a spawn recorder that logs every process creation (the aws stub, the curl stub and any subprocess call) to a file
    When I run the doctor, the report and the applier (dry run and --apply --fix cache) on a Bedrock session
    Then the connection record is empty for all three tools
    And the spawn record holds no entry for the report and the applier, and for the doctor only "git config --global --get hook.ai-review.command"
    And the aws stub log does not exist

  Scenario: Bedrock sources import no network or process modules
    When the plugin's source-scan test parses every source file that implements Bedrock behavior
    Then none imports socket, ssl, urllib, http, requests, boto3, botocore, ftplib, smtplib or subprocess, and none calls os.system, os.popen, os.exec* or os.spawn*

  Scenario: Identifiers and secrets are not printed
    Given a Bedrock session with env AWS_BEARER_TOKEN_BEDROCK="SECRET-SENTINEL-1", ANTHROPIC_BEDROCK_BASE_URL="https://gateway-sentinel.example/x", AWS_PROFILE="PROFILE-SENTINEL-1" and AWS_REGION="REGION-SENTINEL-1"
    When I run the doctor and the applier dry run with --config-dir cfg
    Then no output contains any of the four sentinel strings
