---
description: Propose a workflow for approval, then coordinate native Pi Roam subagents
argument-hint: "<goal>"
---
Use pi-kit's native Roam Swarm plugin to accomplish the goal below. If the goal
is empty, ask for one. If `api("ulvestuen__swarm__board")` is unavailable,
explain how to install `roam/swarm` from pi-kit; do not substitute other agents.

Inspect just enough context to propose self-contained briefs. Use the board's
`run` tool in a script of its own without a timeout. Let its approval card gate
all work. Specify dependencies explicitly, give each worker the least access
needed and use separate worktrees for parallel edits if the changes can start
from HEAD. For uncommitted inputs, keep the inherited checkout. A verifier
should inspect the same checkout as its builder. Never use another route to
start the workers if approval is declined. Summarize outcomes, tests, blockers
and any retained branches. Do not merge, push or discard changes unless asked.

Goal:

$ARGUMENTS
