---
description: Measure, lint and fix Claude Code plan usage (report, doctor, audit, setup, statusline preview, claude-mem pause/resume/provider)
---

Run the usage-guard tools and relay their output as is. Do not summarize numbers away; the tables are the deliverable.

Subcommand from `$ARGUMENTS` (default: `report`):

- `report [days]` → price-weighted attribution of the last `days` days (default 7) by kind, model, day, session, subagent and agent type (with the context each type starts a run with):
  ```bash
  python3 -I "${CLAUDE_PLUGIN_ROOT}/scripts/report.py" --days <days>
  ```
  Forward any of these flags unchanged: `--config-dir PATH` (repeatable: several profiles are read together, and a call that appears in more than one counts once), `--bedrock` (always print the Amazon Bedrock section; it also appears by itself when a given config dir is a Bedrock session), `--before A..B` with `--after C..D` (two `YYYY-MM-DD..YYYY-MM-DD` windows, end exclusive, for a before/after comparison of cache hit ratio and cost) and `--days N` (a positive integer). The Bedrock section prints the cache hit ratio, cost by model from the price file, the model swaps (the requested model differs from the model that answered) and `prices unverified` while the price file holds unverified entries. It makes no AWS call.
- `doctor` → read-only lint of the current configuration, one PASS / WARN / INFO line per check with the fix. Run it from the project directory so the CLAUDE.md check sees the right chain:
  ```bash
  python3 -I "${CLAUDE_PLUGIN_ROOT}/scripts/doctor.py" --cwd "$PWD"
  ```
  Forward `--config-dir PATH` (the profile to lint) and `--days N` (window of the Bedrock estimates, default 7) unchanged. On a Bedrock config dir the doctor adds `bedrock-*` rows; each WARN carries `fix:`, `risk:` and `saving:` lines. The doctor never changes a file.
  After relaying the output, offer to apply the WARN fixes. Apply them only if the user says so, and back up `~/.claude/settings.json` first. `pre-push-review` reports the global git hook and its quick-mode knob; `env-drift` (only inside a session) lists the keys the running session still has with another value than `settings.env`: the fix is a restart, not an edit.
- `setup` → dry run of the phase 0 baseline (effort medium, auto-compact 200k, subagent model sonnet, status line, claude-mem on haiku), one line per pending change:
  ```bash
  python3 -I "${CLAUDE_PLUGIN_ROOT}/scripts/apply.py"
  ```
  Forward `--config-dir PATH` unchanged. On a Bedrock config dir `--fix NAME[,NAME]` plans only the named fixes (`cache`, `main-model`, `subagent-model`, `haiku-model`, `autocompact`) instead of the baseline, each value from an explicit flag: `--main-model ID` (Opus tier only), `--subagent-model ID`, `--haiku-model ID`, and optionally `--autocompact-window N` (100000-1000000). That is a dry run: nothing is written and the exit code is 3 while changes are pending. Add `--apply` only if the user agrees: it writes a `.bak` copy and a revert record first, then the file. `--revert` (alone, never with `--apply`) undoes the newest `--fix --apply` and restores only keys that still hold what usage-guard wrote. Never pass `--apply` for a fix the user did not pick by name.

  Show the output. Apply with `--apply` only if the user agrees; backups are written next to each file. If doctor's `agent-models` line names agents the user wants to keep on Opus/Fable, add `--keep-agent-pins`: it drops `CLAUDE_CODE_SUBAGENT_MODEL_FORCE` and records those agents in `USAGE_GUARD_ACCEPTED_PINS`; without it FORCE=1 overrides every pin.
- `statusline` → render the four status line styles with sample data so the user can pick one:
  ```bash
  python3 -I "${CLAUDE_PLUGIN_ROOT}/scripts/statusline.py" --preview
  ```
  To install the chosen style, set `statusLine.command` in `~/.claude/settings.json` to
  `python3 <plugin root>/scripts/statusline.py --style <name>`.

- `audit [days]` → prompt audit: every agent and skill loaded into the system prompt with its invocation count over the last `days` days (default 30), the unused agent files, and a `skillOverrides` block for the unused skills. Run it from the project directory so project agents are counted:
  ```bash
  python3 -I "${CLAUDE_PLUGIN_ROOT}/scripts/prompt_audit.py" --days <days> --cwd "$PWD"
  ```
  Relay both tables and the block, plus the list of visible descriptions longer than `--max-desc` characters (default 500) and the two lists about plugin skills when present (unused ones, and `skillOverrides` entries that do nothing because they name plugin skills). The suggested value is `user-invocable-only` (hidden from the model, `/name` keeps working); `--mode off` removes the skill entirely; `--keep <name>` (repeatable) protects a skill the user's CLAUDE.md declares mandatory. Apply with `--apply` only if the user agrees; a `.bak-<timestamp>` copy of `settings.json` is written first. Never delete agent files: list them and let the user decide.
- `hooks` → explain the three hooks the plugin installs (context watchdog, spawn budget, subagent note) and the `USAGE_GUARD_*` knobs from `${CLAUDE_PLUGIN_ROOT}/README.md`, then show the current ledger for this session if `$CLAUDE_SCRATCHPAD_DIR/usage-guard/` exists.
- `mem [status|pause|resume|provider <claude|gemini|openrouter> [--model <name>]]` → the claude-mem observer (default `status`):
  ```bash
  python3 -I "${CLAUDE_PLUGIN_ROOT}/scripts/claude_mem.py" <subcommand>
  ```
  `pause` makes every claude-mem hook skip the project from the next tool call on, in running sessions too (it saves the previous list in `~/.claude-mem/usage-guard-pause.json` first, then sets `CLAUDE_MEM_EXCLUDED_PROJECTS` to `**`); memory search and the session context keep working. `resume` restores the list and removes the file. `provider` switches the model provider and restarts the worker; it refuses `gemini` / `openrouter` while that provider's API key is empty in `~/.claude-mem/settings.json`, and never reads, prints or writes a key: tell the user to paste it there by hand. Every write backs up `settings.json` first. Run `pause`, `resume` and `provider` only when the user asks for them.

Then stop. Only `setup --apply` (also with `--fix`), `setup --revert`, `audit --apply` and `mem pause|resume|provider` edit files, and only after the user agrees.
