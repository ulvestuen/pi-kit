#!/usr/bin/env node
// Dummy executable; all tests are local. No connections or real sign-in.
import { createInterface } from "node:readline";
import { existsSync } from "node:fs";
import assert from "node:assert/strict";
const emit = event => console.log(JSON.stringify(event));
const arg = name => process.argv[process.argv.indexOf(name) + 1];
assert.equal(process.env.ANTHROPIC_API_KEY, undefined);
if (process.argv.includes("auth")) {
    emit({loggedIn:true, authMethod:"claude.ai", subscriptionType:"max"});
    process.exit();
}
assert.equal(arg("--tools"), "");
const inventory = JSON.parse(arg("--mcp-config")).mcpServers.pi;
if (inventory) assert.ok(inventory.args.every(path => existsSync(path)));
const models = [{value:"sonnet", resolvedModel:"claude-sonnet-5", displayName:"Test", description:"Fake Sonnet"}];
for await (const line of createInterface({input:process.stdin})) {
    const frame = JSON.parse(line);
    if (frame.type === "control_request") {
        emit({type:"control_response", response:{request_id:frame.request_id, subtype:"success", response:{models}}});
        continue;
    }
    if (frame.shouldQuery === false || frame.type !== "user") continue;
    assert.ok(inventory);
    assert.equal(arg("--model"), "sonnet");
    const last = JSON.stringify(frame.message);
    if (last.includes("overage-test")) emit({type:"rate_limit_event", rate_limit_info:{isUsingOverage:true,status:"allowed"}});
    const usage={input_tokens:4,output_tokens:1};
    const tool = last.includes("tool-test");
    const content=tool?[{type:"tool_use",id:"fake_id",name:"mcp__pi__echo",input:{value:"ok"}}]:[{type:"text",text:"ROAM_OK"}];
    const msg={role:"assistant",id:"m1",content,usage,stop_reason:tool?"tool_use":"end_turn"};
    emit({type:"stream_event",event:{type:"message_stop"}});
    emit({type:"assistant",message:msg});
    emit({type:"result",subtype:tool?"error_max_turns":"success",is_error:tool,usage,user_message_uuids:[frame.uuid]});
}
