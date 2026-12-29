import assert from "node:assert/strict";
import { it } from "node:test";
import { cliReport } from "../cli.ts";
import type { Event, Worker } from "../contract.ts";
import { type Operations, schedule, validate, worktreeCommand } from "../workflow.ts";

const worker = (name: string, other: Partial<Worker> = {}): Worker => ({ name, access: "read", brief: name, ...other });
const done = { status: "done", text: "ok" } as const;
const ops: Operations = {
  record: async () => {},
  checkout: async ({ name }) => ({ branch: `swarm/${name}`, folder: `/tmp/${name}` }),
  spawn: async () => done,
};

it("validates the whole graph before checkout or delegation", async () => {
  for (const workers of [
    [worker("main")], [worker("same"), worker("same")], [worker("bad/name")],
    [worker("empty", { brief: " " })], [worker("loop", { after: ["loop"] })],
    [worker("a", { after: ["b"] }), worker("b", { after: ["a"] })],
    [worker("orphan", { after: ["missing"] })], [worker("a"), worker("b", { after: ["a", "a"] })],
    [worker("shell", { workspace: "/unapproved/path" })],
    [worker("a"), worker("b", { workspace: "@a", after: ["a"] })],
    [worker("a", { workspace: "worktree" }), worker("b", { workspace: "@a" })],
  ]) {
    const events: Event[] = [];
    await assert.rejects(schedule({ goal: "test", workers }, { ...ops, record: async (e) => { events.push(e); } }));
    assert.deepEqual(events, []);
  }
  assert.throws(() => validate({ goal: " ", workers: [worker("a")] }));
});

it("rejects unsupported harness settings before approval instead of widening access or substituting", () => {
  for (const settings of [
    { harness: "unknown" }, { harness: "pi", access: "read" }, { harness: "codex", access: "edit" },
    { harness: "claude", context: "fork" }, { harness: "agy", model: { provider: "x", model: "y", thinking: "off" } },
    { harness: "pi", model: "--extension" }, { harness: "codex", model: "test; echo" },
    { harness: "claude", effort: "off" }, { harness: "roam", effort: "low" }, { model: "cli-id" },
  ]) {
    const w = { ...worker("check"), access: "shell", ...settings } as Worker;
    assert.throws(() => validate({ goal: "review", workers: [w] }));
  }
});

it("accepts only a complete, bounded CLI handoff and never copies diagnostics into an error", () => {
  const answer = JSON.stringify({ status: "done", report: "ok" });
  assert.deepEqual(cliReport("pi", answer), done);
  assert.deepEqual(cliReport("claude", "```json\n" + answer + "\n```"), done);
  for (const text of ["", "private diagnostics", "{}", "null", answer + answer,
    JSON.stringify({ status: "done", report: " " }), JSON.stringify({ status: "done", report: "x".repeat(4001) }),
    JSON.stringify({ status: "success", report: "wrong status" })]) {
    assert.throws(() => cliReport("codex", text), { message: "codex did not return a valid Swarm report." });
  }
  const event = { event: "result", result: { status: "ERROR", response: answer } };
  assert.throws(() => cliReport("agy", JSON.stringify(event)), /valid Swarm report/);
});

it("fills open slots without waiting for slow siblings, then joins all reports in declared order", async () => {
  const order: string[] = [];
  let active = 0;
  let peak = 0;
  const release = Promise.withResolvers<void>();
  const workers = [worker("join", { after: ["fast", "slow", "next"] }), worker("slow"), worker("fast"), worker("next")];
  const results = await schedule({ goal: "test", workers, maxActive: 2 }, {
    ...ops,
    spawn: async ({ name }, inputs) => {
      peak = Math.max(peak, ++active);
      if (name === "slow") await release.promise;
      if (name === "next") release.resolve();
      order.push(name);
      active--;
      return { status: "done", text: inputs.length ? inputs.map((e) => e.text).join("/") : name };
    },
  });
  assert.equal(peak, 2);
  assert.deepEqual(order, ["fast", "next", "slow", "join"]);
  assert.equal(results[0]!.text, "fast/slow/next");
});

it("failure and blocked reports skip only their descendants", async () => {
  const workers = [worker("failed"), worker("blocked"), worker("peer"), worker("join", { after: ["failed", "blocked"] }),
    worker("later", { after: ["join"] }), worker("other", { after: ["peer"] })];
  const results = await schedule({ goal: "test", workers }, {
    ...ops,
    spawn: async ({ name }) => {
      if (name === "failed") throw new Error("not available");
      if (name === "blocked") return { status: "blocked", text: "need help" };
      return done;
    },
  });
  assert.deepEqual(results.map((r) => r.status), ["failed", "blocked", "done", "skipped", "skipped", "done"]);
  assert.match(results[3]!.text, /failed, blocked/);
});

it("serializes shared edits but passes an isolated checkout through chained handoffs", async () => {
  const workers = [worker("a", { access: "edit" }), worker("b", { access: "shell" }),
    worker("isolated", { workspace: "worktree", access: "edit" }),
    worker("verify", { after: ["isolated"], workspace: "@isolated" }),
    worker("fix", { after: ["verify"], workspace: "@verify", access: "edit" })];
  const log: string[] = [];
  const results = await schedule({ goal: "test", workers, maxActive: 4 }, {
    ...ops, record: async (e) => { log.push(`${e.who}:${e.status}`); },
  });
  assert.ok(log.indexOf("a:done") < log.indexOf("b:running"));
  assert.ok(log.indexOf("isolated:running") < log.indexOf("a:done"));
  assert.equal(results.at(-1)!.folder, "/tmp/isolated");
  assert.equal(results.at(-1)!.branch, "swarm/isolated");
});

it("never falls back to the inherited directory on worktree failure", async () => {
  const results = await schedule({ goal: "test", workers: [worker("a", { workspace: "worktree" })] }, {
    ...ops, checkout: async () => { throw new Error("Git unavailable"); },
  });
  assert.deepEqual(results, [{ who: "a", status: "failed", text: "Git unavailable" }]);
  const base = "a".repeat(40);
  for (const bad of [";echo x", "-help", "$(pwd)", "a/b", "a\nb"]) {
    assert.throws(() => worktreeCommand("123456789abc", bad, base));
    assert.throws(() => worktreeCommand(bad, "build", base));
    assert.throws(() => worktreeCommand("123456789abc", "build", bad));
  }
});
