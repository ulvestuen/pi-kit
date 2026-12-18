import { describe, it } from "node:test";
import * as assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  createAgentSession, DefaultPackageManager, DefaultResourceLoader, ModelRuntime, SessionManager, SettingsManager,
} from "@earendil-works/pi-coding-agent";

import { detectTerminalHost } from "./detect.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "../..");
const herdr = { HC_TERMINAL_ID: "private-terminal" };
const rex = { REX_BLOCK: "private-block" };

describe("terminal host detection", () => {
  it("requires exactly one nonblank terminal identifier", () => {
    assert.equal(detectTerminalHost({}), undefined);
    assert.equal(detectTerminalHost({ TERM_PROGRAM: "rex" }), undefined);
    assert.equal(detectTerminalHost({ ...herdr, TERM_PROGRAM: "ghostty" }), "herdr");
    assert.equal(detectTerminalHost(rex), "rex");
    assert.equal(detectTerminalHost({ ...herdr, ...rex }), undefined);
    assert.equal(detectTerminalHost({ HC_TERMINAL_ID: "", REX_BLOCK: " \t" }), undefined);
    assert.equal(detectTerminalHost({ ...herdr, REX_BLOCK: " " }), "herdr");
    assert.equal(detectTerminalHost({ ...rex, HC_TERMINAL_ID: " " }), "rex");
  });

  it("respects overrides and fails closed on unknown values", () => {
    assert.equal(detectTerminalHost({ ...rex, PI_TERMINAL_HOST: "herdr" }), "herdr");
    assert.equal(detectTerminalHost({ PI_TERMINAL_HOST: "rex" }), "rex");
    assert.equal(detectTerminalHost({ ...herdr, ...rex, PI_TERMINAL_HOST: " rex " }), "rex");
    assert.equal(detectTerminalHost({ ...herdr, PI_TERMINAL_HOST: "none" }), undefined);
    assert.equal(detectTerminalHost({ ...rex, PI_TERMINAL_HOST: "typo" }), undefined);
    assert.equal(detectTerminalHost({ ...herdr, PI_TERMINAL_HOST: " \t" }), "herdr");
  });

  it("ignores IDs inherited by Swarm workers unless explicitly overridden", () => {
    const worker = { PI_SWARM_ROLE: "worker" };
    assert.equal(detectTerminalHost({ ...worker, ...herdr }), undefined);
    assert.equal(detectTerminalHost({ ...worker, ...rex }), undefined);
    assert.equal(detectTerminalHost({ ...worker, ...rex, PI_TERMINAL_HOST: "herdr" }), "herdr");
    assert.equal(detectTerminalHost({ ...herdr, PI_SWARM_ROLE: "coordinator" }), "herdr");
  });
});

describe("Pi terminal resources", () => {
  it("exposes the extension but neither skill through static package discovery", async () => {
    const packages = new DefaultPackageManager({ cwd: ROOT, agentDir: HERE, settingsManager: SettingsManager.inMemory() });
    for (const source of [ROOT, HERE]) {
      const resources = await packages.resolveExtensionSources([source]);
      const extensions = resources.extensions.filter((r) => r.enabled).map((r) => r.path);
      assert.equal(extensions.filter((path) => path === join(HERE, "index.ts")).length, 1);
      assert.ok(!resources.skills.some((r) => r.enabled && r.path.startsWith(HERE)));
      if (source === ROOT) {
        // Threema snapshots the rendered prompt, so the host section must already be present.
        assert.ok(extensions.indexOf(join(HERE, "index.ts")) < extensions.indexOf(join(ROOT, "extensions/threema/index.ts")));
      }
    }
  });

  it("keeps the skill and prompt in sync across turns and reloads", async (t) => {
    const cwd = mkdtempSync(join(tmpdir(), "pi-terminal-host-"));
    const original = process.env;
    t.after(() => {
      process.env = original;
      rmSync(cwd, { recursive: true, force: true });
    });
    const env = { ...original, HC_TERMINAL_ID: "", REX_BLOCK: "", PI_TERMINAL_HOST: "", PI_SWARM_ROLE: "" };
    process.env = { ...env, ...herdr };
    const settingsManager = SettingsManager.inMemory();
    const options = { cwd, agentDir: cwd, settingsManager };
    let rendered = "";
    const loader = new DefaultResourceLoader({
      ...options, noExtensions: true, noSkills: true, noContextFiles: true,
      additionalExtensionPaths: [HERE],
      additionalSkillPaths: [join(ROOT, "skills/ship/SKILL.md")],
      extensionFactories: [(pi) => {
        pi.on("before_agent_start", (event) => { rendered = event.systemPrompt; });
      }],
    });
    await loader.reload();
    const { session } = await createAgentSession({
      ...options, resourceLoader: loader, sessionManager: SessionManager.inMemory(cwd),
      modelRuntime: await ModelRuntime.create({ authPath: join(cwd, "auth.json"), modelsPath: null, refreshOnCreate: false }),
    });
    t.after(() => session.dispose());
    await session.bindExtensions({ onError: (error) => assert.fail(error.error) });

    async function check(host?: "herdr" | "rex") {
      assert.deepEqual(loader.getExtensions().errors, []);
      const { skills, diagnostics } = loader.getSkills();
      assert.deepEqual(diagnostics, []);
      const name = `terminal-${host}`;
      assert.deepEqual(skills.map((s) => s.name).sort(), host ? ["ship", name] : ["ship"]);
      const runner = session.extensionRunner;
      const sections = { swarm: "keep this section" };
      const first = await runner.emitBeforeAgentStart("one", undefined, { cwd, skills, sections });
      const second = await runner.emitBeforeAgentStart("two", undefined, first.systemPromptOptions);
      assert.deepEqual(second.systemPromptOptions, first.systemPromptOptions);
      const prompt = first.systemPromptOptions;
      assert.equal(prompt.forceSystemPrompt, undefined);
      assert.equal(rendered.match(/<terminal_host>/g)?.length ?? 0, host ? 1 : 0);
      assert.ok(rendered.includes(sections.swarm));
      assert.doesNotMatch(rendered, /private-terminal|private-block|hc --skill|rex skill show/);
      if (!host) {
        assert.deepEqual(prompt.sections, sections);
        assert.doesNotMatch(rendered, /terminal-(herdr|rex)/);
        return;
      }
      const skill = skills.find((s) => s.name === name)!;
      assert.equal(skill.filePath, join(HERE, "skills", name, "SKILL.md"));
      assert.ok(skill.description.trim() && !skill.disableModelInvocation);
      assert.ok(session.systemPrompt.includes(skill.description));
      const context = prompt.sections.terminal_host;
      assert.deepEqual(prompt.sections, { ...sections, terminal_host: context });
      assert.ok(context.includes(name));
      assert.match(context, host === "herdr" ? /HC_TERMINAL_ID/ : /REX_BLOCK/);
      assert.doesNotMatch(rendered, host === "herdr" ? /terminal-rex/ : /terminal-herdr/);
    }

    await check("herdr");
    for (const [variables, expected] of [
      [herdr, "herdr"],
      [rex, "rex"],
      [{ ...rex, PI_TERMINAL_HOST: "herdr" }, "herdr"],
      [{}, undefined],
      [{ ...herdr, ...rex }, undefined],
      [{ ...rex, PI_TERMINAL_HOST: "none" }, undefined],
      [{ ...herdr, PI_SWARM_ROLE: "worker" }, undefined],
      [{ PI_TERMINAL_HOST: "rex" }, "rex"],
    ] as const) {
      process.env = { ...env, ...variables };
      await session.reload();
      await check(expected);
    }
  });
});
