# Rule (pr-draft-guard): pull requests are drafts; the human merges, except into development branches

- Open every pull request as a draft: `gh pr create --draft`.
- You may merge a pull request, or take it out of draft, ONLY when its base branch is exactly
  `dev`, `develop` or `development`.
  - Use `gh pr merge <n> --merge` or `gh pr ready <n>`.
  - It must be the only command in the call, with no `--auto`, no `--admin` and no environment
    assignments.
  - The hook reads the base from GitHub and blocks every other base.
- Never merge into, or take out of draft for, staging, stg, production, prod, main or any other
  branch. Never enable auto-merge, and never merge or mark ready through the API. The human does
  those.
- Before merging a base branch (main, development, staging, production, ...) into a
  feature branch, ask the human. Only after an explicit yes, run the command prefixed with
  `ALLOW_BASE_MERGE=1`.

Enforced by the pr-draft-guard PreToolUse hook: a blocked command means the rule applied.
Do not look for a way around it; tell the user what you were about to do.
