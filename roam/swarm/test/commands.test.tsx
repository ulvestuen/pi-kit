import assert from "node:assert/strict";
import { it } from "node:test";
import { type SessionId, sessionOf } from "@earendil-works/pi-roam/v1";
import { ROOT_MAIN } from "@earendil-works/pi-roam/v1/sessions";
import { componentPage } from "@earendil-works/pi-roam/v1/testing/component";
import { slotOf, useRegistry } from "@earendil-works/pi-roam/v1/web";
import { CommandMenuButton } from "@earendil-works/pi-roam/v1/web/commands";
import { SessionParts, type SessionSide, SessionSideProvider } from "@earendil-works/pi-roam/v1/web/transcript";
import { within } from "@testing-library/dom";
import { useState } from "react";
import { BoardMode } from "../commands.tsx";
import { Board } from "../contract.ts";
import { swarm } from "../plugin.ts";
import { update } from "./board.node.ts";

// Mount the actual palette and our registered session part against the case workspace, without starting a worker.
function Area({ session }: { session: SessionId }) {
  const part = useRegistry(SessionParts)?.find((entry) => entry.part === swarm.id("status"));
  const [shown, show] = useState("");
  if (part?.slot !== "side" || !part.commands) return null;
  const side: SessionSide = {
    area: "test", open: (target: string | { part: string }) => show(typeof target === "string" ? target : target.part),
  };
  return (
    <SessionSideProvider value={side}>
      <CommandMenuButton />
      <part.commands session={session} conversation={ROOT_MAIN} side={side} />
      {shown === part.part ? <part.component session={session} conversation={ROOT_MAIN} piece={[]} onPiece={() => {}} />
        : <output>{shown}</output>}
    </SessionSideProvider>
  );
}

it("opens this session's boards from palette aliases and the status pane without a model turn", async () => {
  const page = await componentPage({ as: "viewer" });
  const input = { goal: "Release", workers: [{ name: "review", brief: "Review notes", access: "read" }] };
  const first = await page.make(Board, { name: "First run", input });
  page.render(<Area session={sessionOf(page.team)} />);
  await page.loaded();
  async function choose(query: string) {
    await page.user.click(await page.screen.findByRole("button", { name: "Search Pi" }));
    await page.user.type(await page.screen.findByPlaceholderText("Search commands, sessions, and documents…"), query);
    await page.user.keyboard("{Enter}");
  }
  await choose("/swarm tui");
  await page.screen.findByText(first);
  assert.equal(slotOf(page.host, BoardMode, first).read()?.mode, "tui");
  const next = await page.make(Board, { name: "Next run", input });
  await page.loaded();
  await choose("/swarm ui");
  await page.user.click(await page.screen.findByText("Next run"));
  await page.screen.findByText(next);
  assert.equal(slotOf(page.host, BoardMode, next).read()?.mode, "ui");
  await update(page.team, next, { kind: "begin" }, { kind: "start", name: "review", through: 0 });
  await choose("/swarm status");
  await page.screen.findByText("First run");
  await page.screen.findByText("Next run");
  assert.equal(page.screen.queryByRole("button", { name: "Stop swarm" }), null);
  const running = (await page.screen.findByText("@review")).closest("article")!;
  within(running).getByText(/Running · 1 active/);
  await page.user.click(within(running).getByRole("button", { name: "Open swarm TUI" }));
  await page.screen.findByText(next);
  assert.equal(slotOf(page.host, BoardMode, next).read()?.mode, "tui");
  await page.setRole("editor");
  await page.loaded();
  await choose("/swarm stop");
  await page.user.click(await page.screen.findByText("Next run"));
  const confirm = await page.screen.findByRole("button", { name: "Confirm stop" });
  const writes = () => page.calls.log.filter((call) => call.contract === Board.name);
  assert.equal(writes().length, 0);
  await page.user.click(confirm);
  await page.loaded();
  await choose("/swarm status");
  await page.screen.findByText(/Stopping/);
  assert.deepEqual(writes().map((call) => call.method), ["stop"]);
});
