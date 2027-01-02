import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it, type TestContext } from "node:test";
import { CLIS, type Cli, cliCommand, cliReport, cliTranscript } from "../cli.ts";

const report = JSON.stringify({ status: "done", report: "Verified." });
const done = { status: "done", text: "Verified." };
const result = { type: "result", subtype: "success", is_error: false, result: report };
const agy = { event: "result", result: { status: "SUCCESS", response: report } };
const message = { type: "item.completed", item: { type: "agent_message", text: report } };
const completed = { type: "turn.completed" };
const pi = { type: "message_end", message: { role: "assistant", stopReason: "stop", content: [{ type: "text", text: report }] } };
const ended = { type: "agent_end", willRetry: false }, settled = { type: "agent_settled", aborted: false };
const task = "Don't interpolate: $(echo injected) `echo injected`\nSWARM_TASK\n$HOME";

// Exercise the actual shell and generated node -e script. Neither inherited credentials nor
// real CLI executables are available, even if an override or the quoting regresses.
function fixture(t: TestContext) {
  const bin = mkdtempSync(join(tmpdir(), "swarm's bin "));
  t.after(() => rmSync(bin, { recursive: true, force: true }));
  symlinkSync(process.execPath, join(bin, "node"));
  const exe = join(bin, "fake cli");
  writeFileSync(exe, `#!/usr/bin/env node
const fs = require("node:fs");
const { HARNESS, TASK, LINES, EXIT, PATH: bin } = process.env;
const args = process.argv.slice(2).join(" ");
const input = fs.readFileSync(0, "utf8");
const prompt = HARNESS === "agy" ? JSON.parse(input).message.content : input;
const required = { pi: "--mode json", agy: "--input-format stream-json --output-format stream-json",
  claude: "--verbose --output-format stream-json --include-partial-messages", codex: "exec --json" };
if (!args.includes(required[HARNESS]) || args.includes("dangerously") || !prompt.includes(TASK) || args.includes(TASK) ||
    process.cwd() !== fs.realpathSync(bin) || process.env.PI_SWARM_TOKEN) process.exit(99);
console.error("private diagnostics");
for (const line of JSON.parse(LINES)) {
  if (line !== null) console.log(line);
  else {
    const until = Date.now() + 5000;
    while (!fs.existsSync(bin + "/release")) {
      if (Date.now() >= until) process.exit(98);
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
    }
  }
}
process.exitCode = Number(EXIT);
`, { mode: 0o700 });
  function command(harness: Cli, records: unknown[], exit = 0, executable = exe) {
    const lines = records.map((r) => typeof r === "string" || r === null ? r : JSON.stringify(r));
    const env = { PATH: bin, HARNESS: harness, TASK: task, LINES: JSON.stringify(lines), EXIT: String(exit),
      PI_SWARM_TOKEN: "private", [`SWARM_${harness.toUpperCase()}_BIN`]: executable };
    const script = cliCommand({ harness, name: "test", access: "shell", brief: task }, task, bin);
    return { args: ["-c", script], env };
  }
  function run(harness: Cli, records: unknown[], exit = 0, executable?: string) {
    const { args, env } = command(harness, records, exit, executable);
    const result = spawnSync("/bin/bash", args, { env, encoding: "utf8", timeout: 10000 });
    assert.equal(result.error, undefined);
    assert.equal(result.stderr, "");
    assert.doesNotMatch(result.stdout, /private|injected|sk-test|Bearer|hidden|\$HOME/);
    return result;
  }
  return { run, command, bin };
}

const prose = "Checking\u2028files…";
const streams: Record<Cli, unknown[]> = {
  pi: [
    { type: "message_end", message: { role: "user", content: task } },
    { type: "message_update", assistantMessageEvent: { type: "thinking_delta", delta: "hidden" } },
    { type: "message_update", assistantMessageEvent: { type: "text_delta", delta: prose } },
    { type: "message_update", assistantMessageEvent: { type: "toolcall_start", id: "1", toolName: "read" } },
    { type: "message_update", assistantMessageEvent: { type: "toolcall_delta", delta: "private" } },
    { type: "message_end", message: { role: "assistant", stopReason: "toolUse", content: [
      { type: "thinking", thinking: "hidden" }, { type: "text", text: prose }, { type: "toolCall", arguments: { path: "private" } },
    ] } },
    { type: "tool_execution_start", toolCallId: "1", toolName: "read", args: "private" },
    { type: "tool_execution_end", toolName: "read", result: { content: "private" } },
    pi, ended, settled,
  ],
  claude: [
    { type: "system", subtype: "init", apiKeySource: "private" },
    { type: "user", message: { content: [{ type: "text", text: task }] } },
    { type: "stream_event", event: { type: "content_block_delta", delta: { type: "thinking_delta", text: "hidden" } } },
    { type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text: prose } } },
    { type: "assistant", message: { content: [{ type: "text", text: prose }, { type: "thinking", thinking: "hidden" }] } },
    { type: "stream_event", event: { type: "content_block_start", content_block: { type: "tool_use", id: "1", name: "Bash" } } },
    { type: "assistant", message: { content: [{ type: "tool_use", id: "1", name: "Bash", input: "private" }] } },
    { type: "assistant", parent_tool_use_id: "1", message: { content: [{ type: "text", text: "private" }] } },
    { type: "assistant", message: { content: [{ type: "text", text: report }] } }, result,
  ],
  codex: [
    { type: "thread.started", thread_id: "private" }, { type: "turn.started" },
    { type: "item.completed", item: { type: "reasoning", text: "hidden" } },
    { type: "item.completed", item: { type: "agent_message", text: prose, phase: "commentary" } },
    { type: "item.started", item: { type: "command_execution", id: "1", command: "private" } },
    { type: "item.completed", item: { type: "command_execution", id: "1", aggregated_output: "private" } },
    message, completed,
  ],
  agy: [
    { event: "init", init: { tools: ["private"] } },
    { event: "step_update", step_update: { step_type: "user_input", text_delta: task } },
    { event: "step_update", step_update: { step_type: "agent_response", state: "ACTIVE", text_delta: "Checking\u2028" } },
    { event: "step_update", step_update: { step_type: "agent_response", state: "DONE", text_delta: "files…" } },
    { event: "step_update", step_update: { step_type: "tool", tool_name: "run_command", text_delta: "private",
      tool_info: { parameters: "private", output: "private" } } }, agy,
  ],
};

it("filters all four live protocols before bash captures anything; excludes duplicate handoffs", (t) => {
  const { run } = fixture(t);
  for (const harness of CLIS) {
    const { stdout, status } = run(harness, streams[harness]);
    assert.equal(status, 0, harness);
    assert.deepEqual(cliReport(harness, stdout), done);
    const tool = { pi: "read", claude: "Bash", codex: "command_execution", agy: "run_command" }[harness];
    assert.equal(cliTranscript(harness, stdout), `${prose}\nTool: ${tool}`);
    assert.equal(cliTranscript(harness, stdout.slice(0, stdout.lastIndexOf("[")) + "[\""), `${prose}\nTool: ${tool}`);
    assert.throws(() => cliReport(harness, stdout.slice(0, -4)));
    assert.throws(() => cliReport(harness, stdout + stdout));
    assert.throws(() => cliReport(harness, "private\n" + stdout));
  }
});

it("streams a partial text delta before the CLI returns, not just after process exit", async (t) => {
  const { command, bin } = fixture(t);
  const { args, env } = command("pi", [
    { type: "message_update", assistantMessageEvent: { type: "text_delta", delta: "Checking files " } }, null,
    { type: "message_end", message: { role: "assistant", stopReason: "toolUse", content: [{ type: "text", text: "Checking files " }] } },
    pi, ended, settled,
  ]);
  const child = spawn("/bin/bash", args, { env });
  const closed = once(child, "close");
  let output = "";
  child.stdout.setEncoding("utf8").on("data", (part) => { output += part; });
  await Promise.race([once(child.stdout, "data"), closed]);
  assert.equal(cliTranscript("pi", output), "Checking files");
  assert.throws(() => cliReport("pi", output));
  writeFileSync(join(bin, "release"), "");
  assert.equal((await closed)[0], 0);
  assert.deepEqual(cliReport("pi", output), done);
  assert.equal(cliTranscript("pi", output), "Checking files");
});

it("fails closed on bogus success, incomplete, malformed, error or multiple native turns", (t) => {
  const { run } = fixture(t);
  const invalid: Record<Cli, unknown[][]> = {
    codex: [[message], [message, { type: "turn.failed", error: "private" }],
      [{ type: "error", message: "private" }, message, completed], [message, completed, "private"],
      [message, { type: "item.completed", item: { type: "command_execution", aggregated_output: report } }, completed],
      [{ type: "turn.started" }, report], ["private", report], [["codex", "done", "private"]]],
    claude: [[{ ...result, subtype: "error_during_execution" }], [{ ...result, is_error: true }], [result, result],
      [{ ...result, stop_reason: "max_tokens" }], [{ ...result, result: "private" }],
      [{ type: "assistant", error: "auth", message: { content: [{ type: "text", text: "private" }] } }, result]],
    pi: [[pi], [pi, ended], [pi, ended, { ...settled, aborted: true }], [pi, { ...ended, willRetry: true }, settled],
      [pi, { type: "tool_execution_start", toolName: "read" }, ended, settled],
      [{ ...pi, message: { ...pi.message, stopReason: "length" } }, ended, settled]],
    agy: [[report], [{ ...agy, result: { ...agy.result, status: "ERROR" } }], [agy, "private"],
      [{ ...agy, result: { ...agy.result, error: "private" } }]],
  };
  for (const harness of CLIS) {
    for (const records of invalid[harness]) {
      const { status, stdout } = run(harness, records);
      assert.equal(status, 65, harness);
      assert.throws(() => cliReport(harness, stdout), { message: `${harness} did not return a valid Swarm report.` });
    }
  }
});

it("preserves process failures and rejects obvious secrets, including in an otherwise valid report", (t) => {
  const { run } = fixture(t);
  const failure = run("codex", [message, completed], 33);
  assert.equal(failure.status, 33);
  assert.throws(() => cliReport("codex", failure.stdout));
  assert.equal(run("pi", [], 0, "/no/such/cli").status, 127);
  const { stdout } = run("pi", [
    { type: "tool_execution_start", toolName: "private" },
    { type: "message_update", assistantMessageEvent: { type: "text_delta", delta: "sk-test" } },
    { type: "message_update", assistantMessageEvent: { type: "text_delta", delta: "private " } },
    pi, ended, settled,
  ]);
  assert.deepEqual(cliReport("pi", stdout), done);
  assert.equal(cliTranscript("pi", stdout), "Tool: other");
  assert.equal(run("claude", [{ ...result, result: JSON.stringify({ status: "done", report: "Bearer private" }) }]).status, 65);
});

it("bounds output and transcript independently of the valid handoff", (t) => {
  const { run } = fixture(t);
  const text = "👍".repeat(2000);
  const records = Array.from({ length: 6 }, () => ({ type: "item.completed", item: { type: "agent_message", text } }));
  const answer = { ...message, item: { ...message.item, text: JSON.stringify({ status: "blocked", report: text }) } };
  const { stdout, status } = run("codex", [...records, answer, completed]);
  assert.equal(status, 0);
  assert.ok(Buffer.byteLength(stdout) <= 50 * 1024);
  assert.equal(cliTranscript("codex", stdout).length, 6000);
  assert.match(cliTranscript("codex", stdout), /progress omitted/);
  assert.deepEqual(cliReport("codex", stdout), { status: "blocked", text });
});
