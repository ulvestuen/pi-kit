import { BACKGROUND_CONTEXT as context, type IdOf, sessionOf, type WorkspaceId, withTicks } from "@earendil-works/pi-roam/v1";
import { caseServer, ids, thingsStore } from "@earendil-works/pi-roam/v1/testing";
import { Board, type Event, type Live, type Step } from "../contract.ts";

type Change = Step | Event | { name: string; transcript: string } | { mode: Live["mode"] };

// Drive the isolated component server as its coordinator. No worker processes or providers.
export async function update(workspace: WorkspaceId, thing: IdOf<typeof Board>, ...changes: Change[]) {
  const { host } = caseServer();
  const session = sessionOf(workspace);
  const by = { kind: "plugin", plugin: ids.plugin("test.maker") } as const;
  const store = await thingsStore(host, context);
  await store.setRole({ workspace, party: { kind: "agent", session }, role: "editor", source: by, by }, context);
  await host.root(async (ctx) => {
    const write = withTicks(await ctx.get(Board.contract, { workspace, thing }), "write")!;
    for (const change of changes) {
      if ("mode" in change) await write.display(change, ctx);
      else if ("transcript" in change) await write.progress(change, ctx);
      else if ("status" in change) await write.append(change, ctx);
      else await write.advance(change, ctx);
    }
  }, context, { principal: { kind: "worker", session } });
}
