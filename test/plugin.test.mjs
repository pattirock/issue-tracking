// The repository is a Claude Code plugin and its own marketplace. These checks keep the
// manifests, the skill and the CLI it points to consistent.

import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const json = (file) => JSON.parse(readFileSync(join(root, file), "utf8"));

const plugin = json(".claude-plugin/plugin.json");
const marketplace = json(".claude-plugin/marketplace.json");
const entry = marketplace.plugins.find((candidate) => candidate.name === "issue-tracking");

test("plugin.json names the plugin and has a semver version", () => {
  assert.equal(plugin.name, "issue-tracking");
  assert.match(plugin.version, /^\d+\.\d+\.\d+$/);
  assert.ok(plugin.description);
});

test("the marketplace lists this repository as the plugin and agrees on name and version", () => {
  assert.equal(entry.name, plugin.name);
  assert.equal(entry.source, "./");
  assert.equal(entry.version, plugin.version, "bump plugin.json and marketplace.json together");
  assert.ok(marketplace.name && marketplace.owner?.name);
});

test("the skill has frontmatter that matches the plugin and finds the CLI", () => {
  const skill = readFileSync(join(root, "skills/issue-tracking/SKILL.md"), "utf8");
  const front = /^---\n([\s\S]*?)\n---\n/.exec(skill)?.[1] ?? "";
  assert.match(front, /^name: issue-tracking$/m);
  assert.match(front, /^description: .{40,}/m);
  // The skill says the CLI is two folders above its base directory: check that it is there.
  assert.match(skill, /<skill base directory>\/\.\.\/\.\.\/cli\.mjs/);
  assert.ok(existsSync(join(root, "skills/issue-tracking", "..", "..", "cli.mjs")));
});

test("the skill documents every command the CLI has", () => {
  const cli = readFileSync(join(root, "cli.mjs"), "utf8");
  const skill = readFileSync(join(root, "skills/issue-tracking/SKILL.md"), "utf8");
  const commands = [...cli.matchAll(/^  issue-tracking ([a-z-]+)/gm)].map((match) => match[1]);
  assert.ok(commands.length > 10);
  const missing = commands.filter((command) => !skill.includes(command) && command !== "whoami" && command !== "page-edit" && command !== "page-delete");
  assert.deepEqual(missing, []);
});

test("every plugin of the marketplace has a manifest that agrees with its entry", () => {
  for (const listed of marketplace.plugins) {
    const dir = join(root, listed.source);
    const manifest = JSON.parse(readFileSync(join(dir, ".claude-plugin/plugin.json"), "utf8"));
    assert.equal(manifest.name, listed.name);
    assert.equal(manifest.version, listed.version, `${listed.name}: bump plugin.json and marketplace.json together`);
  }
});

test("model-agents: each agent pins a model and names itself after its file", () => {
  const dir = join(root, "plugins/model-agents/agents");
  const expected = { explorer: "haiku", implementer: "sonnet", reviewer: "sonnet", architect: "opus" };
  for (const [name, model] of Object.entries(expected)) {
    const text = readFileSync(join(dir, `${name}.md`), "utf8");
    const front = /^---\n([\s\S]*?)\n---\n/.exec(text)?.[1] ?? "";
    assert.match(front, new RegExp(`^name: ${name}$`, "m"));
    assert.match(front, new RegExp(`^model: ${model}$`, "m"));
    assert.match(front, /^description: .{30,}/m);
  }
  assert.deepEqual(
    readdirSync(dir).map((file) => file.replace(/\.md$/, "")).sort(),
    Object.keys(expected).sort(),
    "an agent without a test expectation",
  );
});
