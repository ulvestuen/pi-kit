import { Button, SegmentedControl, TextArea } from "@earendil-works/elanor-react";
import { collect, defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import {
  CallSplitIcon, ConfirmPopover, ErrorLine, requestForm, type RequestFormProps, StopCircleIcon, TerminalIcon,
  thingPage, type ThingViewProps, useAction, useMessages, usePageSlot,
} from "@earendil-works/pi-roam/v1/web";
import { memo, useEffect, useId, useRef, useState } from "react";
import { isCli } from "./cli.ts";
import { BoardMode, swarmCommands } from "./commands.tsx";
import { Approval, Board, BoardView, type Event, type Live, type Plan } from "./contract.ts";
import { messages } from "./messages.ts";
import css from "./swarm.module.css";
import { Counts, Elapsed, Inspector, Specification, Workflow, workflow } from "./workflow-view.tsx";

function Review(form: RequestFormProps<Plan, { allow: boolean }>) {
  const { t } = useMessages(messages);
  if (!form.canAnswer || form.refreshing) return null;
  if (form.compact) return <Button onClick={form.openSheet}>{t("approve")}</Button>;
  return (
    <div className={css.review}>
      <strong className={css.text}>{form.input.goal}</strong>
      {form.input.workers.some((w) => !isCli(w)) && <div>{t("access")}</div>}
      {form.input.workers.some(isCli) && <strong>{t("cliAccess")}</strong>}
      <strong>{t("followUps")}</strong>
      {form.input.workers.some((w) => w.workspace === "worktree") && <strong>{t("git")}</strong>}
      <div className={css.meta}>{t("parallel")} · {form.input.maxActive ?? 2}</div>
      {form.input.workers.map((worker) => <Specification key={worker.name} worker={worker} />)}
      {form.failed && <span role="alert">{t("error")}</span>}
      <div className={css.row}>
        <Button hierarchy="secondary" disabled={form.pending} onClick={() => form.decline()}>{t("decline")}</Button>
        <Button pending={form.pending} onClick={() => form.answer({ allow: true })}>{t("start")}</Button>
      </div>
    </div>
  );
}

const read = ["plan", "log", "live"] as const;
type View = ThingViewProps<typeof Board, typeof read>;
type Held = View["held"];

function Composer({ held, selected, compact }: { held: Held; selected: string; compact: boolean }) {
  const { t } = useMessages(messages);
  const { live } = held.data;
  const control = live.phase === "running" ? held.can.control : undefined;
  const comment = held.can.post;
  const [channel, setChannel] = useState("message");
  // Never convert a message draft to a passive note (or vice versa) as the run or permissions change.
  const [note, setNote] = useState("");
  const [message, setMessage] = useState("");
  const direct = !!control && (!comment || channel === "message");
  const text = direct ? message : note;
  const setText = direct ? setMessage : setNote;
  const field = useRef<HTMLTextAreaElement>(null);
  const help = useId();
  const noteAction = useAction(held);
  const messageAction = useAction(held);
  const action = direct ? messageAction : noteAction;
  const used = live.messages.reduce((n, m) => n + m.targets.length, 0);
  const full = used >= 8;
  const canAddress = (name: string) => !message.trimStart().startsWith("@") && `@${name} ${message}`.length <= 2000;
  const submit = direct ? control.direct : comment?.comment;
  if (!submit) return null;
  async function send() {
    if (!submit || !text.trim()) return;
    const result = await action.run((ctx) => submit({ text: text.trim() }, ctx));
    if (result.kind === "done") setText((current) => current === text ? "" : current);
  }
  function address(name: string) {
    setMessage(`@${name} ${message}`);
    field.current?.focus();
  }
  return (
    <div className={css.composer}>
      {control && comment && (
        <SegmentedControl.Root aria-label={t("messages")} density="compact" value={[channel]}
          onValueChange={([v]) => { if (v) setChannel(v); }}>
          <SegmentedControl.Item value="message">{t("message")}</SegmentedControl.Item>
          <SegmentedControl.Item value="note">{t("note")}</SegmentedControl.Item>
        </SegmentedControl.Root>
      )}
      {direct && <>
        <div className={css.meta} id={help}>{full ? t("full") : t("instructions")} · {t("turns")} {used}/8</div>
        {!full && <div className={css.inline}>
          <Button density="compact" hierarchy="secondary" disabled={!canAddress(selected)}
            onClick={() => address(selected)}>@{selected}</Button>
          <Button density="compact" hierarchy="secondary" disabled={!canAddress("all") || used + held.data.plan.workers.length > 8}
            onClick={() => address("all")}>@all</Button>
        </div>}
      </>}
      <TextArea ref={field} rows={2} monospace={compact} aria-label={direct ? t("send") : t("post")}
        aria-describedby={direct ? help : undefined} disabled={direct && full} maxLength={2000}
        placeholder={direct ? t("address") : t("placeholder")} value={text} onValueChange={setText} />
      <div className={css.row}>
        <Button pending={action.pending} disabled={!text.trim() || (direct && (full || !/^@\S+\s+\S/.test(text.trim())))}
          onClick={send}>{direct ? t("send") : t("post")}</Button>
        <ErrorLine text={action.error} />
      </div>
    </div>
  );
}

function Delivery({ live }: { live: Live }) {
  const { t } = useMessages(messages);
  return (
    <div className={css.feed} aria-live="polite">
      {live.messages.map((message, index) => (
        <article className={css.entry} key={index}>
          <div className={css.row}>
            <strong>{message.who}</strong>
            <time className={css.meta} dateTime={new Date(message.at).toISOString()}>{new Date(message.at).toLocaleTimeString()}</time>
          </div>
          <div className={css.text}>{message.text}</div>
          <div className={css.inline}>
            {message.targets.map((name) => {
              const through = live.workers.find((w) => w.name === name)?.through ?? 0;
              const picked = through >= index + 1;
              return (
                <span key={name} className={css.state} data-state={picked ? "done" : "pending"}>
                  @{name} · {picked ? t("picked") : live.phase === "running" ? t("pending") : t("missed")}
                </span>
              );
            })}
          </div>
        </article>
      )).reverse()}
    </div>
  );
}

const Activity = memo(function Activity({ log }: { log: Event[] }) {
  const { t } = useMessages(messages);
  return (
    <section className={`${css.panel} ${css.activity}`} aria-label={t("activity")}>
      <h3>{t("activity")} · {log.length}</h3>
      {!log.length && <span className={css.meta}>{t("empty")}</span>}
      <div className={css.feed}>
        {log.map((entry, index) => (
          <article key={index} className={css.entry}>
            <div className={css.row}>
              <strong>{entry.status === "note" ? entry.who : `@${entry.who}`}</strong>
              <span data-state={entry.status} className={css.state}>{t(entry.status)}</span>
            </div>
            {entry.branch && <code className={css.meta}>{entry.branch} · {entry.folder}</code>}
            {entry.status !== "running" && <div className={css.text}>{entry.text}</div>}
          </article>
        )).reverse()}
      </div>
    </section>
  );
});

function Screen({ held, thing }: View) {
  const { t } = useMessages(messages);
  const { plan, log, live } = held.data;
  const control = live.phase === "running" ? held.can.control : undefined;
  const [override, setOverride] = usePageSlot(BoardMode, thing);
  const version = live.modeVersion ?? 0;
  useEffect(() => {
    // The palette can open an unmounted board. Bind that local choice to the first version seen here.
    if (override && override.version === undefined) setOverride({ ...override, version });
  }, [override, version, setOverride]);
  const mode = override && (override.version === undefined || override.version === version) ? override.mode : live.mode;
  const compact = mode === "tui";
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (live.phase !== "running" && live.phase !== "stopping") return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [live.phase]);
  const rows = workflow(plan, log, live);
  const [selected, select] = useState<string>();
  const inspector = useId();
  const active = rows.find((r) => r.worker.name === selected) ?? rows.find((r) => r.state === "running") ?? rows[0]!;
  const end = live.endedAt ?? now;
  return (
    <section className={css.screen} aria-label={t("title")} data-mode={mode} data-selectable="">
      <div className={css.layout}>
        <header className={css.header}>
          <div className={css.row}>
            <div className={css.inline}>
              <strong className={css.state} role="status" data-state={live.phase}>{t(live.phase)}</strong>
              <Elapsed start={live.startedAt} end={end} />
            </div>
            <div className={css.inline}>
              <SegmentedControl.Root<Live["mode"]> aria-label={t("view")} value={[mode]} density="compact"
                onValueChange={([v]) => { if (v) setOverride({ mode: v, version }); }}>
                <SegmentedControl.Item value="ui"><CallSplitIcon aria-hidden />{t("dashboard")}</SegmentedControl.Item>
                <SegmentedControl.Item value="tui"><TerminalIcon aria-hidden />TUI</SegmentedControl.Item>
              </SegmentedControl.Root>
              {control && (
                <ConfirmPopover title={t("stopTitle")} text={t("stopText")} act={t("confirmStop")}
                  trigger={<Button hierarchy="secondary" semantic="negative" density="compact" iconStart={<StopCircleIcon />}>{t("stop")}</Button>}
                  onConfirm={async (ctx) => { await control.stop({}, ctx); }} />
              )}
            </div>
          </div>
          <h2 className={css.text}>{plan.goal}</h2>
          <Counts rows={rows} />
        </header>
        <div className={css.column}>
          <section className={css.panel} aria-label={t("workflow")}>
            <div className={css.row}>
              <h3>{t("workflow")} · {rows.length}</h3>
              <span className={css.meta}>{t("parallel")} · {plan.maxActive ?? 2}</span>
            </div>
            <div className={css.map}>
              <Workflow rows={rows} selected={active.worker.name} select={select} compact={compact} end={end} inspector={inspector} />
            </div>
          </section>
          <Activity log={log} />
        </div>
        <div className={css.column}>
          <Inspector key={active.worker.name} id={inspector} row={active} log={log} end={end} />
          {(held.can.post || control || !!live.messages.length) && (
            <section className={css.panel} aria-label={t("messages")}>
              <h3>{t("messages")}</h3>
              <Composer held={held} selected={active.worker.name} compact={compact} />
              <Delivery live={live} />
            </section>
          )}
        </div>
      </div>
    </section>
  );
}

export default defineFacet((_host, self) => {
  swarmCommands(self);
  thingPage(self, Board, {
    title: messages.message("title"), icon: CallSplitIcon,
    views: [{ id: BoardView, title: messages.message("title"), area: "main", component: Screen, read }],
  });
  requestForm(self, Approval, Review);
  collect(self, Translations, messages.translations);
});
