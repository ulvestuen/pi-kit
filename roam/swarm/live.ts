import type { Live, Plan, Step } from "./contract.ts";

export const emptyLive: Live = { phase: "idle", mode: "ui", workers: [], messages: [] };

// Only an explicit editor action calls this. Never route incidental mentions in notes, reports or transcripts.
export function direct(live: Live, plan: Plan, who: string, text: string, at: number): Live {
  if (live.phase !== "running") throw new Error("This swarm is not accepting messages.");
  const names = plan.workers.map((w) => w.name);
  const targets = new Set<string>();
  let rest = text.trim();
  while (rest.startsWith("@")) {
    const match = /^@([a-z][a-z0-9-]*)(?:[,:]?\s+|,|$)/.exec(rest);
    if (!match) throw new Error("Address workers by @name, followed by a message.");
    const name = match[1]!;
    if (name === "all") names.forEach((n) => targets.add(n));
    else if (names.includes(name)) targets.add(name);
    else throw new Error(`No worker named @${name}.`);
    rest = rest.slice(match[0].length).trimStart();
  }
  if (!targets.size || !rest) throw new Error("Start with @name or @all and include a message.");
  // Reserve two lifecycle events per extra turn in the bounded board log, even for a broadcast.
  const count = live.messages.reduce((sum, m) => sum + m.targets.length, 0);
  if (count + targets.size > 8) throw new Error("This run allows up to eight addressed worker turns.");
  return { ...live, messages: [...live.messages, { who, text, targets: [...targets], at }] };
}

export function advance(live: Live, step: Step, now: number): Live {
  if (step.kind === "begin") {
    if (live.phase !== "idle") throw new Error("This swarm has already started.");
    return { ...live, phase: "running", startedAt: now };
  }
  if (live.phase !== "running" && live.phase !== "stopping") return live;
  const stopping = live.phase === "stopping";
  switch (step.kind) {
    case "start": {
      if (stopping) return live;
      const prior = live.workers.find((w) => w.name === step.name);
      if (step.through > live.messages.length || (prior && (!prior.endedAt || step.through <= prior.through)))
        throw new Error("Invalid worker turn.");
      const worker = { name: step.name, startedAt: now, through: step.through, transcript: "" };
      return { ...live, workers: prior ? live.workers.map((w) => w === prior ? worker : w) : [...live.workers, worker] };
    }
    case "end":
      return { ...live, workers: live.workers.map((w) => w.name === step.name ?
        { ...w, endedAt: now, ...(stopping ? { stopped: true } : {}) } : w) };
    case "finish":
      // A send racing the last report either becomes a turn or is refused after close. Never lose it in between.
      if (!stopping && step.seen !== live.messages.length) return live;
      return { ...live, phase: stopping ? "stopped" : step.complete ? "done" : "incomplete", endedAt: now };
    case "interrupt":
      return { ...live, phase: "incomplete", endedAt: now, workers: live.workers.map((w) =>
        w.endedAt === undefined ? { ...w, endedAt: now, stopped: true } : w) };
  }
}
