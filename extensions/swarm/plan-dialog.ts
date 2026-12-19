// The plan dialog shown in Pi: the proposed workflow as stages of worker boxes between the coordinator that briefs them
// and the coordinator that collects results, plus the selected worker's brief. The user approves, edits the plan, or
// sends feedback to the coordinator. `/swarm plan` reuses it read-only with live worker states.

import type { ExtensionContext, Theme } from "@earendil-works/pi-coding-agent";

import type { PlannedWorker, SwarmPlan } from "./plan.ts";
import { clean, layoutWorkflow, padAnsi, workflowModel, wrap, type Style } from "./workflow.mjs";

export type PlanChoice = "approve" | "edit" | "feedback" | "cancel";

export interface PlanView {
  goal: string;
  plan: () => Pick<SwarmPlan, "summary" | "workers" | "status" | "revision"> | null;
  members?: () => Array<{ name: string; state?: string; harness?: string; workspace?: string; branch?: string; model?: string; effort?: string; problem?: string }>;
  board?: () => Array<{ from: string; mentions?: string[]; kind?: string }>;
  /** Subscribe to changes; returns an unsubscribe function. */
  subscribe?: (onChange: () => void) => () => void;
  readOnly?: boolean;
}

export function themeStyle(theme: Theme): Style {
  return {
    accent: (t) => theme.fg("accent", t),
    dim: (t) => theme.fg("dim", t),
    muted: (t) => theme.fg("muted", t),
    ok: (t) => theme.fg("success", t),
    warn: (t) => theme.fg("warning", t),
    err: (t) => theme.fg("error", t),
    bold: (t) => theme.bold(t),
  };
}

/** Lines for the dialog body, without terminal-height clipping. Exported for tests. */
export function planDialogLines(view: PlanView, width: number, style: Style, selected?: string, compact = false): { lines: string[]; order: string[]; selectedAt?: [number, number] } {
  const st = { accent: (t: string) => t, dim: (t: string) => t, muted: (t: string) => t, bold: (t: string) => t, warn: (t: string) => t, ...style };
  const plan = view.plan();
  const model = workflowModel({ plan: plan ?? undefined, members: view.members?.() ?? [], board: view.board?.() ?? [] });
  const order = model.stages.flat().map((n) => n.name);
  const lines: string[] = [];
  const status = plan ? `plan r${plan.revision} · ${plan.status}` : "no plan yet";
  lines.push(st.bold(st.accent(view.readOnly ? "Swarm workflow" : "Approve the swarm plan")) + st.dim(` · ${status}`));
  for (const l of wrap(`Goal: ${view.goal}`, width).slice(0, 3)) lines.push(st.dim(l));
  if (plan?.summary) for (const l of wrap(plan.summary, width).slice(0, 4)) lines.push(l);
  lines.push("");
  const graph = layoutWorkflow(model, width, { style, selected, compact });
  const box = graph.boxes.find((b) => b.name === selected);
  const selectedAt: [number, number] | undefined = box ? [lines.length + box.y, lines.length + box.y + box.h] : undefined;
  lines.push(...graph.lines);
  const worker = plan?.workers.find((w) => w.name === selected) as PlannedWorker | undefined;
  const node = model.nodes.find((n) => n.name === selected);
  if (node) {
    lines.push(st.muted("─".repeat(width)));
    const selection = [node.harness ?? "pi", node.workspace === "worktree" ? `worktree${node.branch ? " " + node.branch : ""}` : "shared checkout", node.model, node.effort && `(${node.effort})`].filter(Boolean).join(" · ");
    lines.push(st.bold(`@${node.name}`) + (node.role ? ` — ${clean(node.role, true)}` : "") + st.dim(`  ${selection}`));
    const handoff = [...node.targets.keys()].map((t) => "@" + t).join(", ");
    if (handoff) lines.push(st.dim(`hands off to ${handoff}`));
    const brief = wrap(worker?.brief ?? node.brief ?? "", width);
    const max = compact ? 4 : 10;
    lines.push(...brief.slice(0, max));
    if (brief.length > max) lines.push(st.muted(`… ${brief.length - max} more lines (e opens the full plan)`));
  }
  return { lines, order, selectedAt };
}

/** Show the dialog until the user picks an action. Returns "cancel" outside the interactive TUI. */
export async function showPlanDialog(ctx: ExtensionContext, view: PlanView): Promise<PlanChoice> {
  if (ctx.mode !== "tui") return "cancel";
  return ctx.ui.custom<PlanChoice>((tui, theme, keybindings, done) => {
    const style = themeStyle(theme);
    let selected: string | undefined;
    let order: string[] = [];
    let scroll = 0;
    let manual = false;
    let cache: { width: number; lines: string[] } | undefined;
    const invalidate = () => {
      cache = undefined;
    };
    const off = view.subscribe?.(() => {
      invalidate();
      tui.requestRender();
    });
    const footer = view.readOnly
      ? "↑↓ worker · Esc close"
      : "↑↓ worker · Enter approve & start · e edit · f feedback · Esc cancel";
    return {
      render(width: number): string[] {
        if (cache?.width === width) return cache.lines;
        const inner = Math.max(20, width - 2);
        const rows = Math.max(10, (tui.terminal?.rows ?? 40) - 8);
        const draw = (compact: boolean) => {
          let body = planDialogLines(view, inner, style, selected, compact);
          order = body.order;
          if ((!selected || !order.includes(selected)) && order.length) {
            selected = order[0];
            body = planDialogLines(view, inner, style, selected, compact);
          }
          return body;
        };
        let body = draw(false);
        if (body.lines.length > rows) body = draw(true);
        // Scroll so the selected worker's box stays visible; PgUp/PgDn move freely.
        const max = Math.max(0, body.lines.length - rows);
        if (body.selectedAt && !manual) {
          const [top, bottom] = body.selectedAt;
          if (top < scroll) scroll = top;
          if (bottom > scroll + rows) scroll = bottom - rows;
        }
        scroll = Math.min(Math.max(0, scroll), max);
        let content = body.lines.slice(scroll, scroll + rows);
        if (max) content = [...content, theme.fg("muted", `lines ${scroll + 1}–${scroll + content.length} of ${body.lines.length} · PgUp/PgDn scroll`)];
        const rule = theme.fg("borderAccent", "─".repeat(width));
        const lines = [rule, ...content.map((l) => " " + padAnsi(l, inner)), rule, " " + padAnsi(theme.fg("dim", footer), inner)];
        cache = { width, lines };
        return lines;
      },
      handleInput(data: string) {
        const move = (delta: number) => {
          if (!order.length) return;
          const i = Math.max(0, order.indexOf(selected ?? ""));
          selected = order[(i + delta + order.length) % order.length];
          manual = false;
          invalidate();
          tui.requestRender();
        };
        if (keybindings.matches(data, "tui.select.up") || data === "k") return move(-1);
        if (keybindings.matches(data, "tui.select.down") || data === "j" || data === "\t") return move(1);
        if (keybindings.matches(data, "tui.select.cancel")) return done("cancel");
        if (keybindings.matches(data, "tui.select.pageUp") || keybindings.matches(data, "tui.select.pageDown")) {
          scroll += (keybindings.matches(data, "tui.select.pageUp") ? -1 : 1) * Math.max(3, (tui.terminal?.rows ?? 40) - 12);
          manual = true;
          invalidate();
          tui.requestRender();
          return;
        }
        if (view.readOnly) {
          if (data === "q" || keybindings.matches(data, "tui.select.confirm")) done("cancel");
          return;
        }
        if (data === "a" || keybindings.matches(data, "tui.select.confirm")) return done("approve");
        if (data === "e") return done("edit");
        if (data === "f") return done("feedback");
      },
      invalidate,
      dispose() {
        off?.();
      },
    };
  });
}

/** The editable form of a plan: JSON the user can change in Pi's editor. */
export function planToText(plan: Pick<SwarmPlan, "summary" | "workers">): string {
  const workers = plan.workers.map(({ name, role, workspace, harness, model, effort, handoff, brief }) => ({ name, role, workspace, harness, ...(model ? { model } : {}), ...(effort ? { effort } : {}), handoff, brief }));
  return JSON.stringify({ summary: plan.summary, workers }, null, 2) + "\n";
}

export function textToPlan(text: string): { summary?: string; workers: any[] } {
  let data: any;
  try {
    data = JSON.parse(text);
  } catch (error: any) {
    throw new Error(`The edited plan is not valid JSON: ${error.message}`);
  }
  if (!data || !Array.isArray(data.workers)) throw new Error('The edited plan needs a "workers" array.');
  return data;
}
