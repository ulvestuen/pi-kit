// Real test server and session worker, scripted providers only. No live credentials or production Pi.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { fileURLToPath } from "node:url";
import {
  BACKGROUND_CONTEXT as context, idOf, Request, RequestInbox, sessionOf, ThingsList, until, uuidv7, withTicks,
} from "@earendil-works/pi-roam/v1";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import { makeWorkspace, Things } from "@earendil-works/pi-roam/v1/server";
import { AgentConversation, AgentKind, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import {
  callAnswer, ids, owner, TEST_MODEL_PROVIDER, testModelProvider, testServer, within,
} from "@earendil-works/pi-roam/v1/testing";
import type { ConversationView } from "@earendil-works/pi-roam/v1/web";
import { Board } from "../contract.ts";

const root = fileURLToPath(new URL("../", import.meta.url));

it("runs a mixed swarm with and without plan review, streams progress, handles CLI follow-ups and stops both worker types", async (t) => {
  // Only fixtures can be reached, including when a CLI falls back to PATH instead of its override.
  const bin = mkdtempSync(join(tmpdir(), "swarm bin "));
  t.after(() => rmSync(bin, { recursive: true, force: true }));
  function setEnv(key: string, value: string) {
    const original = process.env[key];
    process.env[key] = value;
    t.after(() => { if (original === undefined) delete process.env[key]; else process.env[key] = original; });
  }
  setEnv("PATH", `${bin}:${process.env.PATH}`);
  for (const name of ["pi", "codex", "claude", "agy"]) {
    const executable = join(bin, name);
    setEnv(`SWARM_${name.toUpperCase()}_BIN`, executable);
    writeFileSync(executable, `#!/bin/sh
set -eu
log="$0-$PI_SWARM_NAME"
pwd -P > "$log.cwd"
printf '%s\\n' "$@" > "$log.args"
cat > "$log.stdin"
echo 'private diagnostics' >&2
case "$PI_SWARM_NAME" in
  check)
    echo '{"type":"item.completed","item":{"type":"agent_message","text":"Checking files"}}'
    if ! grep -q 'verify again' "$log.stdin"; then
      for i in $(seq 1 200); do [ -e "$log.release" ] && break; sleep 0.05; done
    fi
    echo '{"type":"item.completed","item":{"type":"agent_message","text":"{\\"status\\":\\"done\\",\\"report\\":\\"codex finished\\"}"}}'
    echo '{"type":"turn.completed"}' ;;
  stall)
    echo $$ > "$log.pid"
    echo '{"type":"item.completed","item":{"type":"agent_message","text":"Waiting to be cancelled"}}'
    sleep 20; touch "$log.survived" ;;
  broken) echo 'private failure'; exit 1 ;;
  last)
    echo '{"event":"step_update","step_update":{}}'
    printf '%s\\n' '{"event":"result","result":{"status":"SUCCESS","response":"{\\"status\\":\\"blocked\\",\\"report\\":\\"Needs review\\"}"}}' ;;
  *) echo '{"status":"done","report":"${name} finished"}' ;;
esac
`, { mode: 0o700 });
  }
  const server = await testServer({ plugins: [root, TEST_MODEL_PROVIDER] }, context);
  t.after(() => server.close(context));
  const person = await owner(server, context);
  const pi = await server.host.root(async (ctx) => (await ctx.get(Things, {})).pi({}, ctx), context);
  const folder = join(server.home, "git project's folder");
  mkdirSync(folder);
  const git = (...args: string[]) => execFileSync("git", ["-c", "core.hooksPath=/dev/null", ...args], { cwd: folder });
  git("init", "-q");
  git("-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "-qm", "base", "--allow-empty", "--no-gpg-sign");
  const home = await server.host.root(async (ctx) => {
    const things = await ctx.get(Things, {});
    return (await makeWorkspace(things, Project, {
      workspace: pi, name: "Project", input: { folder: ids.folder(realpathSync(folder)) }, by: { kind: "person", person: person.person },
    }, ctx)).workspace;
  }, context);
  const builder = await testModelProvider(server, {
    workspace: pi, name: "Builder", by: person,
    script: [
      callAnswer("write", { path: "draft.txt", content: "worktree only" }),
      callAnswer("reply", { status: "done", report: "Draft ready for review." }), "Done.",
    ],
  }, context);
  const worker = await testModelProvider(server, {
    workspace: pi, name: "Reviewer", by: person,
    script: [
      callAnswer("read", { path: "draft.txt" }),
      callAnswer("reply", { status: "done", report: "Reviewed." }), "Done.",
    ],
  }, context);
  const model = { provider: worker, model: ids.model("faux-1"), thinking: "off" } as const;
  const plan = { goal: "Review a change", workers: [
    { name: "builder", brief: "Build", access: "edit", workspace: "worktree", model: { ...model, provider: builder } },
    { name: "check", harness: "codex", brief: "Check 'quotes' $(touch injected)\nSWARM_TASK\n`touch injected`", access: "shell",
      after: ["builder"], workspace: "@builder", model: "gpt-test", effort: "high" },
    { name: "reviewer", brief: "Verify", access: "read", workspace: "@check", model, after: ["builder", "check"] },
    { name: "notes", harness: "pi", brief: "Write notes", access: "shell", after: ["reviewer"], model: "local/test", effort: "low" },
    { name: "proof", harness: "claude", brief: "Proofread", access: "shell", after: ["notes"], model: "sonnet", effort: "medium" },
    { name: "last", harness: "agy", brief: "Confirm", access: "shell", after: ["proof"] },
    { name: "skip", harness: "pi", brief: "Won't start", access: "shell", after: ["last"] },
    { name: "broken", harness: "codex", brief: "Fail", access: "shell", after: ["proof"] },
  ] };
  const code = (review: boolean) => `
    const outcome = await tools.ulvestuen__swarm__board__run(${JSON.stringify(review ? { ...plan, review } : plan)});
    if (!outcome.board) return outcome;
    await tools.ulvestuen__swarm__board__post({ board: outcome.board, text: "Review complete" });
    const summary = await tools.ulvestuen__swarm__board__status({});
    await tools.ulvestuen__swarm__board__open({ board: summary.board, mode: "tui" });
    return [summary, await tools.ulvestuen__swarm__board__read({ board: outcome.board })];`;
  const provider = (name: string, review: boolean) => testModelProvider(server, {
    workspace: pi, name, by: person, script: [callAnswer("codemode", { code: code(review) }), "Finished."],
  }, context);
  const reviewed = await provider("Coordinator", true);
  const automatic = await provider("Automatic coordinator", false);
  const slow = await testModelProvider(server, {
    workspace: pi, name: "Slow", by: person, script: [
      callAnswer("bash", { command: "echo $$ > slow.pid; sleep 20; touch survived" }),
      callAnswer("reply", { status: "done", report: "Too late" }),
    ],
  }, context);
  const cancel = { goal: "Stop both", workers: [
    { name: "slow", access: "shell", brief: "Wait", model: { ...model, provider: slow } },
    { name: "stall", access: "shell", harness: "codex", workspace: "worktree", brief: "Wait" },
    { name: "never", access: "shell", harness: "pi", brief: "Do not run", after: ["slow"] },
  ] };
  const stopper = await testModelProvider(server, {
    workspace: pi, name: "Stopper", by: person, script: [
      callAnswer("codemode", { code: `return await tools.ulvestuen__swarm__board__run(${JSON.stringify(cancel)})` }), "Finished.",
    ],
  }, context);
  const client = await server.client(person, context);
  for (const scenario of ["decline", "approve", "auto", "stop", "abort"]) {
    const allow = scenario !== "decline";
    const stop = scenario === "stop" || scenario === "abort";
    const coordinator = stop ? stopper : scenario === "auto" ? automatic : reviewed;
    rmSync(join(bin, "codex-check.release"), { force: true });
    const session = await server.host.root(async (ctx) => {
      const things = await ctx.get(Things, {});
      const made = await makeWorkspace(things, SessionWorkspace, {
        name: "Swarm", workspace: home, input: { model: { ...model, provider: coordinator } },
        by: { kind: "person", person: person.person },
      }, ctx);
      return sessionOf(made.workspace);
    }, context);
    await client.root(async (ctx) => {
      const rows = await ctx.get(ThingsList, { workspace: session, kind: AgentKind.name, from: "" });
      const row = (await until(rows.list, (list) => list.rows.length > 0, within("agent", ctx))).rows[0]!;
      const agent = await ctx.get(AgentKind.contract, { workspace: session, thing: idOf(AgentKind, row)! });
      const main = (await until(agent.main, (key) => key !== null, within("main", ctx)))!;
      const feed = await ctx.get(AgentConversation, { session, conversation: main });
      const inbox = await ctx.get(RequestInbox, {});
      const watching = await inbox.revision.watch(ctx);
      try {
        await withTicks(feed, "send")!.submit({ parts: ["Go"], whenBusy: "steer", requestId: uuidv7() }, ctx);
        // Without review nobody answers a card here, so a run that raised one would never finish.
        while (scenario === "decline" || scenario === "approve") {
          const revision = inbox.revision.value;
          const [request] = (await inbox.actionablePage({ limit: 1 }, ctx)).rows;
          if (request) {
            assert.deepEqual((await until(agent.subagents, () => true, ctx)).rows, []);
            assert.equal(existsSync(join(bin, "codex-check.stdin")), false);
            assert.equal(git("branch", "--list", "swarm/*").toString(), "");
            const card = await ctx.get(Request, { request: request.request });
            if (allow) await card.answer!({ answer: { allow: true } }, ctx);
            else await card.decline!({}, ctx);
            break;
          }
          await until(inbox.revision, (now) => now !== revision, within("approval request", ctx));
        }
      } finally { await watching.stop(); }
      const boards = await ctx.get(ThingsList, { workspace: session, kind: Board.name, from: "" });
      if (allow) {
        const row = (await until(boards.list, (x) => !!x.rows.length, within("board", ctx))).rows[0]!;
        const board = await ctx.get(Board.contract, { workspace: session, thing: idOf(Board, row)! });
        const live = await until(board.live!, (s) => s.workers.some((w) => w.transcript.includes(stop ? "Waiting to be cancelled" : "Checking files")) &&
          (!stop || s.workers.some((w) => w.transcript.includes("Tool: bash"))), within("live transcript", ctx));
        assert.equal(live.phase, "running");
        assert.equal(board.advance, undefined);
        assert.equal(board.requestStop, undefined);
        assert.doesNotMatch(JSON.stringify(live), /private diagnostics|sleep 20|worktree only|injected/);
        if (scenario === "abort") {
          await withTicks(feed, "stop")!.abort(ctx);
          const interrupted = await until(board.live!, (s) => s.phase === "incomplete", within("abort", ctx));
          assert.ok(interrupted.workers.every((w) => w.stopped && w.endedAt));
          return;
        }
        if (stop) {
          await board.stop!({}, ctx);
          await assert.rejects(board.direct!({ text: "@stall no" }, ctx));
        } else {
          assert.match(live.workers.find((w) => w.name === "builder")!.transcript, /Tool: write/);
          await assert.rejects(board.direct!({ text: "@nobody hello" }, ctx));
          await board.direct!({ text: "@check verify again $(touch injected)" }, ctx);
          writeFileSync(join(bin, "codex-check.release"), "");
        }
      }
      const answer = (await until(withTicks(feed, "read")!.view, (now) =>
        (now as ConversationView | null)?.entries.some((e) => e.kind === "pi.assistant" &&
          JSON.stringify(e.model).includes("Finished.")) ?? false, within("coordinator answer", ctx))) as ConversationView;
      assert.deepEqual((await inbox.actionablePage({ limit: 1 }, ctx)).rows, []);
      const result = JSON.stringify(answer.entries.find((e) => e.kind === "pi.tool-result")?.model);
      assert.match(result, stop ? /stopped/ : allow ? /Reviewed\./ : /declined/);
      const found = (await until(boards.list, () => true, ctx)).rows;
      assert.equal(found.length, allow ? 1 : 0);
      if (!allow) {
        assert.equal(git("branch", "--list", "swarm/*").toString(), "");
        return;
      }
      const board = await ctx.get(Board.contract, { workspace: session, thing: idOf(Board, found[0]!)! });
      const { log, plan: stored } = await board.readBoard!({}, ctx);
      const live = await until(board.live!, () => true, ctx);
      assert.ok(live.endedAt && live.startedAt && live.endedAt >= live.startedAt);
      await assert.rejects(board.direct!({ text: "@all again" }, ctx));
      if (stop) {
        assert.equal(live.phase, "stopped");
        assert.ok(live.workers.every((w) => w.stopped && w.endedAt));
        assert.equal(log.filter((e) => e.status === "skipped").length, 3);
        assert.equal(existsSync(join(bin, "pi-never.stdin")), false);
        assert.equal(existsSync(join(bin, "codex-stall.survived")), false);
        assert.equal(existsSync(join(folder, "survived")), false);
        for (const path of [join(bin, "codex-stall.pid"), join(folder, "slow.pid")]) {
          const pid = Number(readFileSync(path, "utf8"));
          assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
        }
        return;
      }
      assert.equal(live.mode, "tui");
      assert.equal(live.phase, "incomplete");
      assert.equal(live.workers.find((w) => w.name === "check")!.through, 1);
      assert.deepEqual(stored, plan);
      assert.deepEqual(log.map((e) => `${e.who}:${e.status}`), [
        "builder:running", "builder:done", "check:running", "check:done", "check:running", "check:done", "reviewer:running", "reviewer:done",
        "notes:running", "notes:done", "proof:running", "proof:done", "last:running", "last:blocked",
        "skip:skipped", "broken:running", "broken:failed", "coordinator:note",
      ]);
      const file = (name: string) => readFileSync(join(bin, name), "utf8").trim();
      assert.equal(file("codex-check.cwd"), log[0]!.folder);
      assert.equal(file("pi-notes.cwd"), realpathSync(folder));
      assert.match(file("codex-check.stdin"), /Draft ready for review/);
      assert.match(file("codex-check.stdin"), /verify again/);
      assert.match(file("codex-check.stdin"), /codex finished/);
      assert.match(file("codex-check.stdin"), /\$\(touch injected\)/);
      assert.equal(existsSync(join(log[0]!.folder!, "injected")), false);
      assert.match(file("pi-notes.stdin"), /Reviewed\./);
      assert.match(file("claude-proof.stdin"), /pi finished/);
      const agy = JSON.parse(file("agy-last.stdin"));
      assert.equal(agy.event, "user");
      assert.match(agy.message.content, /claude finished/);
      assert.match(file("codex-check.args"), /^exec\n.*--model\ngpt-test\n-c\nmodel_reasoning_effort="high"\n-$/s);
      assert.match(file("pi-notes.args"), /--print\n--no-session\n--model\nlocal\/test\n--thinking\nlow/);
      assert.match(file("claude-proof.args"), /--model\nsonnet\n--effort\nmedium/);
      assert.match(file("agy-last.args"), /--input-format\nstream-json\n--output-format\nstream-json/);
      assert.doesNotMatch(file("agy-last.args"), /--model|--effort/);
      assert.equal(existsSync(join(bin, "pi-skip.stdin")), false);
      assert.doesNotMatch(JSON.stringify(log), /private diagnostics|private failure/);
      assert.match(log[0]!.branch!, /^swarm\/[a-f0-9]{12}\/builder$/);
      assert.equal(log[0]!.folder, log[2]!.folder);
      assert.equal(git("-C", log[0]!.folder!, "branch", "--show-current").toString().trim(), log[0]!.branch);
      assert.equal(existsSync(join(folder, "draft.txt")), false);
      assert.equal(readFileSync(join(log[0]!.folder!, "draft.txt"), "utf8"), "worktree only");
      const settings = (await until(agent.settings, () => true, ctx)).rows.filter((row) => row.name);
      assert.equal(settings.length, 2);
      for (const row of settings) {
        assert.equal(row.location?.folder, log[0]!.folder);
        assert.equal(row.tools?.includes("edit"), row.name!.endsWith("-builder"));
        assert.ok(!row.tools?.includes("bash"));
        if (row.name!.endsWith("-reviewer")) {
          const peer = await ctx.get(AgentConversation, { session, conversation: row.conversation });
          const history = await until(withTicks(peer, "read")!.view, (now) => now !== null, ctx);
          assert.match(JSON.stringify(history), /Draft ready for review/);
          assert.match(JSON.stringify(history), /codex finished/);
          assert.match(JSON.stringify(history), /worktree only/);
        }
      }
      await board.comment!({ text: "For the next review" }, ctx);
      const note = (await board.readBoard!({}, ctx)).log.at(-1)!;
      assert.equal(note.status, "note");
      assert.match(note.who, /^Human/);
      assert.equal(board.append, undefined, "board activity can't be forged from the page");
    }, context);
  }
});
