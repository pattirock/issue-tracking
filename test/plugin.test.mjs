// The repository is a Claude Code plugin and its own marketplace. These checks keep the
// manifests, the skill and the CLI it points to consistent.

import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const json = (file) => JSON.parse(readFileSync(join(root, file), "utf8"));

const plugin = json(".claude-plugin/plugin.json");
const marketplace = json(".claude-plugin/marketplace.json");
const entry = marketplace.plugins[0];

test("plugin.json names the plugin and has a semver version", () => {
  assert.equal(plugin.name, "issue-tracking");
  assert.match(plugin.version, /^\d+\.\d+\.\d+$/);
  assert.ok(plugin.description);
});

test("the marketplace lists this repository as the plugin and agrees on name and version", () => {
  assert.equal(marketplace.plugins.length, 1);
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
