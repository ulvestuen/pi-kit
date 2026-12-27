import { Stack, Text } from "@earendil-works/elanor-react";
import { defineFacet, type InputOf, Translations } from "@earendil-works/pi-roam/v1";
import { ComputerIcon, ErrorLine, type MakeProps, RowList, thingPage, type ThingSettingsProps, useAction, useMakeState, useMessages } from "@earendil-works/pi-roam/v1/web";
import { ModelsRefreshedRow, ModelsRow, PromptCacheSettings } from "@earendil-works/pi-roam/v1/web/providers";
import { label, Subscription } from "./contract.ts";
import { localClaude } from "./plugin.ts";

const words = localClaude.messages({ en: {
    title: label,
    use: "Uses the Claude Code login on this Mac. Anyone who can use this provider can spend your quota. Choose a private session or workspace.",
    billing: "Anthropic determines billing. Turn off usage credits in Claude settings to prevent overage charges.",
    loggedIn: "Claude Code · Pro or Max subscription",
    signIn: "Check claude auth status on the host and refresh models.",
} });
const read = ["info", "models", "modelsRefreshedAt", "promptCache"] as const;

function Add({ onState }: MakeProps<InputOf<typeof Subscription>>) {
    const { t } = useMessages(words);
    useMakeState(onState, () => ({ kind: "ready", input: {} }), []);
    return <Stack gap="small" align="stretch"><Text>{t("use")}</Text><Text>{t("billing")}</Text></Stack>;
}
function Details({ thing, held, readOnly }: ThingSettingsProps<typeof Subscription, typeof read>) {
    const { t } = useMessages(words);
    const { info, models, modelsRefreshedAt, promptCache } = held.data;
    const manage = readOnly ? undefined : held.can.manage;
    const check = useAction(held.can.manage);
    return <Stack gap="small" align="stretch">
        <Text>{t(info.status === "signedIn" ? "loggedIn" : "signIn")}</Text>
        <RowList>
            <ModelsRow models={models.rows} providerName={label} />
            <ModelsRefreshedRow refreshedAt={modelsRefreshedAt} refresh={manage && {
                pending: check.pending, run: () => void check.run(ctx => manage.refreshModels({}, ctx)),
            }} />
        </RowList>
        <ErrorLine text={check.error} />
        <Text>{t("billing")}</Text>
        <PromptCacheSettings provider={thing} promptCache={promptCache} set={manage?.setPromptCache} />
    </Stack>;
}
export default defineFacet((_host, facet) => {
    facet.contribute(Translations, words.translations);
    thingPage(facet, Subscription, {
        title: words.message("title"), icon: ComputerIcon, views: [], configuration: true,
        make: { component: Add }, settings: { read, component: Details },
    });
});
