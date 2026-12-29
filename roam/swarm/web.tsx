import { Button, TextArea } from "@earendil-works/elanor-react";
import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import {
  CallSplitIcon, ErrorLine, requestForm, useAction, type RequestFormProps, thingPage, type ThingViewProps, useMessages,
} from "@earendil-works/pi-roam/v1/web";
import { useState } from "react";
import { isCli } from "./cli.ts";
import { Approval, Board, BoardView, type Event, type Plan } from "./contract.ts";
import { messages } from "./messages.ts";
import css from "./swarm.module.css";

const harnesses = { roam: "Pi Roam", pi: "Pi CLI", claude: "Claude Code", codex: "Codex", agy: "Antigravity (agy)" };

function Workflow({ plan, log }: { plan: Plan; log?: Event[] }) {
  const { t } = useMessages(messages);
  return (
    <div className={css.flow}>
      <div className={css.meta}>{t("parallel")} · {plan.maxActive ?? 2}</div>
      {plan.workers.map((worker) => {
        const state = log?.findLast((e) => e.who === worker.name && e.status !== "note")?.status;
        return (
          <article className={css.card} key={worker.name}>
            <div className={css.row}>
              <strong>@{worker.name} · {harnesses[worker.harness ?? "roam"]}</strong>
              {log && state !== "note" && <span className={css.badge} data-state={state}>{t(state ?? "pending")}</span>}
            </div>
            {!!worker.after?.length && <div>{t("after")} · {worker.after.map((n) => `@${n}`).join(" + ")}</div>}
            <div className={css.meta}>
              {worker.access} · {worker.workspace ?? "inherit"} · {worker.context ?? "fresh"} · {typeof worker.model === "object" ?
                `${worker.model.provider} / ${worker.model.model} (${worker.model.thinking})` :
                worker.model ?? (isCli(worker) ? t("cliDefault") : t("inherited"))}
              {worker.effort && ` (${worker.effort})`}
            </div>
            <div className={css.text}>{worker.brief}</div>
          </article>
        );
      })}
    </div>
  );
}

function Review(form: RequestFormProps<Plan, { allow: boolean }>) {
  const { t } = useMessages(messages);
  if (!form.canAnswer || form.refreshing) return null;
  if (form.compact) return <Button onClick={form.openSheet}>{t("approve")}</Button>;
  return (
    <div className={css.flow}>
      <strong className={css.text}>{form.input.goal}</strong>
      {form.input.workers.some((w) => !isCli(w)) && <div>{t("access")}</div>}
      {form.input.workers.some(isCli) && <strong>{t("cliAccess")}</strong>}
      {form.input.workers.some((w) => w.workspace === "worktree") && <strong>{t("git")}</strong>}
      <Workflow plan={form.input} />
      {form.failed && <span role="alert">{t("error")}</span>}
      <div className={css.row}>
        <Button disabled={form.pending} onClick={() => form.decline()}>{t("decline")}</Button>
        <Button pending={form.pending} onClick={() => form.answer({ allow: true })}>{t("start")}</Button>
      </div>
    </div>
  );
}

function Screen({ held }: ThingViewProps<typeof Board, ["plan", "log"]>) {
  const { t } = useMessages(messages);
  const { plan, log } = held.data;
  const comment = held.can.post;
  const [text, setText] = useState("");
  const action = useAction(held);
  async function post() {
    if (!comment || !text.trim()) return;
    const result = await action.run((ctx) => comment.comment({ text: text.trim() }, ctx));
    if (result.kind === "done") setText((current) => current === text ? "" : current);
  }
  return (
    <section className={css.screen}>
      <strong className={css.text}>{plan.goal}</strong>
      <Workflow plan={plan} log={log} />
      <h3>{t("activity")}</h3>
      {comment && (
        <div className={css.flow}>
          <TextArea aria-label={t("post")} placeholder={t("placeholder")} maxLength={2000} value={text} onValueChange={setText} />
          <Button pending={action.pending} disabled={!text.trim()} onClick={post}>{t("post")}</Button>
          <ErrorLine text={action.error} />
        </div>
      )}
      {log.map((entry, index) => (
        <article key={`${index}-${entry.who}`} className={css.entry}>
          <strong>{entry.status === "note" ? entry.who : `@${entry.who} · ${t(entry.status)}`}</strong>
          {entry.branch && <div className={css.meta}>{entry.branch} · {entry.folder}</div>}
          {entry.status !== "running" && <div className={css.text}>{entry.text}</div>}
        </article>
      ))}
    </section>
  );
}

export default defineFacet((_host, self) => {
  thingPage(self, Board, {
    title: messages.message("title"), icon: CallSplitIcon,
    views: [{ id: BoardView, title: messages.message("title"), area: "main", component: Screen, read: ["plan", "log"] }],
  });
  requestForm(self, Approval, Review);
  self.contribute(Translations, messages.translations);
});
