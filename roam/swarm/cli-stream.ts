import type { Cli } from "./cli.ts";
import type { Report } from "./workflow.ts";

// These functions are serialized separately for node -e. No captures (including other helpers):
// Roam bundles and minifies the worker, and the session machine need not have this plugin installed.
export function privateText(text: string) {
  // Defense in depth for obvious secrets echoed in prose. Only public assistant text blocks are
  // considered in the first place; never search arbitrary event fields for something to display.
  return /<\/?(?:think|thinking|reasoning)>|-----BEGIN [\w ]*PRIVATE KEY|^\s*API Error:/i.test(text) ||
    /\b(?:sk-|gh[pousr]_|github_pat_|AKIA|AIza|xox[baprs]-|ya29\.)[\w-]{6,}|\bBearer\s/i.test(text) ||
    /(?:authorization|api[ _-]?key|token|secret|password|passwd)["']?\s*[:=]/i.test(text);
}

export function parseReport(value: string | { status: unknown; report: unknown }): Report | undefined {
  let result = value;
  if (typeof result === "string") {
    const text = result.trim();
    result = JSON.parse(/^```(?:json)?[ \t]*\r?\n([\s\S]*)\n```$/i.exec(text)?.[1] ?? text);
  }
  if (typeof result === "string") return;
  if ((result?.status === "done" || result?.status === "blocked") && Object.keys(result).length === 2 &&
    typeof result.report === "string" && result.report.trim() && result.report.length <= 4000)
    return { status: result.status, text: result.report };
}

// The only process with access to raw CLI stdout. Bash (including its live output, retained tail
// and any spill) sees only JSON lines [harness, progress] and, on success, [harness, status, text].
function filter(harness: Cli, proc: NodeJS.Process, spawn: typeof import("node:child_process").spawn,
  parse: typeof parseReport, sensitive: typeof privateText) {
  const child = spawn(proc.argv[1], proc.argv.slice(2), { stdio: ["inherit", "pipe", "ignore"] });
  let bytes = 0, lines = 0;
  function write(text: string) {
    if (!text || lines >= 1500) return;
    const frame = JSON.stringify([harness, text]) + "\n";
    // Leave room for even a fully escaped final report in the default 50 KiB bash window.
    bytes += Buffer.byteLength(frame);
    if (bytes > 23936 || ++lines === 1500) {
      lines = 1500;
      proc.stdout.write(JSON.stringify([harness, "\n… further progress omitted"]) + "\n");
    } else proc.stdout.write(frame);
  }

  // Pi and Claude send both text deltas and complete messages. Don't print them twice or echo
  // the final JSON. Hold back the last word so credentials split across deltas can be detected.
  let partial = "", sent = 0;
  function assistant(text: string, complete = true) {
    if (typeof text !== "string") throw new Error();
    partial = (complete && text ? text : partial + text).slice(0, 6000);
    if (!/^\s*(?:[\[{]|```)/.test(partial) && !sensitive(partial)) {
      const visible = complete ? partial : partial.slice(0, Math.max(partial.lastIndexOf(" "), partial.lastIndexOf("\n")) + 1);
      write(visible.slice(sent) + (complete && visible ? "\n" : ""));
      sent = visible.length;
    }
    if (complete) { partial = ""; sent = 0; }
  }
  // Only known generic tool names, never arbitrary MCP server names, commands, paths or queries.
  const tools = new Set([
    "bash", "read", "write", "edit", "grep", "find", "ls", "glob", "websearch", "webfetch", "agent", "task",
    "command_execution", "file_change", "web_search", "mcp_tool_call", "run_command", "view_file", "write_to_file",
    "replace_file_content", "list_dir", "grep_search", "find_by_name",
  ]);
  const seen = new Set<string | number>();
  function tool(name: unknown, id?: unknown) {
    if (typeof id === "number" || (typeof id === "string" && id.length <= 128)) {
      if (seen.has(id)) return;
      if (seen.size < 1500) seen.add(id);
    }
    assistant("");
    const safe = typeof name === "string" && tools.has(name.toLowerCase());
    write(`Tool: ${safe ? name : "other"}\n`);
  }

  let answer: string | undefined;
  let count = 0, ended = false, complete = false, failed = false;
  const maxLine = 8 * 1024 * 1024;
  function record(line: string) {
    if (!line.trim() || failed) return;
    if (complete || line.length > maxLine) throw new Error();
    const e = JSON.parse(line);
    const type = harness === "agy" ? e.event : e.type;
    // Backwards compatibility only for a standalone, exact report. Never fall back to a
    // report-looking line within a failed, malformed or unfinished native stream.
    if (++count === 1 && harness !== "agy" && !type && typeof e === "object" && parse(e)) {
      answer = line;
      complete = true;
      return;
    }
    if (typeof type !== "string" || !type || e.error || e.is_error || e.aborted || e.incomplete || type === "error")
      throw new Error();
    if (harness === "claude") {
      if (e.parent_tool_use_id != null) return;
      if (type === "stream_event") {
        const event = e.event;
        if (typeof event.type !== "string" || event.type === "error" || event.error) throw new Error();
        if (event.type === "content_block_delta" && event.delta.type === "text_delta") assistant(event.delta.text, false);
        if (event.type === "content_block_start" && event.content_block.type === "tool_use")
          tool(event.content_block.name, event.content_block.id);
      } else if (type === "assistant") {
        if (!Array.isArray(e.message.content) || e.message.error || (e.message.role && e.message.role !== "assistant") ||
          (e.message.stop_reason && !["tool_use", "end_turn", "stop_sequence"].includes(e.message.stop_reason))) throw new Error();
        for (const block of e.message.content) {
          if (block.type === "text") assistant(block.text);
          if (block.type === "tool_use") tool(block.name, block.id);
        }
      } else if (type === "result") {
        if (e.subtype !== "success" || e.is_error !== false || e.errors?.length ||
          (e.stop_reason != null && !["end_turn", "stop_sequence"].includes(e.stop_reason))) throw new Error();
        answer = e.result;
        complete = true;
      }
    } else if (harness === "codex") {
      if (type === "item.started" || type === "item.updated" || type === "item.completed") {
        const item = e.item;
        if (typeof item.type !== "string" || item.type === "error") throw new Error();
        answer = undefined;
        if (item.type === "agent_message" && type === "item.completed") {
          if (item.error || (item.role && item.role !== "assistant") || (item.status && item.status !== "completed"))
            throw new Error();
          if (item.phase !== "commentary") answer = item.text;
          assistant(item.text);
        } else if (["command_execution", "file_change", "web_search", "mcp_tool_call"].includes(item.type))
          tool(item.type, item.id);
      } else if (type === "turn.completed") {
        if (e.status != null && e.status !== "completed") throw new Error();
        complete = true;
      } else if (type === "thread.started" || type === "turn.started") answer = undefined;
      else throw new Error();
    } else if (harness === "pi") {
      // A new turn, message or tool invalidates any earlier handoff. message_end, not a
      // reconstructed delta or a tool result in agent_end.messages, is authoritative.
      if (["agent_start", "turn_start", "message_start", "message_update", "message_end", "tool_execution_start"].includes(type)) {
        answer = undefined;
        ended = false;
      }
      if (type === "message_update") {
        const event = e.assistantMessageEvent;
        if (typeof event.type !== "string" || event.type === "error") throw new Error();
        if (event.type === "text_delta") assistant(event.delta, false);
      } else if (type === "message_end" && e.message.role === "assistant") {
        const message = e.message;
        if (!["stop", "toolUse"].includes(message.stopReason) || message.errorMessage || !Array.isArray(message.content))
          throw new Error();
        const text: string[] = [];
        for (const block of message.content) {
          if (block.type !== "text") continue;
          if (typeof block.text !== "string") throw new Error();
          text.push(block.text);
        }
        const body = text.join("\n");
        assistant(body);
        if (message.stopReason === "stop") answer = body;
      } else if (type === "tool_execution_start") tool(e.toolName, e.toolCallId);
      else if (type === "agent_end") {
        if (ended || e.willRetry || !answer) throw new Error();
        ended = true;
      } else if (type === "agent_settled") {
        if (!ended || e.aborted !== false) throw new Error();
        complete = true;
      }
    } else if (type === "step_update") {
      const step = e.step_update;
      if (step.state && !["ACTIVE", "DONE"].includes(step.state)) throw new Error();
      if (step.step_type === "agent_response") {
        if (step.text_delta != null) assistant(step.text_delta, false);
        if (step.state === "DONE") assistant("");
      } else if (step.step_type === "tool") tool(step.tool_name, step.step_index);
    } else if (type === "result") {
      if (e.result.status !== "SUCCESS" || e.result.error) throw new Error();
      answer = e.result.response;
      complete = true;
    } else if (type !== "init") throw new Error();
  }

  // Split on LF only (U+2028 and U+2029 may occur in JSON strings). Drain even on a bad
  // record so a broken pipe doesn't obscure the native exit code. Never print exceptions.
  let pending = "";
  child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
    if (failed) return;
    try {
      let start = 0;
      for (let end = chunk.indexOf("\n"); end !== -1; end = chunk.indexOf("\n", start)) {
        record(pending + chunk.slice(start, end));
        pending = "";
        start = end + 1;
      }
      pending += chunk.slice(start);
      if (pending.length > maxLine) throw new Error();
    } catch { failed = true; }
  });
  child.on("error", (error: NodeJS.ErrnoException) => { proc.exitCode = error.code === "ENOENT" ? 127 : 126; });
  child.on("close", (code, signal) => {
    if (proc.exitCode) return;
    if (signal) { proc.exitCode = 1; proc.kill(proc.pid, signal); return; }
    if (code !== 0) { proc.exitCode = code ?? 1; return; }
    proc.exitCode = 65;
    try {
      record(pending);
      if (failed || !complete || typeof answer !== "string") return;
      const report = parse(answer);
      if (!report || sensitive(report.text)) return;
      assistant("");
      proc.stdout.write(JSON.stringify([harness, report.status, report.text]) + "\n");
      proc.exitCode = 0;
    } catch { /* Malformed or incomplete turn. */ }
  });
}

export function filterScript(harness: Cli) {
  return `(${filter})(${JSON.stringify(harness)},process,require('node:child_process').spawn,${parseReport},${privateText})`;
}
