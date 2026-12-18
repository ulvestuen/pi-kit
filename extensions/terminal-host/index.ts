import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

import { detectTerminalHost } from "./detect.ts";

const context = {
  herdr: "Herdr Core: use the terminal-herdr skill for terminals, agents, workspaces, tabs and panes. HC_TERMINAL_ID, if set, identifies a terminal, not a pane. Check desktop access on demand.",
  rex: "Rex: use the terminal-rex skill for sessions, windows, panes, processes and agents. Verify REX_BLOCK before targeting your pane. Focus may be elsewhere.",
};

export default function terminalHostExtension(pi: ExtensionAPI) {
  const host = detectTerminalHost(process.env);
  if (!host) return;

  const baseDir = dirname(fileURLToPath(import.meta.url));
  const skillPath = join(baseDir, "skills", `terminal-${host}`, "SKILL.md");
  pi.on("resources_discover", () => ({ skillPaths: [skillPath] }));
  pi.on("before_agent_start", (event) => {
    event.systemPromptOptions.sections.terminal_host = context[host];
  });
}
