import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { cpSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import { sessionOf } from "@earendil-works/pi-roam/v1";
import { SessionControl, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { makeThing, makeWorkspace, Things } from "@earendil-works/pi-roam/v1/server";
import { owner, person, testServer } from "@earendil-works/pi-roam/v1/testing";
import { Subscription, label } from "../contract.ts";
import { send } from "../worker.ts";
import { supportsPlan } from "../src/claude-cli.ts";
import { modelFromDiscovery } from "../src/model-catalog.ts";

const root = join(import.meta.dirname, "..");
const fake = join(root, "test/claude.mjs");
process.env.PI_CLAUDE_CODE_COMMAND = fake;
process.env.ANTHROPIC_API_KEY = "not-a-real-key";
for (const name of ["ANTHROPIC_AUTH_TOKEN","ANTHROPIC_BASE_URL","CLAUDE_CODE_USE_VERTEX","CLAUDE_CODE_USE_BEDROCK","CLAUDE_CODE_USE_FOUNDRY"]) delete process.env[name];

test("isolated Roam server: only the owner can opt in, model discovery and no background warming", async t => {
    // Keep the host package outside the plugin's root, as in a deployed Roam.
    const folder = mkdtempSync(join(tmpdir(),"local-claude-fixture-"));
    let server;
    t.after(async () => {
        try { if (server) await server.close(context); }
        finally { rmSync(folder,{force:true,recursive:true}); }
    });
    for (const file of ["package.json","plugin.json","plugin.ts","contract.ts","server.ts","worker.ts","web.tsx","src","README.md",
        ...["pi-ai","pi-telemetry","pi-schema"].map(name=>"node_modules/@earendil-works/"+name)]) {
        cpSync(join(root,file),join(folder,file),{recursive:true});
    }
    server = await testServer({ plugins:[folder] }, context);
    const admin = await owner(server, context);
    const workspace = await server.host.root(async ctx => (await ctx.get(Things, {})).pi({}, ctx), context);
    const other = await person(server, {name:"Admin", role:"admin", in:[workspace]}, context);
    const make = who => server.host.root(async ctx => makeThing(await ctx.get(Things, {}), Subscription, {
        workspace, name:label, by:{kind:"person",person:who.person}, input:{},
    }, ctx), context);
    await assert.rejects(make(other));
    const {thing} = await make(admin);
    await server.host.root(async ctx => {
        const provider = await ctx.get(Subscription.contract, {workspace,thing});
        assert.equal(provider.info.value.status, "signedIn");
        assert.equal(provider.promptCache.value.warm, false);
        await provider.refreshModels({}, ctx);
        const list = await provider.models.watch(ctx);
        try { assert.deepEqual(list.value.rows.map(row=>row.model), ["claude-sonnet-5"]); }
        finally {await list.stop();}
    }, context, {principal:admin});
    await server.host.root(async ctx => {
        const made = await makeWorkspace(await ctx.get(Things, {}), SessionWorkspace, {
            workspace, name:"Local test", by:{kind:"person",person:admin.person},
            input:{ model:{provider:thing, model:"claude-sonnet-5", thinking:"off"}, location:null },
        }, ctx);
        const session = sessionOf(made.workspace);
        const control = await ctx.get(SessionControl, {session}, {readyTimeout:12000});
        await control.send({text:"hello",requestId:"test-1",author:admin},ctx);
        for(let retry=0; retry<60; retry++) {
            const result=await control.answer({entries:10},ctx);
            if (result.answers.length) {
                assert.equal(result.answers.at(-1).text,"ROAM_OK");
                return;
            }
            await new Promise(resolve=>setTimeout(resolve,100));
        }
        assert.fail("The isolated session did not receive the fake Claude response");
    }, context);
});

test("only a signed-in Claude Pro or Max login is accepted", () => {
    const max = {available:true, loggedIn:true, subscription:true, authMethod:"claude.ai", plan:"max"};
    assert.ok(supportsPlan(max));
    assert.ok(supportsPlan({...max,plan:"pro"}));
    assert.equal(supportsPlan({...max,loggedIn:false}),false);
    assert.equal(supportsPlan({...max,authMethod:"api_key"}),false);
    assert.equal(supportsPlan({...max,subscription:false,plan:undefined}),false);
    assert.equal(supportsPlan({...max,plan:"team"}),false);
});

function request(content) {
    const model = modelFromDiscovery({value:"sonnet",resolvedModel:"claude-sonnet-5",displayName:"Test",description:"Fake"});
    return send(model, { messages:[{role:"user",content,timestamp:0}] }, {
        env:{ PI_CLAUDE_CODE_COMMAND:fake }, cacheRetention:"none", timeoutMs:4000,
    }).result();
}
test("response through a fake Claude CLI", async () => {
    const result = await request("hello");
    assert.equal(result.stopReason,"stop",result.errorMessage);
    assert.equal(result.content[0].text,"ROAM_OK");
});
test("tool invocation returned to Roam", async () => {
    const result = await request("tool-test");
    assert.equal(result.stopReason,"toolUse",result.errorMessage);
    assert.equal(result.content[0].name,"echo");
});
test("overage signal stops the turn even with a parent opt-in", async () => {
    process.env.PI_CLAUDE_CODE_ALLOW_USAGE_CREDITS="1";
    const result = await request("overage-test");
    assert.equal(result.stopReason,"error");
    assert.match(result.errorMessage,/billing.*usage credits/i);
});
