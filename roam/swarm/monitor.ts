import {
  AssistantEntry, BACKGROUND_CONTEXT, type Context, type JsonObject, sleep, withAbortSignal, withCancel,
} from "@earendil-works/pi-roam/v1";
import { conversationId } from "@earendil-works/pi-roam/v1/harness";
import { type Conversation, type Harness, LiveDoc, type ToolExecutionApi } from "@earendil-works/pi-roam/v1/worker";
import type { SessionSettings } from "@earendil-works/pi-roam/v1/worker/harness";
import { type Cli, cliTranscript } from "./cli.ts";
import { privateText } from "./cli-stream.ts";

export type Runner = {
  api: ToolExecutionApi;
  context: Context;
  durable: Harness;
  settings: () => SessionSettings | null | undefined;
  stopped: () => boolean;
  progress: (name: string, transcript: string) => Promise<void>;
};

type Track = { name: string } & ({ cli: Cli } | { native: string });

// A fork includes its parent's history. Never copy it, thinking, tool arguments/results, or diagnostics to a board.
function nativeTranscript(child: Conversation, durable: Harness, context: Context) {
  let history = "";
  let round: number | undefined;
  function visible(content: readonly { type: string; text?: string; name?: string }[]) {
    const lines: string[] = [];
    for (const part of content) {
      if (part.type === "text" && part.text && !privateText(part.text)) lines.push(part.text);
      if (part.type === "toolCall" && part.name && /^[a-zA-Z0-9_-]{1,80}$/.test(part.name)) lines.push(`Tool: ${part.name}`);
    }
    return lines.join("\n");
  }
  return async () => {
    const live = await durable.snapshot(LiveDoc, child.id, context);
    // Only reread committed entries when the worker finishes a round, not for every partial token.
    if (round === undefined || round !== live?.run?.turns) {
      const entries = await child.entries({}, 40, undefined, context);
      const lines = entries.items.toReversed().filter((e) => e.conversationId === child.id && AssistantEntry.is(e))
        .map((e) => e.model?.[0]).map((m) => m?.role === "assistant" ? visible(m.content) : "");
      history = lines.filter(Boolean).join("\n").slice(-6000);
      round = live?.run?.turns;
    }
    const partial = live?.generation?.message;
    return [history, partial ? visible(partial.content) : ""].filter(Boolean).join("\n").slice(-6000).toWellFormed();
  };
}

/** Run only through Roam's nested tool gates. Cancelling the wait alone would leave bash running;
 * conversely, aborting spawn alone would strand the subagent on its independent conversation. */
export async function invoke(runner: Runner, tool: string, args: JsonObject, key: string, track?: Track) {
  const { api, context, durable, settings, stopped, progress } = runner;
  if (stopped()) throw new Error("Swarm stopped.");
  const before = settings();
  const call = await api.executeTool(tool, args, context, { key, wait: false });
  const timer = withCancel(context);
  const result = call.result(context).finally(() => timer.cancel());
  let child: Conversation | undefined;
  let transcriptOf: ReturnType<typeof nativeTranscript> | undefined;
  let last = "";
  async function sample(final?: string) {
    if (track && "native" in track && !child) {
      const now = settings();
      // Resolve only a new conversation created since this spawn, then pin the ID even if renamed.
      if (now?.known && before?.known) {
        for (const [id, row] of now.conversations) {
          if (row.name === track.native && !before.conversations.has(id)) {
            child = await durable.conversation(conversationId(id), context);
            if (child) transcriptOf = nativeTranscript(child, durable, context);
            break;
          }
        }
      }
    }
    if (stopped()) {
      if (child) await child.abort(context);
      else if (!track || "cli" in track) await durable.abortTask(call.taskId, context);
      return;
    }
    if (!track) return;
    let transcript = "";
    if ("cli" in track) {
      const output = final ?? (await api.snapshot(LiveDoc, api.conversationId, context))
        ?.nestedTools?.find((s) => s.taskId === call.taskId)?.output;
      if (output) transcript = cliTranscript(track.cli, output);
    } else if (transcriptOf) transcript = await transcriptOf();
    if (transcript && transcript !== last) {
      await progress(track.name, transcript);
      last = transcript;
    }
  }
  // Bound board writes independently of provider token rate. The nested result wakes the final sample immediately.
  const monitor = async () => {
    while (!timer.context.abortSignal?.aborted) {
      await sleep(250, timer.context).catch(() => {});
      if (!timer.context.abortSignal?.aborted) await sample().catch(() => {});
    }
  };
  const [outcome] = await Promise.all([result, monitor()]).catch(async (error) => {
    // An ordinary abort of the coordinator cancels this invocation's context, but not the native subagent.
    if (child && context.abortSignal?.aborted) {
      await child.abort(withAbortSignal(AbortSignal.timeout(3000), BACKGROUND_CONTEXT)).catch(() => {});
    }
    throw error;
  });
  const value = outcome.structuredOutput;
  if (stopped()) throw new Error("Swarm stopped.");
  const object = value && typeof value === "object" && !Array.isArray(value) ? value : undefined;
  if (track) await sample(typeof object?.output === "string" ? object.output : "").catch(() => {});
  if (track && "cli" in track) {
    const { cli } = track;
    if (object?.exitCode === 127)
      throw new Error(`${cli} or node not found. Check PATH and SWARM_${cli.toUpperCase()}_BIN on the session machine.`);
    if (outcome.isError || object?.exitCode !== 0 || object.truncated || typeof object.output !== "string")
      throw new Error(`${cli} failed. Check bash access, CLI version, sign-in, model and permissions on the session machine.`);
  }
  if (outcome.isError || !object) {
    const reason = typeof object?.output === "string" ? object.output : outcome.diagnostics.map((d) => d.message).join("; ");
    throw new Error(`${tool}: ${reason || "unavailable or no result"}`);
  }
  return object;
}
