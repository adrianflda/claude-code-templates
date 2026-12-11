# usage-guard

Keeps a Claude Code subscription inside its weekly limit.

Subagents, workflow agents and `claude -p` runs all draw on the same 5-hour and
7-day windows as the main conversation ([costs](https://code.claude.com/docs/en/costs),
[sub-agents](https://code.claude.com/docs/en/sub-agents)). Nothing in Claude Code
tells you which of them is draining the plan, or stops a session whose context has
grown to 800k tokens. This plugin does the measuring first and the stopping next.

## What ships today (phases 1 to 4)

| Tool | What it does |
|---|---|
| `scripts/report.py` | Price-weighted attribution from `~/.claude/projects/**/*.jsonl`: by kind (main / subagent / claude-mem observer), model, day, session and subagent name, plus context-per-call percentiles and, per agent type, the context a run starts with |
| `scripts/doctor.py` | Read-only lint of `settings.json`, enabled plugins, agents, skills, CLAUDE.md, claude-mem, the pre-push-review git hook and (inside a session) the live environment against `settings.env`. One PASS / WARN / INFO line per check with the fix |
| `scripts/statusline.py` | Status line with context %, 5-hour and 7-day limits, reset countdown and burn pace. Four styles |
| `scripts/apply.py` | Phase 0 baseline applier: dry run by default, `--apply` writes with backups, idempotent. `--keep-agent-pins` leaves pinned agents on their model (no FORCE) and records them in `USAGE_GUARD_ACCEPTED_PINS` |
| `scripts/prompt_audit.py` | Prompt audit: every agent and skill loaded into the system prompt with its invocation count over the last 30 days (Skill tool, Agent tool, typed `/commands`), unused agent files, and a `skillOverrides` block; `--apply` merges it with a backup; `--keep NAME` protects a skill a CLAUDE.md declares mandatory; lists visible descriptions longer than `--max-desc` characters (default 500) |
| `scripts/claude_mem.py` | claude-mem observer: `status` (provider, model, auth, pause state, worker), `pause` / `resume` (the hooks skip every project, in running sessions too; reversible), `provider claude\|gemini\|openrouter [--model]` (refuses while the provider's key is empty; never handles keys; restarts the worker) |
| `scripts/claude_config.py` | Shared helpers, not a command: config dir resolved at call time, JSON written with a backup, enabled plugin dirs, agent frontmatter and costly pins |
| `hooks/context_watchdog.py` | `PreToolUse` + `UserPromptSubmit`: warns from 250k context, denies tools and blocks prompts from 400k (subagents: 150k / 300k, so they return their report instead of looping) |
| `hooks/spawn_budget.py` | `PreToolUse` on `Agent`: spawn budget per session, default 8 inside a sliding 120-minute window; past it the spawn becomes a permission prompt |
| `hooks/subagent_note.py` | `SubagentStart`: budget note injected into every subagent |
| `/usage-guard` | `report [days]`, `doctor`, `audit [days]`, `setup`, `statusline`, `hooks`, `mem [status\|pause\|resume\|provider …]` |
| `skills/usage-guard` | Runbook another agent follows to replicate the setup on a new machine |
| `docs/` | `RESEARCH.md` (limits, levers, method, measurements, community tools) and `PLAN.md` (phases 0-4) |

### Weights

`report.py` ranks consumers by the relative API list price of each token class
(input 1.0, cache write 1.25, cache read 0.10, output 5.0). It is not a bill. It
is the order in which things drain the plan.

### What a subagent starts with

The `subagents by agent type` table reads the `agentType` that Claude Code stores next to each
subagent transcript and prints, per type, the runs, the calls, the share of the subagent cost and
`start_ctx`: the median context of the first call of a run. That is the system prompt plus the
definition of every tool the type may use, and each later call of the run sends it again. A type
with no `tools:` list carries every tool, including those of the MCP servers; one with its own
list starts with a fraction. Read the share before acting on it: a high `start_ctx` on a type
that is 2% of the cost is not where the plan goes.

### Status line

```json
"statusLine": {
  "type": "command",
  "command": "python3 /path/to/plugins/usage-guard/scripts/statusline.py --style minimal"
}
```

Styles: `minimal` (plain text, any font), `bar` (block progress bars), `powerline`
(Nerd Font glyphs, colored segments), `multiline` (identity on line 1, budgets on
line 2). `--preview` renders all four with sample data. `USAGE_GUARD_STATUSLINE_STYLE`
sets the default.

On a provider without plan limits (Amazon Bedrock, Vertex, an API key) the JSON
has no `rate_limits`, so the 5-hour and 7-day fields are left out and the line
shows what is spent instead: `Opus 5.5 · ctx 42% · $1.84 session · $6.10 today ·
$38.20 month · dir · branch`. The session figure is Claude Code's estimate
(`cost.total_cost_usd`), not the provider's bill. Today and month are added up by
the script in `~/.claude/usage-guard-spend.json` (`USAGE_GUARD_SPEND_FILE`): only
numbers (cost and last-seen time per session id, a total per day), only Claude
Code on this machine, from the day it was installed. Set
`USAGE_GUARD_MONTHLY_BUDGET` (USD) to show `month/$budget`, yellow from 75% and red
from 100%.

`pace` is `used / expected-if-linear` for the 7-day window: `1.0x` is on track,
`1.6x` means the week runs out on Thursday. The fields come from the
[status line JSON](https://code.claude.com/docs/en/statusline) (`rate_limits.seven_day`).

### Doctor checks

effort level, auto-compact window, subagent model and force flag, agent teams,
`ANTHROPIC_API_KEY` presence, agent definitions pinning Opus/Fable, estimated
prompt load of agent + skill descriptions, CLAUDE.md files over 200 lines on the
cwd chain, claude-mem provider and model, status line showing the weekly limit,
the pre-push-review git hook (installed, version, quick-mode knob) and, inside
a Claude Code session, the environment keys whose live value differs from
`settings.env`.

Agents that stay on a costly model on purpose are listed in
`USAGE_GUARD_ACCEPTED_PINS` (`settings.env` or the shell: agent names separated
by commas, or `*`); `agent-models` then reports `PASS … accepted on purpose`
instead of a WARN. `apply.py --apply --keep-agent-pins` writes that list from
the agent files and drops `CLAUDE_CODE_SUBAGENT_MODEL_FORCE`, so every other
subagent still runs on `CLAUDE_CODE_SUBAGENT_MODEL` while the pinned ones keep
their `model:`.

`settings.env` is read when Claude Code starts, so a running session keeps the
values it loaded (and a value removed from the file stays in the session until
a restart). The `env-drift` check, only inside a session, lists those keys; it
is INFO, never a WARN, because the fix is a restart. Values are printed only for
the knobs the doctor knows (`CLAUDE_CODE_*`, `AI_REVIEW_QUICK_LINES`,
`USAGE_GUARD_ACCEPTED_PINS`); any other `settings.env` key is named without its
value, since it may hold a secret and the output lands in the conversation.

## Replicate on another machine

```bash
claude plugin marketplace add adrianflda/claude-code-templates
claude plugin install usage-guard@adrianflda-claude-code-templates
```

Then `/usage-guard report`, `/usage-guard doctor`, `/usage-guard setup`. The skill
loads automatically when the user talks about running out of limits.

### Hook knobs

All optional, set in the `env` block of `settings.json` or the shell:
`USAGE_GUARD_CTX_WARN` (250000), `USAGE_GUARD_CTX_BLOCK` (400000),
`USAGE_GUARD_SUBAGENT_CTX_WARN` (150000), `USAGE_GUARD_SUBAGENT_CTX_BLOCK`
(300000), `USAGE_GUARD_SPAWN_BUDGET` (8, `0` = unlimited),
`USAGE_GUARD_SPAWN_WINDOW_MIN` (120; only spawns this recent count, `0` = the
whole session), `USAGE_GUARD_SPAWN_HARD` (`0`: past the budget the user is asked;
`1`: the spawn is refused, for runs nobody is watching),
`USAGE_GUARD_PROMPT_BLOCK` (`1`; `0` only warns), `USAGE_GUARD_DISABLE=1` (all
hooks become no-ops). Slash commands such as `/compact` are never blocked.
Hooks exit 0 on any error and time out at 5 s, so they cannot stall a session.

### Prompt audit

`skillOverrides` values, verified in the Claude Code 2.1.316 binary: `on`, `off`
and `user-invocable-only` (hidden from the model, so its description leaves the
prompt, but `/name` still works). Keys are the name of a skill in `~/.claude` or the project; an entry
for a plugin's skill (`plugin:name`) changes nothing, so the audit lists unused
plugin skills and existing entries of that kind apart, with what does work:
disabling the plugin, or `disable-model-invocation: true` in the frontmatter of a
plugin you own. The audit suggests `user-invocable-only` by default
because it is reversible and cannot break a workflow; pass `--mode off` to
remove skills entirely. Skills whose file is younger than `--grace` days
(default 7) are never suggested, and agent files are only listed, never moved.
`--keep NAME` (repeatable; a plugin skill by its full `plugin:name` or bare name)
excludes a skill from the suggestions no matter its count: use it for the skills
a CLAUDE.md declares mandatory, which are read rather than invoked.

### claude-mem observer

claude-mem summarizes every tool call with a model call of its own. With
`CLAUDE_MEM_PROVIDER=claude` and the `cli` auth method those calls run on the
Claude Code OAuth token, so they count against the subscription (the worker's
`/api/health` says which token it runs on; `claude_mem.py status` shows it).

`pause` does not stop the worker (every `SessionStart` hook would start it
again). It uses claude-mem's own exclusion list: each hook is a fresh process
that reads `~/.claude-mem/settings.json` and skips the project when its cwd
matches a glob in `CLAUDE_MEM_EXCLUDED_PROJECTS` (anchored, `**` matches every
path). `pause` writes the previous list to
`~/.claude-mem/usage-guard-pause.json` first and then sets `**`; if the
settings write fails the file is removed again, so the list is never lost and
a pause never exists without its file. `resume` restores the list and removes
the file; a file left behind without `**` in the settings is stale and `resume`
just removes it. It takes effect
in running sessions from the next tool call, keeps memory search and the
session-start context working, and touches no plugin file. Verified on
claude-mem 13.11.0: the observation hook logs "Project excluded from tracking"
and enqueues nothing.

`provider gemini|openrouter` refuses while that provider's API key is empty in
`settings.json`: paste the key there by hand first. The script never reads
keys from the command line, never prints them and never writes them. Every
write backs `settings.json` up first.

pre-push-review 1.8.0 adds the matching cost lever on its side: a quick panel
for pushes of at most 60 changed lines (see that plugin's README). `doctor`'s
`pre-push-review` line says whether the global `hook.ai-review.command` is set,
which plugin version it runs and whether `AI_REVIEW_QUICK_LINES=0` turned the
quick panel off (the one WARN of that check).

## Roadmap

Phases 0 to 4 are done; 0.5.0 added the doctor checks for pre-push-review and
session env drift, accepted agent pins (`apply.py --keep-agent-pins`),
`prompt_audit.py --keep` and the sidecar-first claude-mem pause; 0.5.1 counts
the spawn budget over a sliding window and asks instead of refusing; 0.5.2 stops
the audit from writing `skillOverrides` entries for plugin skills, which do nothing; 0.6.0 adds the per agent type table to the report; 0.7.0 lists the visible descriptions longer than 500 characters in the prompt audit. Next candidate,
measured first: a weekly digest of `report.py`.

## Tests

```bash
python3 -I -m unittest discover -s plugins/usage-guard/test -v
```

Requires Python 3.9+. No dependencies, no network. The only subprocesses are
`doctor.py`'s read-only `git config --global --get hook.ai-review.command`
(5 s timeout, mocked in `test_doctor.py`) and the claude-mem worker restart in
`apply.py` / `claude_mem.py`, which the tests never reach.
