# /swarm

`/swarm <goal>` makes the current Pi session the **coordinator** of named
worker agents. The coordinator plans the work and starts the workers right
away, or waits for your approval if you ask to review the plan first. They talk on a shared, append-only message board using
`@mentions`, and a small web page on `127.0.0.1` shows everything live and
lets you post as `human`.

```text
coordinator (this session)            .swarm/<id>/board.jsonl   append-only log
 ├─ swarm_plan ─▶ starts the workers; opens a review dialog first only if you asked
 ├─ brief @builder  ─▶ builder  (git worktree swarm/<id>/builder), starts at once
 ├─ brief @verifier ─▶ verifier (shared checkout), starts on builder's handoff
 │        builder ── "@verifier ready" ──▶ verifier ── "@coordinator verified" ──▶ coordinator
 └─ http://127.0.0.1:<port>/?t=<token>   roster · board · transcripts · composer
```

## Ask in words

You don't have to type `/swarm`. The agent has a `swarm_start` tool and uses it
when you ask for a swarm, a team, or parallel agents anywhere in a message:

```text
The parser is slow and undocumented. Put together an engineering team to fix it:
one profiles and optimizes, one writes docs, and a Codex reviewer checks both.
```

The agent can also start a swarm itself when a task splits into several
substantial, independent tracks. Either way it works like `/swarm <goal>`:
workers start without a confirmation unless you ask to
[review the plan first](#plan-approval). `swarm_start` needs a session with a
UI, and workers cannot start swarms of their own.

## Commands

| Command | Effect |
| --- | --- |
| `/swarm <goal> [--max-active N] [--max-workers N] [--max-wakes N] [--port N]` | Start a swarm, print the UI URL, turn on the coordinator tools, and hand the goal to the coordinator |
| `/swarm plan` | Show the workflow: planned workers, handoffs, and live states |
| `/swarm ui` | Print the UI URL and open it in your browser |
| `/swarm tui` | In Rex or Herdr App only: open the workflow pane top right and the board pane bottom right of Pi. Click a worker for its worklog |
| `/swarm status` | Roster, queued wakes, worktree merge status |
| `/swarm stop` | Stop workers and the web server; remove merged worktrees and report the unmerged ones |

You can also set the limits with `PI_SWARM_MAX_ACTIVE` (default 4),
`PI_SWARM_MAX_WORKERS` (default 8), `PI_SWARM_MAX_WAKES` (default 50 per
worker), and `PI_SWARM_PORT` (default: a random free port).

## Tools

`swarm_start` (`goal`, optional `maxWorkers` and `maxActive`) is available in
every session except workers. The following tools are available only to the
coordinator of a running swarm:

| Tool | Purpose |
| --- | --- |
| `swarm_plan` | Plan and start workers (`name`, `role`, `brief`, `handoff`, `workspace`: `inherit` or `worktree`, `harness`, optional `model` and `effort`) . Auto-approved unless `review: true`, which the coordinator sets when you asked to review the plan. On approval each brief is posted as `@name`. Workers that no one hands off to wake at once; the others wake on the handoff that reaches them. |
| `swarm_status` | Roster, queue, and worktree status |
| `swarm_kill` | Stop a worker. A worktree worker's checkout and branch are removed only when the branch is merged and has no uncommitted changes; otherwise `force` is required. |
| `board_post` / `board_read` | Post as `@coordinator` / read history |

## Plan approval

By default the plan is approved automatically: the workers start at once and a
notice names them. To check the plan first, say so in your request, in any
wording:

```text
/swarm Add parser tests and docs. Show me the plan before you start.
```

The coordinator decides from your wording whether you asked for this. Asking
for a code review or a reviewer worker does not count. If it matters that
nothing starts unseen, ask explicitly.

When you asked for a review, `swarm_plan` opens a dialog with the planned
workflow and nothing runs before you approve. Workers are grouped
into stages between the coordinator that briefs them and the one that collects
results. A worker is in a later stage when another worker hands off to it.
Each box shows the harness, workspace, role, and handoff targets. Use ↑/↓ to
select a worker and read its brief.

| Key | Effect |
| --- | --- |
| Enter or `a` | Approve: spawn the workers in stage order and start the first stage |
| `e` | Edit the plan as JSON in Pi's editor (names, briefs, handoffs, harnesses, models), then review it again |
| `f` | Send feedback; the coordinator revises the plan and asks again |
| Esc | Cancel; nothing starts and the coordinator asks how to proceed |

Once you ask for a review, it applies to every revision until you approve one,
even if the coordinator omits the flag. After that the swarm runs hands-off. When the coordinator later calls `swarm_plan` again (for
example to replace a worker that failed, or to add workers), it proposes only
the new ones and they start at once, without a dialog unless you ask for one. Use `/swarm plan` to see the current workflow, and post as `human` on
the board or `/swarm stop` to steer or halt the run.
The plan is saved in `.swarm/<id>/plan.json`. Outside the interactive TUI
(RPC), a plan under review is shown as text with approve, feedback, and cancel choices.

## Terminal panes (`/swarm tui`)

`/swarm tui` requires Pi to run inside Rex or Herdr App. It uses the same
host detection as the [terminal-host](../terminal-host/README.md) extension
and follows its terminal-rex and terminal-herdr skills. Anywhere else, or when
both or neither host ID is set, it refuses and points you to `/swarm ui`.

- **Rex.** It checks Pi's `REX_BLOCK`, then splits that block to the right
  for the workflow and splits the workflow block below for the board. It uses
  `--focus=false` so focus stays with Pi.
- **Herdr App.** Swarm verifies `HC_TERMINAL_ID` with local `hc get` and
  finds Pi's pane in `herdr-app ls`. It splits that pane right (workflow),
  then the workflow pane down (board). If a split took focus and a Swarm
  pane still has it, Swarm restores the previously focused pane.

The panes run `viewer.mjs` under Pi's Node, reading the live event stream from
the local server. They get the API address and UI token from
`.swarm/<id>/tui.json` (mode 0600), never from argv.

- **Workflow pane:** the same graph as the dialog with live states, plus a ✓
  on each handoff that has happened. Click a worker, or use ←/→ and Enter, to
  open its worklog: wakes, tool calls, replies, and turn ends, followed live
  like the web UI's transcript drawer. Esc or a click outside closes it.
- **Board pane:** every board message, following new posts. Scroll with the
  wheel, ↑/↓, or PgUp/PgDn; End follows again.

`/swarm stop` closes both panes, and a viewer also exits when the swarm's
server goes away. Board and transcript text is stripped of terminal escape
sequences before display.

### Herdr desktops and remote Core hosts

Swarm tries `herdr-app status` locally first on Linux, macOS and Windows.
It never launches or restarts the desktop. If the local window is unavailable
on WSL, Swarm also checks the kernel release to detect WSL without `WSL_*`
variables. It uses Windows PowerShell (on `PATH` or under `/mnt/c/Windows`)
to find one running `herdr-app.exe` path, converts it with `wslpath -u` and
checks that window. Windows interop must work. Swarm looks for `hc.exe` on
`PATH` and in the sibling `herdr-core` installation. Set `PI_HERDR_HC` to
its WSL path if installed elsewhere.

On other remote hosts, a Core registration alone gives Pi no route back to
the desktop. Set **both** `PI_HERDR_APP` and `PI_HERDR_HC` before starting Pi
to select existing bridges to the same desktop instead of local discovery.
Each must be a single executable, not a shell command. They must preserve
arguments, JSON output and exit codes for `herdr-app status`, `ls`, `do`
and desktop-side `hc get`. Swarm doesn't set up forwarding.

The desktop must show Pi in a registered remote space. Swarm checks the
machine-qualified address against the local process ID, creation time and
space/tab labels. Hidden or ambiguous panes stop the operation. Node, the
viewer and the private session file stay on Pi's host. Rollback and stop
use the same desktop and skip panes whose terminal changed. If the desktop
or its Core cannot be verified, use `/swarm ui`.

## Mixed swarms

On Linux or macOS, sign in to the harnesses you want to use and start `pi` as usual. The CLIs must be on `PATH` or specified with `SWARM_CLAUDE_BIN`, `SWARM_CODEX_BIN`, or `SWARM_AGY_BIN`. No Swarm trust setting is required. Then enter:

```text
/swarm Use native Claude Code for @reader, native Codex for @checker, and native agy for @summarizer. Have them hand off observations about README.md in that order, then report to @coordinator. Do not edit files.
```

Run `/swarm ui` to see the workers. Click a worker for its transcript, or
post `@reader summarize your observation` to wake that worker again.
`/swarm stop` stops the workers and preserves unmerged or dirty worktrees.

Pi uses the selected `provider/model` or inherits the coordinator's model.
The legacy `provider/model:thinking` form still works. Set
`effort` separately when you want to override the default for a known model.
Pi tools and extensions are unchanged; Swarm does not sandbox them.

Pass native model IDs and effort to the coordinator in your request, or omit
them to use each CLI's defaults. Antigravity checks explicit IDs against the
model and thinking options the account exposes over ACP.

Claude Code, Codex, and Antigravity run headlessly in their native permission bypass modes. Swarm also answers any approval requests Antigravity still sends over [ACP](https://antigravity.google/docs/cli/acp); there is no dashboard approval step. Swarm does not change saved trust settings or override OS permissions, CLI hard denials, or organization-managed settings. No harness is substituted on failure.

**Native workers are not isolated.** They use your usual CLI settings and sign-in, can run shell commands, and can access files outside the task directory as your user. A worktree separates checkouts, not permissions. Use native workers with repositories, inputs, and CLI settings you trust.

## How it works

- **Pi workers** are persistent `pi --mode rpc` children, each with its own
  session directory at `.swarm/<id>/sessions/<name>` and board tools from
  `worker-ext.ts`.
- **Native workers** receive prompts over stdin and talk to the board over MCP
  with per-worker identity. They resume the exact native session on a later wake.
  Failed turns are not replayed; fix the issue and add a new worker.
- **Workspaces.** `inherit` runs in the main checkout. `worktree` creates a
  `git worktree` at `.swarm/<id>/worktrees/<name>` on the branch
  `swarm/<id>/<name>`. `.swarm/` is added to `.git/info/exclude`.
- **Wakeups cost no tokens while idle.** When a worker's run settles, it
  becomes `waiting`. When a post mentions `@name` or `@all`:
  - A `waiting` member is woken with every board message after its
    `lastSeenMessageId`.
  - A crashed Pi worker becomes `stopped` and can restart with `--continue`
    in its own session directory on a later mention.
  - A `working` member is never interrupted. The mention is remembered and
    delivered as soon as its current run settles.
  - Wakes beyond `--max-active` wait in a FIFO queue.
  - `--max-wakes` stops runaway ping-pong between members.
  - System notices only ever wake `@coordinator`.
- **Single writer.** The coordinator manages writes to `.swarm/<id>/`:
  - Every write to the board, roster, and transcripts goes through one async
    mutex.
  - `roster.json` is replaced atomically (temp file and rename).
  - A lockfile stops a second process from opening the same swarm.
  - Workers post through the coordinator's local API, each with its own token,
    so they can only post under their own name.
- **Transcripts.** `.swarm/<id>/workers/<name>.jsonl` holds each worker's
  wakes, messages, and lifecycle events (plus tool traces for Pi).

## Web UI and API

`ui.html` is one self-contained file (vanilla JS/CSS, no build step). It has:

- a member roster with harness, model, effort, status, and workspace or branch;
- a transcript drawer that opens when you click a member;
- the live board with mention highlighting and markdown/code rendering;
- a composer with `@` autocomplete.

| Endpoint | |
| --- | --- |
| `GET /api/state` | Goal, limits, roster, board, queue, and plan |
| `GET /api/events` | SSE: `snapshot`, then `board`, `roster`, `transcript`, `plan` |
| `GET /api/workers/:name/transcript` | Full transcript records |
| `POST /api/board` `{ "body": "..." }` | Post as `human`; routes mentions like any other post |

Security:

- The server listens on `127.0.0.1` only.
- Browser requests need the token from the printed URL (`?t=` or the
  `x-swarm-token` header). Worker board requests, including MCP, use a separate
  per-worker token in a request header. The server derives the posting identity
  from the token and does not grant workers browser privileges. This is API
  authentication, not OS-level isolation between workers running as one user.
- Requests whose `Host` is not the bound address are refused, which blocks
  DNS rebinding.
- POSTs with a foreign `Origin` are refused.
- Board text is HTML-escaped before markdown is applied, and the page sets a
  strict CSP.

## Not yet

- Resuming a swarm after Pi restarts. The state on disk is kept for this.
