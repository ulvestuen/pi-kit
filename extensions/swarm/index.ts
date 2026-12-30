// /swarm, or swarm_start when the user asks in words: turn this session into the coordinator of headless workers that
// collaborate on a shared append-only board.
// Workers wake only on @mentions; a 127.0.0.1 web page shows the roster, the board,
// and each worker's transcript, and lets the human post. See README.md.

import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { getSupportedThinkingLevels, StringEnum } from "@earendil-works/pi-ai";
import { Type } from "typebox";

import { chmodSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { piInvocation } from "./driver.ts";
import { closePanes, openPanes, tuiHost, viewerCommand, type SwarmPanes } from "./panes.ts";
import { describePlan, type PlanInput, type SwarmPlan } from "./plan.ts";
import { planToText, showPlanDialog, textToPlan } from "./plan-dialog.ts";
import { COORDINATOR } from "./router.ts";
import { parseSwarmArgs, resolveLimits, Swarm, type SwarmLimits } from "./swarm.ts";
import { HARNESSES } from "./worker.ts";
import { describeStatus } from "./worktree.ts";
import { formatMessages } from "./worker-ext.ts";

const VIEWER = join(dirname(fileURLToPath(import.meta.url)), "viewer.mjs");

/** Coordinator tools, active only while a swarm runs. swarm_start is always active, so it is not listed. */
export const SWARM_TOOLS = ["swarm_plan", "swarm_status", "swarm_kill", "board_post", "board_read"];

const HELP = [
  "/swarm <goal> [--max-active N] [--max-workers N] [--max-wakes N] [--port N]  start a swarm; this session coordinates",
  "/swarm plan    show the workflow: planned workers, handoffs, and live states",
  "/swarm ui      show and open the local web UI",
  "/swarm tui     workflow pane (top right) and board pane (bottom right) in Rex or Herdr App; click a worker for its worklog",
  "/swarm status  roster, queue, and worktrees",
  "/swarm stop    stop workers and the web UI; report unmerged worktrees",
].join("\n");

/** When the coordinator must ask for plan approval. The model judges the wording; a keyword match would confuse "review the diff" with this. */
const REVIEW_RULE =
  "Set review: true in swarm_plan only when the user explicitly asked, in any wording or language, to see, review, or approve the plan before the swarm runs. Asking for reviewers or for a review of code or results is not such a request, and neither is your own caution. Otherwise omit it and do not ask for approval.";

export function coordinatorRules(swarm: Pick<Swarm, "id" | "goal" | "limits">): string {
  return [
    `You are @coordinator of Pi swarm ${swarm.id}. Goal: ${swarm.goal}`,
    "- Split the goal into a few non-overlapping tracks with clear owners and done criteria, and propose all workers at once with swarm_plan. The plan is approved automatically and its workers are spawned and briefed on the board at once.",
    `- ${REVIEW_RULE} Then nothing runs until the user approves the plan in a dialog, where they can also edit it or send feedback.`,
    "- Give every planned worker a handoff list: the members it reports to when done (a peer such as verifier, or coordinator). Workers that receive a handoff start when it arrives; the others start at once.",
    "- Once a plan is approved the swarm runs hands-off: to recover from errors or add workers later, call swarm_plan again with only the new workers; they start at once. Do not wait for or ask the user.",
    '- Use workspace "worktree" for every worker that edits files in parallel with others; use "inherit" (shared checkout) for readers, reviewers, and verifiers. A worktree is not a sandbox.',
    "- Default to Pi. For native Claude Code, Codex, or Antigravity CLI, select claude, codex, or agy respectively. Ask before substituting another harness or provider.",
    "- Wire collaboration in the briefs too: say who hands work to whom (for example builder → @verifier → @coordinator).",
    `- Workers wake only when mentioned and report with @coordinator. After spawning, end your turn: you are woken with unread board messages. Never poll swarm_status in a loop.`,
    "- Merge finished worktree branches yourself (git merge in the main checkout), then swarm_kill the worker to remove its worktree. swarm_kill refuses unmerged work unless force is set; only force when the user agrees to discard it.",
    `- At most ${swarm.limits.maxActive} workers run at once (more wait in a queue), at most ${swarm.limits.maxWorkers} exist at once.`,
    "- Messages from @human are the user's steering; follow them. When the goal is met, summarize the outcome for the user and tell them they can run /swarm stop.",
  ].join("\n");
}

function modelSpec(ctx: ExtensionContext, thinking: string): string | undefined {
  if (!ctx.model) return undefined;
  const base = `${ctx.model.provider}/${ctx.model.id}`;
  return thinking && thinking !== "off" ? `${base}:${thinking}` : base;
}

function text(t: string, details: unknown = {}) {
  return { content: [{ type: "text" as const, text: t }], details };
}

export default function swarmExtension(pi: ExtensionAPI) {
  // Workers load the user's extensions too; their board tools come from worker-ext.ts, and they cannot nest swarms.
  if (process.env.PI_SWARM_ROLE === "worker") return;

  let swarm: Swarm | null = null;
  let starting = false;
  /** The user asked to review the plan and has not approved one since; revised plans stay gated even without the flag. */
  let reviewPending = false;
  let statusCtx: ExtensionContext | null = null;
  let offStatus: (() => void) | null = null;
  let panes: SwarmPanes | null = null;
  const execCli = (command: string, args: string[]) => pi.exec(command, args, { timeout: 15_000 });

  const need = (): Swarm => {
    if (!swarm) throw new Error("No swarm is running. Start one with swarm_start or /swarm <goal>.");
    return swarm;
  };

  const setTools = (on: boolean) => {
    const active = new Set(pi.getActiveTools());
    for (const name of SWARM_TOOLS) on ? active.add(name) : active.delete(name);
    pi.setActiveTools([...active]);
  };

  const footer = () => {
    if (!swarm || !statusCtx) return;
    const counts = new Map<string, number>();
    for (const m of swarm.liveMembers()) counts.set(m.state, (counts.get(m.state) ?? 0) + 1);
    const parts = [...counts].map(([state, n]) => `${n} ${state}`);
    try {
      statusCtx.ui.setStatus("swarm", `swarm ${parts.join(" · ") || "no workers"}`);
    } catch {
      /* the context can be gone after a session replacement */
    }
  };

  const teardown = async (cleanup: boolean): Promise<string | null> => {
    const current = swarm;
    if (!current) return null;
    swarm = null;
    offStatus?.();
    offStatus = null;
    try {
      statusCtx?.ui.setStatus("swarm", undefined);
    } catch {}
    statusCtx = null;
    setTools(false);
    if (panes) await closePanes(panes, execCli);
    panes = null;
    const report = await current.stop(cleanup);
    return Swarm.describeStop(report, current.store.dir);
  };

  /** Start a swarm with this session as coordinator and turn its tools on. Shared by /swarm and swarm_start. */
  const startSwarm = async (goal: string, options: { limits: Partial<SwarmLimits>; port?: number }, ctx: ExtensionContext): Promise<Swarm> => {
    if (swarm || starting) throw new Error("A swarm is already open or starting. The user can end it with /swarm stop.");
    starting = true;
    try {
      swarm = await Swarm.start({
        goal,
        cwd: ctx.cwd,
        pi: piInvocation(),
        port: options.port,
        ...options.limits,
        coordinatorModel: modelSpec(ctx, pi.getThinkingLevel()),
        validatePiEffort: (model, effort) => {
          const slash = model.indexOf("/");
          const entry = slash > 0 && ctx.modelRegistry.find(model.slice(0, slash), model.slice(slash + 1));
          if (!entry) throw new Error(`Explicit Pi effort requires a known provider/model; ${model} was not found.`);
          if (!getSupportedThinkingLevels(entry).some((level) => level === effort)) throw new Error(`Pi model ${model} does not support effort ${effort}.`);
        },
        coordinator: {
          deliver: async (body) => {
            pi.sendMessage({ customType: "swarm-board", content: body, display: true }, { triggerTurn: true, deliverAs: "followUp" });
          },
          stop: async () => undefined,
        },
      });
    } finally {
      starting = false;
    }
    reviewPending = false;
    statusCtx = ctx;
    offStatus = swarm.onEvent((event) => event.type === "roster" && footer());
    footer();
    setTools(true);
    return swarm;
  };

  const openUrl = async (url: string) => {
    const [cmd, args] = process.platform === "darwin" ? ["open", [url]] : process.platform === "win32" ? ["cmd", ["/c", "start", "", url]] : ["xdg-open", [url]];
    await pi.exec(cmd as string, args as string[], { timeout: 5_000 }).catch(() => undefined);
  };

  pi.on("session_start", async () => {
    // Nothing survives a reload: keep the coordinator tools off until a swarm starts.
    if (!swarm) setTools(false);
  });

  pi.on("session_shutdown", async () => {
    await teardown(false);
  });

  pi.on("before_agent_start", async (event) => {
    if (swarm) event.systemPromptOptions.sections.swarm = coordinatorRules(swarm);
    else delete event.systemPromptOptions.sections.swarm;
  });

  pi.on("agent_start", async () => {
    await swarm?.router.working(COORDINATOR);
  });

  pi.on("agent_settled", async () => {
    await swarm?.router.settled(COORDINATOR);
  });

  pi.registerCommand("swarm", {
    description: "Coordinate headless workers on a shared @mention board (/swarm <goal> | plan | ui | tui | status | stop)",
    getArgumentCompletions: (prefix: string) => {
      const items = ["plan", "ui", ...("host" in tuiHost(process.env) ? ["tui"] : []), "status", "stop"].filter((v) => v.startsWith(prefix)).map((value) => ({ value, label: value }));
      return items.length ? items : null;
    },
    handler: async (args, ctx) => {
      let command: ReturnType<typeof parseSwarmArgs>;
      try {
        command = parseSwarmArgs(args);
      } catch (error: any) {
        ctx.ui.notify(`${error.message}\n\n${HELP}`, "error");
        return;
      }
      if (command.action === "help") {
        ctx.ui.notify(swarm ? `Swarm ${swarm.id} running: ${swarm.url}\n\n${HELP}` : HELP, "info");
        return;
      }
      if (command.action === "ui") {
        if (!swarm) return ctx.ui.notify("No swarm is running.", "warning");
        ctx.ui.notify(`Swarm UI: ${swarm.url}`, "info");
        if (ctx.mode === "tui") await openUrl(swarm.url);
        return;
      }
      if (command.action === "plan") {
        if (!swarm) return ctx.ui.notify("No swarm is running.", "warning");
        const current = swarm;
        if (ctx.mode !== "tui") return ctx.ui.notify(current.plan ? describePlan(current.plan) : "The coordinator has not proposed a plan yet.", "info");
        await showPlanDialog(ctx, liveView(current, true));
        return;
      }
      if (command.action === "tui") {
        const host = tuiHost(process.env);
        if ("error" in host) return ctx.ui.notify(host.error, "error");
        if (ctx.mode !== "tui") return ctx.ui.notify("/swarm tui works only in Pi's interactive terminal UI.", "error");
        if (!swarm) return ctx.ui.notify("No swarm is running. Start one with /swarm <goal>, then run /swarm tui.", "warning");
        if (panes) return ctx.ui.notify(`The swarm panes are already open in ${panes.host}.`, "info");
        const current = swarm;
        // The UI token goes in a private file, not in argv where other users could read it.
        const sessionFile = join(current.store.dir, "tui.json");
        writeFileSync(sessionFile, JSON.stringify({ id: current.id, base: current.apiBase, token: current.uiToken }), { mode: 0o600 });
        chmodSync(sessionFile, 0o600);
        try {
          const opened = await openPanes(host.host, execCli, process.env, viewerCommand(VIEWER, sessionFile));
          if (swarm !== current) await closePanes(opened, execCli);
          else panes = opened;
        } catch (error: any) {
          return ctx.ui.notify(`Could not open the swarm panes: ${error.message}`, "error");
        }
        ctx.ui.notify(`Swarm panes open in ${host.host === "rex" ? "Rex" : "Herdr App"}: workflow top right, board bottom right. Click a worker for its worklog. /swarm stop closes them.`, "info");
        return;
      }
      if (command.action === "status") {
        if (!swarm) return ctx.ui.notify("No swarm is running.", "warning");
        const s = await swarm.status();
        const lines = [`Swarm ${s.id} — ${s.goal}`, `UI: ${s.url}`, `State: ${s.dir}`, ...s.members.map((m) => `  @${m.name.padEnd(14)} ${m.state.padEnd(8)} ${m.harness ?? "pi"} ${m.workspace}${m.branch ? ` ${m.branch}` : ""}${m.model ? `  ${m.model}` : ""}${m.effort ? ` (${m.effort})` : ""}${m.problem ? ` — ${m.problem}` : ""}`)];
        if (s.queued.length) lines.push(`Queued wakes: ${s.queued.map((n) => "@" + n).join(", ")}`);
        for (const w of s.worktrees) lines.push(`  ${describeStatus(w)}`);
        ctx.ui.notify(lines.join("\n"), "info");
        return;
      }
      if (command.action === "stop") {
        const summary = await teardown(true);
        ctx.ui.notify(summary ?? "No swarm is running.", summary ? "info" : "warning");
        return;
      }
      if (command.action !== "start") return;
      let started: Swarm;
      try {
        started = await startSwarm(command.goal, command, ctx);
      } catch (error: any) {
        ctx.ui.notify(`Could not start the swarm: ${error.message}`, "error");
        return;
      }
      ctx.ui.notify(`Swarm ${started.id} started.\nUI: ${started.url}\nState: ${started.store.dir}`, "info");
      const body = [
        `Coordinate a swarm for this goal. Split it into non-overlapping tracks and propose the workers, their briefs, and their handoffs with swarm_plan. ${REVIEW_RULE} Once the workers have started, end your turn; workers report back on the board with @coordinator.`,
        "",
        `Goal: ${command.goal}`,
      ].join("\n");
      if (ctx.isIdle()) pi.sendUserMessage(body);
      else pi.sendUserMessage(body, { deliverAs: "followUp" });
    },
  });

  /** A live view of the swarm for the plan dialog. */
  const liveView = (current: Swarm, readOnly: boolean) => ({
    goal: current.goal,
    readOnly,
    plan: () => current.plan,
    members: () => current.store.getRoster().members,
    board: () => current.store.messages(),
    subscribe: (onChange: () => void) => current.onEvent((event) => event.type !== "transcript" && onChange()),
  });

  /** Ask the user about a proposed plan. Returns the decision; "edit" is handled here by re-proposing. */
  const reviewPlan = async (current: Swarm, ctx: ExtensionContext): Promise<{ decision: "approve" | "feedback" | "cancel"; feedback?: string }> => {
    if (ctx.mode !== "tui") {
      const choice = await ctx.ui.select(`Approve the swarm plan?\n\n${describePlan(current.plan!)}`, ["Approve and start", "Send feedback to the coordinator", "Cancel"]);
      if (choice === "Approve and start") return { decision: "approve" };
      if (choice === "Send feedback to the coordinator") return { decision: "feedback", feedback: (await ctx.ui.input("Feedback for the coordinator"))?.trim() };
      return { decision: "cancel" };
    }
    for (;;) {
      const choice = await showPlanDialog(ctx, liveView(current, false));
      if (choice === "approve" || choice === "cancel") return { decision: choice };
      if (choice === "feedback") {
        const feedback = (await ctx.ui.input("Feedback for the coordinator (it revises the plan)", "e.g. split docs into its own worker"))?.trim();
        if (feedback) return { decision: "feedback", feedback };
        continue;
      }
      const edited = await ctx.ui.editor("Edit the swarm plan (JSON). Save to review it again; clear it to discard changes.", planToText(current.plan!));
      if (!edited?.trim()) continue;
      try {
        await current.proposePlan(textToPlan(edited));
      } catch (error: any) {
        ctx.ui.notify(error.message, "error");
      }
    }
  };

  /** The swarm_plan result once a plan is approved, by the user or automatically. */
  const planStarted = (heading: string, plan: Pick<SwarmPlan, "summary" | "workers">, result: Awaited<ReturnType<Swarm["approvePlan"]>>, autoApproved: boolean) => {
    const lines = [heading, describePlan({ summary: plan.summary, workers: plan.workers })];
    lines.push("", `Started: ${result.added.map((m) => `@${m.name} (${m.harness}, ${m.workspace}${m.branch ? " " + m.branch : ""})`).join(", ") || "none"}.`);
    if (result.error) lines.push(`Stopped at a worker that could not start — ${result.error}. Fix it and propose the remaining workers with swarm_plan.`);
    else lines.push("Briefs are on the board. Workers that wait for a handoff start when it arrives. End your turn now.");
    return text(lines.join("\n"), { plan: result.plan, added: result.added, error: result.error, autoApproved });
  };

  pi.registerTool({
    name: "swarm_start",
    label: "Swarm start",
    description:
      "Start a swarm: this session becomes the coordinator of named worker agents (Pi, Claude Code, Codex, or Antigravity CLI) that work in parallel and hand off to each other on a shared @mention board. Turns on swarm_plan and the other coordinator tools. Workers start when you call swarm_plan next; the user approves the plan first only if they asked to.",
    promptSnippet: "Start a swarm or team of worker agents that you coordinate",
    promptGuidelines: [
      "Use swarm_start when the user asks in any wording for a swarm, a team (for example an engineering team), several agents, or parallel workers to do a task, or writes /swarm inside a longer message. Do not ask them to type /swarm or to confirm first.",
      "You may also use swarm_start on your own initiative when a task splits into several substantial, independent tracks. Do the work yourself when it is small or sequential, and do not start a swarm when the user only asks about swarms.",
    ],
    executionMode: "sequential",
    parameters: Type.Object({
      goal: Type.String({ description: "The goal, understandable without this conversation: the outcome, relevant context and constraints, and any roles, harnesses, models, team size, or plan review the user asked for" }),
      maxWorkers: Type.Optional(Type.Integer({ minimum: 1, description: "Most workers that may exist at once. Omit for the user's default (normally 8)." })),
      maxActive: Type.Optional(Type.Integer({ minimum: 1, description: "Most workers that may run at once. Omit for the user's default (normally 4)." })),
    }),
    async execute(_id, params, _signal, _onUpdate, ctx) {
      if (!ctx.hasUI) throw new Error("A swarm needs an interactive session that stays open for its workers, and this session has no UI.");
      const goal = params.goal.trim();
      if (!goal) throw new Error("Give the swarm a goal.");
      const started = await startSwarm(goal, resolveLimits({ maxWorkers: params.maxWorkers, maxActive: params.maxActive }), ctx);
      ctx.ui.notify(`Swarm ${started.id} started.\nUI: ${started.url}\nState: ${started.store.dir}`, "info");
      // The system prompt gets these rules only from the next run on, so this run needs them in the result.
      return text(`Swarm ${started.id} started; no workers are running yet. Propose them now with swarm_plan.\n\n${coordinatorRules(started)}`, { id: started.id, goal, limits: started.limits });
    },
  });

  pi.registerTool({
    name: "swarm_plan",
    label: "Swarm plan",
    description:
      "Plan swarm workers and their handoffs, then spawn and brief them (workers that receive a handoff start when it arrives). The plan is approved automatically unless review is true: then the user first approves, edits, or sends feedback in a dialog. Further calls add new workers only. A worktree separates checkouts, not permissions.",
    promptSnippet: "Plan and start swarm workers and handoffs; user approval only when the user asked for it",
    promptGuidelines: [
      "Use swarm_plan with every worker of a swarm at once; give each worker that edits files in parallel workspace \"worktree\" and a handoff list.",
      REVIEW_RULE,
      "If swarm_plan returns user feedback, revise the plan and call swarm_plan again. If it was cancelled, ask the user how to proceed.",
      "Once a swarm plan is approved the run is hands-off: use later swarm_plan calls (for example to replace a failed worker) to recover from errors without asking the user.",
      "After swarm_plan is approved, end the turn instead of polling swarm_status; workers wake the coordinator with @coordinator.",
    ],
    defaultActive: false,
    parameters: Type.Object({
      summary: Type.Optional(Type.String({ description: "One or two sentences: how the work is split and coordinated" })),
      workers: Type.Array(
        Type.Object({
          name: Type.String({ description: "Short lowercase handle, e.g. builder, verifier, docs" }),
          role: Type.Optional(Type.String({ description: "A few words shown in the workflow graph, e.g. implements the parser" })),
          brief: Type.String({ description: "The assignment: scope, files it owns, done criteria, and whom to @mention when done" }),
          handoff: Type.Optional(Type.Array(Type.String(), { description: "Members this worker hands its result to when done: planned workers, coordinator, or human. Default coordinator." })),
          workspace: Type.Optional(StringEnum(["inherit", "worktree"] as const, { description: "inherit (default) = shared main checkout; worktree = separate Git checkout and branch, not a sandbox" })),
          harness: Type.Optional(StringEnum(HARNESSES, { description: "pi (default), claude (Claude Code), codex, or agy (Antigravity CLI). Native harnesses run with auto-approval, without a sandbox." })),
          model: Type.Optional(Type.String({ description: "Pi provider/model or native CLI model ID. Omit for the coordinator's model in Pi, or the CLI default in a native harness." })),
          effort: Type.Optional(Type.String({ description: "Explicit reasoning effort for the selected harness/model; omit to retain the default." })),
        }),
        { minItems: 1 },
      ),
      review: Type.Optional(Type.Boolean({ description: "true only if the user explicitly asked to see, review, or approve the plan before the swarm runs. Omit otherwise: the plan is approved automatically." })),
    }),
    async execute(_id, params, _signal, _onUpdate, ctx) {
      const current = need();
      const { review: reviewRequested, ...input } = params;
      if (reviewRequested) reviewPending = true;
      if (!reviewPending) {
        const proposed = await current.proposePlan(input as PlanInput);
        const result = await current.approvePlan(proposed);
        try {
          ctx.ui.notify(`Swarm plan r${result.plan.revision} auto-approved: started ${result.added.map((m) => "@" + m.name).join(", ") || "none"}. /swarm plan shows it; /swarm stop halts it.`, "info");
        } catch {}
        return planStarted(`Plan r${result.plan.revision} was approved automatically:`, proposed, result, true);
      }
      if (!ctx.hasUI) throw new Error("The user asked to review the plan, and this session has no UI to show it.");
      const proposed = await current.proposePlan(input as PlanInput);
      const review = await reviewPlan(current, ctx);
      if (swarm !== current) throw new Error("The swarm stopped while the plan was under review.");
      const plan = current.plan!;
      if (review.decision === "cancel") {
        await current.setPlan({ ...plan, status: "cancelled" });
        return text("The user cancelled the plan without feedback. No workers were started. Ask the user how to proceed; do not call swarm_plan again unprompted.", { plan });
      }
      if (review.decision === "feedback") {
        await current.setPlan({ ...plan, status: "proposed", feedback: review.feedback });
        return text(`The user did not approve plan r${plan.revision} and asks for changes:\n\n${review.feedback ?? "(no text)"}\n\nRevise the plan and call swarm_plan again. No workers were started.`, { plan });
      }
      const result = await current.approvePlan(plan);
      reviewPending = false;
      return planStarted(`The user approved plan r${result.plan.revision}${plan.revision !== proposed.revision ? " as edited by the user; this is the plan that runs" : ""}:`, plan, result, false);
    },
  });

  pi.registerTool({
    name: "swarm_status",
    label: "Swarm status",
    description: "Show the swarm roster (state, workspace, branch, model), queued wakes, and each worktree's merge status.",
    promptSnippet: "Show swarm roster, queue, and worktree merge status",
    defaultActive: false,
    parameters: Type.Object({}),
    async execute() {
      const s = await need().status();
      const lines = [
        `Swarm ${s.id}: ${s.goal}`,
        ...s.members.map((m) => `@${m.name}: ${m.state}, ${m.workspace}${m.branch ? ` (${m.branch})` : ""}, last seen #${m.lastSeenMessageId}, wakes ${m.wakes}`),
        `Queued: ${s.queued.map((n) => "@" + n).join(", ") || "none"}. Latest message #${s.lastMessageId}.`,
        ...s.worktrees.map(describeStatus),
      ];
      return text(lines.join("\n"), s);
    },
  });

  pi.registerTool({
    name: "swarm_kill",
    label: "Swarm kill",
    description: "Stop a swarm worker for good. For a worktree worker, also removes its worktree and branch when the branch is merged and clean; refuses otherwise unless force is true (force discards unmerged work).",
    promptSnippet: "Stop a swarm worker and clean up its merged worktree",
    promptGuidelines: ["Use swarm_kill force only when the user agreed to discard that worker's unmerged work."],
    defaultActive: false,
    parameters: Type.Object({
      name: Type.String({ description: "Worker name" }),
      force: Type.Optional(Type.Boolean({ description: "Remove the worktree and branch even with unmerged or uncommitted work" })),
    }),
    async execute(_id, params) {
      const result = await need().kill(params.name.toLowerCase(), params.force ?? false);
      if (!result.worktree) return text(`@${params.name} is killed.`, result);
      const msg = result.removed
        ? `@${params.name} is killed; removed ${result.worktree.path} and branch ${result.worktree.branch}.`
        : `@${params.name} is killed, but its worktree was kept: ${describeStatus(result.worktree)}. Merge it, or call swarm_kill with force to discard.`;
      return text(msg, result);
    },
  });

  pi.registerTool({
    name: "board_post",
    label: "Board post",
    description: "Post to the swarm board as @coordinator. @name mentions (or @all) wake those members with every board message they have not seen.",
    promptSnippet: "Post to the swarm board as coordinator; @mentions wake members",
    defaultActive: false,
    parameters: Type.Object({
      body: Type.String({ description: "Markdown message with @name mentions for whoever should act" }),
      kind: Type.Optional(StringEnum(["message", "brief", "result", "question"] as const)),
    }),
    async execute(_id, params) {
      const m = await need().post(COORDINATOR, params.body, params.kind ?? "message");
      return text(`Posted #${m.id}${m.mentions.length ? ` mentioning ${m.mentions.map((x) => "@" + x).join(", ")}` : " (no mentions: nobody is woken)"}.`, m);
    },
  });

  pi.registerTool({
    name: "board_read",
    label: "Board read",
    description: "Read swarm board messages (newest first limit) and the roster. Unread messages arrive automatically when the coordinator is woken.",
    promptSnippet: "Read swarm board history",
    defaultActive: false,
    parameters: Type.Object({
      since: Type.Optional(Type.Integer({ minimum: 0 })),
      from: Type.Optional(Type.String()),
      limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 200 })),
    }),
    async execute(_id, params) {
      const data = need().read(COORDINATOR, params);
      return text(formatMessages(data.messages), data);
    },
  });
}
