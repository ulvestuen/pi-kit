// Pure orchestration. The Roam adapter supplies the operations, including Git and CLI workers
// on the *session's* machine, not the plugin server.
import { validateHarness } from "./cli.ts";
import type { Event, Live, Plan, Step, Worker } from "./contract.ts";

export type Checkout = { folder: string; branch: string };
export type Report = { status: "done" | "blocked"; text: string };
type Snapshot = Pick<Live, "phase" | "messages">;
export type Control = {
  current: () => Snapshot;
  changed: () => Promise<void>;
  step: (step: Step) => Promise<Snapshot>;
};
export type Turn = { previous?: Event; messages: Live["messages"]; through: number };
export type Operations = {
  control?: Control;
  checkout: (worker: Worker) => Promise<Checkout>;
  spawn: (worker: Worker, inputs: Event[], checkout: Checkout | undefined, turn: Turn) => Promise<Report>;
  record: (event: Event) => Promise<void>;
};

const NAME = /^[a-z][a-z0-9-]{0,30}$/;

// Return the checkout identity for scheduling. A shared checkout is not an isolation boundary.
export function validate(plan: Plan): Map<string, string> {
  if (!plan.goal.trim()) throw new Error("Give the swarm a goal.");
  const byName = new Map(plan.workers.map((w) => [w.name, w]));
  if (byName.size !== plan.workers.length) throw new Error("Worker names must be unique.");
  const checkouts = new Map<string, string>();
  const visiting = new Set<string>();
  function visit(w: Worker) {
    if (checkouts.has(w.name)) return;
    if (!NAME.test(w.name) || ["main", "coordinator", "human", "system", "all"].includes(w.name))
      throw new Error(`Invalid or reserved worker name: ${w.name}`);
    if (!w.brief.trim()) throw new Error(`Missing brief for ${w.name}.`);
    validateHarness(w);
    if (visiting.has(w.name)) throw new Error(`Dependency cycle at ${w.name}.`);
    visiting.add(w.name);
    const after = w.after ?? [];
    if (new Set(after).size !== after.length) throw new Error(`Duplicate dependency for ${w.name}.`);
    for (const name of after) {
      const parent = byName.get(name);
      if (!parent) throw new Error(`Unknown dependency ${name} for ${w.name}.`);
      visit(parent);
    }
    const target = w.workspace ?? "inherit";
    if (target === "inherit") checkouts.set(w.name, "");
    else if (target === "worktree") checkouts.set(w.name, w.name);
    else {
      const owner = target.slice(1);
      if (!target.startsWith("@") || !after.includes(owner) || !checkouts.get(owner))
        throw new Error(`${w.name}: use inherit, worktree or @name of a dependency with a worktree.`);
      checkouts.set(w.name, checkouts.get(owner)!);
    }
    visiting.delete(w.name);
  }
  for (const worker of plan.workers) visit(worker);
  return checkouts;
}

/** Never interpolate a model-supplied path or brief into the shell. No overwrite, merge or cleanup. */
export function worktreeCommand(run: string, name: string, base: string) {
  if (!/^[a-f0-9]{12}$/.test(run) || !NAME.test(name) || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(base))
    throw new Error("Invalid worktree identifier or commit.");
  const branch = `swarm/${run}/${name}`;
  const command = `set -eu
root=$(git rev-parse --show-toplevel)
dir="$root.swarm-${run}-${name}"
[ ! -e "$dir" ] && [ ! -L "$dir" ] || { echo 'Worktree path occupied'; exit 1; }
git worktree add -q -b ${branch} "$dir" ${base}
printf '\\n%s\\n' "$dir"`;
  return { branch, command };
}

export async function schedule(plan: Plan, ops: Operations) {
  const paths = validate(plan);
  const queue = new Set(plan.workers);
  const active = new Map<Worker, Promise<void>>();
  const results = new Map<string, Event>();
  const limit = plan.maxActive ?? 2;

  const { control } = ops;
  const through = new Map<string, number>();
  const stopped = () => control && control.current().phase !== "running";
  const pending = (name: string, messages: Live["messages"]) =>
    messages.slice(through.get(name) ?? 0).filter((m) => m.targets.includes(name));

  async function run(w: Worker, inputs: Event[], turn: Turn): Promise<Event> {
    const who = w.name;
    const cancelled = { who, status: "skipped" as const, text: "Swarm stopped." };
    const failed = inputs.filter((e) => e.status !== "done");
    if (failed.length) return { who, status: "skipped", text: `Not completed: ${failed.map((e) => e.who).join(", ")}` };
    const state = await control?.step({ kind: "start", name: who, through: turn.through });
    if (state && state.phase !== "running") return cancelled;
    let checkout: Checkout | undefined;
    try {
      if (w.workspace === "worktree") {
        const { folder, branch } = turn.previous ?? {};
        // A lost checkout is never grounds for falling back to the coordinator's folder.
        if (turn.previous && (!folder || !branch)) throw new Error("No checkout to resume.");
        checkout = folder && branch ? { folder, branch } : await ops.checkout(w);
      } else if (w.workspace?.startsWith("@")) {
        const from = inputs.find((e) => e.who === w.workspace!.slice(1))!;
        if (!from.folder || !from.branch) throw new Error("Missing predecessor checkout.");
        checkout = { folder: from.folder, branch: from.branch };
      }
      if (stopped()) return { ...cancelled, ...checkout };
      await ops.record({ who, status: "running", text: turn.messages.at(-1)?.text ?? w.brief, ...checkout });
      if (stopped()) return { ...cancelled, ...checkout };
      const report = await ops.spawn(w, inputs, checkout, turn);
      return { who, ...checkout, ...report };
    } catch (error) {
      if (stopped()) return { ...cancelled, ...checkout };
      const text = error instanceof Error ? error.message : String(error);
      return { who, ...checkout, status: "failed", text: text.slice(0, 2000) };
    } finally {
      await control?.step({ kind: "end", name: who });
    }
  }

  // Wake only addressed workers. A turn queued before a dependency finishes runs before the handoff;
  // never replay work already handed off (it may have side effects). Apply the same locks on every turn.
  for (;;) {
    const messages = control?.current().messages ?? [];
    const changed = control?.changed();
    for (const w of plan.workers) {
      if (!active.has(w) && pending(w.name, messages).length) queue.add(w);
    }
    if (stopped()) {
      await Promise.all(active.values());
      for (const w of queue) {
        const event = { who: w.name, status: "skipped" as const, text: "Swarm stopped." };
        await ops.record(event);
        results.set(w.name, event);
      }
      await control!.step({ kind: "finish", seen: messages.length, complete: false });
      break;
    }
    if (!queue.size && !active.size) {
      const complete = [...results.values()].every((e) => e.status === "done");
      const final = await control?.step({ kind: "finish", seen: messages.length, complete });
      if (final?.phase === "running") continue; // a message arrived between reading the queue and closing
      break;
    }
    for (const w of queue) {
      if (active.size >= limit) break;
      const deps = w.after ?? [];
      if (!deps.every((name) => results.has(name)) || [...queue].some((q) => deps.includes(q.name))) continue;
      // Readers can share a checkout; serialize writers with readers and other writers on that checkout.
      if ([...active.keys()].some((other) => paths.get(w.name) === paths.get(other.name) &&
        (w.access !== "read" || other.access !== "read"))) continue;
      queue.delete(w);
      const turn = { previous: results.get(w.name), through: messages.length, messages: pending(w.name, messages) };
      results.delete(w.name);
      through.set(w.name, messages.length);
      const started = run(w, deps.map((name) => results.get(name)!), turn).then(async (event) => {
        await ops.record(event);
        results.set(w.name, event);
        active.delete(w);
      });
      active.set(w, started);
    }
    if (!active.size) throw new Error("No runnable workers.");
    const waiting = [...active.values()];
    if (changed) waiting.push(changed);
    await Promise.race(waiting);
  }
  return plan.workers.map((w) => results.get(w.name)!);
}
