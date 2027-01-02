import assert from "node:assert/strict";
import { it } from "node:test";
import { componentPage } from "@earendil-works/pi-roam/v1/testing/component";
import { waitFor, within } from "@testing-library/dom";
import { Board, BoardView } from "../contract.ts";
import { update } from "./board.node.ts";

const input = {
  goal: "Prepare release notes",
  workers: [
    { name: "reviewer", harness: "codex", access: "shell", brief: "Read notes", after: ["writer", "check"],
      workspace: "@writer", model: "gpt-test", effort: "high" },
    { name: "writer", access: "edit", brief: "Draft notes", workspace: "worktree" },
    { name: "check", harness: "pi", access: "shell", brief: "Check changes" },
  ],
};

it("shows an idle board's graph and reports, lets a participant post a note and hides controls for viewers", async () => {
  const page = await componentPage({ as: "participant" });
  const board = await page.make(Board, { name: "Release", input });
  await update(page.team, board, { who: "writer", status: "done", text: "Historical report", branch: "draft", folder: "/draft" });
  page.show(board, BoardView);
  const screen = page.screen;
  await screen.findByText("Not live");
  const graph = within(screen.getByRole("region", { name: "Workflow" }));
  assert.equal(graph.getByRole("button", { name: /@writer .*Done.*Pi Roam/ }).getAttribute("aria-pressed"), "true");
  graph.getByRole("button", { name: /@check .*Pi CLI.*CLI default/ });
  graph.getByRole("button", { name: /@reviewer .*Stage 2.*Codex.*gpt-test \(high\)/ });
  graph.getByText("After · @writer + @check");
  const details = within(screen.getByRole("region", { name: "@writer" }));
  details.getByText("Historical report");
  details.getByText("draft · /draft");
  await page.user.type(screen.getByRole("textbox", { name: "Post note" }), "@writer Include the migration.");
  await page.user.click(screen.getByRole("button", { name: "Post note" }));
  await screen.findByText("@writer Include the migration.", { selector: "div" });
  await page.setRole("viewer");
  await waitFor(() => assert.equal(screen.queryByRole("textbox"), null));
  assert.equal(screen.queryByRole("button", { name: "Stop swarm" }), null);
  screen.getByText(input.goal);
});

it("follows a worker's current turn, preserves selection across modes and distinguishes messages, notes and pickup", async () => {
  const page = await componentPage();
  const board = await page.make(Board, { name: "Release", input });
  await update(page.team, board, { kind: "begin" }, { kind: "start", name: "check", through: 0 },
    { who: "check", status: "running", text: "Check changes" }, { name: "check", transcript: "Reading changelog…" });
  page.show(board, BoardView);
  const screen = page.screen;
  await screen.findByText("Reading changelog…");
  const graph = screen.getByRole("region", { name: "Workflow" });
  assert.equal(graph.querySelectorAll("path[data-active]").length, 2);
  const check = within(graph).getByRole("button", { name: /^@check/ });
  const edges = graph.querySelector<SVGPathElement>("path[data-active]")!.ownerSVGElement!.getBoundingClientRect();
  const card = check.getBoundingClientRect();
  assert.ok(Math.abs((edges.top + edges.bottom) / 2 - (card.top + card.bottom) / 2) < 1);
  within(check).getByText(/\d\d:\d\d/);
  await page.user.click(within(graph).getByRole("button", { name: /^@reviewer/ }));
  await screen.findByText("Read notes");
  await page.user.click(screen.getByRole("button", { name: "TUI" }));
  await screen.findByRole("button", { name: "TUI", pressed: true });
  screen.getByText("Read notes");
  assert.equal(graph.querySelectorAll("path[data-active]").length, 0);
  await page.user.click(within(graph).getByRole("button", { name: /@check .*Pi CLI/ }));
  await update(page.team, board, { name: "check", transcript: "Looking at dependencies…" });
  await screen.findByText("Looking at dependencies…");
  await page.user.click(screen.getByRole("button", { name: "@check" }));
  await page.user.type(screen.getByRole("textbox", { name: "Send message" }), "Also verify dates");
  await page.user.click(screen.getByRole("button", { name: "Send message" }));
  await screen.findByText("@check · Queued");
  await page.user.click(screen.getByRole("button", { name: "Note" }));
  await page.user.type(screen.getByRole("textbox", { name: "Post note" }), "@check Just a note");
  await page.user.click(screen.getByRole("button", { name: "Post note" }));
  await within(screen.getByRole("region", { name: "Activity" })).findByText("@check Just a note");
  await page.user.click(screen.getByRole("button", { name: "Message" }));
  await page.user.type(screen.getByRole("textbox", { name: "Send message" }), "@writer @check Include examples");
  await page.user.click(screen.getByRole("button", { name: "Send message" }));
  await screen.findByText("@writer · Queued");
  await update(page.team, board, { kind: "end", name: "check" }, { who: "check", status: "done", text: "Checked" },
    { kind: "start", name: "check", through: 1 }, { who: "check", status: "running", text: "Also verify dates" });
  await screen.findByText("@check · Picked up");
  screen.getByText("@check · Queued");
  within(screen.getByRole("region", { name: "@check" })).getByText("Checked");
  assert.equal(screen.queryByText("Looking at dependencies…"), null);
  // The agent requests the current default even though this viewer switched to TUI.
  await update(page.team, board, { mode: "ui" });
  await screen.findByRole("button", { name: "Dashboard", pressed: true });
  await update(page.team, board, { kind: "interrupt" });
  await waitFor(() => assert.equal(screen.queryByRole("button", { name: "Send message" }), null));
  screen.getByText("@writer · Not picked up");
});

it("gates live controls by role and confirms stop in a narrow German panel", async () => {
  const page = await componentPage({ as: "participant", language: "de", colorScheme: "dark",
    viewport: { width: 340, height: 800, phone: true } });
  const board = await page.make(Board, { name: "Release", input });
  await update(page.team, board, { kind: "begin" }, { mode: "tui" });
  page.show(board, BoardView);
  const screen = page.screen;
  await screen.findByRole("button", { name: "TUI", pressed: true });
  screen.getByRole("textbox", { name: "Notiz senden" });
  assert.equal(screen.queryByRole("button", { name: "Swarm stoppen" }), null);
  await page.setRole("editor");
  await screen.findByRole("textbox", { name: "Nachricht senden" });
  await page.user.click(screen.getByRole("button", { name: "@all" }));
  await page.user.type(screen.getByRole("textbox", { name: "Nachricht senden" }), "Bitte prüfen");
  await page.user.click(screen.getByRole("button", { name: "Nachricht senden" }));
  await screen.findByText("@all Bitte prüfen", { selector: "div" });
  screen.getByText(/Runden 3\/8/);
  const pane = screen.getByRole("region", { name: "Swarm-Board" });
  assert.equal(pane.scrollWidth, pane.clientWidth);
  await page.user.click(screen.getByRole("button", { name: "Übersicht" }));
  await screen.findByRole("button", { name: "Übersicht", pressed: true });
  assert.equal(pane.scrollWidth, pane.clientWidth);
  await page.user.click(screen.getByRole("button", { name: "Swarm stoppen" }));
  await screen.findByText("Diesen Swarm stoppen?");
  await page.user.keyboard("{Escape}");
  await waitFor(() => assert.equal(screen.queryByRole("button", { name: "Stopp bestätigen" }), null));
  await page.user.click(screen.getByRole("button", { name: "Swarm stoppen" }));
  await page.user.click(await screen.findByRole("button", { name: "Stopp bestätigen" }));
  await screen.findByText("Wird gestoppt");
  assert.equal(screen.queryByRole("button", { name: "Swarm stoppen" }), null);
  assert.equal(screen.queryByRole("textbox", { name: "Nachricht senden" }), null);
  await update(page.team, board, { kind: "finish", seen: 1, complete: false });
  await screen.findByText("Gestoppt", { selector: "strong" });
});
