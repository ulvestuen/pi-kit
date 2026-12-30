# Swarm

Coordinate **Pi Roam subagents, Pi CLI, Claude Code, Codex and Antigravity** in
the same plan. Follow reports on a live board and optionally isolate changes in
Git worktrees. Ask to review the plan first if you want to approve it. No second
Swarm server or [Pi CLI extension](../../extensions/swarm/) is required.

## Install

Use a local checkout on the machine running Pi Roam. Tested with Roam 1.12.0.

1. In **Plugins → Add plugin**, add the absolute path to `roam/swarm/` in
   pi-kit. Alternatively, from the repository root with the Roam CLI on PATH,
   run `pi-roam plugin install "$PWD/roam/swarm"`. Apply pending changes from
   Plugins. The plugin imports the running host's API; no build is required.
2. Enable **Code mode** for the session, **Subagents** for Roam workers and
   **bash** for CLI workers or worktrees. You can ask the main agent to use
   Swarm without a slash command.
3. Optional: from the repository root, run `node roam/link.mjs --apply` for
   `/swarm`. This is a Roam **prompt template**, not a global Pi CLI command.
   Enable Home folder templates and link it on the machine the session works
   on. The link points into this checkout. Preview without `--apply`; undo with
   `node roam/link.mjs --remove`. To remove the plugin too, remove its source
   in Plugins after finishing any work and saving any reports you need.

Try a read-only task first:

```text
/swarm Review the request parser and its tests independently, then reconcile the findings.
```

## Choosing a harness

Name the harnesses in your request, or set `harness` per worker in `run`:

```text
/swarm Have Pi CLI inspect the parser, Claude Code write tests, Codex review those tests, and Antigravity summarize the review.
```

| `harness` | Worker | Model when omitted | Executable override |
| --- | --- | --- | --- |
| `roam` or omitted | Built-in Roam subagent | Coordinator's model | — |
| `pi` | Pi CLI | Pi CLI default | `SWARM_PI_BIN` |
| `claude` | Claude Code | Claude Code default | `SWARM_CLAUDE_BIN` |
| `codex` | Codex CLI | Codex default | `SWARM_CODEX_BIN` |
| `agy` | Antigravity CLI | Antigravity default | `SWARM_AGY_BIN` |

Install and sign in to the CLIs you need on the **session machine** (including
remote sessions). The commands `pi`, `claude`, `codex` and `agy` must be on its
bash `PATH`, or set the corresponding environment variable to one absolute
executable path. No CLI is run to check availability before the run. There is
no fallback to another harness. For a CLI, `model` is an optional string (Pi:
`provider/model`; others: a native model ID or alias). Optional `effort` goes to
Pi's `--thinking`, Codex's `model_reasoning_effort`, or `--effort` for Claude
Code and Antigravity. Use values supported by your CLI and model.

**CLI workers require `access: "shell"` and fresh context.** They run through
Roam's bash tool. Once launched, their own sign-in, quota, settings and tools
apply, not Roam's model budget or subagent allowlists. Pi runs in print mode,
Claude Code and Antigravity in accept-edits mode, Codex in workspace-write mode.
Antigravity needs [stream-json input and output](https://antigravity.google/docs/cli/headless/).
No blanket permission bypass is requested. A CLI may run commands or access files
outside the checkout. A read-only brief is not a restriction; use Roam `read`
when you need the tool allowlist. Only use trusted projects and inputs.

Each CLI gets one non-interactive turn (up to an hour) with the goal, brief,
checkout instructions and direct predecessors' reports on stdin. Its final
`done` or `blocked` report goes on the board. Failed commands, truncated output
or invalid reports fail the worker. CLIs have no Roam subagent tab, chat fork,
board tools or interactive follow-up. Board notes don't go into CLI prompts.

## Running a plan

Workers start at once by default. To check the plan first, say so in your
request, in any wording, and the coordinator passes `review: true`:

```text
/swarm Add parser tests and docs. Let me approve the plan before you start.
```

The coordinator decides from your wording; asking for a code review does not
count. If it matters that nothing starts unseen, ask explicitly.

A `run` with `review: true` raises an approval request. Open **Review swarm** to see each brief,
harness, access level, model, effort, context, checkout and dependencies. A session Editor or
Admin can start or decline. If a brief needs changing, decline, describe the
change and ask for a new plan to review. No worker, board or Git operation starts through
such a `run` before approval. This gate doesn't change the permission to use other
Roam tools outside Swarm.

When the run starts, Swarm creates a board **in the session** and asks Roam to open it.
The board shows progress, reports, branches, folders and notes. Participants
can post; viewers can read. Notes don't wake workers. Use Roam's subagent tabs
to watch, message or stop built-in Roam workers, named `sw-<run>-<name>`.
The coordinator waits for the run; workers should give a `blocked` report if
they need a decision rather than waiting for the coordinator to reply.

For example, the main agent can call this in Code Mode:

```js
return await tools.ulvestuen__swarm__board__run({
  goal: "Add parser tests and review them against the spec",
  maxActive: 2,
  workers: [
    { name: "spec", access: "read", brief: "Identify required edge cases in the spec." },
    { name: "tests", access: "edit", workspace: "worktree", brief: "Write parser tests." },
    { name: "verify", harness: "codex", access: "shell", after: ["spec", "tests"], workspace: "@tests",
      brief: "Run the tests in the writer's checkout. Compare against the spec report." },
  ],
});
```

- `run` is main-only. `read({ board })` returns the plan and log;
  `post({ board, text })` adds a note (up to 64 per board). Discover all three
  with `api("ulvestuen__swarm__board")`. Boards persist through Roam's things
  store. The board ID comes from `run`, the worker's brief or the session's things.
- One to eight workers per run; `maxActive` is 1–4 (default 2), not a session-wide
  budget. Duplicate names, missing dependencies and cycles are rejected before
  anything starts. Each worker starts once, only after **all** its `after` dependencies
  succeed. Their structured reports are included in its brief. A failure or a
  `blocked` reply skips downstream tasks, not independent branches. The final
  status is `done`, `incomplete` or `declined`.
- Roam workers default to fresh context and the coordinator's model. `fork`
  includes the prior conversation, up to before this turn. An explicit `model`
  uses Roam's `{ provider, model, thinking }` (the provider is a Roam provider ID).
- For Roam, `read` requests file reading; `edit` also requests write and edit; `shell`
  also requests bash, which can execute arbitrary commands. Roam's enabled
  tools and policies still apply. All profiles include the board, native
  coordination and a structured `reply`. These are **not sandboxes**.
- Stopping the main conversation is not a group stop. Already-started subagents
  can continue. The scheduler doesn't replay interrupted work automatically;
  inspect the native tabs, board and Git before starting another run. The board
  reflects the last events the coordinator recorded, not subsequent manual edits.

## Working directories

`inherit` (default) sees the session's checkout, including uncommitted changes.
Swarm allows concurrent readers but serializes a writer with all other workers
on the same checkout **within one run**. Separate runs or manual changes aren't locked.

`worktree` requires Git, a POSIX shell, permission for the coordinator to use
bash and a writable parent of the repo on the session machine. It creates a
sibling `<repo>.swarm-<run>-<name>` on branch `swarm/<run>/<name>` from the
commit at `HEAD` when the first worktree is requested. Each new worktree in
that run starts from that same commit, not from other workers' uncommitted files.
Use `workspace: "@tests"` with `after: ["tests"]` to continue in that worker's
worktree. A checkout error fails that worker; there is no fallback to editing
in the original folder.

Swarm never automatically commits, merges, pushes, deletes branches or removes
worktrees. Review `git worktree list`, `git -C <folder> status` and the diff in
each checkout. Uncommitted files live in the checkout, not on its branch.
Integrate and clean up deliberately after checking the work.

## Development

The **separate** npm workspace and lockfile live one level up, in `roam/`, to
keep the Roam SDK outside the plugin source directory and the CLI workspace.
From the repository root with **Node 26.15.1+** and npm:

```sh
cd roam
npm ci --ignore-scripts
npm run check       # TypeScript and pi-roam plugin check
npm test            # scheduler, migration, isolated Roam server, scripted models, fake CLIs and temporary Git repo
npm run test:page   # real browser; set CHROMIUM_BIN if Chrome/Chromium isn't found
```

The repository's usual `npm test` on Node 22.19+ includes the dependency-free
scheduler and link tests without installing the Roam SDK. No tests use a live
model provider or the user's running Pi.
