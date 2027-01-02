# pi-kit

This repository contains pi-related integrations and skills.

```text
Pi agent
├─ skills/       ship · hansei · search · issue trackers · canvas
├─ prompts/      /hansei · /ship
└─ extensions/   swarm  → /swarm coordinator + @mention board + local web UI
                 threema → send notifications
                 terminal-host → Herdr or Rex skill when detected
```

## Pi Roam (opt in)

[Swarm for Pi Roam](./roam/swarm/) coordinates **Roam subagents** (default)
and [Pi CLI, Claude Code, Codex or Antigravity workers](./roam/swarm/#choosing-a-harness)
in one plan with bounded concurrency and optional Git worktrees.
Switch between the live dependency graph and a compact TUI, follow transcripts
and send `@worker` messages. CLI workers need Node.js and shell access and use
their own accounts. The Roam plugin is separate from the CLI `/swarm` extension;
installing pi-kit in normal Pi doesn't enable it.

1. In Roam's **Plugins → Add plugin**, select the local folder `roam/swarm/`
   in this checkout, not the repository root. Apply the change.
2. From the repository root, run `node roam/link.mjs` to preview the `/swarm`
   prompt link, then `node roam/link.mjs --apply` to create it.
3. In a Roam project, try `/swarm Review the current diff for regressions and missing tests`.
4. While the run is busy, use **Cmd/Ctrl+K** → [**`/swarm status`**](./roam/swarm/#controlling-a-swarm),
   **`/swarm ui`**, **`/swarm tui`** or **`/swarm stop`**. Palette actions don't wait for chat.

Add `--shared` to the link command to also share the five skills and the
`/ship` and `/hansei` prompts. This links individual resources into
`~/.config/pi/{skills,prompts}` on the current machine, not `~/.pi/agent/`.
It refuses conflicts. Use `node roam/link.mjs --remove --shared` to remove
matching links only. `/hansei` still analyzes **Pi CLI** logs, not Roam transcripts.
Swarm and its [tests](./roam/swarm/#development) have their own npm workspace
under `roam/`; they don't change the CLI's SDK or Node requirement.

[Claude Code Subscription](./roam/claude-code/) adds an optional Roam model
provider using the host's Claude Code Pro or Max login. Install its dependencies
in `roam/claude-code/`, add **that folder** in Plugins, then add the provider
in a private workspace. Anyone with access to it can spend the host's quota.

## Opt into the long-running work rules

[`context/AGENTS.global.md`](./context/AGENTS.global.md) holds short global
rules for long-running work: keep going through multi-item work without
waiting for "continue", take safe, reversible next steps instead of ending on
an offer, stop and ask on usage limits or paid credits, and send
Threema updates only when the `threema_send` tool is available. It is opt-in
and never installed by `pi install`. [`AGENTS.md`](./AGENTS.md) only adds facts
and check commands for working on pi-kit itself. To use the global rules with
no other global instructions, link the file as the active context file:

```sh
ln -s "$PWD/context/AGENTS.global.md" ~/.pi/agent/AGENTS.md
```

If you already have a global `AGENTS.md`, merge the text instead. Pi reads
through the symlink at startup, so edits in this repository take effect in new
sessions or after `/reload`.

## Verification

Run the CLI workspace, skill, link and scheduler tests from the repository root:

```sh
npm test
npm run verify
```

Both commands run the same real workspace verification. The repository has no
build artifacts, so it intentionally does not define a `build` script.

Check skill configuration without exposing any values:

```sh
node skills/doctor.mjs
```

## Contents

### Extensions

The extensions target Pi **1.1.0+** using the `@earendil-works` SDK packages.

- [`extensions/threema/`](./extensions/threema/) – outbound Threema notifications from pi
- [`extensions/swarm/`](./extensions/swarm/) – `/swarm <goal>`, or just asking for a swarm or team in words, coordinates headless Pi, Claude Code, Codex, and Antigravity CLI workers on an `@mention` board. Workers start without a confirmation unless you [ask to review the plan first](./extensions/swarm/#plan-approval). Native workers [auto-approve tools and run without Swarm isolation](./extensions/swarm/#mixed-swarms).
- [`extensions/terminal-host/`](./extensions/terminal-host/) – Ask “Open the backend logs in a pane to your right” or “Start a reviewer in the background.” Pi selects Herdr Core/App from `HC_TERMINAL_ID` or Rex from `REX_BLOCK`. With both or neither set, it adds no skill or prompt. Set `PI_TERMINAL_HOST=herdr` or `rex` to choose in a nested terminal, or `none` to disable it. See [remote limits and smoke tests](./extensions/terminal-host/README.md#manual-smoke-tests).

### Prompt aliases

Thin aliases under [`prompts/`](./prompts/) provide `/hansei` and `/ship`. Pass a task or request after the command. Bare `/ship` ships the
agent's complete current change, including relevant new files, excludes and
cleans up agent-created temporary files, and verifies a clean working tree.
Dotenv files (`.env` and variants), credential files, private keys, and other
secrets must never be committed or pushed, even if already tracked or staged.
Unrelated user work and local sensitive files are preserved; if they prevent
a clean tree, the agent asks how to proceed. An optional request narrows the
shipping scope or selects a CI/verification-only task. The aliases load their
respective skills; the skills own the workflow and safety rules.
Run `/reload` after updating templates in an active session.

### Skills

Plain skills under [`skills/`](./skills/) — each is a `SKILL.md` plus, where
useful, a zero-dependency Node script the agent runs from the shell:

- [`skills/hansei/`](./skills/hansei/) – reflect on your own agent sessions: counts nudges, rubber-stamp approvals, corrections, repeats, tool errors, and cost per project from local Pi session logs, and compares before vs after a workflow change (`hansei.mjs`, read-only, redacted output)
- [`skills/cloudwatch-logs/`](./skills/cloudwatch-logs/) – look up AWS CloudWatch Logs and run Logs Insights queries directly with an installed, pre-authenticated AWS CLI; no additional credentials or scripts
- [`skills/ship/`](./skills/ship/) – push, wait for every GitHub Actions run on the commit, diagnose failures from the lines before `##[error]`, and verify the deployed effect at the live URL (`ship.mjs ci|verify`, needs an authenticated `gh` CLI)
- [`skills/tldraw-offline/`](./skills/tldraw-offline/) – inspect, edit, lint, and script open tldraw Desktop canvases through the local agent API (`tq.mjs` handles per-launch discovery and authentication)
- [`skills/decisions/`](./skills/decisions/) – text/image probabilities, choices, and scores via TypeSafe JEV or OpenAI Decisions, plus experimental JEV bounding boxes (`decisions.mjs jev|openai`, needs the selected provider's `TYPESAFE_API_KEY` or `OPENAI_API_KEY`; uses native request/response schemas)

New skills start from [`skills/TEMPLATE.md`](./skills/TEMPLATE.md): diagram
first, one page of prose, one script and focused test when code is needed, and
no runtime dependencies.

## Documentation

For installation, configuration, usage, and troubleshooting of the Threema
integration, see [`extensions/threema/README.md`](./extensions/threema/README.md).
