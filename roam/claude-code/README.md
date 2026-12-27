# Claude Code Subscription

A local, experimental Pi Roam 1.12 plugin. It adds an **optional** provider using Claude Code's local Pro/Max login. It doesn't modify the built-in Anthropic provider, Radius, terminal Pi, the active model or any defaults.

## Setup on this Mac

1. Use the same macOS account that runs Pi Roam. The Claude Code executable defaults to `~/.local/bin/claude`; to change it set `PI_CLAUDE_CODE_COMMAND` to an absolute path in the server environment. Check `claude auth status`. Sign in to a Pro or Max plan with `claude auth login` if necessary.
2. To avoid overage, disable usage credits at [Claude Settings → Usage](https://claude.ai/settings/usage) before the first prompt. That is an account-wide change. The plugin never changes that setting.
3. With Node 26.15.1 or newer, from the pi-kit repository root run `npm ci --prefix roam/claude-code --ignore-scripts`. This plugin has its own lockfile because Roam bundles its Pi AI runtime imports from inside the installed folder, not from a parent workspace.
4. In Pi Roam, use **Plugins → Add plugin** with the absolute path to `roam/claude-code/`, not the repository root or the Swarm folder. This is a live folder source; use **Apply** in Plugins after editing. Only install code you trust: plugins can access the Pi server's data.
5. As the Pi owner, choose where to add the provider. On a shared Pi, use a **private workspace or session** (its **⋯ → Settings**). For Global, click the **gear at the bottom of the Coding sidebar**. Under **Things**, scroll down to **+ New here**, search for `Claude`, select **Claude Code Subscription**, and click **Make**. The existing **Model provider** row lists providers already added. You can also add one globally from **Home → Models → Add provider**. Anyone with access can spend the host account's quota. Select a model under the new provider in the model picker.
6. If desired, send a small prompt with Haiku. This is real inference and uses quota. Verify billing at Claude Settings → Usage. Use **Refresh models** to update the account catalog. To remove, switch models, delete the provider, then remove the plugin source in Plugins.

## How it works

This adapter uses the same `claude -p` transport as the terminal extension. Roam handles the conversation, permissions, and tool execution; Claude Code has no active tools. The adapter uses the CLI's own login without storing its tokens. It rejects non-Pro/Max logins and conflicting backend overrides; there is no fallback to a direct API key or Radius. As in the upstream extension, a short-lived local loopback relay handles requests to Anthropic, including their authorization headers. The catalog probe asks the CLI for available models, not a generation. Its normal feature flag and telemetry traffic may run.

**Billing:** Anthropic decides whether a request uses your subscription or usage credits. The plugin stops on a reported overage, which may be after a charge. It cannot guarantee or enforce zero charges. Request estimates in Roam are not invoices. Background prompt cache warming defaults to off. Replay of earlier turns can consume additional quota.

## Source and tests

Adapted from [Earendil's pi-claude-code, commit 53f46bb](https://github.com/earendil-works/pi-claude-code/tree/53f46bb5f05ac97c01f077b5bc7b6bb765ce415f), MIT, see `src/LICENSE`. The vendored transport uses static Pi AI imports, explicit class fields and an embedded inert tool inventory for Roam's bundled worker. The Roam plugin implements provider registration, owner-only creation, catalog discovery, settings and worker cleanup. This is a local adaptation, not an official Roam release.

From `roam/claude-code/`, run `npm run check` and `npm test`. Tests use a temporary Pi server, an isolated session and a fake CLI. They cover access control, subscription checks, discovery, dispatch, tool calls and overage. No test uses a real account or sends a prompt to Anthropic.
