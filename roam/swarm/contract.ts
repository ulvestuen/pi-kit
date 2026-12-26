import {
  arr, bool, described, editor, type IdOf, int, method, obj, oneOf, opt, participant, type Static, str, viewer,
} from "@earendil-works/pi-roam/v1";
import { ModelChoice } from "@earendil-works/pi-roam/v1/harness";
import { messages } from "./messages.ts";
import { swarm } from "./plugin.ts";

const Name = str({ min: 1, max: 31 });
const Worker = obj({
  name: described(Name, "Unique lowercase name starting with a letter; letters, digits and hyphens only"),
  brief: described(str({ min: 1, max: 3000 }), "Self-contained task and acceptance criteria"),
  after: opt(described(arr(Name, { max: 7 }), "Wait for ALL named workers and receive their reports; no cycles")),
  access: described(oneOf("read", "edit", "shell"), "Read files; also edit/write; or also bash. Choose least privilege"),
  workspace: opt(described(str({ max: 32 }), "inherit (default), worktree (new from HEAD), or @name to reuse a direct predecessor's worktree")),
  context: opt(described(oneOf("fresh", "fork"), "Fresh by default; fork copies the conversation before this turn")),
  model: opt(described(ModelChoice, "Optional native Roam model choice, otherwise inherit the coordinator's")),
});
export const Plan = obj({
  goal: described(str({ min: 1, max: 1000 }), "Overall objective shown to the approver and workers"),
  maxActive: opt(described(int({ min: 1, max: 4 }), "Maximum concurrent workers (default 2)")),
  workers: described(arr(Worker, { min: 1, max: 8 }), "Native subagents in dependency order or any order"),
});
export type Plan = Static<typeof Plan>;
export type Worker = Static<typeof Worker>;

export const Approval = swarm.request("approval", {
  version: 1, input: Plan, answer: obj({ allow: bool() }), answeredBy: { atLeast: editor },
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
export const Board = swarm.thing("board", {
  version: 1,
  make: { atLeast: editor },
  input: Plan,
  state: { plan: Plan, log: Log },
  methods: {
    readBoard: method(obj({}), obj({ plan: Plan, log: Log })),
    append: method(Event),
    comment: method(obj({ text: str({ min: 1, max: 2000 }) })),
  },
  ticks: {
    read: { label: messages.message("read"), gives: ["plan", "log", "readBoard"], atLeast: viewer },
    post: { label: messages.message("post"), for: "people", gives: ["read", "comment"], atLeast: participant },
    write: { label: messages.message("write"), for: "agents", gives: ["read", "append"], atLeast: editor },
  },
});
export const BoardId = str<IdOf<typeof Board>>();
