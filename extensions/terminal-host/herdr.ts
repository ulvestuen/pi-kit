import { release } from "node:os";
import { posix } from "node:path";

type Run = (executable: string, args: string[], what: string) => Promise<string>;
type Terminal = { address: string; state: string; pid: number; created_ms: number; labels: Record<string, string> };
type Pane = { pane: string; terminal: string };
type Space = { machine: string | null; id: string; tabs: { id: string; terminals: Pane[] }[] };

async function windowsApp(run: Run) {
  const args = ["-NoProfile", "-NonInteractive", "-Command", "(Get-Process herdr-app -ErrorAction SilentlyContinue).Path | Sort-Object -Unique"];
  const output = await run("powershell.exe", args, "PowerShell").catch(() =>
    run("/mnt/c/Windows/System32/WindowsPowerShell/v1.0/powershell.exe", args, "WSL PowerShell interop"));
  const paths = [...new Set(output.split(/\r?\n/).map(line => line.trim()).filter(Boolean))];
  if (paths.length !== 1 || !/^[a-z]:\\.*\\herdr-app\.exe$/i.test(paths[0])) throw new Error("expected one running herdr-app.exe path");
  const app = (await run("wslpath", ["-u", paths[0]], "wslpath")).trim();
  if (!/^\/[^\r\n]+\/herdr-app\.exe$/i.test(app)) throw new Error("invalid Windows App path");
  return app;
}

export async function focusedPane(run: Run, app: string): Promise<string | undefined> {
  const status = JSON.parse(await run(app, ["status"], `${app} status`));
  if (status.error || !("focused_pane" in status)) throw new Error(status.error || "invalid Herdr App status");
  return status.focused_pane;
}

async function desktop(run: Run, env: NodeJS.ProcessEnv, kernel: string) {
  const override = env.PI_HERDR_APP?.trim();
  const hc = env.PI_HERDR_HC?.trim();
  if (override && !hc) throw new Error("Set PI_HERDR_HC alongside PI_HERDR_APP to verify the remote machine");
  const app = override || "herdr-app";
  try {
    return { app, hc: override ? hc : undefined, focus: await focusedPane(run, app) };
  } catch (error) {
    if (override) throw new Error(`Configured Herdr desktop unavailable: ${error}`);
    if (!(/microsoft|wsl/i.test(kernel) || env.WSL_INTEROP || env.WSL_DISTRO_NAME)) {
      throw new Error(`Local Herdr App unavailable: ${error}. Open the window or configure PI_HERDR_APP and PI_HERDR_HC for a remote desktop`);
    }
    try {
      const app = await windowsApp(run);
      return { app, hc: hc || "hc.exe", focus: await focusedPane(run, app) };
    } catch (windowsError) {
      throw new Error(`Local Herdr App unavailable: ${error}. Windows desktop unavailable: ${windowsError}. Check WSL interop and the running window`);
    }
  }
}

export async function herdrPanes(run: Run, app: string) {
  const layout = JSON.parse(await run(app, ["ls"], `${app} ls`));
  if (!Array.isArray(layout.spaces)) throw new Error("Invalid Herdr App layout");
  const spaces: Space[] = layout.spaces;
  return spaces.flatMap(space => space.tabs.flatMap(tab => tab.terminals.map(({ pane, terminal }) => ({
    pane, terminal, space: space.id, tab: tab.id, prefix: space.machine ? `${space.machine}/` : "",
  }))));
}

/** A Core address is local to one machine. Check the desktop's view of the same process before using its pane. */
export async function herdrTarget(run: Run, env: NodeJS.ProcessEnv, kernel = release()) {
  const route = await desktop(run, env, kernel);
  const get = async (hc: string, address: string): Promise<Terminal> =>
    JSON.parse(await run(hc, ["get", address, "--json"], `${hc} get ${address}`));
  const id = env.HC_TERMINAL_ID!.trim();
  const local = await get("hc", id);
  if (local.address !== id || id.includes("/") || local.state !== "live" || !(local.pid > 0 && local.created_ms > 0)) {
    throw new Error("Cannot verify Pi's live local Herdr terminal");
  }
  const panes = await herdrPanes(run, route.app);
  const matches: string[] = [];
  const labels = local.labels;
  let hc = route.hc;
  let trySibling = hc === "hc.exe" && !env.PI_HERDR_HC;
  for (const { prefix, space, tab, terminal, pane } of panes) {
    const address = prefix + id;
    if (Boolean(prefix) !== Boolean(hc) || terminal !== address || !pane?.trim() || !pane.startsWith(prefix)) continue;
    if (labels["herdr.space"] && space !== prefix + labels["herdr.space"]) continue;
    if (labels["herdr.tab"] && tab !== prefix + labels["herdr.tab"]) continue;
    if (hc) {
      let peer: Terminal;
      try {
        peer = await get(hc, address);
      } catch (error) {
        // Standard Windows installs put Core beside the App, even without Windows PATH in WSL.
        if (!trySibling) throw error;
        hc = posix.join(posix.dirname(route.app), "..", "herdr-core", "hc.exe");
        peer = await get(hc, address).catch(cause => {
          throw new Error(`Cannot verify ${address} from Windows. Check the machine connection and PI_HERDR_HC: ${cause}`);
        });
      }
      trySibling = false;
      if (peer.address !== address || peer.state !== "live" || peer.pid !== local.pid || peer.created_ms !== local.created_ms) continue;
      if (["herdr.space", "herdr.tab"].some(key => peer.labels[key] !== labels[key])) continue;
    }
    matches.push(pane);
  }
  if (matches.length !== 1) throw new Error(`Expected one verified Herdr pane for ${id}, found ${matches.length}. Check the visible terminal and desktop machine registration`);
  return { app: route.app, focus: route.focus, pane: matches[0], existing: new Set(panes.map(t => t.pane)) };
}
