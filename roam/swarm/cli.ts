import { filterScript, parseReport, privateText } from "./cli-stream.ts";
import type { Worker } from "./contract.ts";
import type { Report } from "./workflow.ts";

export const CLIS = ["pi", "claude", "codex", "agy"] as const;
export type Cli = typeof CLIS[number];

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
  pi: ["--mode", "json", "--print", "--no-session"],
  claude: ["--print", "--no-session-persistence", "--permission-mode", "acceptEdits",
    "--verbose", "--output-format", "stream-json", "--include-partial-messages"],
  codex: ["exec", "--json", "--ephemeral", "--skip-git-repo-check", "--sandbox", "workspace-write"],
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
    "You are a single Swarm worker. Do not start other workers. Your assistant text is shared on a board. " +
      "Do not echo prompts, secrets, raw tool inputs or outputs, or private reasoning.", task,
    'Return ONLY one JSON object: {"status":"done","report":"concise result, changed files and verification"}. ' +
      'Use status "blocked" for incomplete work. Limit report to 4000 characters. No Markdown fences.',
  ].join("\n\n");
  // agy --print needs a prompt in argv. Use its stdin protocol instead. Bash's built-in printf
  // avoids a temporary here-document; no brief or handoff in the CLI's or filter's argv.
  const input = harness === "agy" ? JSON.stringify({ event: "user", message: { content: prompt } }) : prompt;
  return `set -eu -o pipefail
exec 2>/dev/null
${folder ? `cd -- ${quote(folder)}` : ""}
unset PI_SESSION_FILE PI_SESSION_ID PI_SWARM_URL PI_SWARM_TOKEN
export PI_SWARM_ROLE=worker PI_SWARM_NAME=${quote(worker.name)}
command -v node >/dev/null || exit 127
printf '%s\\n' ${quote(input)} | node -e ${quote(filterScript(harness))} -- "\${${bin}:-${harness}}" ${flags.map(quote).join(" ")}`;
}

// A live window may start or end inside a record. Only render complete progress frames; the
// handoff is displayed separately once bash exits successfully and the whole output validates.
export function cliTranscript(harness: Cli, output: string): string {
  let text = "";
  for (const line of output.split("\n")) {
    if (!line) continue;
    try {
      const frame = JSON.parse(line);
      if (Array.isArray(frame) && frame.length === 2 && frame[0] === harness && typeof frame[1] === "string")
        text += frame[1];
    } catch { /* Partial frame. */ }
  }
  return text.trim().slice(-6000).toWellFormed();
}

// A zero exit alone is not a handoff: a login message, refusal or malformed response must not release dependents.
export function cliReport(harness: Cli, output: string): Report {
  try {
    const text = output.trim();
    let report: Report | undefined;
    if (text.startsWith("[")) {
      for (const line of text.split("\n")) {
        const frame = JSON.parse(line);
        if (report || !Array.isArray(frame) || frame[0] !== harness || typeof frame[1] !== "string") throw new Error();
        if (frame.length === 2) continue;
        if (frame.length !== 3) throw new Error();
        report = parseReport({ status: frame[1], report: frame[2] });
        if (!report) throw new Error();
      }
    } else if (harness === "agy") {
      const event = JSON.parse(text);
      if (event.event === "result" && event.result.status === "SUCCESS" && !event.error && !event.is_error &&
        !event.aborted && !event.result.error && typeof event.result.response === "string")
        report = parseReport(event.result.response);
    } else report = parseReport(text); // Standalone pre-streaming handoff.
    if (report && !privateText(report.text)) return report;
  } catch { /* Never include raw CLI diagnostics in a failed report. */ }
  throw new Error(`${harness} did not return a valid Swarm report.`);
}
