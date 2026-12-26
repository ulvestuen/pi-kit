import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { fileURLToPath } from "node:url";

function fixture(t) {
  const home = mkdtempSync(join(tmpdir(), "roam links "));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const config = join(home, ".config", "pi");
  const link = (status, ...args) => {
    const r = spawnSync(process.execPath, [fileURLToPath(new URL("link.mjs", import.meta.url)), ...args], {
      env: { ...process.env, HOME: home, USERPROFILE: home }, encoding: "utf8",
    });
    assert.equal(r.status, status, r.stderr);
  };
  return { config, link };
}

it("previews, links and unlinks only opted-in resources", { skip: process.platform === "win32" }, (t) => {
  const { config, link } = fixture(t);
  link(0);
  assert.equal(existsSync(config), false);
  link(0, "--apply");
  assert.match(readFileSync(join(config, "prompts/swarm.md"), "utf8"), /\$ARGUMENTS/);
  assert.equal(existsSync(join(config, "skills")), false);
  link(0, "--apply", "--shared");
  link(0, "--apply", "--shared");
  assert.ok(existsSync(join(config, "skills/ship/ship.mjs")));
  assert.ok(existsSync(join(config, "prompts/hansei.md")));
  link(0, "--remove", "--shared");
  assert.equal(existsSync(join(config, "skills/ship")), false);
  assert.equal(existsSync(join(config, "prompts/swarm.md")), false);
});

it("never overwrites or removes another file or a dangling link", { skip: process.platform === "win32" }, (t) => {
  const { config, link } = fixture(t);
  mkdirSync(join(config, "prompts"), { recursive: true });
  const ship = join(config, "prompts/ship.md");
  const other = join(config, "prompts/hansei.md");
  writeFileSync(ship, "mine");
  symlinkSync("gone", other);
  link(1, "--apply", "--shared");
  assert.equal(existsSync(join(config, "prompts/swarm.md")), false);
  link(0, "--remove", "--shared");
  assert.equal(readFileSync(ship, "utf8"), "mine");
  assert.ok(lstatSync(other).isSymbolicLink());
  link(2, "--apply", "--remove");
});
