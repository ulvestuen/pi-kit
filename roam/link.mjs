// Use Roam's native discovery directories; don't import Pi CLI settings or install a server plugin here.
import { lstatSync, mkdirSync, readlinkSync, symlinkSync, unlinkSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const flags = new Set(process.argv.slice(2));
const apply = flags.delete("--apply");
const remove = flags.delete("--remove");
const shared = flags.delete("--shared");
if (flags.size || (apply && remove)) {
  console.error("Usage: node roam/link.mjs [--shared] [--apply | --remove]");
  process.exit(2);
}

const config = join(homedir(), ".config", "pi");
const resources = [["roam/prompts/swarm.md", "prompts/swarm.md"]];
if (shared) {
  for (const name of ["ship", "hansei", "cloudwatch-logs", "decisions", "tldraw-offline"])
    resources.push([`skills/${name}`, `skills/${name}`]);
  for (const name of ["ship", "hansei"]) resources.push([`prompts/${name}.md`, `prompts/${name}.md`]);
}

// Preflight the whole selection, including broken links. Never replace an unrelated target.
const links = resources.map(([from, to]) => {
  const source = join(root, from);
  const target = join(config, to);
  const existing = lstatSync(target, { throwIfNoEntry: false });
  const ours = existing?.isSymbolicLink() && resolve(dirname(target), readlinkSync(target)) === source;
  const directory = to.startsWith("skills/");
  if (!remove) lstatSync(directory ? join(source, "SKILL.md") : source);
  return { source, target, directory, state: ours ? "linked" : existing ? "conflict" : "missing" };
});
for (const link of links) console.log(`${link.state}: ${link.target} -> ${link.source}`);
if (remove) {
  for (const link of links) if (link.state === "linked") unlinkSync(link.target);
} else if (links.some((link) => link.state === "conflict")) {
  console.error("Conflicting entries; nothing changed. Resolve them manually first.");
  process.exitCode = 1;
} else if (apply) {
  for (const link of links) {
    if (link.state !== "missing") continue;
    mkdirSync(dirname(link.target), { recursive: true });
    symlinkSync(link.source, link.target, link.directory ? "dir" : "file");
  }
} else {
  console.log("Preview only. Pass --apply to link these resources.");
}
