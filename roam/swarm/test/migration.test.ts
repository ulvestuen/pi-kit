import assert from "node:assert/strict";
import { it } from "node:test";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT as context, defineFacet, nul, union, until } from "@earendil-works/pi-roam/v1";
import { thingServer } from "@earendil-works/pi-roam/v1/server";
import { kindServer } from "@earendil-works/pi-roam/v1/testing";
import { Approval, Board, BoardV1, BoardV2, Log, Plan, PlanV1 } from "../contract.ts";
import { swarm } from "../plugin.ts";
import server from "../server.ts";

it("reads saved Roam-only boards and pending approvals after upgrading to mixed plans", async (t) => {
  const plan = { goal: "Review", workers: [{ name: "reader", brief: "Read", access: "read" }] };
  assert.deepEqual(Approval.inputAt(plan, 1), plan);
  assert.deepEqual(Approval.answerAt({ allow: true }, 1), { allow: true });

  const Plans = swarm.thingValue(BoardV1, "plans", { version: 1, schema: union([PlanV1, nul()]), empty: null });
  const Activity = swarm.thingValue(BoardV1, "activity", { version: 1, schema: Log, empty: [] });
  const old = defineFacet((host) => {
    thingServer(host, BoardV1, {
      values: [Plans, Activity],
      making: async ({ thing, input }, ctx) => {
        await Plans.start(thing, input, ctx);
        await Activity.start(thing, [{ who: "reader", status: "done", text: "Old report" }], ctx);
      },
      implement: () => { throw new Error("Open only after reload"); },
    });
  });
  const name = "ulvestuen.swarm";
  const root = fileURLToPath(new URL("../", import.meta.url));
  const world = await kindServer({ name, root, server: old }, BoardV1, context);
  t.after(() => world.close());
  const person = await world.person("Editor");
  const thing = await world.thingIn(world.pi, "Old board", plan);
  await world.world.reload(name, context, server);
  await world.host.root(async (ctx) => {
    const board = await ctx.get(Board.contract, { workspace: world.pi, thing });
    const current = await board.readBoard!({}, ctx);
    assert.deepEqual(current.plan, plan);
    assert.equal(current.log[0]!.text, "Old report");
    assert.equal((await until(board.live!, () => true, ctx)).phase, "idle");
  }, context, { principal: person });
});

it("upgrades a mixed v2 board without resuming old workers or turning notes into commands", async (t) => {
  const plan = { goal: "Review", workers: [{ name: "reader", brief: "Read", access: "shell", harness: "codex" }] };
  const Plans = swarm.thingValue(BoardV2, "plans", { version: 2, schema: union([Plan, nul()]), empty: null,
    migrate: (old) => old as Plan | null });
  const Activity = swarm.thingValue(BoardV2, "activity", { version: 1, schema: Log, empty: [] });
  const old = defineFacet((host) => {
    thingServer(host, BoardV2, {
      values: [Plans, Activity],
      making: async ({ thing, input }, ctx) => {
        await Plans.start(thing, input, ctx);
        await Activity.start(thing, [{ who: "Human", status: "note", text: "@all repeat" }], ctx);
      },
      implement: () => { throw new Error("Open only after reload"); },
    });
  });
  const name = "ulvestuen.swarm";
  const root = fileURLToPath(new URL("../", import.meta.url));
  const world = await kindServer({ name, root, server: old }, BoardV2, context);
  t.after(() => world.close());
  const person = await world.person("Editor");
  const thing = await world.thingIn(world.pi, "Old board", plan);
  await world.world.reload(name, context, server);
  await world.host.root(async (ctx) => {
    const board = await ctx.get(Board.contract, { workspace: world.pi, thing });
    const current = await board.readBoard!({}, ctx);
    assert.deepEqual(current.plan, plan);
    assert.equal(current.log[0]!.text, "@all repeat");
    assert.deepEqual(await until(board.live!, () => true, ctx), { phase: "idle", mode: "ui", messages: [], workers: [] });
    await assert.rejects(board.direct!({ text: "@reader go" }, ctx));
    assert.equal(board.advance, undefined);
  }, context, { principal: person });
});
