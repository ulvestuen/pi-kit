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

it("runs mixed Roam and CLI workers, gated only when review is requested, sharing checkouts and reports across the handoffs", async (t) => {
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
    return await tools.ulvestuen__swarm__board__read({ board: outcome.board });`;
  const provider = (name: string, review: boolean) => testModelProvider(server, {
    workspace: pi, name, by: person, script: [callAnswer("codemode", { code: code(review) }), "Finished."],
  }, context);
  const reviewed = await provider("Coordinator", true);
  const automatic = await provider("Automatic coordinator", false);
  const client = await server.client(person, context);
  for (const mode of ["decline", "approve", "auto"] as const) {
    const allow = mode !== "decline";
    const coordinator = mode === "auto" ? automatic : reviewed;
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
        while (mode !== "auto") {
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
      const answer = (await until(withTicks(feed, "read")!.view, (now) =>
        (now as ConversationView | null)?.entries.some((e) => e.kind === "pi.assistant" &&
          JSON.stringify(e.model).includes("Finished.")) ?? false, within("coordinator answer", ctx))) as ConversationView;
      assert.deepEqual((await inbox.actionablePage({ limit: 1 }, ctx)).rows, []);
      const result = JSON.stringify(answer.entries.find((e) => e.kind === "pi.tool-result")?.model);
      assert.match(result, allow ? /Reviewed\./ : /declined/);
      const boards = await ctx.get(ThingsList, { workspace: session, kind: Board.name, from: "" });
      const found = (await until(boards.list, () => true, ctx)).rows;
      assert.equal(found.length, allow ? 1 : 0);
      if (!allow) {
        assert.equal(git("branch", "--list", "swarm/*").toString(), "");
        return;
      }
      const board = await ctx.get(Board.contract, { workspace: session, thing: idOf(Board, found[0]!)! });
      const { log, plan: stored } = await board.readBoard!({}, ctx);
      assert.deepEqual(stored, plan);
      assert.deepEqual(log.map((e) => `${e.who}:${e.status}`), [
        "builder:running", "builder:done", "check:running", "check:done", "reviewer:running", "reviewer:done",
        "notes:running", "notes:done", "proof:running", "proof:done", "last:running", "last:blocked",
        "skip:skipped", "broken:running", "broken:failed", "coordinator:note",
      ]);
      const file = (name: string) => readFileSync(join(bin, name), "utf8").trim();
      assert.equal(file("codex-check.cwd"), log[0]!.folder);
      assert.equal(file("pi-notes.cwd"), realpathSync(folder));
      assert.match(file("codex-check.stdin"), /Draft ready for review/);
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
