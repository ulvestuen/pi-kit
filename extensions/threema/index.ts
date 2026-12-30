import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { defineTool } from "@earendil-works/pi-coding-agent";
import { Type } from "@earendil-works/pi-ai";
import {
  assertValidThreemaId,
  getConfigPath,
  loadConfig,
  type ThreemaConfig,
} from "./config.ts";
import { sendThreemaMessage } from "./send.ts";

function buildSystemPrompt(config: ThreemaConfig): string {
  return [
    "You can send Threema notifications.",
    `Use the threema_send tool to send short text messages to the default recipient ${config.recipientId} or to a specified Threema ID.`,
    "Messages are outbound only: replies sent in Threema do not reach this session, so the user must respond here.",
    "Use Threema to notify the user of completed tasks, blockers, or short status updates when remote messaging is appropriate.",
  ].join("\n");
}

function buildSendTool(config: ThreemaConfig) {
  return defineTool({
    name: "threema_send",
    label: "Threema Send",
    description:
      "Send a text message to a Threema user. Use this to notify the user of results, blockers, or status. Outbound only: replies are not received.",
    promptSnippet:
      "threema_send: send a short text message to the configured Threema recipient or to an explicitly provided Threema ID.",
    promptGuidelines: [
      "Use threema_send for brief remote notifications or short completion updates.",
    ],
    parameters: Type.Object({
      message: Type.String({ description: "The text message to send" }),
      recipient: Type.Optional(
        Type.String({
          description:
            "Recipient Threema ID (8 chars). Defaults to the preconfigured THREEMA_RECIPIENT_ID.",
        }),
      ),
    }),
    async execute(_toolCallId, params) {
      const recipient = params.recipient
        ? assertValidThreemaId("recipient", params.recipient)
        : config.recipientId;
      const messageId = await sendThreemaMessage(
        params.message,
        recipient,
        config,
      );

      return {
        content: [
          {
            type: "text" as const,
            text: `Message sent to ${recipient}. Threema message ID: ${messageId}`,
          },
        ],
        details: { messageId, recipient },
      };
    },
  });
}

export default function (pi: ExtensionAPI) {
  // /swarm workers are child Pi processes of a coordinator session: they must not message the user
  // directly. The coordinator keeps Threema.
  if (process.env.PI_SWARM_ROLE === "worker") return;
  let config: ThreemaConfig;
  try {
    config = loadConfig();
  } catch (e: any) {
    console.error(`[threema] ${e.message}`);
    console.error(
      `[threema] Extension disabled. Create ${getConfigPath()} (chmod 600) or set THREEMA_CONFIG_PATH, then /reload.`,
    );
    return;
  }

  pi.registerTool(buildSendTool(config));

  pi.on("before_agent_start", async (event) => {
    return {
      systemPrompt: `${event.systemPrompt}\n\n${buildSystemPrompt(config)}`,
    };
  });

  pi.registerCommand("threema", {
    description: "Threema messaging status and controls",
    handler: async (_args, ctx) => {
      const creditsUrl = `https://msgapi.threema.ch/credits?from=${encodeURIComponent(config.apiId)}&secret=${encodeURIComponent(config.apiSecret)}`;
      let credits = "unknown";
      try {
        const resp = await fetch(creditsUrl);
        if (resp.ok) credits = (await resp.text()).trim();
      } catch {}

      const lines = [
        `Threema Extension Status`,
        `  Mode:            ${config.mode}`,
        `  API ID:          ${config.apiId}`,
        `  Recipient:       ${config.recipientId}`,
        `  Config file:     ${config.configPath ?? "environment variables"}`,
        `  Credits:         ${credits}`,
      ];
      ctx.ui.notify(lines.join("\n"), "info");
    },
  });
}
