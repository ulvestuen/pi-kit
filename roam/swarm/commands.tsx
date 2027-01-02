import { Button } from "@earendil-works/elanor-react";
import {
  collect, type FacetSelf, idOf, type SessionId, type ThingListRow, Translations,
} from "@earendil-works/pi-roam/v1";
import { rankLabel } from "@earendil-works/pi-roam/v1/mentions";
import {
  CallSplitIcon, type Command, command, ConfirmSheet, ErrorLine, plugin, slotOf, StopCircleIcon, TerminalIcon,
  useCommand, useHost, useMessages, useThing, useThings,
} from "@earendil-works/pi-roam/v1/web";
import { CommandGroup, CommandItem, useCommandMenuQuery } from "@earendil-works/pi-roam/v1/web/commands";
import {
  SessionParts, type SideCommandsProps, sidePart, type SidePartProps, useSessionSide,
} from "@earendil-works/pi-roam/v1/web/transcript";
import { useMemo, useState } from "react";
import { Board, type Live } from "./contract.ts";
import { messages } from "./messages.ts";
import { swarm } from "./plugin.ts";
import css from "./commands.module.css";

const aliases = { uiKey: "/swarm ui", tuiKey: "/swarm tui", statusKey: "/swarm status", stopKey: "/swarm stop" };
const labels = swarm.messages({
  en: {
    ...aliases, ui: "Open swarm UI", tui: "Open swarm TUI", status: "Swarm status", stop: "Stop swarm…",
    empty: "No swarm boards in this session. A board appears when a swarm starts.",
    loading: "Loading…", unavailable: "Board unavailable", active: (count: number) => `${count} active`,
  },
  de: {
    ...aliases, ui: "Swarm-UI öffnen", tui: "Swarm-TUI öffnen", status: "Swarm-Status", stop: "Swarm stoppen…",
    empty: "Keine Swarm-Boards in dieser Sitzung. Sobald ein Swarm startet, erscheint hier ein Board.",
    loading: "Wird geladen…", unavailable: "Board nicht verfügbar", active: (count: number) => `${count} aktiv`,
  },
}, "commands");

const web = plugin(swarm.name);
type Mode = Live["mode"];
// A local layout choice, shared with the board even when its tab was closed. Never change another reader's layout.
export const BoardMode = web.pageSlot<{ mode: Mode; version?: number } | undefined>("board-mode", { initial: undefined });
const StatusPane = web.sidePart<undefined>("status");
const here = { kind: Board, from: "here" } as const;

function declaration(name: Mode | "status" | "stop", icon = CallSplitIcon): Command {
  return { id: swarm.id(name), icon, title: labels.message(name), searchTerms: [labels.message(`${name}Key`)] };
}
const ui = declaration("ui");
const tui = declaration("tui", TerminalIcon);
const status = declaration("status");
const stop = declaration("stop", StopCircleIcon);

export function swarmCommands(self: FacetSelf) {
  collect(self, Translations, labels.translations);
  for (const item of [ui, tui, status, stop]) command(self, item);
  self.contribute(SessionParts, [sidePart({
    token: StatusPane, title: status.title, icon: CallSplitIcon, component: Status, commands: Commands,
  })]);
}

function useOpenBoard() {
  const side = useSessionSide();
  const host = useHost();
  return (board: ThingListRow, mode: Mode) => {
    slotOf(host, BoardMode, board.thing).set({ mode });
    side?.open(board.thing);
  };
}

function useBoards(session: SessionId) {
  const list = useThings(session, here);
  return useMemo(() => {
    if (list.kind !== "ready") return list;
    const rows = list.rows.filter((row) => !row.hidden && row.available && row.ticks.includes("read"));
    return { kind: "ready" as const, rows: rows.reverse() };
  }, [list]);
}

type Pick = (board: ThingListRow) => void;
type Target = { session: SessionId; board: ThingListRow };

// Roam mounts side-part commands in the session, not just when the pane is visible. Keep only the list here;
// subscribe to individual boards' live transcripts only when showing their status or confirming a stop.
function Commands({ session, open }: SideCommandsProps<undefined>) {
  const list = useBoards(session);
  const rows = list.kind === "ready" ? list.rows : [];
  const show = useOpenBoard();
  const [asked, ask] = useState<ThingListRow>();
  function view(mode: Mode) {
    if (rows.length === 1) return show(rows[0]!, mode);
    return { page: <Picker session={session} pick={(board) => show(board, mode)} /> };
  }
  useCommand(status, () => open());
  useCommand(ui, rows.length ? () => view("ui") : undefined);
  useCommand(tui, rows.length ? () => view("tui") : undefined);
  useCommand(stop, rows.some((row) => row.ticks.includes("control"))
    ? () => ({ page: <Picker session={session} pick={ask} stopping /> }) : undefined);
  return asked && <StopBoard session={session} board={asked} close={() => ask(undefined)} />;
}

function Picker({ session, pick, stopping }: { session: SessionId; pick: Pick; stopping?: boolean }) {
  const query = useCommandMenuQuery();
  const list = useBoards(session);
  if (list.kind !== "ready") return null;
  return (
    <CommandGroup title={stopping ? stop.title : status.title}>
      {list.rows.map((board) => rankLabel(query, board.name) > 0 && (
        <Row key={board.thing} session={session} board={board} pick={pick} stopping={stopping} />
      ))}
    </CommandGroup>
  );
}

function Status({ session }: SidePartProps<undefined>) {
  const { t } = useMessages(labels);
  const list = useBoards(session);
  const [asked, ask] = useState<ThingListRow>();
  if (list.kind === "failed") return <ErrorLine text={list.error} />;
  return (
    <section className={css.list} aria-label={t("status")}>
      {list.kind !== "ready" ? t(list.kind) : !list.rows.length ? t("empty") : list.rows.map((board) => (
        <Row key={board.thing} session={session} board={board} ask={ask} />
      ))}
      {asked && <StopBoard session={session} board={asked} close={() => ask(undefined)} />}
    </section>
  );
}

type RowProps = Target & ({ pick: Pick; stopping?: boolean; ask?: never } | { ask: Pick; pick?: never; stopping?: never });

function Row({ session, board, pick, stopping, ask }: RowProps) {
  const { t } = useMessages(labels);
  const { t: words } = useMessages(messages);
  const hold = useThing(Board, session, idOf(Board, board), ["live"]);
  const show = useOpenBoard();
  if (hold.kind === "failed") return <ErrorLine text={hold.error} />;
  if (hold.kind !== "ready") return pick ? null : <div>{board.name} · {t(hold.kind)}</div>;
  const { phase, workers } = hold.held.data.live;
  const canStop = phase === "running" && !!hold.held.can.control;
  const active = workers.filter((worker) => worker.endedAt === undefined);
  const hint = [words(phase), active.length ? t("active", active.length) : null, `#${board.thing.slice(-8)}`]
    .filter(Boolean).join(" · ");
  if (pick) return <CommandItem title={board.name} hint={hint} disabled={stopping && !canStop} onPick={() => pick(board)} />;
  return (
    <article className={css.board}>
      <strong>{board.name}</strong>
      <div className={css.detail}>{hint}</div>
      {active.length > 0 && <div>{active.map((worker) => `@${worker.name}`).join(" · ")}</div>}
      <div className={css.actions}>
        <Button hierarchy="secondary" density="compact" onClick={() => show(board, "ui")}>{t("ui")}</Button>
        <Button hierarchy="secondary" density="compact" onClick={() => show(board, "tui")}>{t("tui")}</Button>
        {canStop && (
          <Button hierarchy="secondary" density="compact" semantic="negative" onClick={() => ask(board)}>{words("stop")}</Button>
        )}
      </div>
    </article>
  );
}

function StopBoard({ session, board, close }: Target & { close: () => void }) {
  const { t } = useMessages(messages);
  const hold = useThing(Board, session, idOf(Board, board), ["live"]);
  if (hold.kind !== "ready" || hold.held.data.live.phase !== "running") return null;
  const control = hold.held.can.control;
  if (!control) return null;
  return <ConfirmSheet title={t("stopTitle")} act={t("confirmStop")} onClose={close}
    text={<>{board.name} · #{board.thing.slice(-8)}<br />{t("stopText")}</>}
    onConfirm={(ctx) => control.stop({}, ctx)} />;
}
