// Pure orchestration. The Roam adapter supplies the operations, including Git and CLI workers
// on the *session's* machine, not the plugin server.
import { validateHarness } from "./cli.ts";
import type { Event, Plan, Worker } from "./contract.ts";

export type Checkout = { folder: string; branch: string };
export type Report = { status: "done" | "blocked"; text: string };
export type Operations = {
  checkout: (worker: Worker) => Promise<Checkout>;
  spawn: (worker: Worker, inputs: Event[], checkout?: Checkout) => Promise<Report>;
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

  async function run(w: Worker, inputs: Event[]) {
    const who = w.name;
    const failed = inputs.filter((e) => e.status !== "done");
    if (failed.length) return { who, status: "skipped" as const, text: `Not completed: ${failed.map((e) => e.who).join(", ")}` };
    let checkout: Checkout | undefined;
    try {
      if (w.workspace === "worktree") checkout = await ops.checkout(w);
      else if (w.workspace?.startsWith("@")) {
        const from = results.get(w.workspace.slice(1))!;
        if (!from.folder || !from.branch) throw new Error("Missing predecessor checkout.");
        checkout = { folder: from.folder, branch: from.branch };
      }
      await ops.record({ who, status: "running", text: w.brief, ...checkout });
      return { who, ...checkout, ...await ops.spawn(w, inputs, checkout) };
    } catch (error) {
      const text = error instanceof Error ? error.message : String(error);
      return { who, ...checkout, status: "failed" as const, text: text.slice(0, 2000) };
    }
  }

  // Pick up newly ready children immediately; no global barrier between unrelated branches.
  while (queue.size || active.size) {
    for (const w of queue) {
      if (active.size >= limit) break;
      const deps = w.after ?? [];
      if (!deps.every((name) => results.has(name))) continue;
      // Readers can share a checkout; serialize writers with readers and other writers on that checkout.
      if ([...active.keys()].some((other) => paths.get(w.name) === paths.get(other.name) &&
        (w.access !== "read" || other.access !== "read"))) continue;
      queue.delete(w);
      const started = run(w, deps.map((name) => results.get(name)!)).then(async (event) => {
        await ops.record(event);
        results.set(w.name, event);
        active.delete(w);
      });
      active.set(w, started);
    }
    if (!active.size) throw new Error("No runnable workers.");
    await Promise.race(active.values());
  }
  return plan.workers.map((w) => results.get(w.name)!);
}
