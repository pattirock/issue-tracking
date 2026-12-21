// Targeted edits of a Confluence page (storage XHTML): find a section by its heading, or a
// piece of text, and splice only that part of the original string. Everything else on the
// page (macros, layouts, mentions…) stays byte for byte as it was.

import { parseStorage, textOf } from "./storage.mjs";

const norm = (text) => text.replace(/\s+/g, " ").trim();
const headingLevel = (node) => (/^h[1-6]$/.test(node.name ?? "") ? Number(node.name[1]) : 0);

/**
 * Headings in document order, each with its path of enclosing headings.
 * @returns {{ node: any, parent: any, level: number, text: string, path: string[] }[]}
 */
export function outline(storage) {
  const headings = [];
  const stack = [];
  const walk = (parent) => {
    for (const node of parent.children ?? []) {
      const level = headingLevel(node);
      if (level) {
        while (stack.length && stack.at(-1).level >= level) stack.pop();
        const text = norm(textOf(node));
        const entry = { node, parent, level, text, path: [...stack.map((h) => h.text), text] };
        stack.push(entry);
        headings.push(entry);
      } else if (node.children) walk(node);
    }
  };
  walk(parseStorage(storage));
  return headings;
}

/** The outline as indented lines, for the terminal and for error messages. */
export function formatOutline(headings) {
  if (!headings.length) return "(the page has no headings)";
  const top = Math.min(...headings.map((h) => h.level));
  return headings.map((h) => `${"  ".repeat(h.level - top)}${h.text}`).join("\n");
}

/**
 * The section under a heading: from the heading to the next heading of the same or a higher
 * level among its siblings (so it includes its sub-sections). `query` is the heading text, or a
 * path "Parent > Heading" when the text appears more than once. Case is ignored if needed.
 * @returns {{ level: number, text: string, path: string[], start: number, bodyStart: number, bodyEnd: number }}
 */
export function findSection(storage, query) {
  const wanted = query.split(">").map(norm).filter(Boolean);
  if (!wanted.length) throw new Error("Give a heading, e.g. \"Database\" or \"Setup > Database\".");
  const headings = outline(storage);
  const matching = (same) =>
    headings.filter(
      (h) => wanted.length <= h.path.length && wanted.every((w, i) => same(h.path[h.path.length - wanted.length + i], w)),
    );
  let found = matching((a, b) => a === b);
  if (!found.length) found = matching((a, b) => a.toLowerCase() === b.toLowerCase());
  if (!found.length) throw new Error(`No heading "${query}" on the page. Its headings:\n${formatOutline(headings)}`);
  if (found.length > 1) {
    const paths = found.map((h) => `  ${h.path.join(" > ")}`).join("\n");
    throw new Error(`"${query}" matches ${found.length} headings:\n${paths}\nUse a path to pick one, e.g. "${found[0].path.slice(-2).join(" > ")}".`);
  }
  const [h] = found;
  const siblings = h.parent.children;
  const next = siblings.slice(siblings.indexOf(h.node) + 1).find((s) => headingLevel(s) && headingLevel(s) <= h.level);
  return {
    level: h.level,
    text: h.text,
    path: h.path,
    start: h.node.start,
    bodyStart: h.node.end,
    bodyEnd: next ? next.start : h.parent.innerEnd,
  };
}

/**
 * Applies a section edit and returns the new storage.
 * @param {"replace" | "append" | "prepend" | "delete"} mode
 */
export function editSection(storage, section, mode, content = "") {
  const { start, bodyStart, bodyEnd } = section;
  switch (mode) {
    case "replace":
      return storage.slice(0, bodyStart) + content + storage.slice(bodyEnd);
    case "append":
      return storage.slice(0, bodyEnd) + content + storage.slice(bodyEnd);
    case "prepend":
      return storage.slice(0, bodyStart) + content + storage.slice(bodyStart);
    case "delete":
      return storage.slice(0, start) + storage.slice(bodyEnd);
    default:
      throw new Error(`Unknown section mode "${mode}".`);
  }
}

// Text that is markup, not content: never replaced.
const protectedParents = new Set(["ac:parameter", "ac:task-status", "ac:task-id", "ac:task-uuid"]);

const contextBlocks = new Set(["p", "h1", "h2", "h3", "h4", "h5", "h6", "li", "td", "th", "ac:task-body", "pre", "blockquote"]);

const escapeText =(text) => text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

/**
 * Replaces `find` with `replacement` in the page's text (not in tags, attributes, code blocks
 * or macro settings). Each match must lie inside one run of text: "a **b**" is two runs.
 * @param {{ all?: boolean, range?: { start: number, end: number } }} options
 * @returns {{ count: number, storage?: string, contexts: string[] }} storage is set when
 *   something was replaced: exactly one match, or any number with `all`.
 */
export function replaceText(storage, find, replacement, { all = false, range } = {}) {
  if (!find) throw new Error("The text to find is empty.");
  const nodes = [];
  // Each text node remembers the text of its paragraph (or cell, item…) and where it starts in
  // it, so a match is shown with its real surroundings even when formatting splits the text.
  const walk = (node, parentName, block) => {
    for (const c of node.children ?? []) {
      if (c.text !== undefined) {
        const inside = !range || (c.start >= range.start && c.end <= range.end);
        if (!c.raw && inside && !protectedParents.has(parentName) && c.text.includes(find)) {
          nodes.push({ node: c, blockText: block.text, offset: block.cursor });
        }
        block.cursor += c.text.length;
      } else if (contextBlocks.has(c.name)) walk(c, c.name, { text: textOf(c), cursor: 0 });
      else walk(c, c.name, block);
    }
  };
  const root = parseStorage(storage);
  walk(root, "#root", { text: textOf(root), cursor: 0 });

  const contexts = [];
  let count = 0;
  for (const { node, blockText, offset } of nodes) {
    let at = node.text.indexOf(find);
    while (at !== -1) {
      count++;
      const from = offset + at;
      const before = blockText.slice(Math.max(0, from - 30), from);
      const after = blockText.slice(from + find.length, from + find.length + 30);
      contexts.push(norm(`…${before}[${find}]${after}…`));
      at = node.text.indexOf(find, at + find.length);
    }
  }
  if (count === 0 || (count > 1 && !all)) return { count, contexts };

  let out = "";
  let position = 0;
  for (const { node } of nodes) {
    out += storage.slice(position, node.start) + escapeText(node.text.replaceAll(find, replacement));
    position = node.end;
  }
  return { count, contexts, storage: out + storage.slice(position) };
}
