#!/usr/bin/env node
// issue-tracking: keep any Jira project (and Confluence pages) up to date from the terminal.
// Run `issue-tracking help` for usage.

import { existsSync, readFileSync } from "node:fs";

import { configPath, createClient } from "./lib/atlassian.mjs";
import { formatIssue, formatIssueList, setResult, setTasks, taskItems } from "./lib/issue.mjs";
import { toAdf, toAdfContent, toStorage } from "./lib/markdown.mjs";
import { editSection, findSection, formatOutline, outline, replaceText } from "./lib/sections.mjs";
import { fromStorage } from "./lib/storage.mjs";

const usage = `issue-tracking · Jira and Confluence from the terminal

  issue-tracking whoami                         check the site, account and token
  issue-tracking list [PROJECT] [--status "S"] [--all] [--limit N]
                                                open issues of a project (--all: include done)
  issue-tracking list --jql "QUERY" [--limit N]  issues matching any JQL query
  issue-tracking show KEY                       status and numbered checklist
  issue-tracking create "SUMMARY" [FILE] [--type T] [--parent KEY] [--project P]
                                                create an issue (description: Markdown, optional)
  issue-tracking check KEY N [N…] | all         tick checklist items (--undo to untick)
  issue-tracking comment KEY [FILE|"TEXT"]      add a comment (Markdown from FILE, TEXT or stdin)
  issue-tracking result KEY [FILE]              set the result section of the description
  issue-tracking move KEY "STATUS"              transition to a status, e.g. "In Progress"
  issue-tracking close KEY [FILE]               tick all + set result + move to the done status
  issue-tracking page-find [TEXT] [--space KEY] [--cql "Q"] [--limit N]
                                                find pages by title or text (newest first)
  issue-tracking page-show PAGE_ID [--body | --raw | --outline] [--section "H"]
                                                read a page (or one section) as Markdown
  issue-tracking page-section PAGE_ID "HEADING" [FILE] [--append | --prepend | --delete]
                                                replace (or add to, or delete) one section only
  issue-tracking page-section PAGE_ID "NEW HEADING" [FILE] --create [--after "H"]
                                                add a new section
  issue-tracking page-replace PAGE_ID "OLD" "NEW" [--all] [--section "H"]
                                                replace a piece of text, leaving the rest as is
  issue-tracking page-create --title "T" [--space KEY] [--parent PAGE_ID] [FILE]
                                                create a Confluence page from Markdown
  issue-tracking page-edit PAGE_ID [FILE] [--title "T"]
                                                replace a page's content (and/or rename it)
  issue-tracking page-append PAGE_ID [FILE]     append Markdown to a Confluence page
  issue-tracking page-delete PAGE_ID --yes      move a page to the space's trash

  KEY is a full key (ABC-12), or just the number when defaultProject is set in
  ${configPath}  (or with --project ABC).
  PAGE_ID is the number in the page URL (…/pages/123456/…), or the URL itself.
  HEADING is a heading's text, or "Parent > Heading" when it appears twice (see --outline).
  --space defaults to defaultSpace in the config, or to the parent page's space.
  FILE can also be the text itself:  issue-tracking comment ABC-12 "PR #20 merged"
  Longer Markdown from stdin:        issue-tracking comment ABC-12 <<'EOF' … EOF
  --dry-run prints what would be sent without changing anything.`;

// ------------------------------------------------------------------ arguments

const valueFlags = new Set([
  "--project", "--status", "--space", "--title", "--parent", "--jql", "--limit", "--type", "--cql", "--section", "--after",
]);

// Options each command accepts, besides --dry-run and --help. Anything else is an error, so
// that a typo such as --dryrun or --udno never turns into a real write.
const commandFlags = {
  whoami: [],
  list: ["--project", "--status", "--all", "--jql", "--limit"],
  show: ["--project"],
  create: ["--project", "--type", "--parent"],
  "page-find": ["--space", "--cql", "--limit"],
  "page-show": ["--body", "--raw", "--outline", "--section"],
  "page-section": ["--append", "--prepend", "--delete", "--create", "--after"],
  "page-replace": ["--all", "--section"],
  check: ["--project", "--undo"],
  comment: ["--project"],
  result: ["--project"],
  move: ["--project"],
  close: ["--project"],
  "page-create": ["--space", "--title", "--parent"],
  "page-edit": ["--title"],
  "page-append": [],
  "page-delete": ["--yes"],
};
const globalFlags = ["--dry-run", "--help"];

/** Splits argv into positionals and flags; `--name value` and `--name=value` both work. */
function parseArgs(argv) {
  const flags = new Map();
  const positional = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg.startsWith("--")) {
      positional.push(arg);
      continue;
    }
    const eq = arg.indexOf("=");
    const name = eq === -1 ? arg : arg.slice(0, eq);
    if (flags.has(name)) throw new Error(`${name} is given twice.`);
    if (!valueFlags.has(name)) {
      if (eq !== -1) throw new Error(`${name} takes no value.`);
      flags.set(name, true);
      continue;
    }
    // A value that looks like an option (--title --dry-run) is a mistake: use --title=--x if meant.
    const value = eq === -1 ? argv[++i] : arg.slice(eq + 1);
    if (value === undefined || (eq === -1 && value.startsWith("--"))) throw new Error(`${name} needs a value.`);
    flags.set(name, value);
  }
  return { flags, positional };
}

/** Rejects options the command does not know, naming the ones it does. */
function checkFlags(command, flags) {
  const allowed = [...(commandFlags[command] ?? []), ...globalFlags];
  for (const name of flags.keys()) {
    if (allowed.includes(name)) continue;
    const known = commandFlags[command] ? `Options for ${command}: ${allowed.join(", ")}.` : "";
    throw new Error(`Unknown option ${name}${commandFlags[command] ? ` for ${command}` : ""}. ${known}`.trim());
  }
}

let flags = new Map();
let positional = [];
try {
  ({ flags, positional } = parseArgs(process.argv.slice(2)));
} catch (error) {
  console.error(`✗ ${error.message}`);
  process.exit(1);
}
const [command, target, ...rest] = positional;
const dryRun = flags.has("--dry-run");

/**
 * Markdown from FILE, from the argument itself as text (when it is not an existing file), or from
 * stdin when it is piped. An argument that looks like a file name (.md, .txt, a path) but does not
 * exist is an error, so a typo in a file name is not posted as text. With `optional`, no input
 * gives "" instead of an error (create and close work without a text).
 */
function readMarkdown(file, { optional = false } = {}) {
  if (file && file !== "-") {
    if (existsSync(file)) return readFileSync(file, "utf8");
    if (/^\.{0,2}\/|^~\/|\.(md|markdown|txt)$/i.test(file)) throw new Error(`File not found: ${file}`);
    return file;
  }
  const none = () => {
    if (optional) return "";
    throw new Error("Pass a file or pipe Markdown through stdin.");
  };
  if (process.stdin.isTTY) return none();
  try {
    return readFileSync(0, "utf8");
  } catch (error) {
    // EAGAIN: stdin is a non-blocking stream with nothing in it (some tools and agents run
    // commands like that): treat it as no input rather than crashing.
    if (error.code === "EAGAIN") return none();
    throw error;
  }
}

function preview(label, value) {
  console.log(`[dry-run] ${label}:\n${typeof value === "string" ? value : JSON.stringify(value, null, 2)}`);
}

/** "abc" → "ABC"; anything that is not a Jira project key is an error. undefined stays undefined. */
function projectKey(value) {
  if (value === undefined) return undefined;
  if (!/^[A-Za-z][A-Za-z0-9_]*$/.test(value)) throw new Error(`"${value}" is not a project key (letters, digits and _, e.g. ABC).`);
  return value.toUpperCase();
}

/** A JQL or CQL string literal: "…" with \ and " escaped. */
const jqlString = (value) => `"${value.replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"`;

/** A Confluence space key: letters, digits and _ (personal spaces start with ~). */
function spaceKey(value) {
  if (!/^~?[A-Za-z0-9_]+$/.test(value)) throw new Error(`"${value}" is not a space key (e.g. DOC, or ~123abc for a personal space).`);
  return value;
}

/** --limit N, or `fallback` when absent. */
function limitFlag(fallback) {
  if (!flags.has("--limit")) return fallback;
  const limit = Number(flagValue("--limit"));
  if (!Number.isInteger(limit) || limit < 1) throw new Error("--limit needs a positive whole number.");
  return limit;
}

/** "12" → "<project>-12"; "abc-12" → "ABC-12". */
function issueKey(value, config) {
  if (!value) throw new Error(`Missing issue key.\n\n${usage}`);
  if (/^[A-Za-z][A-Za-z0-9_]*-\d+$/.test(value)) return value.toUpperCase();
  if (/^\d+$/.test(value)) {
    const project = projectKey(flags.get("--project") ?? config.defaultProject);
    if (!project) {
      throw new Error(`"${value}" needs a project: use ABC-${value}, --project ABC, or set defaultProject in ${configPath}.`);
    }
    return `${project}-${value}`;
  }
  throw new Error(`"${value}" is not an issue key (expected ABC-12 or 12).`);
}

/** "123", or a page URL like https://x.atlassian.net/wiki/spaces/S/pages/123/Title → "123". */
function pageId(value, what = "page") {
  const id = /^\d+$/.test(value ?? "") ? value : /\/pages\/(\d+)/.exec(value ?? "")?.[1];
  if (!id) throw new Error(`Give the numeric ${what} id or the page URL (…/pages/123456/…).`);
  return id;
}

function flagValue(name) {
  const value = flags.get(name);
  if (flags.has(name) && !value?.trim()) throw new Error(`${name} needs a value.`);
  return value;
}

// ------------------------------------------------------------------- commands

async function main() {
  if (!command || command === "help" || flags.has("--help")) {
    console.log(usage);
    return;
  }
  if (!commandFlags[command]) throw new Error(`Unknown command "${command}".\n\n${usage}`);
  checkFlags(command, flags);

  const client = createClient();
  const { config } = client;

  switch (command) {
    case "whoami": {
      console.log(`Site:     ${config.site}\nEmail:    ${config.email}\nToken:    ${config.tokenSource}`);
      const me = await client.myself();
      console.log(`Jira:     ${me.displayName} (${me.emailAddress ?? "email hidden"}) · ${me.active ? "active" : "inactive"}`);
      if (me.emailAddress && me.emailAddress.toLowerCase() !== config.email.toLowerCase()) {
        console.log(`⚠ The token belongs to ${me.emailAddress}, not ${config.email}.`);
      }
      break;
    }

    case "list": {
      const limit = limitFlag(Infinity);
      let jql;
      if (flags.has("--jql")) {
        const clash = ["--project", "--status", "--all"].filter((name) => flags.has(name));
        if (target || clash.length) throw new Error(`--jql is the whole query: drop ${[target, ...clash].filter(Boolean).join(", ")}.`);
        jql = flagValue("--jql");
      } else {
        const project = projectKey(target ?? flags.get("--project") ?? config.defaultProject);
        if (!project) throw new Error(`Give a project: issue-tracking list ABC (or set defaultProject).`);
        const clauses = [`project = ${jqlString(project)}`];
        if (flags.has("--status")) clauses.push(`status = ${jqlString(flagValue("--status"))}`);
        else if (!flags.has("--all")) clauses.push("statusCategory != Done");
        jql = `${clauses.join(" AND ")} ORDER BY key ASC`;
      }
      if (dryRun) return preview("jql", jql);
      const { issues, more } = await client.search(jql, limit);
      console.log(formatIssueList(issues));
      if (more) console.log(`… more issues match: showing the first ${issues.length} (raise or drop --limit).`);
      break;
    }

    case "show": {
      console.log(formatIssue(await client.getIssue(issueKey(target, config))));
      break;
    }

    case "create": {
      const summary = target?.trim();
      if (!summary) throw new Error('Give a summary: issue-tracking create "Fix the login" [FILE]');
      if (summary.length > 255) throw new Error(`The summary has ${summary.length} characters; Jira allows 255.`);
      const project = projectKey(flags.get("--project") ?? config.defaultProject);
      if (!project) throw new Error("Give a project: --project ABC (or set defaultProject).");
      const parent = flags.has("--parent") ? issueKey(flagValue("--parent"), config) : undefined;
      // Description: FILE, or piped stdin; none when run interactively without a file.
      const markdown = readMarkdown(rest[0], { optional: true });
      const typeName = flagValue("--type") ?? config.defaultIssueType;
      const types = await client.getIssueTypes(project);
      const type = types.find((t) => t.name.toLowerCase() === typeName.toLowerCase());
      if (!type) {
        throw new Error(`Project ${project} has no issue type "${typeName}". Available: ${types.map((t) => t.name).join(", ") || "none"}.`);
      }
      const fields = {
        project: { key: project },
        summary,
        issuetype: { id: type.id },
        ...(parent ? { parent: { key: parent } } : {}),
        ...(markdown.trim() ? { description: toAdf(markdown) } : {}),
      };
      if (dryRun) return preview("new issue", fields);
      const created = await client.createIssue(fields);
      console.log(`✓ ${created.key} created: ${summary} [${type.name}]${parent ? ` · parent ${parent}` : ""}\n  ${client.issueUrl(created.key)}`);
      break;
    }

    case "check": {
      const key = issueKey(target, config);
      const which = rest[0] === "all" ? "all" : rest.map(Number);
      if (which !== "all" && (!which.length || which.some((n) => !Number.isInteger(n) || n < 1))) {
        throw new Error("Give checklist numbers (see `issue-tracking show`) or `all`.");
      }
      const issue = await client.getIssue(key);
      const description = setTasks(issue.fields.description, which, !flags.has("--undo"));
      if (dryRun) return preview("description", description);
      await writeDescription(client, key, issue.fields.description, description);
      console.log(formatIssue({ ...issue, fields: { ...issue.fields, description } }));
      break;
    }

    case "comment": {
      const key = issueKey(target, config);
      const body = toAdf(readMarkdown(rest[0]));
      if (dryRun) return preview("comment", body);
      const comment = await client.addComment(key, body);
      const link = comment?.id ? `\n  ${client.issueUrl(key)}?focusedCommentId=${comment.id}` : "";
      console.log(`✓ Comment added to ${key}${link}`);
      break;
    }

    case "result": {
      const key = issueKey(target, config);
      const content = toAdfContent(readMarkdown(rest[0])); // read input first: keeps read→write short
      const issue = await client.getIssue(key);
      const description = setResult(issue.fields.description, content, config.resultHeading);
      if (dryRun) return preview("description", description);
      await writeDescription(client, key, issue.fields.description, description);
      console.log(`✓ "${config.resultHeading}" updated on ${key}`);
      break;
    }

    case "move": {
      const key = issueKey(target, config);
      const transition = await findTransition(client, key, rest.join(" "));
      if (dryRun) return preview("transition", transition);
      await applyTransition(client, key, transition);
      break;
    }

    case "close": {
      const key = issueKey(target, config);
      const note = readMarkdown(rest[0], { optional: true });
      const issue = await client.getIssue(key);
      let description = issue.fields.description;
      if (taskItems(description).length) description = setTasks(description, "all", true);
      if (note.trim()) description = setResult(description, toAdfContent(note), config.resultHeading);
      // Find the transition before writing anything, so a missing one leaves the issue untouched.
      const transition = await findTransition(client, key, config.doneStatus);
      if (dryRun) {
        preview("description", description);
        return preview("transition", transition);
      }
      await writeDescription(client, key, issue.fields.description, description);
      await applyTransition(client, key, transition);
      console.log(formatIssue(await client.getIssue(key)));
      break;
    }

    case "page-find": {
      const text = [target, ...rest].filter(Boolean).join(" ").trim();
      const limit = limitFlag(25);
      let cql;
      if (flags.has("--cql")) {
        if (text || flags.has("--space")) throw new Error("--cql is the whole query: drop the text and --space.");
        cql = flagValue("--cql");
      } else {
        // With a text, search the whole site unless --space narrows it; without, list a space.
        const space = flags.has("--space") ? flagValue("--space") : text ? undefined : config.defaultSpace;
        if (!text && !space) throw new Error("Give a text to search, --space KEY, or --cql (or set defaultSpace).");
        const clauses = ["type = page"];
        if (space) clauses.push(`space = ${jqlString(spaceKey(space))}`);
        if (text) clauses.push(`(title ~ ${jqlString(text)} OR text ~ ${jqlString(text)})`);
        cql = `${clauses.join(" AND ")} ORDER BY lastmodified DESC`;
      }
      if (dryRun) return preview("cql", cql);
      const { results, more } = await client.searchPages(cql, limit);
      console.log(formatPageList(results));
      if (more) console.log(`… more pages match: showing the first ${results.length} (raise --limit or narrow the search).`);
      break;
    }

    case "page-show": {
      const views = ["--body", "--raw", "--outline"].filter((name) => flags.has(name));
      if (views.length > 1) throw new Error(`Use only one of ${views.join(", ")}.`);
      if (flags.has("--outline") && flags.has("--section")) throw new Error("Use --outline or --section, not both.");
      const page = await client.getPage(pageId(target));
      let storage = page.body.storage.value;
      if (flags.has("--outline")) return console.log(formatOutline(outline(storage)));
      if (flags.has("--section")) {
        const section = findSection(storage, flagValue("--section"));
        storage = storage.slice(section.start, section.bodyEnd);
      }
      if (flags.has("--raw")) return console.log(storage);
      const { markdown, lost } = fromStorage(storage);
      if (flags.has("--body")) {
        console.log(markdown);
        // Warn on stderr, so `page-show --body > page.md` keeps a clean file.
        if (lost.length) console.error(lostWarning(lost));
        return;
      }
      const url = client.pageUrl(page);
      console.log(`${page.title}\nPage ${page.id} · version ${page.version.number}${url ? `\n${url}` : ""}`);
      if (lost.length) console.log(lostWarning(lost));
      console.log(`\n${markdown}`);
      break;
    }

    case "page-section": {
      const heading = rest.shift();
      if (!heading?.trim()) throw new Error('Give a heading: issue-tracking page-section PAGE_ID "Heading" [FILE]');
      const modes = ["--append", "--prepend", "--delete", "--create"].filter((name) => flags.has(name));
      if (modes.length > 1) throw new Error(`Use only one of ${modes.join(", ")}.`);
      if (flags.has("--after") && !flags.has("--create")) throw new Error("--after is only for --create.");
      const mode = modes[0]?.slice(2) ?? "replace";
      const page = await client.getPage(pageId(target));
      const storage = page.body.storage.value;

      let next;
      let summary;
      let before = "";
      let after;
      if (mode === "delete") {
        const section = findSection(storage, heading);
        before = storage.slice(section.start, section.bodyEnd);
        after = "";
        next = editSection(storage, section, "delete");
        summary = `section “${section.path.join(" › ")}” deleted`;
      } else {
        const markdown = readMarkdown(rest[0]);
        if (!markdown.trim()) throw new Error(`The text is empty.${mode === "replace" ? " To remove the section use --delete." : ""}`);
        if (mode === "create") {
          if (outline(storage).some((h) => h.text.toLowerCase() === heading.trim().toLowerCase())) {
            throw new Error(`The page already has a heading "${heading.trim()}": edit it without --create.`);
          }
          // New section: after the whole section of --after (same level), or at the end as ##.
          const anchor = flags.has("--after") ? findSection(storage, flagValue("--after")) : undefined;
          const level = anchor?.level ?? 2;
          after = toStorage(`${"#".repeat(level)} ${heading.trim()}\n\n${markdown}`);
          const at = anchor ? anchor.bodyEnd : storage.length;
          next = storage.slice(0, at) + after + storage.slice(at);
          summary = `section “${heading.trim()}” created${anchor ? ` after “${anchor.text}”` : " at the end"}`;
        } else {
          const section = findSection(storage, heading);
          const content = toStorage(markdown);
          before = storage.slice(section.start, section.bodyEnd);
          next = editSection(storage, section, mode, content);
          after = next.slice(section.start, next.length - (storage.length - section.bodyEnd));
          summary = `section “${section.path.join(" › ")}” ${{ replace: "replaced", append: "extended", prepend: "extended" }[mode]}`;
        }
      }
      if (dryRun) {
        if (before) preview("section now", fromStorage(before).markdown);
        return preview("section after the change", fromStorage(after).markdown || "(removed)");
      }
      await client.updatePage(page, next, `issue-tracking: ${summary}`);
      console.log(`✓ Page ${page.id}: ${summary} · version ${page.version.number + 1}`);
      break;
    }

    case "page-replace": {
      const [find, replacement] = rest;
      if (!find || replacement === undefined || rest.length > 2) {
        throw new Error('Give the text and its replacement, each in quotes: issue-tracking page-replace PAGE_ID "old" "new"');
      }
      const page = await client.getPage(pageId(target));
      const storage = page.body.storage.value;
      const section = flags.has("--section") ? findSection(storage, flagValue("--section")) : undefined;
      const range = section && { start: section.bodyStart, end: section.bodyEnd };
      const result = replaceText(storage, find, replacement, { all: flags.has("--all"), range });
      const where = section ? ` in section “${section.path.join(" › ")}”` : "";
      if (result.count === 0) {
        const plain = fromStorage(section ? storage.slice(section.start, section.bodyEnd) : storage).markdown.replace(/[*`~[\]]/g, "");
        const hint = plain.includes(find)
          ? "\n  It is there, but split by formatting or a link: replace a shorter piece of plain text."
          : "";
        throw new Error(`“${find}” not found${where}.${hint}`);
      }
      const list = result.contexts.map((c) => `  ${c}`).join("\n");
      if (!result.storage) {
        throw new Error(`“${find}” appears ${result.count} times${where}:\n${list}\nUse --all to replace them all, --section to narrow it, or a longer text.`);
      }
      if (dryRun) return preview(`${result.count} replacement(s)${where}, “${find}” → “${replacement}”`, list);
      await client.updatePage(page, result.storage, `issue-tracking: replaced “${find}”`);
      console.log(`✓ Page ${page.id}: ${result.count} replacement(s)${where} · version ${page.version.number + 1}\n${list}`);
      break;
    }

    case "page-create": {
      if (target) rest.unshift(target); // page-create takes no id: the first positional is the file
      const title = flagValue("--title");
      if (!title?.trim()) throw new Error('Give a title: issue-tracking page-create --title "My page" [FILE]');
      const parentId = flags.has("--parent") ? pageId(flagValue("--parent"), "parent page") : undefined;
      const spaceKey = flagValue("--space") ?? config.defaultSpace;
      let spaceId;
      if (spaceKey) spaceId = (await client.getSpaceByKey(spaceKey)).id;
      else if (parentId) spaceId = (await client.getPage(parentId)).spaceId;
      else throw new Error("Give a space: --space KEY, --parent PAGE_ID, or set defaultSpace in the config.");
      const storage = toStorage(readMarkdown(rest[0]));
      const request = { spaceId, parentId, title: title.trim(), storage };
      if (dryRun) return preview("new page", request);
      const page = await client.createPage(request);
      const url = client.pageUrl(page);
      console.log(`✓ Page ${page.id} (“${page.title}”) created${url ? `\n  ${url}` : ""}`);
      break;
    }

    case "page-edit": {
      const page = await client.getPage(pageId(target));
      const title = flags.has("--title") ? flagValue("--title").trim() : page.title;
      // Body from FILE or stdin; with --title and no text at all, keep the current body (rename).
      const markdown = readMarkdown(rest[0], { optional: flags.has("--title") });
      const keepBody = flags.has("--title") && !markdown.trim();
      const storage = keepBody ? page.body.storage.value : toStorage(markdown);
      if (!storage.trim()) throw new Error("The new content is empty: nothing to write.");
      if (dryRun) return preview("page", { title, storage });
      await client.updatePage(page, storage, "Updated with issue-tracking", title);
      console.log(`✓ Page ${page.id} (“${title}”) is now version ${page.version.number + 1}`);
      break;
    }

    case "page-delete": {
      const page = await client.getPage(pageId(target));
      if (dryRun) return preview("delete", { id: page.id, title: page.title });
      if (!flags.has("--yes")) {
        throw new Error(`This moves page ${page.id} (“${page.title}”) to the trash. Run again with --yes to confirm.`);
      }
      await client.deletePage(page.id);
      console.log(`✓ Page ${page.id} (“${page.title}”) moved to the trash (restore it from the space's trash).`);
      break;
    }

    case "page-append": {
      const page = await client.getPage(pageId(target));
      const storage = `${page.body.storage.value}${toStorage(readMarkdown(rest[0]))}`;
      if (dryRun) return preview("storage", storage);
      await client.updatePage(page, storage, "Updated with issue-tracking");
      console.log(`✓ Page ${page.id} (“${page.title}”) is now version ${page.version.number + 1}`);
      break;
    }

    default:
      throw new Error(`Unknown command "${command}".\n\n${usage}`);
  }
}

function lostWarning(lost) {
  return `⚠ Not shown as Markdown, and lost if this text is written back with page-edit: ${lost.join(", ")}.`;
}

/** One line per page for page-find: id, last change, space, title. */
function formatPageList(results) {
  if (!results.length) return "No pages.";
  const rows = results.map((r) => ({
    id: r.content?.id ?? "?",
    date: (r.lastModified ?? "").slice(0, 10),
    space: r.resultGlobalContainer?.title ?? "",
    title: r.content?.title ?? r.title ?? "",
  }));
  const idWidth = Math.max(...rows.map((r) => r.id.length));
  const spaceWidth = Math.min(24, Math.max(...rows.map((r) => r.space.length)));
  return rows
    .map((r) => `${r.id.padEnd(idWidth)}  ${r.date.padEnd(10)}  ${r.space.slice(0, 24).padEnd(spaceWidth)}  ${r.title}`)
    .join("\n");
}

/** The transition that leads to `statusName` (by target status or transition name), or an error. */
async function findTransition(client, key, statusName) {
  if (!statusName) throw new Error('Give a status, e.g. issue-tracking move ABC-12 "In Progress"');
  const { transitions } = await client.getTransitions(key);
  const wanted = statusName.toLowerCase();
  const match = transitions.find(
    (t) => t.to?.name?.toLowerCase() === wanted || t.name?.toLowerCase() === wanted,
  );
  if (!match) {
    const options = transitions.map((t) => t.to?.name ?? t.name).join(", ") || "none";
    throw new Error(`No transition to "${statusName}" from the current status of ${key}. Available: ${options}`);
  }
  return match;
}

async function applyTransition(client, key, transition) {
  await client.transition(key, transition.id);
  console.log(`✓ ${key} → ${transition.to?.name ?? transition.name}`);
}

/**
 * Writes a new description computed from `base`. Jira has no version check on issues, so the
 * description is read again just before writing: if someone changed it meanwhile, nothing is
 * written (their edit would be lost). Skips the write when nothing changes.
 */
async function writeDescription(client, key, base, next) {
  const same = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
  if (same(base, next)) return false;
  const current = await client.getIssue(key);
  if (!same(current.fields.description, base)) {
    throw new Error(`The description of ${key} changed while this command ran (someone edited it). Nothing was written: run it again.`);
  }
  await client.setDescription(key, next);
  return true;
}

main().catch((error) => {
  console.error(`✗ ${error.message}`);
  process.exit(1);
});
