import { contribute, defineFacet, type Provider } from "@earendil-works/pi-roam/v1";
import { thingHarness } from "@earendil-works/pi-roam/v1/worker/harness";
import { ModelProviderCode } from "@earendil-works/pi-roam/v1/worker/providers";
import { label, Subscription } from "./contract.ts";
import { localClaude } from "./plugin.ts";
import { closeClaudeProcesses } from "./src/claude-cli.ts";
import { CLAUDE_CODE_MODELS, modelFromDiscovery, PROVIDER_ID, type DiscoveredClaudeModel } from "./src/model-catalog.ts";
import { streamClaudeCode } from "./src/stream.ts";

export const send: typeof streamClaudeCode = (model, context, options) => {
    // The server discovered the CLI aliases; restore the corresponding route in this worker.
    const row = (model as typeof model & {routeInfo?: DiscoveredClaudeModel}).routeInfo;
    if (row) modelFromDiscovery(row);
    return streamClaudeCode(model, context, {
        ...options, env: { ...options?.env, PI_CLAUDE_CODE_ALLOW_USAGE_CREDITS: "0" },
    });
};

const transport: Provider = {
    id: PROVIDER_ID, name: label,
    auth: { apiKey: { name: label, resolve: async () => ({ auth: {apiKey: "external-process"} }) } },
    getModels: () => CLAUDE_CODE_MODELS,
    streamSimple: send,
    stream: (model, context, options) => send(model, context, { ...options, toolChoice: undefined }),
};

export default defineFacet((host, facet) => {
    thingHarness(facet, Subscription);
    contribute(host, localClaude.id("transport"), part => {
        part.open(async () => true, () => closeClaudeProcesses());
        part.contribute(ModelProviderCode, [{kind: Subscription.name, load: async () => transport}]);
    });
});
