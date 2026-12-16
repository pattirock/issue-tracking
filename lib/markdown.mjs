// A deliberately small Markdown subset, converted to Atlassian Document Format (Jira)
// and to Confluence storage format. Supported:
//   ## Heading (levels 1-6)      paragraphs (consecutive lines are joined)
//   - item / * item              - [ ] task / - [x] task
//   1. item                      nested lists (indent the sub-items)
//   > quote                      | table | with | header |  (GFM, first row is the header)
//   ```lang code fences```       --- horizontal rule
//   **bold**  *italic*  ~~strike~~  `code`  [text](https://url)  bare https://urls

/** @typedef {{ type: string, [key: string]: unknown }} Node */

const blank = (line) => /^\s*$/.test(line);
const indentOf = (line) => /^\s*/.exec(line)[0].replace(/\t/g, "    ").length;
const listMarker = /^(\s*)([-*]|\d+\.)\s+(.*)$/;
const taskMarker = /^\s*[-*]\s+\[( |x|X)\]\s+(.*)$/;
const ruleLine = /^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/;
const quoteLine = /^\s*>/;
const fenceLine = /^```(\S*)\s*$/;
const tableSeparator = /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)*\|?\s*$/;
const isTableStart = (lines, i) => /^\s*\|/.test(lines[i]) && i + 1 < lines.length && tableSeparator.test(lines[i + 1]);

/** Removes the smallest common indentation. */
function dedent(lines) {
  const min = Math.min(...lines.filter((l) => !blank(l)).map(indentOf));
  return lines.map((l) => l.replace(/\t/g, "    ").slice(min));
}

/** "| a | b \| c |" → ["a", "b | c"]. */
function tableCells(line) {
  const cells = [];
  let cell = "";
  const body = line.trim().replace(/^\|/, "").replace(/(?<!\\)\|$/, "");
  for (let i = 0; i < body.length; i++) {
    if (body[i] === "\\" && body[i + 1] === "|") {
      cell += "|";
      i++;
    } else if (body[i] === "|") {
      cells.push(cell.trim());
      cell = "";
    } else cell += body[i];
  }
  cells.push(cell.trim());
  return cells;
}

/** A list starting at line i (same indent and kind of marker), with nested blocks per item. */
function parseList(lines, i) {
  const base = indentOf(lines[i]);
  const ordered = /^\s*\d+\./.test(lines[i]);
  const items = [];
  while (i < lines.length) {
    const marker = listMarker.exec(lines[i]);
    if (!marker || indentOf(lines[i]) !== base || /^\d/.test(marker[2]) !== ordered || taskMarker.test(lines[i])) break;
    let text = marker[3];
    const nested = [];
    i++;
    // Deeper-indented lines belong to this item: plain ones continue its text until a
    // nested block starts; from then on they are parsed as the item's own blocks.
    while (i < lines.length && !blank(lines[i]) && indentOf(lines[i]) > base) {
      if (!nested.length && !listMarker.test(lines[i]) && !quoteLine.test(lines[i]) && !fenceLine.test(lines[i].trim())) {
        text += ` ${lines[i].trim()}`;
      } else nested.push(lines[i]);
      i++;
    }
    items.push({ text, children: nested.length ? parseBlocks(dedent(nested).join("\n")) : [] });
  }
  return { block: { kind: ordered ? "ordered" : "bullets", items }, next: i };
}

/** Splits Markdown into blocks. */
export function parseBlocks(markdown) {
  const lines = markdown.replace(/\r\n?/g, "\n").split("\n");
  /** @type {{ kind: string, [key: string]: any }[]} */
  const blocks = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    if (blank(line)) {
      i++;
      continue;
    }

    const fence = fenceLine.exec(line.trim());
    if (fence) {
      const body = [];
      const indent = indentOf(line);
      i++;
      while (i < lines.length && !/^\s*```\s*$/.test(lines[i])) body.push(lines[i++].slice(indent));
      i++; // closing fence
      blocks.push({ kind: "code", language: fence[1] || undefined, text: body.join("\n") });
      continue;
    }

    const heading = /^(#{1,6})\s+(.*)$/.exec(line);
    if (heading) {
      blocks.push({ kind: "heading", level: heading[1].length, text: heading[2].trim() });
      i++;
      continue;
    }

    if (ruleLine.test(line)) {
      blocks.push({ kind: "rule" });
      i++;
      continue;
    }

    if (quoteLine.test(line)) {
      const body = [];
      while (i < lines.length && quoteLine.test(lines[i])) body.push(lines[i++].replace(/^\s*> ?/, ""));
      blocks.push({ kind: "quote", children: parseBlocks(body.join("\n")) });
      continue;
    }

    if (isTableStart(lines, i)) {
      const header = tableCells(lines[i]);
      i += 2;
      const rows = [];
      while (i < lines.length && /^\s*\|/.test(lines[i])) rows.push(tableCells(lines[i++]));
      const width = Math.max(header.length, ...rows.map((r) => r.length));
      const pad = (cells) => Array.from({ length: width }, (_, n) => cells[n] ?? "");
      blocks.push({ kind: "table", header: pad(header), rows: rows.map(pad) });
      continue;
    }

    if (taskMarker.test(line)) {
      const items = [];
      while (i < lines.length && taskMarker.test(lines[i])) {
        const [, mark, text] = taskMarker.exec(lines[i]);
        items.push({ done: mark.toLowerCase() === "x", text });
        i++;
      }
      blocks.push({ kind: "tasks", items });
      continue;
    }

    if (listMarker.test(line)) {
      const { block, next } = parseList(lines, i);
      blocks.push(block);
      i = next;
      continue;
    }

    const paragraph = [];
    while (
      i < lines.length &&
      !blank(lines[i]) &&
      !/^(#{1,6}\s|\s*```)/.test(lines[i]) &&
      !listMarker.test(lines[i]) &&
      !quoteLine.test(lines[i]) &&
      !ruleLine.test(lines[i]) &&
      !isTableStart(lines, i)
    ) {
      paragraph.push(lines[i].trim());
      i++;
    }
    blocks.push({ kind: "paragraph", text: paragraph.join(" ") });
  }

  return blocks;
}

const inlinePattern = new RegExp(
  [
    String.raw`\*\*(?<bold>[^*]+)\*\*`,
    String.raw`\x60(?<code>[^\x60]+)\x60`,
    String.raw`\[(?<label>[^\]]+)\]\((?<href>https?:\/\/[^\s)]+)\)`,
    String.raw`(?<url>https?:\/\/[^\s)|]+)`,
    String.raw`~~(?<strike>[^~]+)~~`,
    String.raw`\*(?<italic>[^*]+)\*`,
  ].join("|"),
  "g",
);

/**
 * Splits inline Markdown into runs: { text, bold?, italic?, strike?, code?, href? }.
 * @param {string} text
 */
export function parseInline(text) {
  const runs = [];
  let last = 0;
  for (const match of text.matchAll(inlinePattern)) {
    const g = match.groups;
    if (match.index > last) runs.push({ text: text.slice(last, match.index) });
    if (g.bold !== undefined) runs.push({ text: g.bold, bold: true });
    else if (g.code !== undefined) runs.push({ text: g.code, code: true });
    else if (g.label !== undefined) runs.push({ text: g.label, href: g.href });
    else if (g.url !== undefined) runs.push({ text: g.url, href: g.url });
    else if (g.strike !== undefined) runs.push({ text: g.strike, strike: true });
    else runs.push({ text: g.italic, italic: true });
    last = match.index + match[0].length;
  }
  if (last < text.length) runs.push({ text: text.slice(last) });
  return runs;
}

// ---------------------------------------------------------------- ADF (Jira)

/** @param {string} text @returns {Node[]} */
function adfInline(text) {
  return parseInline(text).map((run) => {
    const marks = [];
    if (run.bold) marks.push({ type: "strong" });
    if (run.italic) marks.push({ type: "em" });
    if (run.strike) marks.push({ type: "strike" });
    if (run.code) marks.push({ type: "code" });
    if (run.href) marks.push({ type: "link", attrs: { href: run.href } });
    return marks.length ? { type: "text", text: run.text, marks } : { type: "text", text: run.text };
  });
}

let localIds = 0;
const localId = () => `it-${Date.now().toString(36)}-${(localIds++).toString(36)}`;

/** Plain text of a parsed block, for places ADF does not allow that block. */
function blockText(block) {
  switch (block.kind) {
    case "bullets":
    case "ordered":
      return block.items.map((item) => item.text).join(" · ");
    case "tasks":
      return block.items.map((item) => `[${item.done ? "x" : " "}] ${item.text}`).join(" · ");
    case "table":
      return [block.header, ...block.rows].map((row) => row.join(" | ")).join(" · ");
    case "quote":
      return block.children.map(blockText).join(" ");
    case "rule":
      return "—";
    default:
      return block.text ?? "";
  }
}

// What ADF accepts inside a list item and a quote; anything else is turned into a paragraph.
const nestable = new Set(["paragraph", "bullets", "ordered", "code"]);

/** @returns {Node} */
function adfBlock(block, allowed) {
  if (allowed && !allowed.has(block.kind)) return { type: "paragraph", content: adfInline(blockText(block)) };
  switch (block.kind) {
    case "heading":
      return { type: "heading", attrs: { level: block.level }, content: adfInline(block.text) };
    case "code":
      return {
        type: "codeBlock",
        attrs: block.language ? { language: block.language } : {},
        content: block.text ? [{ type: "text", text: block.text }] : [],
      };
    case "tasks":
      return {
        type: "taskList",
        attrs: { localId: localId() },
        content: block.items.map((item) => ({
          type: "taskItem",
          attrs: { localId: localId(), state: item.done ? "DONE" : "TODO" },
          content: adfInline(item.text),
        })),
      };
    case "bullets":
    case "ordered":
      return {
        type: block.kind === "ordered" ? "orderedList" : "bulletList",
        content: block.items.map((item) => ({
          type: "listItem",
          content: [
            { type: "paragraph", content: adfInline(item.text) },
            ...item.children.map((child) => adfBlock(child, nestable)),
          ],
        })),
      };
    case "quote":
      return { type: "blockquote", content: block.children.map((child) => adfBlock(child, nestable)) };
    case "rule":
      return { type: "rule" };
    case "table": {
      const row = (cells, cellType) => ({
        type: "tableRow",
        content: cells.map((cell) => ({
          type: cellType,
          attrs: {},
          content: [{ type: "paragraph", content: adfInline(cell) }],
        })),
      });
      return {
        type: "table",
        attrs: { isNumberColumnEnabled: false, layout: "default" },
        content: [row(block.header, "tableHeader"), ...block.rows.map((cells) => row(cells, "tableCell"))],
      };
    }
    default:
      return { type: "paragraph", content: adfInline(block.text) };
  }
}

/** Markdown → ADF nodes (the content of a doc). @param {string} markdown */
export function toAdfContent(markdown) {
  return parseBlocks(markdown).map((block) => adfBlock(block));
}

/** Markdown → full ADF document. @param {string} markdown */
export function toAdf(markdown) {
  return { type: "doc", version: 1, content: toAdfContent(markdown) };
}

/** Plain text of an ADF node, for display. @param {any} node */
export function adfText(node) {
  if (!node) return "";
  if (node.type === "text") return node.text;
  if (node.type === "hardBreak") return "\n";
  if (node.type === "inlineCard") return node.attrs?.url ?? "";
  return (node.content ?? []).map(adfText).join("");
}

// ------------------------------------------------------ Storage (Confluence)

const escapeXml = (text) =>
  text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");

/** @param {string} text */
function storageInline(text) {
  return parseInline(text)
    .map((run) => {
      let html = escapeXml(run.text);
      if (run.code) html = `<code>${html}</code>`;
      if (run.strike) html = `<s>${html}</s>`;
      if (run.italic) html = `<em>${html}</em>`;
      if (run.bold) html = `<strong>${html}</strong>`;
      if (run.href) html = `<a href="${escapeXml(run.href)}">${html}</a>`;
      return html;
    })
    .join("");
}

function storageBlock(block) {
  switch (block.kind) {
    case "heading":
      return `<h${block.level}>${storageInline(block.text)}</h${block.level}>`;
    case "code":
      return `<ac:structured-macro ac:name="code">${
        block.language ? `<ac:parameter ac:name="language">${escapeXml(block.language)}</ac:parameter>` : ""
      }<ac:plain-text-body><![CDATA[${block.text.replaceAll("]]>", "]]]]><![CDATA[>")}]]></ac:plain-text-body></ac:structured-macro>`;
    case "tasks":
      return `<ac:task-list>${block.items
        .map(
          (item) =>
            `<ac:task><ac:task-status>${item.done ? "complete" : "incomplete"}</ac:task-status><ac:task-body>${storageInline(item.text)}</ac:task-body></ac:task>`,
        )
        .join("")}</ac:task-list>`;
    case "bullets":
    case "ordered": {
      const tag = block.kind === "ordered" ? "ol" : "ul";
      const item = (it) => `<li><p>${storageInline(it.text)}</p>${it.children.map(storageBlock).join("")}</li>`;
      return `<${tag}>${block.items.map(item).join("")}</${tag}>`;
    }
    case "quote":
      return `<blockquote>${block.children.map(storageBlock).join("")}</blockquote>`;
    case "rule":
      return "<hr />";
    case "table": {
      const row = (cells, tag) => `<tr>${cells.map((cell) => `<${tag}><p>${storageInline(cell)}</p></${tag}>`).join("")}</tr>`;
      return `<table><tbody>${row(block.header, "th")}${block.rows.map((cells) => row(cells, "td")).join("")}</tbody></table>`;
    }
    default:
      return `<p>${storageInline(block.text)}</p>`;
  }
}

/** Markdown → Confluence storage format (XHTML). @param {string} markdown */
export function toStorage(markdown) {
  return parseBlocks(markdown).map(storageBlock).join("");
}
