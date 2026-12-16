// Pure operations on a Jira issue description (ADF), so they can be tested offline.

import { adfText } from "./markdown.mjs";

/** All taskItem nodes in document order. @param {any} doc */
export function taskItems(doc) {
  const items = [];
  const walk = (node) => {
    if (!node) return;
    if (node.type === "taskItem") items.push(node);
    for (const child of node.content ?? []) walk(child);
  };
  walk(doc);
  return items;
}

/**
 * Marks checklist items (1-based) as done or not done. Returns a new document.
 * @param {any} doc @param {number[] | "all"} which @param {boolean} done
 */
export function setTasks(doc, which, done = true) {
  const copy = structuredClone(doc);
  const items = taskItems(copy);
  const indexes = which === "all" ? items.map((_, i) => i + 1) : which;
  for (const index of indexes) {
    const item = items[index - 1];
    if (!item) throw new Error(`Checklist item ${index} does not exist (the issue has ${items.length}).`);
    item.attrs = { ...item.attrs, state: done ? "DONE" : "TODO" };
  }
  return copy;
}

/**
 * Replaces (or appends) a titled section of a description, e.g. "Result". Returns a new
 * document. The section runs from its heading to the next heading of the same or a higher level.
 * @param {any} doc @param {any[]} content ADF nodes for the section body @param {string} resultTitle
 */
export function setResult(doc, content, resultTitle = "Result") {
  const copy = structuredClone(doc ?? { type: "doc", version: 1, content: [] });
  const nodes = copy.content ?? [];
  const start = nodes.findIndex((node) => node.type === "heading" && adfText(node).trim() === resultTitle);
  const heading = { type: "heading", attrs: { level: 3 }, content: [{ type: "text", text: resultTitle }] };

  if (start === -1) {
    copy.content = [...nodes, heading, ...content];
    return copy;
  }
  const level = nodes[start].attrs?.level ?? 3;
  let end = start + 1;
  while (end < nodes.length && !(nodes[end].type === "heading" && (nodes[end].attrs?.level ?? 6) <= level)) end++;
  copy.content = [...nodes.slice(0, start), nodes[start], ...content, ...nodes.slice(end)];
  return copy;
}

/** Compact text view of an issue for the terminal (and for pasting into a chat). */
export function formatIssue(issue) {
  const { summary, status, description, parent } = issue.fields;
  const lines = [`${issue.key} · ${summary}`, `Status: ${status?.name ?? "?"}${parent ? ` · Epic: ${parent.key}` : ""}`];
  const items = taskItems(description);
  if (items.length) {
    lines.push("", "Checklist:");
    items.forEach((item, i) => {
      lines.push(`  ${String(i + 1).padStart(2)}. [${item.attrs?.state === "DONE" ? "x" : " "}] ${adfText(item).trim()}`);
    });
  }
  return lines.join("\n");
}

/** One line per issue for `list`. */
export function formatIssueList(issues) {
  if (!issues.length) return "No issues.";
  const width = Math.max(...issues.map((issue) => issue.key.length));
  return issues
    .map((issue) => {
      const { summary, status, issuetype } = issue.fields;
      return `${issue.key.padEnd(width)}  ${(status?.name ?? "?").padEnd(12)}  ${issuetype?.name ? `[${issuetype.name}] ` : ""}${summary}`;
    })
    .join("\n");
}
