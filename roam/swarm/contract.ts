import {
  arr, bool, described, editor, type IdOf, int, method, obj, oneOf, opt, participant, type Static, str, union, viewer,
} from "@earendil-works/pi-roam/v1";
import { ModelChoice } from "@earendil-works/pi-roam/v1/harness";
import { CLIS } from "./cli.ts";
import { messages } from "./messages.ts";
import { swarm } from "./plugin.ts";

const Name = str({ min: 1, max: 31 });
const workerV1 = {
  name: described(Name, "Unique lowercase name starting with a letter; letters, digits and hyphens only"),
  brief: described(str({ min: 1, max: 3000 }), "Self-contained task and acceptance criteria"),
  after: opt(described(arr(Name, { max: 7 }), "Wait for ALL named workers and receive their reports; no cycles")),
  access: described(oneOf("read", "edit", "shell"), "Read files; also edit/write; or also bash. Choose least privilege"),
  workspace: opt(described(str({ max: 32 }), "inherit (default), worktree (new from HEAD), or @name to reuse a direct predecessor's worktree")),
  context: opt(described(oneOf("fresh", "fork"), "Fresh by default; fork copies the conversation before this turn")),
  model: opt(described(ModelChoice, "Optional native Roam model choice, otherwise inherit the coordinator's")),
};
const objective = {
  goal: described(str({ min: 1, max: 1000 }), "Overall objective shown to the user and workers"),
  maxActive: opt(described(int({ min: 1, max: 4 }), "Maximum concurrent workers (default 2)")),
};
export const PlanV1 = obj({
  ...objective, workers: described(arr(obj(workerV1), { min: 1, max: 8 }), "Native subagents in dependency order or any order"),
});
const Worker = obj({
  ...workerV1,
  harness: opt(described(oneOf("roam", ...CLIS), "roam (default) or a CLI on the session machine: pi, claude (Claude Code), codex, agy (Antigravity). CLIs require shell access and fresh context")),
  model: opt(described(union([ModelChoice, str({ min: 1, max: 200 })]), "Roam: model choice object or inherit. CLI: model ID string (Pi: provider/model) or CLI default")),
  effort: opt(described(oneOf("off", "none", "minimal", "low", "medium", "high", "xhigh", "max"), "CLI reasoning effort if supported. For Roam use model.thinking")),
});
const plan = {
  ...objective, workers: described(arr(Worker, { min: 1, max: 8 }), "Roam subagents and/or CLI workers in any order"),
};
export const Plan = obj(plan);
/** The arguments of run. review isn't part of the plan, so boards and approval requests don't store it. */
export const RunInput = obj({
  ...plan,
  review: opt(described(bool(), "true only if the user explicitly asked to see, review or approve the plan before the swarm runs. Omit otherwise: workers start at once")),
});
export type Plan = Static<typeof Plan>;
export type Worker = Static<typeof Worker>;

export const Approval = swarm.request("approval", {
  version: 2, input: Plan, answer: obj({ allow: bool() }), answeredBy: { atLeast: editor },
  migrate: { input: (old) => old as Plan, answer: (old) => old as { allow: boolean } },
  raisedBy: "agents", workerRaise: true, notice: false,
  title: messages.message("approve"), describe: ({ goal }) => goal,
  waiting: "Waiting for a person to approve the swarm plan",
});

export const Status = oneOf("running", "done", "blocked", "skipped", "failed", "note");
export const Event = obj({
  who: str({ max: 200 }), status: Status, text: str({ max: 6000 }),
  folder: opt(str({ max: 4096 })), branch: opt(str({ max: 200 })),
});
export type Event = Static<typeof Event>;
export const Log = arr(Event, { max: 100 });
export const BoardView = swarm.view("board");
export const BoardV1 = swarm.thing("board", {
  version: 1,
  make: { atLeast: editor },
  input: PlanV1,
  state: { plan: PlanV1, log: Log },
  methods: {
    readBoard: method(obj({}), obj({ plan: PlanV1, log: Log })),
    append: method(Event),
    comment: method(obj({ text: str({ min: 1, max: 2000 }) })),
  },
  ticks: {
    read: { label: messages.message("read"), gives: ["plan", "log", "readBoard"], atLeast: viewer },
    post: { label: messages.message("post"), for: "people", gives: ["read", "comment"], atLeast: participant },
    write: { label: messages.message("write"), for: "agents", gives: ["read", "append"], atLeast: editor },
  },
});
export const Board = BoardV1.evolve(
  (e) => e.state("plan", Plan).result("readBoard", obj({ plan: Plan, log: Log })),
  { input: Plan },
);
export const BoardId = str<IdOf<typeof Board>>();
