import { admin, obj } from "@earendil-works/pi-roam/v1";
import { ModelProvider } from "@earendil-works/pi-roam/v1/providers";
import { localClaude } from "./plugin.ts";

export const label = "Claude Code Subscription";
export const Subscription = localClaude.thing("subscription", {
    version: 1,
    implements: ModelProvider,
    input: obj({}),
    make: { for: "people", atLeast: admin },
    ticks: {},
});
