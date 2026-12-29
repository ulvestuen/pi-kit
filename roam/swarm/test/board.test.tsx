import assert from "node:assert/strict";
import { it } from "node:test";
import { componentPage } from "@earendil-works/pi-roam/v1/testing/component";
import { waitFor } from "@testing-library/dom";
import { Board, BoardView } from "../contract.ts";

it("shows the handoff graph, posts a human note, and hides the composer for viewers", async () => {
  const page = await componentPage({ as: "participant" });
  const board = await page.make(Board, {
    name: "Release",
    input: {
      goal: "Prepare release notes",
      workers: [
        { name: "writer", access: "edit", brief: "Draft notes", workspace: "worktree" },
        { name: "reviewer", harness: "codex", access: "shell", brief: "Read notes", after: ["writer"], workspace: "@writer",
          model: "gpt-test", effort: "high" },
        { name: "check", harness: "pi", access: "shell", brief: "Check changes" },
      ],
    },
  });
  page.show(board, BoardView);
  await page.screen.findByText("After · @writer");
  await page.screen.findByText("@writer · Pi Roam");
  await page.screen.findByText("@reviewer · Codex");
  await page.screen.findByText(/gpt-test \(high\)/);
  await page.screen.findByText("@check · Pi CLI");
  await page.screen.findByText(/CLI default/);
  await page.user.type(await page.screen.findByRole("textbox", { name: "Post note" }), "Include the migration.");
  await page.user.click(await page.screen.findByRole("button", { name: "Post note" }));
  await page.screen.findByText("Include the migration.", { selector: "div" });
  await page.setRole("viewer");
  await waitFor(() => assert.equal(page.screen.queryByRole("button", { name: "Post note" }), null));
  await page.screen.findByText("Prepare release notes");
});
