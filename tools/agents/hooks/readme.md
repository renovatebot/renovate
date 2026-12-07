# Claude Code hooks

This directory contains hook scripts that Claude Code invokes automatically at key points in a session.

Claude Code calls each hook through `run.ts <hook>`, for example `run.ts pretooluse`.
`run.ts` only uses Node.js built-ins.
It skips the hook when the session's working directory belongs to another repository.
When the checkout has no `node_modules` yet, it runs `mise install` and `pnpm install` first, then it imports the hook script.

## Hooks

### `sessionstart-check.ts` — SessionStart

Runs once on session startup, resume, clear, or compact.

Installs tools and dependencies so the session has a working environment:

1. `mise install` — installs language runtimes declared in `.tool-versions` / `mise.toml`. Failure is non-fatal (logs a warning and continues) so the session works even without `mise`.
2. `pnpm install` — installs Node dependencies. Failure is fatal and blocks the session.

### `cwdchanged-check.ts` — CwdChanged

Runs on every working-directory change, including `EnterWorktree`.

Install tools and dependencies in the new cwd, so the session has a working environment even when switching to a different worktree or subdirectory.

### `pretooluse-check.ts` — PreToolUse

Runs before every tool call.

Blocks tool invocations that use forbidden package managers or test runners (e.g. `npm`, `yarn`, `npx`, `jest` directly) and requires `pnpm` / `vitest` instead.
