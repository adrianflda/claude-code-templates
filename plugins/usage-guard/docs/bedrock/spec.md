# usage-guard on Amazon Bedrock: behavior contract (revision 2)

Status: revised by the specifier on 2026-12-06 after the blind review (`spec.review.md`) and the human's choice in `design.md` (`## Chosen option`: option C plus model routing, inside usage-guard). Contract only: no module, function or file layout is decided here. "The doctor", "the report" and "the applier" are the existing usage-guard commands that deliver doctor, report and apply behavior.

## 0. Residual risk first

1. Bedrock prices and model-id availability are NOT verified. Prices and routing ids live in one user-editable file; every dollar figure is only as good as it (BR-PRICE-*). A wrong table gives wrong savings, never a wrong setting write.
2. Fable 5.2 availability cannot be checked without an AWS call, and this slice makes none. The tool detects an unavailable main model afterwards, from transcripts: the requested model differs from the model that served the turns (BR-SWAP-*). Observed 2026-12-06 (design.md): requested Fable 5.2, served `us.anthropic.claude-sonnet-5-5`.
3. "No quality loss" is not measurable locally. It is enforced structurally: nothing is applied by default, each fix is selected by name, the main model is never set below the Opus tier, and no output-truncating or thinking-disabling knob is ever written.
4. The precedence between process env and `settings.env` is INFERRED (Q1). A wrong inference could lint a profile as Bedrock when Claude Code does not run it so, or the reverse; the applier then writes only to the explicitly named config dir.
5. Which model serves Claude Code background calls while no Haiku slot is pinned is UNVERIFIED (Q3). The doctor says so and claims no saving there.

Scope: option C plus routing. One capability; no capability map. Extension vs new plugin is settled by the design (inside usage-guard).

## 1. Consumers and existing behavior that must not change

- `commands/usage-guard.md:11,15,20` and `skills/usage-guard/SKILL.md:15,25,34,35` invoke `report.py --days N`, `doctor.py --cwd PWD`, `apply.py`, `apply.py --apply`. Those invocations keep their output when Bedrock is not in use.
- Doctor exit code is 1 when at least one WARN exists, else 0 (OBSERVED `scripts/doctor.py:290-297`). The applier dry run exits 3 when changes pend (`skills/usage-guard/SKILL.md:34`). Row layout: `STATUS check  detail`, then `     fix: ...` for non-PASS rows (OBSERVED `scripts/doctor.py:87-102`).
- The existing `effort`, `autocompact`, `subagent-model` and `agent-models` checks, the applier's baseline settings (effort, auto-compact, subagent model, status line, claude-mem) and the report's current tables stay exactly as they are. This slice does not extend them.
- Transcript fields (OBSERVED on real transcripts under `~/.claude/projects`, 2026-12-06; only field names and model-id shapes were read, no content is copied here): per assistant line, top level `type`, `timestamp`, `sessionId`, `requestId`, `isSidechain`, `requestedModel`, `effort`; under `message`: `model`, `usage.{input_tokens, cache_creation_input_tokens, cache_read_input_tokens, output_tokens, cache_creation.{ephemeral_5m_input_tokens, ephemeral_1h_input_tokens}}`. Id shapes seen in `requestedModel`: bare (`claude-sonnet-5-5`) and prefixed (`us.anthropic.claude-sonnet-5-5`); in `message.model`: bare ids and the placeholder `<synthetic>` (many lines). Bedrock-run transcripts are INFERRED to use the same shape.

## 2. Setting-name verification

Method: `strings` of `/Users/adrian/.local/share/claude/versions/2.1.337` (binary) and the docs at `https://code.claude.com/docs/en/{amazon-bedrock,model-config,costs,settings}` fetched 2026-12-06.

| Name | Status | Source and meaning |
|---|---|---|
| `CLAUDE_CODE_USE_BEDROCK` | OBSERVED | binary; docs amazon-bedrock. Only `1` documented; `true` accepted here by choice (Q1) |
| `DISABLE_PROMPT_CACHING` | OBSERVED | binary; docs model-config ("Set to 1 to disable prompt caching for all models. Takes precedence over the per-model settings") |
| `DISABLE_PROMPT_CACHING_OPUS`, `_SONNET`, `_HAIKU`, `_FABLE` | OBSERVED | binary; docs model-config |
| settings `model`, `ANTHROPIC_MODEL` | OBSERVED | docs model-config / amazon-bedrock. Precedence between them is INFERRED: `ANTHROPIC_MODEL` is the env counterpart of `model` and wins (docs settings: a key's paired env var overrides it) |
| `ANTHROPIC_DEFAULT_HAIKU_MODEL` | OBSERVED | binary (exact string present); docs model-config ("model to use for haiku, or background functionality") and amazon-bedrock |
| `ANTHROPIC_SMALL_FAST_MODEL` | OBSERVED, deprecated | docs model-config: deprecated in favor of `ANTHROPIC_DEFAULT_HAIKU_MODEL`. Which wins when both are set: UNVERIFIED (Q2) |
| `ANTHROPIC_DEFAULT_OPUS_MODEL`, `_SONNET_MODEL` | OBSERVED | binary; docs |
| `ANTHROPIC_DEFAULT_FABLE_MODEL` | OBSERVED in docs | docs model-config ("ANTHROPIC_DEFAULT_FABLE_MODEL environment variables cannot redirect an allowed alias"); not string-searched in the binary |
| `CLAUDE_CODE_AUTO_COMPACT_WINDOW` | OBSERVED | binary; docs model-config: a number, or `200k`/`1M` from v2.1.304; values below 100000 are treated as the 100000 minimum |
| `CLAUDE_CODE_SUBAGENT_MODEL` | OBSERVED | binary; docs model-config ("Accepts an alias such as haiku or a full model name") |
| `CLAUDE_CODE_MAX_OUTPUT_TOKENS` | OBSERVED in binary only | error text in binary; no docs entry (Q5) |
| `MAX_THINKING_TOKENS`, `alwaysThinkingEnabled` | OBSERVED | binary; docs costs / model-config (adaptive-reasoning models ignore nonzero budgets; `0` disables thinking) |
| Bedrock id shapes `us.anthropic.claude-haiku-4-5-20251001-v1:0`, `us.anthropic.claude-sonnet-4-6`, `us.anthropic.claude-opus-4-8` | OBSERVED | docs amazon-bedrock example block |
| `us.anthropic.claude-haiku-5-5`, `us.anthropic.claude-sonnet-5-5`, `us.anthropic.claude-opus-5-5`, `us.anthropic.claude-fable-5-2` | OBSERVED in binary only | used as shipped routing defaults; account access UNVERIFIED (Q4) |
| `requestedModel` (transcript line), `message.model` | OBSERVED | real transcripts, see section 1 |
| `AWS_PROFILE`, `AWS_REGION`, `AWS_BEARER_TOKEN_BEDROCK`, `ANTHROPIC_BEDROCK_BASE_URL` | OBSERVED | binary; never printed (BR-LOCAL-3) |

## 3. Glossary

- **Bedrock session**: a configuration in which `CLAUDE_CODE_USE_BEDROCK` is truthy (BR-DET-1).
- **Config dir**: the directory holding `settings.json` and `projects/`. Chosen by `--config-dir PATH`; default `$CLAUDE_CONFIG_DIR`, else `~/.claude`. `~/.claude` and `~/.claude-work` are separate profiles and are never merged except when the report is given both.
- **Knob source rule**: for every env knob, the process environment overrides the `env` block of the config dir's `settings.json` when it is set (non-empty). Boolean knobs are truthy for `1` and `true` (case-insensitive), falsy for anything else.
- **Window**: for the doctor and for a report without `--before/--after`: calls with `timestamp` in [clock - N x 24 h, clock], N from `--days` (default 7), clock from `USAGE_GUARD_NOW` when set. For the report's `--before A..B` / `--after C..D`: UTC dates, start inclusive, end exclusive; when they are given, `--days` does not affect the Bedrock section (it still drives the existing tables). A line whose `timestamp` is missing or unparseable is skipped and counted as malformed.
- **Call**: one assistant line with `message.usage` and a parseable `timestamp` (ISO 8601 date-time with `Z` or a numeric offset and optional fractional seconds, e.g. `2026-11-15T21:31:03.730Z`, OBSERVED shape), whose `message.model` is not `<synthetic>`. Lines sharing a `requestId` (fallback `message.id`) are one call: the kept line is the one with the largest `output_tokens`, ties broken by the later position (files in path order, then line number). A line with neither id is its own call. Lines that are not valid JSON, or lack a parseable `timestamp` (ISO 8601 date-time with `Z` or a numeric offset and optional fractional seconds, e.g. `2026-11-15T21:31:03.730Z`, OBSERVED shape), are skipped and counted as malformed; lines without `message.usage` are ignored; `<synthetic>` lines are excluded and counted (BR-SWAP-4).
- **Main-kind call**: `isSidechain` is false or absent. **Subagent-kind call**: `isSidechain` is true.
- **Cache hit ratio**: `cache_read / (cache_read + cache_creation + input)`, token counts summed over the window first; `n/a` when the denominator is 0.
- **Canonical model id**: a model string normalized by these steps in order: lowercase; remove a trailing context-window suffix `[<text>]` (OBSERVED: `claude-opus-4-8[1m]` appears as a served model in real transcripts); remove one leading region prefix among `us.`, `eu.`, `apac.`, `global.`, `us-gov.`; remove one leading `anthropic.`; remove a trailing `-v<digits>:<digits>`; remove a trailing `-<8 digits>` (date). Example: `US.Anthropic.Claude-Haiku-4-5-20251001-V1:0` becomes `claude-haiku-4-5`. `<synthetic>` and an empty value have no canonical id.
- **Family**: for a canonical id `claude-<family>-...` the text between `claude-` and the next `-`, provided it starts with a letter (older shapes such as `claude-3-5-haiku-...` have family `unknown`); for a bare alias (`opus`, `fable`, `mythos`, `sonnet`, `haiku`, with or without a `[<text>]` suffix) the alias itself; anything else (an ARN, `opusplan`, a custom name) has family `unknown`. The family of a call is the family of its canonical `message.model`.
- **Opus tier**: family `opus`, `fable` or `mythos`. Everything else, including `unknown` and `opusplan`, is below the Opus tier.
- **Price file**: the JSON document of section 4.1 holding prices and routing ids.
- **Priced call**: a call whose `message.model` canonical id is a key of the price file's `models` object. All others are **unpriced calls**.
- **Comparable main call**: a main-kind call whose `requestedModel` and `message.model` both have a canonical id.
- **Swap**: a comparable main call whose requested canonical id differs from its served canonical id.
- **Resolved main model**: `ANTHROPIC_MODEL` (knob source rule) if set, else settings `model`, else unset.
- **Estimated saving**: dollars computed from local transcripts and the price file, printed `$X over N day(s) ($Y/day)` (`1 day`, `N days`) with 4 decimals, rounded half away from zero, Y = X / N; or `not estimable (reason)`; or `none claimed`. When calls exist but none is affected and priced, the figure is `$0.0000`; an estimate that excluded unpriced calls appends `(<k> unpriced call(s) excluded)`.
- **Recommendation row**: a Bedrock doctor row with status WARN. Layout, after the `STATUS check  detail` line: `     fix: <text>`, `     risk: <none|low|medium> - <sentence>`, `     saving: <estimate|not estimable (reason)|none claimed>`. Bedrock INFO and PASS rows carry none of the three lines (any suggestion is in their detail text).

## 4. EARS acceptance criteria

IDs are stable. Every SHALL is one assertion. Every `bedrock-*` doctor row and every fix exists only while a Bedrock session is detected for the config dir in question (BR-DET-2); the report's Bedrock section is shown when a Bedrock session is detected in any given config dir or `--bedrock` is given (BR-REP-1). Where a criterion says WHILE "Bedrock", that precondition applies.

### 4.1 Price file

The price file is a JSON object:

```json
{
  "schema": 1,
  "as_of": "2026-01-01",
  "source": "placeholder, not Bedrock billing",
  "models": {
    "claude-opus-5-5": {"verified": false, "input": 4, "cache_write_5m": 5, "cache_write_1h": 8, "cache_read": 0.4, "output": 20},
    "claude-sonnet-5-5": {"verified": false, "input": 2, "cache_write_5m": 2.5, "cache_write_1h": 4, "cache_read": 0.2, "output": 10}
  },
  "routing": {
    "main_preferred": "us.anthropic.claude-fable-5-2",
    "main_fallback": "us.anthropic.claude-opus-5-5",
    "subagent": "us.anthropic.claude-sonnet-5-5",
    "haiku": "us.anthropic.claude-haiku-5-5"
  }
}
```

Prices are USD per million tokens, non-negative numbers. `models` keys are canonical ids (a key that differs from its own canonicalization is invalid). `routing` may also hold an optional integer `autocompact_window` (100000 to 1000000, default 300000 when absent; anything else makes the file unusable). `routing` id values are ids in any form (canonicalized when compared); the families must be `fable`, `opus` or `mythos` for `main_preferred` and `main_fallback`, `sonnet` for `subagent` and `haiku` for `haiku`. The two files of section 5 are complete: both carry `schema` 1, `as_of`, `source`, `models` and `routing`. `main_preferred` is informational: the swap row prints it (BR-MODEL-2); no decision depends on it.

- BR-PRICE-1: THE SYSTEM SHALL read prices and routing ids only from the price file: one shipped with the plugin, replaceable by the path in `USAGE_GUARD_PRICES`; no price or routing id SHALL be fixed anywhere else.
- BR-PRICE-2: THE SYSTEM SHALL ship every `models` entry with `"verified": false` and the file with `as_of` and `source`.
- BR-PRICE-3: THE SYSTEM SHALL price a call from the `models` entry whose key equals the canonical id of `message.model` exactly; THE SYSTEM SHALL NOT match by prefix or substring, so `claude-sonnet-5-5` never uses the `claude-sonnet-5` entry.
- BR-PRICE-4: THE SYSTEM SHALL validate the whole price file when it loads: IF it is unreadable, is not valid JSON, has `schema` other than 1, lacks `as_of`, `source`, `models` or `routing`, has any `models` entry (used or not, matched by a call or not) with a missing, non-numeric or negative price field, a `verified` that is not boolean, or a non-canonical key, or has a missing `routing` key or a routing id of the wrong family, THEN THE SYSTEM SHALL treat the whole file as unusable (one bad entry is enough). WHEN the file is unusable, the doctor SHALL emit WARN `bedrock-prices` (detail: the file path and the first reason; `fix: repair or restore the price file <path>`; `risk: none - estimates only`; `saving: none claimed`), every estimate-based saving line SHALL read `saving: not estimable (price file unusable)` (this reason wins over `no calls`), the rows that need routing ids (BR-MODEL-4, BR-MODEL-5) SHALL be INFO `routing unavailable (price file unusable)` without fix, the swap WARN of BR-MODEL-1(a) SHALL stay WARN with the fix text `set a main model that the account serves (no routing id available)`, the report SHALL print `prices: unusable (<reason>)` and `n/a` for every cost, and every check that needs neither prices nor routing SHALL still run.
- BR-PRICE-5: WHILE Bedrock doctor rows or the report's Bedrock section are shown AND the price file in force is usable, THE SYSTEM SHALL print `prices unverified (as_of <as_of>, file <path>)` exactly once when any `models` entry has `verified` false, whether or not a call used it.
- BR-PRICE-6: WHEN `USAGE_GUARD_PRICES` is unset or empty, THE SYSTEM SHALL read the price file shipped with the plugin and print its path in `prices unverified (...)`; every price and routing id the tools print or write SHALL come from the file in force, so replacing the file changes the output.

### 4.2 Detection, config dir, non-regression

- BR-DET-1: WHEN `CLAUDE_CODE_USE_BEDROCK` is truthy by the knob source rule (process env first, then the config dir's `settings.json` env block), THE SYSTEM SHALL treat the session as a Bedrock session.
- BR-DET-2: IF the value is absent, empty or falsy by that rule, THEN THE SYSTEM SHALL give the doctor, the report (without `--bedrock`) and the applier (without a Bedrock `--fix`) output, file effects and exit codes identical to the baseline revision, whatever the other knobs (including `CLAUDE_CODE_MAX_OUTPUT_TOKENS`, `MAX_THINKING_TOKENS` and `DISABLE_PROMPT_CACHING`) hold.
- BR-DET-3: WHEN a Bedrock session is detected, THE SYSTEM SHALL print, in the doctor, INFO `bedrock` naming the source (`process env` or `settings.env`) and the config dir path; in the report, inside the Bedrock section only, one line `bedrock: <source> <dir>` per given config dir (`bedrock: not detected <dir>` for the others); the applier prints nothing for it.
- BR-DET-4: IF Bedrock is not in use THEN THE SYSTEM SHALL keep every invocation in section 1 valid with unchanged output and exit codes; WHILE Bedrock is in use, the existing rules (doctor exit 1 iff any WARN, new rows included; applier dry run exit 3 when changes pend) apply.
- BR-CLI-1: THE SYSTEM SHALL accept `--config-dir PATH` on the doctor and the applier (one directory) and on the report (repeatable); without it each uses `$CLAUDE_CONFIG_DIR`, else `~/.claude` (OBSERVED: the existing behavior, read at call time). The flag applies to all existing behavior too: the existing checks, the applier's baseline settings and the report's tables use that directory.
- BR-CLI-2: IF a `--config-dir` path does not exist or is not a directory THEN THE SYSTEM SHALL exit 2 with a message and touch nothing.
- BR-CLI-3: WHEN the report is given several config dirs, THE SYSTEM SHALL read every dir's `projects/` transcripts and settings, count a call that appears under more than one dir once, and treat the session as Bedrock when any given dir is Bedrock.
- BR-CLI-4: THE SYSTEM SHALL accept `--days N` on the doctor (default 7); IF `--days` is not a positive integer (doctor or report) THEN THE SYSTEM SHALL exit 2 with a message; THE SYSTEM SHALL list every new flag in the `/usage-guard` command's help text (`commands/usage-guard.md`).
- BR-CLI-5: THE SYSTEM SHALL read transcripts for the doctor only from the chosen config dir's `projects/`.
- BR-CLI-6: THE SYSTEM SHALL let `/usage-guard doctor`, `/usage-guard report` and `/usage-guard setup` forward `--config-dir`, `--fix`, the value flags and `--revert` to the underlying scripts unchanged, and the command file SHALL document each.
- BR-DOC-RO: THE SYSTEM SHALL NOT create, modify or delete any file when running the doctor.
- BR-DET-5: IF the config dir's `settings.json` is unreadable, is not a JSON object, or has an `env` that is not an object, THEN THE SYSTEM SHALL evaluate every knob from the process env only, the doctor SHALL emit WARN `bedrock-settings` naming the file (`fix: repair the file`, `risk: none - checks are incomplete`, `saving: none claimed`) and the report SHALL print `settings unreadable: <path>`.

### 4.3 Doctor: prompt caching

- BR-CACHE-1: WHILE Bedrock, WHEN `DISABLE_PROMPT_CACHING` is truthy by the knob source rule, THE SYSTEM SHALL emit WARN `bedrock-cache` whose detail says "all models" and whose fix names the variable.
- BR-CACHE-2: WHILE Bedrock AND `DISABLE_PROMPT_CACHING` is not truthy, WHEN one or more of `DISABLE_PROMPT_CACHING_OPUS`, `_SONNET`, `_HAIKU`, `_FABLE` is truthy, THE SYSTEM SHALL emit exactly one WARN `bedrock-cache` naming every such tier.
- BR-CACHE-3: WHILE Bedrock AND none of those five variables is truthy, THE SYSTEM SHALL emit PASS `bedrock-cache`.
- BR-CACHE-4: THE SYSTEM SHALL give every `bedrock-cache` WARN risk `none` and the saving `sum over affected priced calls of (input + cache_creation) x 0.8 x (input_price - cache_read_price) / 1e6` (the 0.8 assumed hit ratio is printed in the row), where affected calls are all calls for the global variable, or the calls whose family equals the tier for a per-tier variable.

### 4.4 Doctor: model routing

- BR-MODEL-1: WHILE Bedrock, THE SYSTEM SHALL emit exactly one `bedrock-main-model` row, chosen in this order: (a) WARN, when the resolved main model is set and, among comparable main calls whose requested canonical id equals it (or whose requested family equals it when it is a bare alias), swapped calls are at least half; (a2) INFO `occasional swaps: <k> of <n> calls`, no fix, when some but fewer than half are swapped; (b) INFO `unset`; (c) INFO `below Opus-tier: not changed` (or `family unknown: not classified` for family `unknown`), when its family is below the Opus tier; (d) INFO `availability not verified: no comparable calls in the window`, when it is Fable-family and the window has no comparable main call that matches it; (e) PASS otherwise. Rows (a2), (b), (c), (d) have no fix line.
- BR-MODEL-2: THE SYSTEM SHALL word the swap WARN of BR-MODEL-1(a) as `requested <id>, served <id> (<k> of <n> calls, preferred <routing.main_preferred canonical id>)` (without `, preferred ...` when routing is unavailable), where n is the number of comparable main calls matching the setting, k the number of those swapped on the printed pair, and the printed pair is the most frequent swapped pair (ties: lowest served id); other swapped pairs add `+ <m> more swapped call(s)`. Risk is `none - the requested model is not what answers`, saving `none claimed`. The fix is `--fix main-model --main-model <routing.main_fallback>`, except when the requested canonical id equals the fallback's: then the fix text is `none: the account does not serve <id> either`.
- BR-MODEL-3: THE SYSTEM SHALL treat the resolved main model's family as `unknown` for a value it cannot classify (an ARN, a custom name) and say so in the row.
- BR-MODEL-4: WHILE Bedrock, THE SYSTEM SHALL emit exactly one `bedrock-subagent-model` row from `CLAUDE_CODE_SUBAGENT_MODEL` (knob source rule), chosen by family: unset -> INFO `unset`; `unknown` -> INFO `family unknown: not classified`; equal to the family of `routing.subagent` -> PASS; `haiku` -> INFO `cheaper tier than routing.subagent`; `opus`, `fable` or `mythos` -> WARN with risk `low - subagents answer with a smaller model`, fix `--fix subagent-model --subagent-model <routing.subagent>`, and saving `sum over subagent-kind priced calls whose family is in the Opus tier of (cost at the call's own model - cost at the routing.subagent entry)`; calls whose own model or the target are unpriced are excluded and counted in the row.
- BR-MODEL-5: WHILE Bedrock, THE SYSTEM SHALL emit exactly one `bedrock-small-model` row. The value is `ANTHROPIC_DEFAULT_HAIKU_MODEL` when set, else `ANTHROPIC_SMALL_FAST_MODEL` (the first wins when both are set; a set `ANTHROPIC_SMALL_FAST_MODEL` is always named in the detail as deprecated). Statuses are evaluated in this order and the first match wins. Status: both unset -> INFO `unset` (background functionality uses the Haiku slot; which model serves it while unset is not verified); value's family not `haiku` -> INFO `not a Haiku id`; only `ANTHROPIC_SMALL_FAST_MODEL` set -> WARN `deprecated key`, risk `low - same slot, newer key`, saving `none claimed`, fix `--fix haiku-model --haiku-model <routing.haiku>`; the value's canonical id equals that of `routing.haiku` -> PASS; otherwise (family `haiku`, different id) -> WARN, risk `low - another Haiku generation may behave differently`, saving `none claimed`, same fix.
- BR-MODEL-6: WHILE Bedrock, WHEN `CLAUDE_CODE_SUBAGENT_MODEL` or the resolved main model is a bare alias (suffix `[<text>]` ignored) among `sonnet`, `haiku`, `opus`, `fable` and the matching variable (`ANTHROPIC_DEFAULT_SONNET_MODEL`, `_HAIKU_MODEL`, `_OPUS_MODEL`, `_FABLE_MODEL`) is unset, THE SYSTEM SHALL emit one INFO `bedrock-alias` row naming every such alias, saying that it resolves to the built-in model, that access must be enabled in the AWS account and that the tool does not check it; `mythos` is not covered.
- BR-MODEL-7: THE SYSTEM SHALL NOT, in any doctor row, fix or default, recommend or write a main model below the Opus tier, nor describe Fable as a model to move away from; the only recommendation that replaces a Fable main model is the swap WARN of BR-MODEL-1(a), because the requested model is then not what answers.

### 4.5 Silent-swap detection

- BR-SWAP-1: THE SYSTEM SHALL decide a swap only from two transcript fields: the line's top-level `requestedModel` and `message.model`, each reduced to its canonical id; a swap exists when the two canonical ids differ.
- BR-SWAP-2: THE SYSTEM SHALL exclude from swap counting lines without `requestedModel`, lines whose `message.model` is `<synthetic>` or empty, and every subagent-kind call, and SHALL NOT count a difference that disappears after canonicalization (requested `us.anthropic.claude-opus-5-5`, served `claude-opus-5-5`).
- BR-SWAP-3: WHILE the report's Bedrock section is shown, THE SYSTEM SHALL print a `model swaps` table of requested canonical id, served canonical id, call count and share of comparable main calls (percent, 1 decimal), or `no swaps`, for each window.
- BR-SWAP-4: WHEN `<synthetic>` lines were excluded, THE SYSTEM SHALL print `excluded <n> synthetic line(s)`: in the doctor appended to the INFO `bedrock-transcripts` row (BR-ROW-3), in the report as its own line under the Bedrock section.

### 4.6 Doctor: other rows and every recommendation row

- BR-OUT-1: WHILE Bedrock, WHEN `CLAUDE_CODE_MAX_OUTPUT_TOKENS` is set, THE SYSTEM SHALL emit INFO `bedrock-output-cap` with the value and "a lower cap can truncate answers; usage-guard does not change it", with no fix line.
- BR-COMPACT-1: WHILE Bedrock, THE SYSTEM SHALL emit exactly one `bedrock-autocompact` row and SHALL NOT emit the existing `autocompact` row. The value is `CLAUDE_CODE_AUTO_COMPACT_WINDOW` (knob source rule), parsed as an integer, or a number with a `k` or `m` suffix (`300k` = 300000, `1M` = 1000000, case-insensitive). The target T is `routing.autocompact_window` (default 300000). Status: WARN when the value is unset, unparseable, below 100000, or above T, with fix `--fix autocompact --autocompact-window <T>`, risk `low - earlier compaction loses detail from long sessions`, saving `none claimed`; PASS when 100000 <= value <= T. WHILE Bedrock is not in use the existing `autocompact` check and its 200000 hint are unchanged.
- BR-THINK-1: WHILE Bedrock, WHEN `MAX_THINKING_TOKENS` is `0` or the top-level setting `alwaysThinkingEnabled` is the JSON value false, THE SYSTEM SHALL emit one INFO `bedrock-thinking` "thinking is off: cheaper, lower quality, not touched", with no fix line.
- BR-THINK-2: WHILE Bedrock, WHEN `MAX_THINKING_TOKENS` is above 0, THE SYSTEM SHALL emit one INFO `bedrock-thinking` saying that adaptive-reasoning models ignore nonzero budgets and that effort is the control, with no fix line; when both BR-THINK-1 and BR-THINK-2 conditions hold, one row per condition.
- BR-ROW-1: THE SYSTEM SHALL print the `fix:`, `risk:` and `saving:` lines of the glossary on every Bedrock WARN row (`bedrock-cache`, `bedrock-main-model`, `bedrock-subagent-model`, `bedrock-small-model`, `bedrock-prices`, `bedrock-settings`) and on no Bedrock INFO or PASS row.
- BR-ROW-2: IF the price file is usable and the window contains no calls THEN THE SYSTEM SHALL print `not estimable (no calls in the last N day(s))` (`1 day`, `N days`) on each estimate-based saving line and still emit the configuration rows; the reason `price file unusable` takes precedence.
- BR-ROW-3: WHEN the doctor skipped malformed lines or excluded synthetic lines, THE SYSTEM SHALL emit INFO `bedrock-transcripts` with `skipped <n> malformed line(s)` and/or `excluded <m> synthetic line(s)` (a zero part is omitted).

Example row (global caching disable, fixture of section 5):

```
WARN bedrock-cache  DISABLE_PROMPT_CACHING=1 (all models)
     fix: unset it, or run apply.py --fix cache
     risk: none - prompt caching only lowers the cost of repeated input
     saving: $0.0576 over 1 day ($0.0576/day) (assumed hit ratio 0.8)
```

### 4.7 Applier

Fix names: `cache`, `main-model`, `subagent-model`, `haiku-model`, `autocompact`. A run selects fixes with `--fix NAME[,NAME]`; each value comes from an explicit flag, except `autocompact`, whose flag `--autocompact-window N` is optional (default `routing.autocompact_window`, else 300000).

- BR-APPLY-1: THE SYSTEM SHALL by default only print each planned change as `key: old -> new`, with `(absent)` for a missing old value, `(removed)` for a deleted new value, strings printed bare and other JSON values compactly, and write nothing.
- BR-APPLY-2: WHEN `--apply` is given without `--fix`, THE SYSTEM SHALL behave exactly as before this change (including the baseline settings it already writes) and SHALL NOT remove any `DISABLE_PROMPT_CACHING*` key nor write `model` or `ANTHROPIC_DEFAULT_HAIKU_MODEL`; WHEN `--fix` is given, THE SYSTEM SHALL plan and write only the named fixes (no baseline settings); the backup and revert rules below apply to runs that change `settings.json` through `--fix`.
- BR-APPLY-3: WHEN fixes are selected and `--apply` is given, THE SYSTEM SHALL write only these keys of the chosen config dir's `settings.json`, leaving every other key, value and order unchanged: `cache` removes `env.DISABLE_PROMPT_CACHING` and `env.DISABLE_PROMPT_CACHING_OPUS`, `_SONNET`, `_HAIKU`, `_FABLE`; `main-model` sets top-level `model` to `--main-model`; `subagent-model` sets `env.CLAUDE_CODE_SUBAGENT_MODEL` to `--subagent-model`; `haiku-model` sets `env.ANTHROPIC_DEFAULT_HAIKU_MODEL` to `--haiku-model`; `autocompact` sets `env.CLAUDE_CODE_AUTO_COMPACT_WINDOW` to the decimal string of `--autocompact-window`.
- BR-APPLY-4: IF a selected fix lacks its value flag, a value flag has no matching `--fix`, a fix name is unknown or repeated, `--revert` is combined with `--fix` or `--apply`, or `--subagent-model` is empty or has family `unknown` THEN THE SYSTEM SHALL refuse with exit 2 and change nothing; a value never defaults to the price file.
- BR-APPLY-16: IF `--autocompact-window` is not an integer, is below 100000 or is above 1000000 THEN THE SYSTEM SHALL refuse with exit 2 and change nothing; WHILE the config dir is Bedrock and `--apply` has no `--fix`, the baseline auto-compact value the applier writes SHALL default to the same target (300000) instead of 200000, an explicit `--autocompact` still winning; outside Bedrock the baseline default stays 200000.
- BR-APPLY-5: IF `--main-model`'s value is not Opus tier by the glossary (family `opus`, `fable` or `mythos`, as an id or alias) THEN THE SYSTEM SHALL refuse with exit 2 and change nothing; this includes `sonnet`, `haiku`, `opusplan`, ARNs and unknown names.
- BR-APPLY-6: IF `--haiku-model`'s family is not `haiku` THEN THE SYSTEM SHALL refuse with exit 2 and change nothing; WHEN it writes, it SHALL leave `ANTHROPIC_SMALL_FAST_MODEL` untouched and print a note when that key is present.
- BR-APPLY-7: IF a selected fix is a Bedrock fix and the chosen config dir is not Bedrock by BR-DET-1 THEN THE SYSTEM SHALL refuse with exit 2 and change nothing.
- BR-APPLY-8: WHEN a selected fix names a key that another source overrides (`cache` while the variable is truthy in the process environment; `main-model` while `ANTHROPIC_MODEL` is set anywhere; `subagent-model`, `haiku-model` or `autocompact` while the same variable is set in the process environment), even when `settings.json` has nothing to change, THE SYSTEM SHALL print `warning: <key> is overridden by <source>; this change has no effect until that is removed` and SHALL NOT claim the setting is effective.
- BR-APPLY-9: WHEN a run with `--apply` changes `settings.json`, THE SYSTEM SHALL first write one backup in the same directory named `settings.json.<YYYYMMDDTHHMMSSZ>.bak` (wall-clock UTC, not `USAGE_GUARD_NOW`) holding the original bytes, never overwriting an existing file (on a name clash it uses `settings.json.<stamp>-<n>.bak`, n = 1, 2, ...), then replace the file atomically (old bytes or new bytes, never partial); WHEN the file does not exist, it SHALL create it and record the absence for revert instead of writing a backup; IF `settings.json` is a symlink THEN THE SYSTEM SHALL refuse with exit 2.
- BR-APPLY-10: WHEN a run changes nothing, THE SYSTEM SHALL print `0 change(s)`, create no backup and no revert entry; applying the same selection twice SHALL leave identical bytes after the first run.
- BR-APPLY-11: WHEN a run changes `settings.json`, THE SYSTEM SHALL, in this order, write the backup, re-read `settings.json` and abort per BR-APPLY-13 if it changed, push one entry onto the revert record `usage-guard-bedrock-revert.json` (atomically), then replace `settings.json`; an abort leaves the record untouched. The record is `{"entries": [{"created_file": <bool>, "keys": [{"path": "env.DISABLE_PROMPT_CACHING", "had_before": <bool>, "before": <json>, "wrote": <json>, "removed": <bool>}]}]}`. `--revert` SHALL undo only the newest entry: a key whose current value equals `wrote` (or is absent when `removed`) is restored to `before` (or removed when `had_before` is false); a key already equal to `before` counts as restored; any other key is left and listed `left alone`; the entry is removed after `settings.json` is replaced. IF the revert record is not valid JSON of this shape THEN THE SYSTEM SHALL exit 2 and touch nothing.
- BR-APPLY-12: WHEN `--revert` finds no entry, THE SYSTEM SHALL print `nothing to revert` and exit 0 changing nothing; `--revert` SHALL need neither `--apply` nor a Bedrock session, SHALL write no backup, SHALL abort with exit 4 under the concurrent-modification rule of BR-APPLY-13, and SHALL exit 0 after restoring; a revert of an entry with `created_file` true SHALL delete the file only when it still equals what the applier wrote, and otherwise restore per key and list `left alone`, keeping the file.
- BR-APPLY-13: IF `settings.json` is not valid JSON, is not a JSON object, or has an `env` that is not an object THEN THE SYSTEM SHALL exit non-zero and leave it byte-identical; IF the backup or the revert record cannot be written THEN THE SYSTEM SHALL exit 5 and leave `settings.json` untouched; IF `settings.json` changed between the applier's read and its re-read before the write (and for `--revert`, between its read and its replace) THEN THE SYSTEM SHALL abort with exit 4, write nothing and keep the backup.
- BR-APPLY-14: THE SYSTEM SHALL write only inside the chosen config dir (`settings.json`, its backups, the revert record) and SHALL NOT write project settings, `~/.aws/*`, or any `AWS_*` key, and SHALL NOT write `CLAUDE_CODE_MAX_OUTPUT_TOKENS`, `MAX_THINKING_TOKENS` or `alwaysThinkingEnabled`.
- BR-APPLY-15: WHERE the environment variable `USAGE_GUARD_TEST_AFTER_BACKUP` is `exit` or `modify`, THE SYSTEM SHALL, right after writing the backup (for `--revert`: right after reading `settings.json`), exit with code 99 (`exit`) or append the key `"x-test": 1` to `settings.json` (`modify`); WHERE `USAGE_GUARD_TEST_STAMP` is set, the backup name uses its value as `<stamp>`. These hooks make crash, concurrency and name-clash probes deterministic.

### 4.8 Report

- BR-REP-1: WHILE a Bedrock session is detected in any given config dir OR `--bedrock` is given, THE SYSTEM SHALL add a Bedrock section with, per window (columns headed `before` and `after`, or `window` for a single window): calls; input, cache_creation (5m and 1h shown apart), cache_read and output tokens; cache hit ratio (percent, 1 decimal, from `cache_creation_input_tokens`); total cost of priced calls. For pricing, the `ephemeral_5m`/`ephemeral_1h` split is authoritative when present; cache_creation without a split counts as 5m.
- BR-REP-2: THE SYSTEM SHALL print a cost-by-model table keyed by canonical id (calls, tokens by class, cost, share of the priced total); cost of a call is `input x input_price + cache_creation_5m x cache_write_5m + cache_creation_1h x cache_write_1h + cache_read x cache_read_price + output x output_price`, all / 1e6.
- BR-REP-3: IF a call is unpriced THEN THE SYSTEM SHALL list its canonical model id (`<none>` when empty) under `unpriced` with its call count, exclude it from every cost total and print the excluded count; it SHALL NOT price it at 0. `<synthetic>` lines are not calls (BR-SWAP-4).
- BR-REP-4: WHEN `--before A..B` and `--after C..D` are both given, THE SYSTEM SHALL print both windows side by side with the delta of hit ratio in percentage points (`+85.7 pp`), of cost (`-$0.1120`) and of cost per priced call, computed from unrounded values and then rounded.
- BR-REP-5: WHEN a window has no calls, THE SYSTEM SHALL print `no data` for it and `n/a` for every delta involving it.
- BR-REP-6: IF only one of `--before`/`--after` is given, a window is malformed (not `YYYY-MM-DD..YYYY-MM-DD`), or its end is not after its start, THEN THE SYSTEM SHALL exit 2 with a message.
- BR-REP-7: WHEN transcript lines are malformed JSON, THE SYSTEM SHALL skip them and print `skipped <n> malformed line(s)`; an unreadable file SHALL be skipped and named.
- BR-REP-8: THE SYSTEM SHALL read transcripts, settings and the price file read-only and SHALL NOT modify any of them.

### 4.9 Privacy and locality (whole slice)

- BR-LOCAL-1: THE SYSTEM SHALL, in every mode of this slice, make no network attempt of any kind (no connect, no name lookup, a denied attempt counts), make no AWS call (no `aws` invocation, no SDK) and spawn no process other than the existing read-only `git config --global --get hook.ai-review.command` (doctor only).
- BR-LOCAL-2: THE SYSTEM SHALL NOT write, upload or configure anything in AWS or any off-machine service (no S3, CloudWatch Logs, invocation logging, batch inference, Guardrail, inference profile, telemetry).
- BR-LOCAL-3: THE SYSTEM SHALL NOT read `~/.aws/*`, and in Bedrock rows SHALL print the value of an env key or setting only when it is one of: `CLAUDE_CODE_USE_BEDROCK`, `DISABLE_PROMPT_CACHING` and its four tier variants, `ANTHROPIC_MODEL`, settings `model`, `ANTHROPIC_DEFAULT_{OPUS,SONNET,HAIKU,FABLE}_MODEL`, `ANTHROPIC_SMALL_FAST_MODEL`, `CLAUDE_CODE_SUBAGENT_MODEL`, `CLAUDE_CODE_AUTO_COMPACT_WINDOW`, `CLAUDE_CODE_MAX_OUTPUT_TOKENS`, `MAX_THINKING_TOKENS`, `alwaysThinkingEnabled`; any other key (including every other `CLAUDE_CODE_*` key, `AWS_PROFILE`, `AWS_REGION`, `AWS_BEARER_TOKEN_BEDROCK`, `ANTHROPIC_BEDROCK_BASE_URL`) is at most named, never valued. Existing rows keep their existing printing.
- BR-LOCAL-4: THE SYSTEM SHALL create no file other than those of BR-APPLY-14, and only in applier runs.
- BR-LOCAL-5: THE SYSTEM SHALL implement the Bedrock behavior in sources that import none of `socket`, `ssl`, `urllib`, `http`, `requests`, `boto3`, `botocore`, `ftplib`, `smtplib`, `subprocess` and call none of `os.system`, `os.popen`, `os.exec*`, `os.spawn*`; the existing git-hook helper and the claude-mem helpers are the only exceptions, and no Bedrock code path calls them except the doctor's existing git-hook check. A test in the plugin's suite SHALL scan the sources and fail on a violation.

## 5. Gherkin scenarios

Conventions: unless a scenario says otherwise, every variable named in a Given lives in `cfg/settings.json` `env` (top-level keys such as `model` at the top level), the process env is clean apart from `USAGE_GUARD_*`, and "a Bedrock session" means `env.CLAUDE_CODE_USE_BEDROCK="1"` there. HOME and config dirs are temporary; `USAGE_GUARD_NOW=2026-12-01T00:00:00Z`; `USAGE_GUARD_PRICES` points to `prices.json` below; tools run as `python3 -I <script>`; "in the last N day" means `--days N`. A call is written as `(model, input, cc, cr, out)`; unless said, calls are main-kind, `requestedModel` equals `message.model`, and cc is 5m.

`prices.json` (`verified:false`, `as_of: 2026-01-01`, `source: test`), USD per MTok, canonical keys:

| key | input | cache_write_5m | cache_write_1h | cache_read | output |
|---|---|---|---|---|---|
| claude-fable-5-2 | 8 | 10 | 16 | 0.8 | 40 |
| claude-opus-5-5 | 4 | 5 | 8 | 0.4 | 20 |
| claude-sonnet-5-5 | 2 | 2.5 | 4 | 0.2 | 10 |
| claude-sonnet-5 | 3 | 3.75 | 6 | 0.3 | 15 |
| claude-haiku-5-5 | 1 | 1.25 | 2 | 0.1 | 5 |

`routing`: main_preferred `us.anthropic.claude-fable-5-2`, main_fallback `us.anthropic.claude-opus-5-5`, subagent `us.anthropic.claude-sonnet-5-5`, haiku `us.anthropic.claude-haiku-5-5`.

`prices-alt.json` (`as_of: 2026-02-02`, `source: test-alt`, every entry `verified:false`), deliberately different from the default file:

| key | input | cache_write_5m | cache_write_1h | cache_read | output |
|---|---|---|---|---|---|
| claude-opus-5-5 | 10 | 12.5 | 20 | 1 | 50 |
| claude-opus-4-8 | 5 | 6.25 | 10 | 0.5 | 25 |
| claude-sonnet-4-6 | 3 | 3.75 | 6 | 0.3 | 15 |
| claude-haiku-4-5 | 1 | 1.25 | 2 | 0.1 | 5 |

Its `routing`: main_preferred `us.anthropic.claude-fable-5-1`, main_fallback `eu.anthropic.claude-opus-4-8`, subagent `global.anthropic.claude-sonnet-4-6`, haiku `us.anthropic.claude-haiku-4-5-20251001-v1:0`. `claude-sonnet-5-5` and `claude-haiku-5-5` are not in it, so their calls are unpriced there.


```gherkin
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
```

## 6. End-to-end QA procedure (command line only, temporary HOME)

Rules: nothing touches the real `~/.claude`, `~/.claude-work` or `~/.aws`. The `/usage-guard` slash command is a wrapper over these scripts (`commands/usage-guard.md:11,15,20`), so QA runs the scripts it wraps, with literal arguments. `R` is the repository worktree root; `S=$R/plugins/usage-guard/scripts`.

Setup (QA-0):
1. `T=$(mktemp -d)`; `export HOME=$T/home USAGE_GUARD_NOW=2026-12-01T00:00:00Z USAGE_GUARD_PRICES=$T/prices.json`; `unset CLAUDE_CONFIG_DIR AWS_PROFILE`; `CFG=$T/home/.claude`; `WORK=$T/home/.claude-work`; `mkdir -p $CFG/projects/p $WORK/projects/p $T/baseline`.
2. Baseline: `git -C $R archive $(git -C $R merge-base HEAD main) plugins/usage-guard | tar -x -C $T/baseline` (the pre-change scripts).
3. Write `$T/prices.json` from the section 5 table and routing, as the complete document `{"schema":1,"as_of":"2026-01-01","source":"test","models":{...,"verified":false},"routing":{...}}`; make `$T` writable only by the tester.
4. Write `$CFG/settings.json`: `{"model":"fable","env":{"CLAUDE_CODE_USE_BEDROCK":"1","DISABLE_PROMPT_CACHING":"1","CLAUDE_CODE_SUBAGENT_MODEL":"opus","ANTHROPIC_DEFAULT_HAIKU_MODEL":"us.anthropic.claude-haiku-4-5-20251001-v1:0","AWS_PROFILE":"PROFILE-SENTINEL-1"},"theme":"dark"}`. Write `$WORK/settings.json`: `{"model":"opus","env":{"CLAUDE_CODE_USE_BEDROCK":"1"}}`.
5. Fixtures (JSONL, one assistant line per call, `timestamp` a full ISO 8601 instant such as `2026-11-03T12:00:00.000Z`; each with `type`, `timestamp`, `sessionId`, unique `requestId`, `isSidechain`, `requestedModel`, `message.{model,usage}`), all under `$CFG/projects/p` unless said:
   - `before.jsonl`, 2026-11-03: 4 main calls requested and served `claude-opus-5-5`, input 10000, cc 0, cr 0, out 500.
   - `after.jsonl`, 2026-11-17: 4 main calls opus (requested and served), input 100, cc 900 (`ephemeral_5m_input_tokens`), cr 9000, out 500.
   - `late.jsonl`, 2026-11-30: 3 main calls requested `claude-fable-5-2`, served `claude-sonnet-5-5`, input 1000, out 500; 2 sidechain calls requested and served `claude-opus-5-5`, input 1000, out 500; one truncated JSON line.
   - `$WORK/projects/p/work.jsonl`, 2026-11-18: 2 main calls requested and served `claude-sonnet-5-5`, input 1000, out 500; plus a verbatim copy of one `after.jsonl` line (same `requestId`).
6. Recording stubs first on PATH: `$T/bin/aws` (appends argv to `$T/aws-calls.log`, exit 1) and `$T/bin/curl` (same, `$T/curl-calls.log`).
7. Write `$T/prices-alt.json` from the section 5 alternate table as a complete document (`schema` 1, `as_of` 2026-02-02, `source` test-alt, routing included, no `claude-sonnet-5-5`); `mkdir $T/scratch` (all later scratch files, including copies, go there); only then `touch $T/stamp` and record `shasum -a 256` of `$CFG/settings.json`, `$WORK/settings.json`, every `.jsonl`, `prices.json`, `prices-alt.json`.

Steps (each lists the exact expectation, recomputed from the fixtures):
- QA-1 doctor: `python3 -I $S/doctor.py --config-dir $CFG --cwd $T --days 30`. Window [2026-11-01, 2026-12-01]. Expect: `INFO bedrock` (settings.env, `$CFG`); `WARN bedrock-cache` with `saving: $0.1368 over 30 days ($0.0046/day)` (opus calls: before 40000 + after 4000 + sidechain 2000 = 46000 tokens x 0.8 x 3.6 = 0.13248; sonnet calls: late 3000 x 0.8 x 1.8 = 0.00432; total 0.1368); `WARN bedrock-main-model` containing `requested claude-fable-5-2, served claude-sonnet-5-5 (3 of 3 calls, preferred claude-fable-5-2)`; `WARN bedrock-subagent-model` with `saving: $0.0140 over 30 days ($0.0005/day)` and `risk: low`; `WARN bedrock-small-model` with `saving: none claimed`; `INFO bedrock-transcripts` with `skipped 1 malformed line(s)`; one `prices unverified (as_of 2026-01-01` line; exit code 1. No output contains `PROFILE-SENTINEL-1`. Also expect `WARN bedrock-autocompact` (value unset; `risk: low - earlier compaction loses detail from long sessions`; `saving: none claimed`) and no row named `autocompact`.
- QA-1a alternate price file: run QA-1 with `USAGE_GUARD_PRICES=$T/prices-alt.json`. Expect `WARN bedrock-cache` with `saving: $0.3312 over 30 days ($0.0110/day)` and `(3 unpriced call(s) excluded)` (46000 opus tokens x 0.8 x (10 - 1) = 331200 / 1e6; the 3 sonnet-5-5 calls are unpriced here); the swap row's fix contains `--main-model eu.anthropic.claude-opus-4-8` and the row contains `preferred claude-fable-5-1`; the subagent row contains `saving: $0.0490 over 30 days ($0.0016/day)` and `--subagent-model global.anthropic.claude-sonnet-4-6`; the small-model row is `PASS` here (the setting equals the alternate routing haiku) while it is `WARN` in QA-1; the price line says `as_of 2026-02-02` and names `$T/prices-alt.json`. None of these strings can appear in the QA-1 output, so only an implementation that reads the file passes both.
- QA-1b broken price file: run QA-1 with `USAGE_GUARD_PRICES` pointing to a copy of `prices.json`, saved as `$T/scratch/bad-prices.json`, whose `claude-fable-5-2` entry has `"input": -1` (an entry no call is priced from, but still part of the file). Expect `WARN bedrock-prices`, every saving line `not estimable (price file unusable)`, and no `--main-model us.anthropic.claude-sonnet-5-5` anywhere.
- QA-2 applier dry run: `python3 -I $S/apply.py --config-dir $CFG --fix cache,main-model,subagent-model,haiku-model,autocompact --main-model us.anthropic.claude-opus-5-5 --subagent-model us.anthropic.claude-sonnet-5-5 --haiku-model us.anthropic.claude-haiku-5-5` (autocompact value defaults to 300000). Expect five planned changes, exit 3, hashes of step 7 unchanged.
- QA-3 guards: the same command with `--main-model sonnet`, then `--main-model opusplan`, then `--haiku-model us.anthropic.claude-sonnet-5-5`, each with `--apply`: exit 2 each time, `$CFG/settings.json` hash unchanged. Also `--fix autocompact --autocompact-window 50000` and `--autocompact-window 1000001`: exit 2, file unchanged.
- QA-4 apply: the QA-2 command with `--apply`. Expect `model` `us.anthropic.claude-opus-5-5`, `DISABLE_PROMPT_CACHING` absent, `CLAUDE_CODE_SUBAGENT_MODEL` `us.anthropic.claude-sonnet-5-5`, `ANTHROPIC_DEFAULT_HAIKU_MODEL` `us.anthropic.claude-haiku-5-5`, `theme` `dark`, exactly one `settings.json.*.bak` equal to the step 7 file. Run it again: `0 change(s)`, still one backup. Also expect `CLAUDE_CODE_AUTO_COMPACT_WINDOW` `300000`; the QA-2 command now creates one backup per changing run.
- QA-5 doctor again (same command as QA-1): no row starting `WARN bedrock-`; `PASS bedrock-cache`, `PASS bedrock-main-model` (the 8 comparable calls requested `claude-opus-5-5` show no swap), `PASS bedrock-subagent-model`, `PASS bedrock-small-model`. Also `PASS bedrock-autocompact`.
- QA-6 report, windows: `python3 -I $S/report.py --bedrock --config-dir $CFG --config-dir $WORK --before 2026-11-01..2026-11-08 --after 2026-11-15..2026-11-22`. Expect before: 4 calls, hit ratio `0.0%`, cost `$0.2000`, per call `$0.0500`; after: 6 calls (the duplicated `requestId` counted once), hit ratio `85.7%` (36000 / (36000 + 3600 + 2400)), cost `$0.0880` (opus 0.0740 + sonnet 0.0140), per call `$0.0147`; deltas `+85.7 pp`, `-$0.1120`, `-$0.0353`; `prices unverified` and the price file path; `skipped 1 malformed line(s)` (`late.jsonl` is outside both windows but is still read).
- QA-7 report, swaps: `python3 -I $S/report.py --bedrock --config-dir $CFG --config-dir $WORK --days 30`. Expect `model swaps`: `claude-fable-5-2` served `claude-sonnet-5-5`, 3 calls, `23.1%` (3 of 13 comparable main calls: 4 + 4 + 3 + 2).
- QA-8 revert: `python3 -I $S/apply.py --config-dir $CFG --revert`: `$CFG/settings.json` is JSON-equal to the step 4 file; a second `--revert` prints `nothing to revert`, exit 0. Variant: apply again, edit `model` by hand, revert: the edited key stays and is listed `left alone`.
- QA-9 non-Bedrock parity: `mkdir -p $T/scratch/plainhome`; copy `$CFG` to `$T/scratch/plainhome/.claude` and delete the Bedrock key from its settings; with `HOME=$T/scratch/plainhome` and no `CLAUDE_CONFIG_DIR` (so both versions read the same `~/.claude`, OBSERVED default of the existing behavior), run for each tool the baseline (`$T/baseline/plugins/usage-guard/scripts/<tool>`) and the new script (doctor with `--cwd $T`, report with `--days 30`, applier dry run): outputs and exit codes are equal, byte for byte. Repeat the new script once with `--config-dir $T/scratch/plainhome/.claude` and compare again.
- QA-10 locality: write a sandbox profile file `$T/scratch/net.sb` containing `(version 1)`, `(allow default)`, `(deny network* (with report))`, `(deny process-exec* (with report))`, `(allow process-exec (subpath "$PYPREFIX") (literal "/usr/bin/git"))` (with `PYPREFIX=$(python3 -c 'import sys; print(sys.base_prefix)')` expanded when writing the file). Run QA-1, QA-2, QA-6 (and one `--apply --fix cache` on a copy) with `sandbox-exec -f $T/scratch/net.sb`, with the recording stubs on PATH, and with the test recorders enabled (a connection recorder and a spawn recorder writing to `$T/scratch/conn.log` and `$T/scratch/spawn.log`). Pass only when: results equal the unsandboxed ones; `log show --start "<run start>" --predicate 'eventMessage CONTAINS "deny(1) network" OR eventMessage CONTAINS "deny(1) process-exec"'` prints nothing; `$T/scratch/conn.log` is empty; `$T/scratch/spawn.log` is empty for report and applier and holds only the git config call for the doctor; `$T/aws-calls.log` and `$T/curl-calls.log` do not exist. Then run the plugin's source-scan test (BR-LOCAL-5): it passes.
- QA-11 write set: `find $CFG $WORK -newer $T/stamp -type f` lists only `$CFG/settings.json`, its `.bak` files and `usage-guard-bedrock-revert.json` (the stamp was taken after every fixture, copies live in `$T/scratch`).

## 7. External Observable Invariants

`snapshot` = `shasum -a 256` of the listed paths before and after. Probes run in the section 6 environment; "live" ones run on the real Mac read-only after deploy.

| ID | Invariant (falsifiable predicate over external state) | Probe |
|---|---|---|
| INV-1 | No network attempt at all: the denial log has zero network denials for the run and the connection recorder is empty (a caught, denied attempt still fails the check) | run under `sandbox-exec -f $T/scratch/net.sb python3 -I <tool> ...` (profile with `(deny network* (with report))`); `log show --start "<run start>" --predicate 'eventMessage CONTAINS "deny(1) network"'` prints nothing; `test ! -s $T/scratch/conn.log` |
| INV-2 | No AWS call and no off-machine tool is started: the `aws` and `curl` stub logs do not exist and the spawn recorder shows no such entry after any run | `test ! -e $T/aws-calls.log -a ! -e $T/curl-calls.log`; `grep -E 'aws\|curl' $T/scratch/spawn.log` empty |
| INV-3 | Only the allowed child process is spawned: zero process-exec denials in the log, and the spawn record is empty for report and applier and holds only `git config --global --get hook.ai-review.command` for the doctor | `sandbox-exec -f $T/scratch/net.sb` (profile of QA-10); `log show` predicate `eventMessage CONTAINS "deny(1) process-exec"` prints nothing; `cat $T/scratch/spawn.log` |
| INV-4 | `~/.aws` is never accessed: zero file-read denials for it | profile file with `(deny file-read* (subpath "$T/home/.aws") (with report))` written with the path expanded; `log show` predicate `eventMessage CONTAINS ".aws"` prints nothing |
| INV-5 | Read-only measurement: after any doctor or report run, transcripts, price files, `settings.json` of every config dir and the set of files under `$T/home` and `$T/work` are unchanged: no `.bak`, no revert record is created | snapshot of `$CFG`, `$WORK`, `$T/prices.json`, project `.claude/`; `find $T/home -newer $T/stamp` empty |
| INV-6 | Allowed write set: after any applier run the files under `$CFG` created or changed are a subset of `{settings.json, settings.json.*.bak, usage-guard-bedrock-revert.json}`; nothing else under `$T/home`, no project settings | `find $T/home -newer $T/stamp -type f` |
| INV-7 | Backup before write: each changing apply leaves a `.bak` whose bytes equal the pre-apply file | `cmp <bak> <pre-apply copy>` |
| INV-8 | Re-run (same input twice): second apply leaves identical `settings.json` bytes, adds no backup and no revert entry | snapshot equality; `ls $CFG/settings.json.*.bak \| wc -l` unchanged; revert-record entry count unchanged |
| INV-9 | Re-run after a crash midway: with `USAGE_GUARD_TEST_AFTER_BACKUP=exit` the file stays the original and the record is untouched; a clean re-run reaches the clean-run result, valid JSON, and every backup equals the original; running `--revert` twice after any apply leaves the original keys and then prints `nothing to revert` | `cmp`, `python3 -c 'import json,sys; json.load(open(sys.argv[1]))' <file>`, record entry count |
| INV-10 | Concurrent write is not lost: with `USAGE_GUARD_TEST_AFTER_BACKUP=modify` the applier exits 4 and the foreign key survives | `grep x-test settings.json` and exit code 4 |
| INV-11 | Reversibility: apply then `--revert` returns `settings.json` JSON-equal to the original for keys not edited since; with no revert entry it changes nothing | JSON comparison; hash unchanged |
| INV-12 | Main model never below the Opus tier: after every applier run (and a fuzz of `--main-model` over aliases, ids, `opusplan`, ARNs) the settings `model` is empty, unchanged or has family `opus`, `fable` or `mythos` | `jq -r .model settings.json` classified by the glossary rule; fuzz expects exit 2 for the rest |
| INV-13 | No quality-reducing knob is written: `CLAUDE_CODE_MAX_OUTPUT_TOKENS`, `MAX_THINKING_TOKENS`, `alwaysThinkingEnabled` identical before and after any apply | `jq` extraction of the three keys, `diff` empty |
| INV-14 | Non-Bedrock parity: with no Bedrock indicator, doctor, report and applier outputs and exit codes equal the baseline revision's | run baseline and new on the same input, `diff` empty |
| INV-15 | No identifier or secret in tool output or in the revert record (backups are verbatim copies and excluded) | `grep -F` of the four sentinels over captured outputs and `usage-guard-bedrock-revert.json` finds nothing |
| INV-16 | Estimates and costs equal the hand formulas of section 5 | exact-string assertions |
| INV-17 | Unpriced calls are never free: adding one unknown-model call leaves the cost total unchanged and raises the unpriced count by 1 | two report runs, `diff` of the total line empty |
| INV-18 | A swap is reported exactly when the canonical `requestedModel` differs from the canonical served model on a comparable main call | fixture matrix of the "Calls that are not swaps" outline plus the swapped case |
| INV-19 | Re-run of doctor and report with the clock frozen gives the same output | run twice, `diff` empty |
| INV-20 | Live read-only (post-deploy): doctor and report on the real config dirs change no file | `shasum` of both `settings.json` files and one transcript directory listing before and after |
| INV-21 | Prices and routing come from the file in force: the figures and ids of QA-1a differ from QA-1 in every place the two files differ, and with `USAGE_GUARD_PRICES` unset the price line names a file inside the plugin whose entries are all `verified:false` | `diff` of QA-1 and QA-1a outputs; `jq '[.models[].verified] \| all(. == false)' <shipped file>` |
| INV-22 | Static: no Bedrock source imports a network or process module | the plugin's source-scan test (parses the sources, fails on `socket`, `ssl`, `urllib`, `http`, `requests`, `boto3`, `botocore`, `ftplib`, `smtplib`, `subprocess` imports and on `os.system`/`os.popen`/`os.exec*`/`os.spawn*` calls outside the allowed helpers) passes |
| INV-23 | Auto-compact target: after `--fix autocompact` (default) `env.CLAUDE_CODE_AUTO_COMPACT_WINDOW` is `300000`, never outside 100000..1000000, and the Bedrock doctor output never contains the old `200000` hint | `jq -r .env.CLAUDE_CODE_AUTO_COMPACT_WINDOW settings.json`; `grep 200000` of the doctor output empty |

## 8. Trace of the user's intent and the chosen option

| Intent | Criteria |
|---|---|
| Plugin cuts Bedrock spend without quality loss | BR-CACHE-*, BR-MODEL-*, BR-APPLY-*, BR-ROW-1 |
| Nothing shared or stored off the machine; whole slice makes no AWS call | BR-LOCAL-1..4, INV-1..4 |
| Caching not disabled, with estimated savings | BR-CACHE-1..4 |
| Main model: Fable 5.2 only if it answers, else Opus 5.5; ids configurable; applier takes an explicit id; nothing below Opus tier | BR-MODEL-1..3, 7, BR-APPLY-4, 5, BR-PRICE-1 (routing) |
| Subagents Sonnet 5.5; haiku slot Haiku 5.5 | BR-MODEL-4, 5, BR-APPLY-3, 4, 6 |
| Silent swap detection (report and doctor) | BR-SWAP-1..4, BR-MODEL-1, 2 |
| Hit ratio and cost by model, before/after, several profiles | BR-REP-1..8, BR-CLI-1..5 |
| Prices as configuration | BR-PRICE-1..5 |
| Opt-in, dry run, backup, reversible, risk and saving stated | BR-APPLY-1..15, BR-ROW-1 |
| Bedrock-only gating | BR-DET-1..4, BR-APPLY-7, INV-14 |
| Effort / output cap / thinking | BR-OUT-1, BR-THINK-1, 2 (reported, never written); effort and compaction estimators deferred |

Self-audit: re-read against `design.md` (Chosen option) and `spec.review.md`; two passes, the second made no change. Recomputations done: QA-1 cache saving (0.13248 + 0.00432 = 0.1368), subagent saving (0.014), QA-6 after-window hit ratio (36000 / 42000 = 85.7%), costs (0.0740 + 0.0140 = 0.0880), deltas (-0.1120, per call 0.0146667 - 0.05 = -0.0353), swap share (3 / 13 = 23.1%).

## 9. Deferred (not built in this slice)

- Optional AWS cost or metrics read (`--aws-read`, profile variables, deny list, `--out`): the whole slice makes no AWS call (BR-LOCAL-1).
- Prompt-cache TTL work: resolving and printing the effective TTL, the 1h rebuild estimator, the "ineffective 1h" check, the `ttl-1h` fix, `FORCE_PROMPT_CACHING_5M` and `ENABLE_PROMPT_CACHING_1H*` handling.
- Effort, auto-compact and output-cap savings estimators (the existing effort and autocompact checks stay as they are).
- JSON output of the Bedrock report section.
- `ANTHROPIC_BEDROCK_SERVICE_TIER` (flex), batch inference, any AWS provisioning, checking that a model id is enabled in the account, account-wide cost attribution, project-level settings (`.claude/settings.json`) as a detection source.
- Statusline cost for Bedrock; hook-threshold changes on Bedrock.

## 10. Open questions

- Q1: Does Claude Code accept `CLAUDE_CODE_USE_BEDROCK=true`, and does the process env really override `settings.env` (the knob source rule is INFERRED)? Docs show only `1`.
- Q2 (resolved by the human): `ANTHROPIC_DEFAULT_HAIKU_MODEL` wins over the deprecated `ANTHROPIC_SMALL_FAST_MODEL`; the doctor flags the latter as deprecated (BR-MODEL-5).
- Q3: Which model serves background calls on Bedrock when no Haiku slot is set?
- Q4: Which of the four routing ids does the account actually serve? Only the swap detection answers it, after the fact.
- Q5: Default and range of `CLAUDE_CODE_MAX_OUTPUT_TOKENS` (binary error text only).
- Q6: Real Bedrock prices (input, 5m and 1h cache write, cache read, output) for Fable 5.2, Opus 5.5, Sonnet 5.5, Haiku 5.5; today only the Anthropic API list prices for Fable ($8/$40) and Opus ($4/$20) are known.
- Q7 (resolved by the human): ARNs as main or subagent model are classified `unknown` and refused by the applier.
- Q8 (resolved by the human): `/usage-guard` forwards `--config-dir`, `--fix` and `--revert` (BR-CLI-6).
- Q9 (new): Is `requestedModel` present on every transcript line shape across Claude Code versions? It is on current ones (OBSERVED); lines without it are excluded from swap counting (BR-SWAP-2).

## Appendix: review disposition (round 2)

Blockers: (1) BR-PRICE-4 now validates the whole file at load, every entry, used or not; one bad entry makes it unusable; the outline rows and the precedence over `no calls` agree. (2) BR-PRICE-6, the `prices-alt.json` scenario, QA-1a, QA-1b and INV-21 exercise a file with different prices and routing ids.
Fixed (majors): routing constraints and missing keys in BR-PRICE-4; routing rows when the file is unusable; enumerated recommendation rows (WARN only carries fix/risk/saving, INFO/PASS none: BR-ROW-1, glossary); `bedrock-prices` and `bedrock-settings` rows defined; report section shown on `--bedrock`; `--fix` runs only named fixes and `--apply` without `--fix` is baseline behavior (BR-APPLY-2, scenarios); call dedupe, id-less lines, timestamp-less lines; swap wording with several pairs and denominator; subagent `unknown` and tier branches; `--subagent-model` validation; backup name, clash and symlink rules; revert record shape, write order, revert preconditions and exit codes, malformed record; Given-clause convention; printable knob list; `--config-dir` scope over existing behavior; parity probe uses HOME with no `CLAUDE_CONFIG_DIR`; BR-SWAP-4 text and place; BR-DET-3 per command; BR-DET-4 scoped; doctor read-only (BR-DOC-RO, INV-5); main-model phrases asserted per row; fallback fix suppressed when it is the swapped model, `main_preferred` made informational and printed; `[1m]` suffix canonicalized (OBSERVED in real data); `--days` validation; unreadable `settings.json` in doctor and report.
Fixed (nits, one line each): singular `1 day`, no-affected-call `$0.0000`, family from the served model, one alias row incl. `fable`, `<synthetic>` handling, JSON false only for `alwaysThinkingEnabled`, cache_creation split authority, column headers, `--days` with `--before/--after`, `claude-3-...` ids are family `unknown`, `<python prefix>` command given.
Not fixed: concurrent appliers pushing entries and a crash in the middle of `--revert` beyond the re-runnable revert (one writer per config dir is assumed; the second `--revert` after a crash converges, INV-9); layout of the `share` column beyond `1 decimal percent`; atomic-write behavior for network filesystems.
Round 3: blocker fixed (INV-1..3 now require zero denied attempts in the sandbox log and an empty connection or spawn record, QA-10 and the scenario likewise, plus BR-LOCAL-5 and INV-22, a static source scan). New decision applied: the `autocompact` fix, `bedrock-autocompact` row (target 300000, optional `routing.autocompact_window`), BR-COMPACT-1, BR-APPLY-16, scenarios, QA-1..5, INV-23; the existing `autocompact` row is replaced in Bedrock mode only.
Round 3 majors fixed: QA price-file JSON complete (schema, source); stamp taken after fixtures, scratch dir, QA-11 scope; sandbox profile quoting; timestamp format and malformed-line scope; price notice whenever rows are shown; swap wording without routing; evaluation order of BR-MODEL-5; alias to variable pairs incl. FABLE; report detection lines only in the Bedrock section; parity scenarios use HOME-based baseline; exit-4 leaves the record untouched, re-read before push; revert hook point and concurrent revert scenario; created-file revert fallback; `(absent)` rendering; backup clash via `USAGE_GUARD_TEST_STAMP`; QA-1a haiku row; overridden-by warning when nothing to write; swap threshold (at least half) and the BR-MODEL-7 exception; enumerated printable keys; two-profiles scenario; report unusable-file scenario; non-object settings and backup-failure exit 5.
Round 3 not individually changed (nits and low-risk majors): wording nits, share-column layout, and any item already answered in round 2.
Earlier dispositions (round 1) still stand: AWS read, TTL, effort/compaction estimators and JSON output are in section 9.
## Errata after the final blind review (2026-12-06, orchestrator, per the human's decisions)

The human approved going to code after one last review round. The two blockers that round
reported are resolved here; these rules override any conflicting text above.

- **E1 (BR-APPLY-2 vs BR-APPLY-16).** "`--apply` without `--fix` behaves exactly as before" holds
  everywhere except one value: in Bedrock mode the baseline auto-compact target is 300000 (the
  human's decision) instead of 200000. The scenario "No selection changes no Bedrock fix key"
  compares against the baseline output with that one value replaced; outside Bedrock mode the
  output is byte-identical to the baseline.
- **E2 (recorders for the locality probes).** The connection and spawn recorders are a test-only
  harness. The tests run the tools in-process (not under `python3 -I`) with a fixture that installs
  a `sys.addaudithook` hook recording every `socket.connect`, `socket.getaddrinfo`,
  `subprocess.Popen`, `os.system`, `os.posix_spawn` and `os.exec*` audit event into a list; the
  probe passes when that list is empty (the doctor's single `git config` call is the one allowed
  spawn). The live QA-10 run under the OS sandbox checks the sandbox denial log for zero entries.
  Production code has no recorder, no env switch for it, and no test-only branch.
