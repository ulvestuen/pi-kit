# Terminal host

Ask Pi to “Run the tests in a separate terminal and monitor them”, “Move the
logs into another tab” or “Restore focus to your own pane.” With pi-kit loaded,
Pi selects one terminal skill automatically. You don't need to name the host.

| Pi's environment | Skill | What it uses |
| --- | --- | --- |
| `HC_TERMINAL_ID` only | [terminal-herdr](./skills/terminal-herdr/SKILL.md) | `hc` for persistent terminals, processes and agents; `herdr-app` for visible spaces, tabs and panes when reachable |
| `REX_BLOCK` only | [terminal-rex](./skills/terminal-rex/SKILL.md) | Superlogical's `rex` for sessions, windows, blocks and processes |
| Both or neither | None | No extra skill or prompt section |

## Choose or disable a host

Detection reads only Pi's process environment. Blank values count as absent.
`TERM_PROGRAM` can say `ghostty` inside Herdr and plays no part in selection.
Headless Swarm workers (`PI_SWARM_ROLE=worker`) skip automatic detection:
the coordinator's inherited terminal ID doesn't belong to the worker.

`PI_TERMINAL_HOST` takes precedence, even in workers. Use lowercase `herdr` or
`rex` to choose a host in a nested environment, or `none` to disable it. Any
other nonblank value also disables selection. Unset it to return to automatic
detection. For example, in a POSIX shell:

```sh
PI_TERMINAL_HOST=rex pi
PI_TERMINAL_HOST=none pi
```

In PowerShell, set `$env:PI_TERMINAL_HOST = 'herdr'` before starting `pi` and
remove it with `Remove-Item Env:PI_TERMINAL_HOST` afterwards. Restart Pi after
changing the parent shell's environment. `/reload` reads the environment of
the already running Pi process.

Selection does not create an ID or grant access. On Linux, macOS, native
Windows and WSL, the relevant CLI and server must be accessible **from Pi's
environment**. SSH, containers and WSL can drop an ID or carry it across a
boundary without the matching executable, socket or desktop. Pi checks these
on demand. Core can still manage terminals without the Herdr desktop. Rex
client actions may require an open app and Remote Control permission.

## How it loads

At startup and `/reload`, [the extension](./index.ts) calls the pure
[detector](./detect.ts) once. Without a host it registers no handlers. Otherwise
`resources_discover` contributes one absolute `SKILL.md` path and
`before_agent_start` sets one `terminal_host` prompt section using the same
selection. The section names the variable, never its value. The package loads
this extension before Threema so its section is present when Threema renders
the prompt.

Both skills live outside the package's global `skills/` directory. Pi advertises
only the selected skill's metadata and reads its instructions on demand. The
skills guide Pi through the installed CLIs and their version-specific help.
The extension registers no tools and runs no commands at startup.

## Manual smoke tests

With pi-kit installed, start `pi` normally. To try just this extension from a
checkout instead, run `pi -e ./extensions/terminal-host` from the repository
root. With skill commands enabled, type `/skill:terminal-` without submitting
to inspect completions. Repeat after `/reload`; expect the same list, with
no duplicate or missing unrelated skills.

1. In Herdr App or standalone Core, expect only `terminal-herdr`. Ask “Which
   terminal am I in? Inspect only.” Compare with `hc ls --json`. In the app,
   compare Pi's pane with `herdr-app ls`. With Core alone, ask about the layout
   and check that Pi reports the unavailable desktop without opening it.
2. In Rex, expect only `terminal-rex`. Ask “Which block is yours and which is
   focused? Don't change anything.” Compare with `rex whoami --json` and
   `rex session inspect --json`.
3. In a disposable desktop workspace, try “Open a shell to your right without
   changing focus.” Check the new pane's position and the original focus.
4. In a regular terminal, with both IDs inherited, or with `PI_TERMINAL_HOST=none`,
   expect neither skill. Try an explicit host without its ID and confirm that
   only its skill appears. Pi should ask before guessing a pane.

## Add another host

Extend the override and identifier checks in `detect.ts`, keeping ambiguous
matches inactive. Add a short section to `context` in `index.ts` and a
`skills/terminal-<host>/SKILL.md` here, outside global discovery. Extend the
detection matrix and Pi lifecycle tests in `test.ts`.

Run `npm test -w pi-terminal-host` for focused checks or `npm test` for all
workspaces. The tests use an isolated Pi session without calling a model or
host CLI.
