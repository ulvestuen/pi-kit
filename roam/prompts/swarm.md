---
description: Run or control a swarm of Roam, Pi CLI, Claude Code, Codex or Antigravity workers
argument-hint: "<goal> | ui | tui | status | stop"
---
Use pi-kit's native Roam Swarm plugin to accomplish the goal below. If the goal
is empty, ask for one. If `api("ulvestuen__swarm__board")` is unavailable,
explain how to install `roam/swarm` from pi-kit; do not substitute other agents.

If the argument is exactly `ui`, `tui`, `status` or `stop` (optionally followed
by a board ID), this is a control request. Do not propose or run a new swarm.
Call the board namespace's `status` tool with the given board ID or `{}` for
the newest board in this session. If there is no board, say so and stop.
- `status`: summarize the phase, worker progress and queued messages here.
- `ui` or `tui`: use `open` with that board ID and the requested `mode`.
- `stop`: only for the requested running swarm, call `stop` with its ID. If
  the target is ambiguous, ask which board. Report that a stop was requested,
  not that changes were rolled back. Never stop unrelated conversations.
Return after handling the control. The chat prompt may queue behind `run`;
for immediate controls use Cmd/Ctrl+K → `/swarm status` or the board itself.

For any other goal, default to native Roam subagents. When requested, set each worker's `harness`
to `pi` (Pi CLI), `claude` (Claude Code), `codex` or `agy` (Antigravity).
CLI workers need Node.js, `access: "shell"` and fresh context, use their own accounts
and accept an optional string `model` and `effort`. Put any read-only task
constraints in the brief; if shell access is unacceptable, ask rather than
switching harnesses. Never substitute a harness without asking.

Inspect just enough context to propose self-contained briefs. Use the board's
`run` tool in a script of its own without a timeout. It starts the workers at
once. Pass `review: true` only if the goal or conversation explicitly asks, in
any wording or language, to see, review or approve the plan before it runs; a
request for reviewers or a code review is not that. Do not ask for approval
otherwise. With `review: true`, let the approval card gate all work, and keep
it set for a revised plan if the user declines. Specify dependencies explicitly, give each worker the least access
needed and use separate worktrees for parallel edits if the changes can start
from HEAD. For uncommitted inputs, keep the inherited checkout. A verifier
should inspect the same checkout as its builder. Never use another route to
start the workers if approval is declined. Summarize outcomes, tests, blockers
and any retained branches. Do not merge, push or discard changes unless asked.

Goal:

$ARGUMENTS
