// `/swarm tui`: put the workflow viewer in a pane to the right of Pi and the board below it, in Rex or Herdr App.
// Host detection is the terminal-host extension's detector (one host or none), and the CLI steps follow the
// terminal-rex and terminal-herdr skills: anchor on Pi's own verified block or terminal, never on the focused pane;
// preserve focus; close only the panes this module created.

import { basename } from "node:path";

import { detectTerminalHost } from "../terminal-host/detect.ts";
import { focusedPane, herdrPanes, herdrTarget } from "../terminal-host/herdr.ts";

export type Exec = (command: string, args: string[]) => Promise<{ stdout: string; stderr: string; code: number }>;
export type Host = "rex" | "herdr";

export type SwarmPanes =
  | { host: "rex"; ids: string[] }
  | { host: "herdr"; app: string; created: Map<string, string> };

export interface ViewerCommand {
  workflow: string[];
  board: string[];
}

/** Why `/swarm tui` cannot run here, or the host to use. */
export function tuiHost(env: NodeJS.ProcessEnv): { host: Host } | { error: string } {
  const host = detectTerminalHost(env);
  if (!host) return { error: "/swarm tui needs Pi running in exactly one of Rex (REX_BLOCK) or Herdr App (HC_TERMINAL_ID). Use /swarm ui for the web view." };
  if (host === "rex" && !env.REX_BLOCK?.trim()) return { error: "/swarm tui: PI_TERMINAL_HOST=rex is set, but REX_BLOCK is missing, so Pi's block is unknown." };
  if (host === "herdr" && !env.HC_TERMINAL_ID?.trim()) return { error: "/swarm tui: PI_TERMINAL_HOST=herdr is set, but HC_TERMINAL_ID is missing, so Pi's terminal is unknown." };
  return { host };
}

/** The viewer runs under Node directly (absolute path), so a pane's login shell needs no Node on PATH. */
export function viewerCommand(viewer: string, sessionFile: string, execPath = process.execPath): ViewerCommand {
  const node = /^node(\.exe)?$/i.test(basename(execPath)) ? execPath : "node";
  return { workflow: [node, viewer, "workflow", sessionFile], board: [node, viewer, "board", sessionFile] };
}

function parseJson(text: string, what: string): any {
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(`${what} did not return JSON: ${text.trim().slice(0, 200)}`);
  }
}

async function run(exec: Exec, command: string, args: string[], what: string): Promise<string> {
  const result = await exec(command, args);
  if (result.code !== 0) {
    const detail = (result.stderr || result.stdout).trim().split("\n").slice(-2).join(" ");
    throw new Error(`${what} failed${detail ? `: ${detail}` : ` (exit ${result.code})`}`);
  }
  return result.stdout;
}

async function openRex(exec: Exec, env: NodeJS.ProcessEnv, cmd: ViewerCommand): Promise<SwarmPanes> {
  const self = env.REX_BLOCK!.trim();
  // Verify the anchor is a live block (terminal-rex: never fall back to focus).
  await run(exec, "rex", ["block", "inspect", self, "--json"], `rex block inspect ${self}`);
  const split = async (anchor: string, direction: string, ratio: number, label: string, argv: string[]) => {
    const out = await run(exec, "rex", ["split", "-b", anchor, `--split=${direction}`, "--ratio", String(ratio), "--label", label, "--focus=false", "--shell=none", "--json", "--", ...argv], `rex split (${label})`);
    const id = parseJson(out, "rex split").block_ids?.[0];
    if (typeof id !== "string") throw new Error(`rex split (${label}) returned no block ID`);
    return id;
  };
  const workflow = await split(self, "right", 45, "swarm workflow", cmd.workflow);
  try {
    const board = await split(workflow, "below", 50, "swarm board", cmd.board);
    return { host: "rex", ids: [workflow, board] };
  } catch (error) {
    await exec("rex", ["block", "close", workflow]).catch(() => undefined);
    throw error;
  }
}

async function openHerdr(exec: Exec, env: NodeJS.ProcessEnv, cmd: ViewerCommand, kernel?: string): Promise<SwarmPanes> {
  const cli = run.bind(null, exec);
  const { app, focus, pane, existing } = await herdrTarget(cli, env, kernel).catch(error => {
    throw new Error(`${error.message}. Use /swarm ui for the web view.`);
  });
  const herdr = async (command: string, args: Record<string, unknown>, what: string) => {
    const out = await cli(app, ["do", command, JSON.stringify(args)], what);
    const data = out.trim() ? parseJson(out, `herdr-app do ${command}`) : {};
    if (data?.error) throw new Error(`${what} failed: ${data.error}`);
    return data;
  };
  const created = new Map<string, string>();
  const panes: SwarmPanes = { host: "herdr", app, created };
  const split = async (anchor: string, direction: string, viewer: keyof ViewerCommand) => {
    const result = await herdr("pane.split", { pane: anchor, direction, argv: cmd[viewer] }, `pane.split (swarm ${viewer})`);
    const { pane, terminal } = result;
    if (typeof pane !== "string" || !pane.trim() || existing.has(pane) || created.has(pane) || typeof terminal !== "string" || !terminal.trim()) {
      throw new Error("pane.split did not return a new pane and terminal");
    }
    created.set(pane, terminal);
    return pane;
  };
  try {
    const workflow = await split(pane, "right", "workflow");
    const board = await split(workflow, "down", "board");
    await herdr("pane.rename", { pane: workflow, name: "swarm workflow" }, "pane.rename").catch(() => undefined);
    await herdr("pane.rename", { pane: board, name: "swarm board" }, "pane.rename").catch(() => undefined);
    return panes;
  } finally {
    const current = await focusedPane(cli, app).catch(() => undefined);
    if (focus && current && created.has(current)) await herdr("pane.focus", { pane: focus }, "restoring focus").catch(() => undefined);
    if (created.size === 1) await closePanes(panes, exec);
  }
}

export function openPanes(host: Host, exec: Exec, env: NodeJS.ProcessEnv, cmd: ViewerCommand, kernel?: string): Promise<SwarmPanes> {
  return host === "rex" ? openRex(exec, env, cmd) : openHerdr(exec, env, cmd, kernel);
}

/** Close the panes `/swarm tui` created. Panes that already closed (their viewer exited) are ignored. */
export async function closePanes(panes: SwarmPanes, exec: Exec): Promise<void> {
  if (panes.host === "rex") {
    for (const id of panes.ids) await exec("rex", ["block", "close", id]).catch(() => undefined);
    return;
  }
  // A reused pane ID must never close a replacement terminal.
  const live = await herdrPanes(run.bind(null, exec), panes.app).catch(() => []);
  for (const [pane, terminal] of panes.created) {
    if (!live.some(t => t.pane === pane && t.terminal === terminal)) continue;
    await exec(panes.app, ["do", "pane.close", JSON.stringify({ pane })]).catch(() => undefined);
  }
}
