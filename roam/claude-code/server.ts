import { homedir } from "node:os";
import { join } from "node:path";
import { defineFacet, type EpochMs, forbidden, invalid, type JsonValue, method, obj, unknown } from "@earendil-works/pi-roam/v1";
import { ModelId, ModelProviderInfo, ModelsRefreshedAt, PromptCache, type ProviderTypeId } from "@earendil-works/pi-roam/v1/providers";
import { callerKey, OwnerAccess, thingServer } from "@earendil-works/pi-roam/v1/server";
import { ModelDefinitions, modelDefinition, modelInfo, ModelRows, modelRows, setPromptCache } from "@earendil-works/pi-roam/v1/server/providers";
import { label, Subscription } from "./contract.ts";
import { localClaude } from "./plugin.ts";
import { discoverClaudeModels, getClaudeStatus, supportsPlan } from "./src/claude-cli.ts";
import { modelFromDiscovery, PROVIDER_ID, type ClaudeCodeModel, type DiscoveredClaudeModel } from "./src/model-catalog.ts";

const cache = localClaude.thingValue(Subscription, "prompt-cache", {
    version: 1, schema: PromptCache, empty: { retention: "short", warm: false },
});
const catalog = localClaude.local("catalog", {
    params: {}, version: 1, members: {
        rows: ModelRows, info: ModelProviderInfo, last: ModelsRefreshedAt,
        refresh: method(obj({})), lookup: method(obj({ model: ModelId }), unknown()),
    },
});

// Only the local CLI owns the account. Pass no token or API credential to Roam.
const loginHint = "Sign in to Claude Pro or Max using claude auth login on this Mac, then refresh models.";
const command = process.env.PI_CLAUDE_CODE_COMMAND || join(homedir(), ".local", "bin", "claude");
const env = { PI_CLAUDE_CODE_COMMAND: command, PI_CLAUDE_CODE_ALLOW_USAGE_CREDITS: "0" };
type Entry = ClaudeCodeModel & { routeInfo: DiscoveredClaudeModel };
type Snapshot = { models: Map<string, Entry>; checked: number };
const empty = (): Snapshot => ({ models: new Map(), checked: 0 });

export default defineFacet((host, facet) => {
    // All instances use this Pi owner's same local CLI account. No probes until the owner opts in.
    let recent = empty();
    host.serve(catalog, (_, self) => {
        const state = self.writable(recent);
        let job: Promise<null> | undefined;
        let end: AbortSignal | undefined;
        self.open(async ctx => { end = ctx.abortSignal; }, () => {});
        async function load() {
            const cliEnv = { ...process.env, ...env };
            const status = await getClaudeStatus(cliEnv, end);
            if (!supportsPlan(status)) {
                state.set(recent = empty());
                throw invalid("args", loginHint);
            }
            const models = new Map<string, Entry>();
            try {
                for (const routeInfo of await discoverClaudeModels(cliEnv, end)) {
                    const model = modelFromDiscovery(routeInfo);
                    models.set(model.id, { ...model, routeInfo });
                }
            } catch {
                throw invalid("args", "Claude Code could not list models. Check claude auth status and remove any backend overrides.");
            }
            if (!models.size) throw invalid("args", "Claude Code returned no models.");
            state.set(recent = { models, checked: Date.now() });
            return null;
        }
        const refresh = () => job ??= load().finally(() => { job = undefined; });
        self.onLive(async () => {
            if (Date.now() - recent.checked > 4 * 60 * 60 * 1000) await refresh().catch(() => {});
        });
        return {
            info: self.derive([state], ([s]): ModelProviderInfo => ({
                providerName: label, providerType: PROVIDER_ID as ProviderTypeId,
                status: s.checked ? "signedIn" : "signInAgain", method: "oauth", catalog: {kind: "listed"},
            })),
            rows: modelRows(self, self.derive([state], ([s]) => [...s.models.values()].map(m => modelInfo(m)))),
            last: self.derive([state], ([s]): ModelsRefreshedAt =>
                s.checked ? {kind: "refreshed", at: s.checked as EpochMs} : {kind: "never"}),
            refresh,
            lookup: async ({ model }) => {
                if (!state.value.checked) await refresh();
                const match = state.value.models.get(model);
                return match ? modelDefinition(match) : null;
            },
        };
    });
    facet.contribute(ModelDefinitions, [{
        kind: Subscription.name,
        definition: async (_, model, ctx) => {
            const live = await ctx.get(catalog, {});
            const data = await live.lookup({ model }, ctx);
            return (data ?? undefined) as JsonValue | undefined;
        },
    }]);
    thingServer(host, Subscription, {
        values: [cache],
        making: async ({ by }, ctx) => {
            if (by.kind !== "person") throw forbidden("The Pi owner must add this login.");
            const key = callerKey({ kind: "person", person: by.person, name: "" });
            if (!(await ctx.get(OwnerAccess, { callerKey: key })).owner.value)
                throw forbidden("The Pi owner must add this login.");
            await (await ctx.get(catalog, {})).refresh({}, ctx);
        },
        implement: ({ self, thing }) => {
            const listing = self.get(catalog, {});
            const prefs = cache.at(self, thing);
            return {
                info: self.derive([listing.info], ([value]) => value),
                models: self.list("models", listing.rows).value,
                modelsRefreshedAt: self.derive([listing.last], ([value]) => value),
                refreshModels: (_, ctx) => listing.refresh({}, ctx),
                authorize: async () => ({auth: {apiKey: "external-process"}, env, source: "Claude Code CLI"}),
                signInAgain: async () => { throw invalid("args", loginHint); },
                promptCache: prefs.value,
                setPromptCache: (change, ctx) => setPromptCache(prefs, change, ctx),
            };
        },
    });
});
