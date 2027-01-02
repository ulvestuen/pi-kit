import { Button } from "@earendil-works/elanor-react";
import { AutoAwesomeIcon, BoltIcon, CodeIcon, SmartToyIcon, TerminalIcon, useMessages } from "@earendil-works/pi-roam/v1/web";
import { type ReactNode, useLayoutEffect, useRef } from "react";
import { isCli } from "./cli.ts";
import type { Event, Live, Plan, Worker } from "./contract.ts";
import { messages } from "./messages.ts";
import css from "./swarm.module.css";

const harnesses = {
  roam: { title: "Pi Roam", Icon: SmartToyIcon }, pi: { title: "Pi CLI", Icon: TerminalIcon },
  claude: { title: "Claude Code", Icon: AutoAwesomeIcon }, codex: { title: "Codex", Icon: CodeIcon },
  agy: { title: "Antigravity (agy)", Icon: BoltIcon },
};

function Harness({ worker }: { worker: Worker }) {
  const { title, Icon } = harnesses[worker.harness ?? "roam"];
  return <span className={css.harness} data-harness={worker.harness ?? "roam"}><Icon aria-hidden />{title}</span>;
}

function Model({ worker }: { worker: Worker }) {
  const { t } = useMessages(messages);
  const { model, effort } = worker;
  if (typeof model === "object") return `${model.provider} / ${model.model} (${model.thinking})`;
  return (model ?? (isCli(worker) ? t("cliDefault") : t("inherited"))) + (effort ? ` (${effort})` : "");
}

function After({ worker }: { worker: Worker }) {
  const { t } = useMessages(messages);
  return worker.after?.length ? `${t("after")} · ${worker.after.map((n) => `@${n}`).join(" + ")}` : null;
}

// Use the same unabridged worker specification on the approval sheet and in the inspector.
export function Specification({ worker, children }: { worker: Worker; children?: ReactNode }) {
  return (
    <div className={css.spec}>
      <div className={css.row}>
        <div className={css.inline}><strong>@{worker.name}</strong><Harness worker={worker} /></div>
        {children}
      </div>
      <div className={css.meta}>
        {worker.access} · {worker.workspace ?? "inherit"} · {worker.context ?? "fresh"} · <Model worker={worker} />
      </div>
      <After worker={worker} />
      <div className={css.text}>{worker.brief}</div>
    </div>
  );
}

type State = Exclude<Event["status"], "note"> | "pending" | "stopped";
type Row = { worker: Worker; stage: number; state: State; turn?: Live["workers"][number] };

// Input order need not be topological. Each layer starts after all direct predecessors' layers.
export function workflow(plan: Plan, log: Event[], live: Live): Row[] {
  const remaining = new Set(plan.workers);
  const rows: Row[] = [];
  for (let stage = 1; remaining.size; stage++) {
    const ready = [...remaining].filter((w) => w.after?.every((n) => rows.some((r) => r.worker.name === n)) ?? true);
    // Also keep an old or hand-made board with a missing predecessor readable.
    for (const worker of ready.length ? ready : remaining) {
      remaining.delete(worker);
      const turn = live.workers.find((w) => w.name === worker.name);
      const latest = log.findLast((e) => e.who === worker.name && e.status !== "note")?.status;
      const state = turn?.stopped ? "stopped" : turn && turn.endedAt === undefined ? "running" :
        latest && latest !== "note" ? latest : live.phase === "stopped" ? "stopped" : "pending";
      rows.push({ worker, stage, state, turn });
    }
  }
  return rows;
}

export function Elapsed({ start, end }: { start?: number; end: number }) {
  const { t } = useMessages(messages);
  if (start === undefined) return null;
  const seconds = Math.max(0, Math.floor((end - start) / 1000));
  const parts = [Math.floor(seconds / 60) % 60, seconds % 60];
  if (seconds >= 3600) parts.unshift(Math.floor(seconds / 3600));
  return <time className={css.clock} title={t("elapsed")} dateTime={`PT${seconds}S`}>
    {parts.map((n) => String(n).padStart(2, "0")).join(":")}
  </time>;
}

export function Counts({ rows }: { rows: Row[] }) {
  const { t } = useMessages(messages);
  const states: State[] = ["done", "running", "pending", "blocked", "failed", "skipped", "stopped"];
  const counts = states.map((state) => ({ state, count: rows.filter((r) => r.state === state).length }))
    .filter(({ count }) => count);
  return (
    <div className={css.counts}>
      <div className={css.rail} aria-hidden>
        {counts.map(({ state, count }) => <span key={state} data-state={state} style={{ flexGrow: count }} />)}
      </div>
      <div className={css.inline} role="status">
        {counts.map(({ state, count }) => (
          <span key={state} data-state={state} className={css.count}><b>{count}</b> {t(state)}</span>
        ))}
      </div>
    </div>
  );
}

// Each parent gets a track. Equal-height grid rows put the ports at exact half-row coordinates,
// even when the pane resizes, text wraps or the language changes. Textual edges remain on each card.
function Edges({ rows, selected }: { rows: Row[]; selected: string }) {
  const parents = [...new Set(rows.flatMap((r) => r.worker.after ?? []))];
  if (!parents.length) return null;
  const width = 14 + parents.length * 7;
  return (
    <svg className={css.edges} aria-hidden viewBox={`0 0 ${width} ${rows.length * 100}`}
      preserveAspectRatio="none" style={{ width: `${width / 16}rem` }}>
      {rows.flatMap(({ worker }, index) => worker.after?.map((name) => {
        const from = rows.findIndex((r) => r.worker.name === name);
        if (from < 0) return null;
        const x = 3 + parents.indexOf(name) * 7;
        const y = from * 100 + 50;
        const to = index * 100 + 50;
        return <path key={`${name}:${worker.name}`} data-active={name === selected || worker.name === selected}
          vectorEffect="non-scaling-stroke"
          d={`M${width} ${y} H${x + 6} q-6 0 -6 6 V${to - 6} q0 6 6 6 H${width} l-5 -4 m5 4 l-5 4`} />;
      }) ?? [])}
    </svg>
  );
}

function Status({ state, turn, end }: Pick<Row, "state" | "turn"> & { end: number }) {
  const { t } = useMessages(messages);
  return <span className={css.state} data-state={state}>{t(state)} <Elapsed start={turn?.startedAt} end={turn?.endedAt ?? end} /></span>;
}

type FlowProps = { rows: Row[]; selected: string; select: (name: string) => void; end: number; compact: boolean; inspector: string };
export function Workflow({ rows, selected, select, end, compact, inspector }: FlowProps) {
  const { t } = useMessages(messages);
  return (
    <div className={css.graph}>
      {!compact && <Edges rows={rows} selected={selected} />}
      <div className={css.nodes}>
        {rows.map(({ worker, stage, state, turn }) => (
          <Button className={css.node} hierarchy="tertiary" key={worker.name} data-state={state}
            aria-controls={inspector} aria-pressed={worker.name === selected} onClick={() => select(worker.name)}>
            <span className={css.identity}>
              {compact && <span aria-hidden>{worker.name === selected ? "›" : "·"}</span>}
              <strong>@{worker.name}</strong>
              <span className={css.meta}>{t("stage")} {stage}</span>
            </span>
            <Status state={state} turn={turn} end={end} />
            <Harness worker={worker} />
            <span className={css.model}><Model worker={worker} /></span>
            {!!worker.after?.length && <span className={css.after}><After worker={worker} /></span>}
          </Button>
        ))}
      </div>
    </div>
  );
}

function Transcript({ text }: { text: string }) {
  const { t } = useMessages(messages);
  const viewport = useRef<HTMLPreElement>(null);
  const follow = useRef(true);
  useLayoutEffect(() => {
    const box = viewport.current;
    if (box && follow.current) box.scrollTop = box.scrollHeight;
  }, [text]);
  return (
    <pre ref={viewport} className={css.transcript} tabIndex={0} role="region" aria-label={t("transcript")}
      onScroll={({ currentTarget: box }) => { follow.current = box.scrollTop + box.clientHeight >= box.scrollHeight - 2; }}>
      {text || <span className={css.meta}>{t("noOutput")}</span>}
    </pre>
  );
}

export function Inspector({ id, row, log, end }: { id: string; row: Row; log: Event[]; end: number }) {
  const { t } = useMessages(messages);
  const events = log.filter((entry) => entry.who === row.worker.name && entry.status !== "note");
  const checkout = events.findLast((entry) => entry.branch || entry.folder);
  const reports = events.filter((entry) => entry.status !== "running").reverse();
  return (
    <section id={id} className={css.panel} aria-label={`@${row.worker.name}`}>
      <Specification worker={row.worker}><Status state={row.state} turn={row.turn} end={end} /></Specification>
      {checkout && <code className={css.meta}>{checkout.branch} · {checkout.folder}</code>}
      {row.turn && <>
        <h3>{t("transcript")}</h3>
        <Transcript key={row.turn.startedAt} text={row.turn.transcript} />
      </>}
      {!!reports.length && <>
        <h3>{t("reports")} · {reports.length}</h3>
        <div className={css.feed}>
          {reports.map((entry, index) => (
            <article className={css.entry} key={reports.length - index}>
              <strong data-state={entry.status} className={css.state}>{t(entry.status)}</strong>
              <div className={css.text}>{entry.text}</div>
            </article>
          ))}
        </div>
      </>}
    </section>
  );
}
