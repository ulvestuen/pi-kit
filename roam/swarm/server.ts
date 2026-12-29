import { type Ctx, defineFacet, forbidden, invalid, nul, type PiRoamPrincipal, union } from "@earendil-works/pi-roam/v1";
import { serveRequestTypes, thingServer } from "@earendil-works/pi-roam/v1/server";
import { Approval, Board, type Event, Log, Plan } from "./contract.ts";
import { swarm } from "./plugin.ts";

const Plans = swarm.thingValue(Board, "plans", {
  version: 2, schema: union([Plan, nul()]), empty: null,
  // All v1 workers are implicit Roam workers. Never reinterpret a saved plan as a CLI invocation.
  migrate: (old) => old as Plan | null,
});
const Activity = swarm.thingValue(Board, "activity", { version: 1, schema: Log, empty: [] });

export default defineFacet((host, self) => {
  serveRequestTypes(self, [Approval]);
  thingServer(host, Board, {
    values: [Plans, Activity],
    making: async ({ thing, input }, ctx) => { await Plans.start(thing, input, ctx); },
    implement: ({ thing, self }) => {
      const plan = Plans.at(self, thing);
      const log = Activity.at(self, thing);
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
        readBoard: async () => ({ plan: plan.value.value!, log: log.value.value }),
        append,
        comment: ({ text }, ctx) => {
          if (ctx.principal?.kind !== "person") throw forbidden("Only people can comment as a person.");
          const who = `Human · ${ctx.principal.name}`.slice(0, 200);
          return append({ status: "note", text, who }, ctx);
        },
      };
    },
  });
});
