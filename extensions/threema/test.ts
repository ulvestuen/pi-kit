import { afterEach, beforeEach, describe, it } from "node:test";
import * as assert from "node:assert/strict";
import * as crypto from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import nacl from "tweetnacl";
import { loadConfig, type ThreemaConfig } from "./config.ts";
import extension from "./index.ts";
import {
  buildThreemaTextPayload,
  bytesToHex,
  hexToBytes,
  naclBox,
} from "./lib.ts";
import { sendThreemaMessage } from "./send.ts";

const RECIPIENT = "ABCD1234";
const PRIVATE_KEY = "11".repeat(32);

function decodePayload(payload: Uint8Array): string {
  assert.equal(payload[0], 0x01);
  const padLen = payload[payload.length - 1];
  assert.ok(padLen >= 1);
  assert.ok(payload.slice(-padLen).every((byte) => byte === padLen));
  return new TextDecoder().decode(payload.slice(1, payload.length - padLen));
}

describe("hex conversion", () => {
  it("round-trips, including leading zeros", () => {
    assert.deepEqual(hexToBytes("00010fff"), new Uint8Array([0, 1, 15, 255]));
    assert.equal(bytesToHex(hexToBytes("00010fff")), "00010fff");
    assert.deepEqual(hexToBytes("ABCD"), new Uint8Array([0xab, 0xcd]));
    assert.deepEqual(hexToBytes(""), new Uint8Array([]));
  });

  it("rejects malformed hex", () => {
    assert.throws(() => hexToBytes("abc"), /even number of characters/);
    assert.throws(() => hexToBytes("zz"), /non-hex characters/);
  });
});

describe("buildThreemaTextPayload", () => {
  it("adds the text type byte and valid padding", () => {
    for (const text of ["", "hi", "A".repeat(100), "Héllo 🔐"]) {
      const payload = buildThreemaTextPayload(text);
      assert.ok(payload.length >= 33);
      assert.equal(decodePayload(payload), text);
    }
  });
});

describe("naclBox", () => {
  it("can be opened only by the recipient", () => {
    const sender = nacl.box.keyPair();
    const recipient = nacl.box.keyPair();
    const eve = nacl.box.keyPair();
    const nonce = new Uint8Array(crypto.randomBytes(24));
    const message = new TextEncoder().encode("secret");
    const box = naclBox(message, nonce, recipient.publicKey, sender.secretKey);

    assert.deepEqual(
      nacl.box.open(box, nonce, sender.publicKey, recipient.secretKey),
      message,
    );
    assert.equal(
      nacl.box.open(box, nonce, sender.publicKey, eve.secretKey),
      null,
    );
  });
});

describe("sendThreemaMessage", () => {
  const originalFetch = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  const base = { apiId: "*GATEWY1", apiSecret: "secret", recipientId: RECIPIENT };

  it("encrypts for the recipient in E2E mode", async () => {
    const sender = nacl.box.keyPair();
    const recipient = nacl.box.keyPair();
    const config: ThreemaConfig = {
      ...base,
      mode: "e2e",
      privateKey: sender.secretKey,
    };
    let sent: URLSearchParams | undefined;
    globalThis.fetch = async (input, init) => {
      const url = String(input);
      if (url.startsWith(`https://msgapi.threema.ch/pubkeys/${RECIPIENT}?`)) {
        return new Response(bytesToHex(recipient.publicKey));
      }
      assert.equal(url, "https://msgapi.threema.ch/send_e2e");
      sent = new URLSearchParams(String(init?.body));
      return new Response("message-1\n");
    };

    assert.equal(
      await sendThreemaMessage(" Build is green ", RECIPIENT, config),
      "message-1",
    );
    assert.ok(sent);
    assert.equal(sent.get("to"), RECIPIENT);
    assert.equal(sent.has("text"), false);
    const opened = nacl.box.open(
      hexToBytes(sent.get("box")!),
      hexToBytes(sent.get("nonce")!),
      sender.publicKey,
      recipient.secretKey,
    );
    assert.ok(opened);
    assert.equal(decodePayload(opened), "Build is green");
  });

  it("sends plaintext in basic mode", async () => {
    let sent: URLSearchParams | undefined;
    globalThis.fetch = async (input, init) => {
      assert.equal(String(input), "https://msgapi.threema.ch/send_simple");
      sent = new URLSearchParams(String(init?.body));
      return new Response("message-2");
    };

    const config: ThreemaConfig = { ...base, mode: "basic" };
    assert.equal(await sendThreemaMessage("Done", RECIPIENT, config), "message-2");
    assert.equal(sent?.get("text"), "Done");
  });

  it("rejects empty messages and reports Gateway errors", async () => {
    globalThis.fetch = async () =>
      new Response("no credits", { status: 402, statusText: "Payment Required" });
    const config: ThreemaConfig = { ...base, mode: "basic" };
    await assert.rejects(sendThreemaMessage("  ", RECIPIENT, config), /must not be empty/);
    await assert.rejects(sendThreemaMessage("Done", RECIPIENT, config), /402.*no credits/);
  });
});

describe("config and extension", () => {
  let dir: string;
  let savedEnv: NodeJS.ProcessEnv;

  beforeEach(() => {
    savedEnv = { ...process.env };
    dir = mkdtempSync(path.join(os.tmpdir(), "pi-threema-"));
    process.env.THREEMA_CONFIG_PATH = path.join(dir, "threema.json");
    delete process.env.PI_SWARM_ROLE;
  });
  afterEach(() => {
    process.env = savedEnv;
    rmSync(dir, { recursive: true, force: true });
  });

  function writeConfig(extra: Record<string, unknown> = {}) {
    writeFileSync(
      process.env.THREEMA_CONFIG_PATH!,
      JSON.stringify({
        apiId: "*gatewy1",
        apiSecret: "secret",
        privateKey: PRIVATE_KEY,
        recipientId: RECIPIENT,
        ...extra,
      }),
      { mode: 0o600 },
    );
  }

  function load() {
    const tools: string[] = [];
    const events: string[] = [];
    const commands: string[] = [];
    extension({
      registerTool: (tool: { name: string }) => tools.push(tool.name),
      registerCommand: (name: string) => commands.push(name),
      on: (event: string) => events.push(event),
    } as any);
    return { tools, events, commands };
  }

  it("ignores inbound settings left in older configs", () => {
    writeConfig({ allowedSenders: ["not valid"], webhookPort: "not a port" });
    const config = loadConfig();
    assert.equal(config.apiId, "*GATEWY1");
    assert.equal(config.mode, "e2e");
    assert.deepEqual(config.privateKey, hexToBytes(PRIVATE_KEY));
    assert.equal("webhookPort" in config, false);
    assert.equal("allowedSenders" in config, false);
  });

  it("requires a valid private key only in E2E mode", () => {
    writeConfig({ privateKey: "abcd" });
    assert.throws(loadConfig, /privateKey must be 64 hex characters/);
    writeConfig({ privateKey: undefined });
    assert.throws(loadConfig, /Missing required fields/);
    writeConfig({ privateKey: undefined, mode: "basic" });
    assert.equal(loadConfig().privateKey, undefined);
  });

  it("registers only outbound functionality", () => {
    writeConfig();
    assert.deepEqual(load(), {
      tools: ["threema_send"],
      events: ["before_agent_start"],
      commands: ["threema"],
    });
  });

  it("stays disabled in swarm workers", () => {
    writeConfig();
    process.env.PI_SWARM_ROLE = "worker";
    assert.deepEqual(load(), { tools: [], events: [], commands: [] });
  });
});
