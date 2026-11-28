# Step 00 — Readiness Check

## Tool versions
- Node.js: v24.17.0
- npm: 12.0.2
- git: 2.54.0.windows.1
- wrangler: 4.169.0

## Checks

| Check | Passed? | What I read / did |
|---|---|---|
| 1. Git and GitHub | Passed | Forked, cloned via GitHub Desktop, read diffs, will commit+tag this file |
| 2. Terminal | Passed | Ran version checks for node/npm/git/wrangler. Set `$env:STOCKROOM_ENV="dev"`, read it back. Confirmed a new PowerShell window shows nothing — each window is its own session, the variable lives only in memory, not on disk |
| 3. Reading TypeScript | Needs work | Python/FastAPI background, not yet comfortable predicting TS output. Will learn by reading Claude's diffs inside steps 01-02, 30 min/day |
| 4. HTTP, JSON, APIs | Passed | `curl.exe -i https://api.github.com/repos/panaversity/learn-mcp` → 200 OK, Content-Type: application/json; charset=utf-8, default_branch: main |
| 5. SQL basics | Passed | Understand JOIN + WHERE + GROUP BY + SUM conceptually |
| 6. Secrets | Passed | Found `.dev.vars` and `.dev.vars.*` in `.gitignore`. Local secrets live in `.dev.vars`, production secrets via `wrangler secret put`. A leaked key must be rotated immediately |
| 7. Working with Claude | Passed | Claude Code running in VS Code on local clone, plan mode confirmed on, commands approved one at a time |

## Note
GitHub account is mid 2FA-recovery (1-3 business days). This file is committed and tagged locally; push to the fork will happen once account access is restored.