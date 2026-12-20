# pi-kit

This repository contains pi-related integrations and skills.

```text
Pi agent
├─ skills/       ship · hansei · search · issue trackers · canvas
├─ prompts/      /hansei · /ship
└─ extensions/   swarm  → /swarm coordinator + @mention board + local web UI
                 threema → send + receive messages
                 terminal-host → Herdr or Rex skill when detected
```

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

Run every workspace test suite from the repository root:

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

- [`extensions/threema/`](./extensions/threema/) – Threema integration for pi
- [`extensions/swarm/`](./extensions/swarm/) – `/swarm <goal>` coordinates headless Pi, Claude Code, Codex, and Antigravity CLI workers on an `@mention` board. Native workers [auto-approve tools and run without Swarm isolation](./extensions/swarm/#mixed-swarms).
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
