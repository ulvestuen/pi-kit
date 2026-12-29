import type { Worker } from "./contract.ts";
import type { Report } from "./workflow.ts";

export const CLIS = ["pi", "claude", "codex", "agy"] as const;
type Cli = typeof CLIS[number];

export function isCli(worker: Worker): worker is Worker & { harness: Cli } {
  return worker.harness !== undefined && worker.harness !== "roam";
}

export function validateHarness(w: Worker) {
  if (!isCli(w)) {
    if (typeof w.model === "string" || w.effort !== undefined)
      throw new Error(`${w.name}: use a Roam model object with provider, model and thinking, or omit it.`);
    return;
  }
  if (!CLIS.includes(w.harness)) throw new Error(`${w.name}: unknown CLI harness.`);
  // The session's bash grant gates the launch, not the CLI's own file and command tools.
  if (w.access !== "shell" || w.context === "fork")
    throw new Error(`${w.name}: CLI workers require shell access and fresh context.`);
  if (w.model !== undefined && (typeof w.model !== "string" || !/^[a-z0-9][a-z0-9._/-]*$/i.test(w.model)))
    throw new Error(`${w.name}: use a CLI model ID (Pi: provider/model), not a Roam model or flags.`);
  if (w.effort) {
    const common = ["low", "medium", "high", "xhigh"];
    const levels = { pi: ["off", "minimal", ...common, "max"], claude: [...common, "max"],
      codex: ["none", "minimal", ...common], agy: ["none", ...common, "max"] };
    if (!levels[w.harness].includes(w.effort)) throw new Error(`${w.name}: unsupported ${w.harness} effort.`);
  }
}

// One noninteractive turn, not a second coordinator. No shell fragments or executable paths from the plan.
const args: Record<Cli, string[]> = {
  pi: ["--print", "--no-session"],
  claude: ["--print", "--no-session-persistence", "--permission-mode", "acceptEdits"],
  codex: ["exec", "--ephemeral", "--skip-git-repo-check", "--sandbox", "workspace-write"],
  agy: ["--no-server", "--mode", "accept-edits", "--input-format", "stream-json", "--output-format", "stream-json"],
};

function quote(value: string) {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

export function cliCommand(worker: Worker & { harness: Cli }, task: string, folder?: string) {
  const { harness, model, effort } = worker;
  const flags = [...args[harness]];
  if (typeof model === "string") flags.push("--model", model);
  if (effort) {
    if (harness === "codex") flags.push("-c", `model_reasoning_effort=${JSON.stringify(effort)}`);
    else flags.push(harness === "pi" ? "--thinking" : "--effort", effort);
  }
  if (harness === "codex") flags.push("-");
  const bin = `SWARM_${harness.toUpperCase()}_BIN`;
  const prompt = [
    "You are a single Swarm worker. Do not start other workers.", task,
    'Return ONLY one JSON object: {"status":"done","report":"concise result, changed files and verification"}. ' +
      'Use status "blocked" for incomplete work. Limit report to 4000 characters. No Markdown fences.',
  ].join("\n\n");
  // agy --print needs a prompt in argv. Use its stdin protocol instead, retaining only the final result event.
  const stream = harness === "agy";
  const input = stream ? JSON.stringify({ event: "user", message: { content: prompt } }) : prompt;
  // The quoted delimiter must not be a line in any brief or handoff, even a malicious one.
  let end = "SWARM_TASK";
  while (input.includes(end)) end += "_";
  return `set -eu${stream ? " -o pipefail" : ""}
${folder ? `cd -- ${quote(folder)}` : ""}
unset PI_SESSION_FILE PI_SESSION_ID PI_SWARM_URL PI_SWARM_TOKEN
export PI_SWARM_ROLE=worker PI_SWARM_NAME=${quote(worker.name)}
exec "\${${bin}:-${harness}}" ${flags.map(quote).join(" ")} 2>/dev/null <<'${end}'${stream ? " | tail -n 1" : ""}
${input}
${end}`;
}

// A zero exit alone is not a handoff: a login message, refusal or malformed response must not release dependents.
export function cliReport(harness: Cli, output: string): Report {
  try {
    if (harness === "agy") {
      const event = JSON.parse(output);
      if (event.event !== "result" || event.result.status !== "SUCCESS") throw new Error();
      output = event.result.response;
    }
    const text = output.trim();
    const body = /^```(?:json)?[ \t]*\r?\n([\s\S]*)\n```$/i.exec(text)?.[1] ?? text;
    const result = JSON.parse(body);
    if ((result.status === "done" || result.status === "blocked") && typeof result.report === "string" &&
      result.report.trim() && result.report.length <= 4000) return { status: result.status, text: result.report };
  } catch { /* Never include raw CLI diagnostics in a failed report. */ }
  throw new Error(`${harness} did not return a valid Swarm report.`);
}
