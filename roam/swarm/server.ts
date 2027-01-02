import { type Ctx, defineFacet, forbidden, invalid, nul, type PiRoamPrincipal, union } from "@earendil-works/pi-roam/v1";
import { serveRequestTypes, thingServer } from "@earendil-works/pi-roam/v1/server";
import { Approval, Board, type Event, Live, Log, Plan } from "./contract.ts";
import { advance, direct, emptyLive } from "./live.ts";
import { swarm } from "./plugin.ts";

const Plans = swarm.thingValue(Board, "plans", {
  version: 2, schema: union([Plan, nul()]), empty: null,
  // All v1 workers are implicit Roam workers. Never reinterpret a saved plan as a CLI invocation.
  migrate: (old) => old as Plan | null,
});
const Activity = swarm.thingValue(Board, "activity", { version: 1, schema: Log, empty: [] });

const Run = swarm.thingValue(Board, "run", { version: 1, schema: Live, empty: emptyLive });

export default defineFacet((host, self) => {
  serveRequestTypes(self, [Approval]);
  thingServer(host, Board, {
    values: [Plans, Activity, Run],
    making: async ({ thing, input }, ctx) => { await Plans.start(thing, input, ctx); },
    implement: ({ thing, self }) => {
      const plan = Plans.at(self, thing);
      const log = Activity.at(self, thing);
      const live = Run.at(self, thing);
      const stop = (_args: object, ctx: Ctx<PiRoamPrincipal>) => live.update((state) =>
        state.phase === "running" ? { ...state, phase: "stopping" } : state, ctx);
      function author(ctx: Ctx<PiRoamPrincipal>) {
        if (ctx.principal?.kind !== "person") throw forbidden("Only people can write as a person.");
        return `Human · ${ctx.principal.name}`.slice(0, 200);
      }
      function append(event: Event, ctx: Ctx<PiRoamPrincipal>) {
        return log.update((entries) => {
          // Leave room for lifecycle events even if workers post many notes.
          if (event.status === "note" && entries.filter((e) => e.status === "note").length >= 64)
            throw invalid("args", "The board already has 64 notes.");
          return [...entries, event];
        }, ctx);
      }
      return {
        plan: () => self.derive([plan.value], ([p]) => p!),
        log: () => log.value,
        live: () => live.value,
        advance: async (step, ctx) => {
          const now = Date.now();
          await live.update((current) => advance(current, step, now), ctx);
          const { phase, messages } = live.value.value;
          return { phase, messages };
        },
        progress: ({ name, transcript }, ctx) => live.update((current) => {
          const worker = current.workers.find((w) => w.name === name);
          if (worker && worker.endedAt === undefined) worker.transcript = transcript;
          return current;
        }, ctx),
        // A repeat of the same command must also override a local toggle made since the last open.
        display: ({ mode }, ctx) => live.update((current) => ({ ...current, mode, modeVersion: (current.modeVersion ?? 0) + 1 }), ctx),
        direct: ({ text }, ctx) => {
          const who = author(ctx);
          const now = Date.now();
          return live.update((current) => {
            try { return direct(current, plan.value.value!, who, text, now); }
            catch (error) { throw invalid("args", String(error)); }
          }, ctx);
        },
        stop,
        requestStop: stop,
        readBoard: async () => ({ plan: plan.value.value!, log: log.value.value }),
        append,
        comment: ({ text }, ctx) => append({ status: "note", text, who: author(ctx) }, ctx),
      };
    },
  });
});
