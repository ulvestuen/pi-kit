import assert from "node:assert/strict";
import { it } from "node:test";
import type { Live, Plan, Step } from "../contract.ts";
import { advance, direct, emptyLive } from "../live.ts";
import { type Control, schedule } from "../workflow.ts";

const plan: Plan = { goal: "test", workers: [
  { name: "author", brief: "Draft", access: "edit", workspace: "worktree" },
  { name: "review", brief: "Check", access: "read", after: ["author"], workspace: "@author" },
] };

it("routes only explicit leading addresses and charges the wake budget by distinct target", () => {
  const start = advance(emptyLive, { kind: "begin" }, 10);
  const send = (text: string, live = start) => direct(live, plan, "Editor", text, 11);
  for (const invalid of ["@author", "@author @ghost help", "ping @review", "@review! hi", "@all ", "@main hi"]) {
    assert.throws(() => send(invalid));
  }
  assert.deepEqual(send("@review: ask @author").messages[0]!.targets, ["review"]);
  assert.deepEqual(send(" @review,@author @review hi").messages[0]!.targets, ["review", "author"]);
  let current = start;
  for (let i = 0; i < 4; i++) current = send("@all hi", current);
  assert.throws(() => send("@review hi", current), /eight/);
  assert.throws(() => send("@review hi", emptyLive));
  assert.throws(() => send("@review hi", { ...start, phase: "stopping" }));
});

function controls(plan: Plan) {
  let now = 0;
  let state: Live = advance(emptyLive, { kind: "begin" }, ++now);
  let wake = Promise.withResolvers<void>();
  const control: Control = {
    current: () => state,
    changed: () => wake.promise,
    step: async (step: Step) => state = advance(state, step, ++now),
  };
  return { control, send(text: string) {
    state = direct(state, plan, "Editor", text, ++now);
    wake.resolve();
    wake = Promise.withResolvers<void>();
  } };
}

it("coalesces mid-turn messages before releasing a dependency and lets a last-second send win over finish", async () => {
  const { control, send } = controls(plan);
  const step = control.step;
  let closing = false;
  control.step = async (s) => {
    if (!closing && s.kind === "finish") { closing = true; send("@review one more"); }
    return step(s);
  };
  let created = 0;
  const sequence: string[] = [];
  const results = await schedule(plan, {
    control, checkout: async () => ({ folder: `/tmp/${++created}`, branch: "draft" }), record: async () => {},
    spawn: async ({ name }, deps, checkout, turn) => {
      assert.equal(checkout?.folder, "/tmp/1");
      sequence.push(`${name} ${turn.messages.length}`);
      if (!turn.previous && name === "author") {
        send("@all update");
        send("@author add tests");
        return { status: "blocked", text: "first pass" };
      }
      if (name === "review") assert.equal(deps[0]!.text, "author 2");
      return { status: "done", text: sequence.at(-1)! };
    },
  });
  assert.equal(created, 1);
  assert.deepEqual(sequence, ["author 0", "author 2", "review 1", "review 1"]);
  assert.equal(control.current().phase, "done");
  assert.equal(results[0]!.text, "author 2");
  assert.throws(() => send("@review too late"));
});

it("wakes a finished worker in a free slot without a global barrier or concurrent writers", async () => {
  const team: Plan = { ...plan, workers: [...plan.workers, { name: "slow", brief: "Read", access: "read" }], maxActive: 3 };
  const { control, send } = controls(team);
  const release = Promise.withResolvers<void>();
  const sequence: string[] = [];
  await schedule(team, {
    control, checkout: async () => ({ folder: "/tmp/draft", branch: "draft" }), record: async () => {},
    spawn: async ({ name }, _, _checkout, turn) => {
      if (name === "slow") await release.promise;
      if (turn.previous) release.resolve();
      if (name === "review") {
        send("@author please fix this");
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
      sequence.push(name);
      return { status: "done", text: name };
    },
  });
  assert.deepEqual(sequence, ["author", "review", "author", "slow"]);
});
