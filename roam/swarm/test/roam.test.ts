// Real test server and session worker, scripted providers only. No live credentials or production Pi.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, realpathSync } from "node:fs";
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

it("parks for a real decision, then delegates to native subagents and persists their reports", async (t) => {
  const server = await testServer({ plugins: [root, TEST_MODEL_PROVIDER] }, context);
  t.after(() => server.close(context));
  const person = await owner(server, context);
  const pi = await server.host.root(async (ctx) => (await ctx.get(Things, {})).pi({}, ctx), context);
  const folder = join(server.home, "git project");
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
    { name: "reviewer", brief: "Verify", access: "read", workspace: "@builder", model, after: ["builder"] },
  ] };
  const code = `
    const outcome = await tools.ulvestuen__swarm__board__run(${JSON.stringify(plan)});
    if (!outcome.board) return outcome;
    await tools.ulvestuen__swarm__board__post({ board: outcome.board, text: "Review complete" });
    return await tools.ulvestuen__swarm__board__read({ board: outcome.board });`;
  const coordinator = await testModelProvider(server, {
    workspace: pi, name: "Coordinator", by: person, script: [callAnswer("codemode", { code }), "Finished."],
  }, context);
  const client = await server.client(person, context);
  for (const allow of [false, true]) {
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
        for (;;) {
          const revision = inbox.revision.value;
          const [request] = (await inbox.actionablePage({ limit: 1 }, ctx)).rows;
          if (request) {
            assert.deepEqual((await until(agent.subagents, () => true, ctx)).rows, []);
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
      const { log } = await board.readBoard!({}, ctx);
      assert.deepEqual(log.map((e) => `${e.who}:${e.status}`), [
        "builder:running", "builder:done", "reviewer:running", "reviewer:done", "coordinator:note",
      ]);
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
