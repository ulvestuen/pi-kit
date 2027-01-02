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

## Controlling a swarm

In a Coding session press **Cmd/Ctrl+K** and search for one of these commands.
They work **while the coordinator is busy** and do not call a model. You can
also use **+ → Swarm status** beside the session tabs.

| Search in the command palette | Action |
| --- | --- |
| `/swarm ui` | Open the graphical dependency graph. Select a worker for its brief, checkout, live transcript and reports. |
| `/swarm tui` | Open the same board in a compact, terminal-style pane. No second service or terminal process. |
| `/swarm status` | List the session's boards, phases and active worker counts. |
| `/swarm stop` | Choose a running board and confirm stopping **all** its workers. |

If several boards exist, pick one by name. Switching between **Dashboard** and
**TUI** in the pane doesn't restart the run or change another reader's layout.
The two views follow the same persisted plan, messages, timers and reports.

With the optional template, the same four phrases in **chat** ask the agent
to operate the latest swarm (or append a board ID), e.g. `/swarm status` for
a short summary in the conversation. Roam 1.12 expands prompt templates into
ordinary messages, **not** out-of-band commands: the agent may not receive one
until the current tool call returns. Use the board or palette to stop a busy run.

### Messages and wakeups

- **Post note** is for participants and above. Notes, even those containing
  `@mentions`, reports and tool output never launch workers.
- **Send message** is available to editors during a run. Start with `@name`,
  multiple recipients (`@writer @reviewer`), or `@all`, then your message.
  For example, `@reviewer check the empty input too`. Everyone who can read
  the board can see the message and whether each worker picked it up.
- A waiting worker receives the message with its first assignment. For a
  busy worker, messages are batched for the next turn, never injected into a
  running command. A finished worker can wake while the swarm is still live.
  A follow-up uses the same brief, harness, access, model and checkout, plus
  the last report and new messages. It's a new invocation, not a resumed CLI
  session. Existing automatic handoffs are not replayed retroactively.
- A run accepts at most **eight addressed worker turns** in total. A message
  to three workers uses three of those slots. Follow-ups can consume additional
  quota; the concurrency, checkout locks and dependency gates still apply.
  Once the queue drains the run closes. New work needs a new plan.
- **Stop swarm** asks Roam to abort this run's active CLI/Git calls and native
  worker conversations and skips queued work. Check the board for **Stopped**.
  Reports, worktrees and changes already made are retained. This isn't rollback
  and cannot retract external actions or guarantee termination of detached jobs.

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
remote sessions). Put `node` (Node.js 22.19+ recommended) and the chosen CLI
commands on its bash `PATH`. For any CLI you can instead set the corresponding
environment variable to one absolute executable path. No CLI is run to check
availability before the run. There is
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

Each CLI turn is non-interactive (up to an hour). It gets the goal, brief,
checkout instructions, direct predecessors' reports and any addressed input
on stdin. Its final `done` or `blocked` report goes on the board. Failed
commands, incomplete streams, truncated output or invalid reports fail the
worker. CLIs have no Roam subagent tab, chat fork or board tools.

**What is shared:** the board stores a bounded transcript of the latest turn
(up to 6,000 characters per worker) and a separate log of reports and notes.
A Node.js filter on the session machine reads Pi JSON, Claude and Antigravity
stream-json or Codex JSON events. It limits progress to 24 KB per turn before
Roam's bash tool captures it. Only assistant text and tool labels are shown,
not raw events, reasoning blocks, command arguments, tool results or CLI stderr.
Roam workers use their conversation's assistant entries and partial generation.
Assistant prose and reports can still contain sensitive data. Don't put secrets
in briefs, messages or reports. Enabling streaming isn't a privacy boundary.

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
Viewers can read it. Roam's own subagent tabs remain available for native
workers, named `sw-<run>-<name>` (follow-ups add `~<message number>`).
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

- Discover the tools with `api("ulvestuen__swarm__board")`. `run`,
  `open({ board, mode })` and `stop({ board })` are main-only. `status({})`
  returns the newest session board's roster and queue; `status({ board })`
  selects an explicit board. `read({ board })` returns the plan and log;
  `post({ board, text })` adds a note (up to 64 per board). Get the ID from
  `run`, a worker's brief or the session's things.
- One to eight workers per run; `maxActive` is 1–4 (default 2), not a session-wide
  budget. Duplicate names, missing dependencies and cycles are rejected before
  anything starts. Each worker starts only after **all** its `after` dependencies
  succeed. Their structured reports are included in its brief. A failure or a
  `blocked` reply skips downstream tasks, not independent branches. The final
  status is `done`, `incomplete`, `stopped` or `declined`.
- Roam workers default to fresh context and the coordinator's model. `fork`
  includes the prior conversation, up to before this turn. An explicit `model`
  uses Roam's `{ provider, model, thinking }` (the provider is a Roam provider ID).
- For Roam, `read` requests file reading; `edit` also requests write and edit; `shell`
  also requests bash, which can execute arbitrary commands. Roam's enabled
  tools and policies still apply. All profiles include the board, native
  coordination and a structured `reply`. These are **not sandboxes**.
- Use the board's group stop rather than interrupting the main conversation.
  After a crash, check native tabs, CLI processes and Git. Boards persist through
  Roam's things store, but interrupted runs are not automatically replayed. Old
  boards lacking live data open as **Not live**, with plans and reports intact.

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
