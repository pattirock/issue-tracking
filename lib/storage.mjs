// Confluence storage format (XHTML) → Markdown, for reading pages in the terminal.
//
// The output uses the same Markdown subset that lib/markdown.mjs writes, so a page made with
// this CLI can be shown, edited and written back. Anything that writing the text back with
// page-edit would drop or flatten (macros, layouts, mentions, merged table cells, blocks
// inside cells or list items…) is reported in `lost`.

const voidElements = new Set(["br", "hr", "img", "col", "ri:attachment", "ri:page", "ri:user", "ri:url"]);

// HTML named entities, as Confluence writes them in storage (it encodes every non-ASCII Latin-1
// letter: "Página" is stored as "P&aacute;gina"). Names are case-sensitive: &Aacute; ≠ &aacute;.
// Latin-1 (U+00A0–U+00FF) in code-point order:
const latin1 = (
  "nbsp iexcl cent pound curren yen brvbar sect uml copy ordf laquo not shy reg macr deg plusmn " +
  "sup2 sup3 acute micro para middot cedil sup1 ordm raquo frac14 frac12 frac34 iquest Agrave " +
  "Aacute Acirc Atilde Auml Aring AElig Ccedil Egrave Eacute Ecirc Euml Igrave Iacute Icirc Iuml " +
  "ETH Ntilde Ograve Oacute Ocirc Otilde Ouml times Oslash Ugrave Uacute Ucirc Uuml Yacute THORN " +
  "szlig agrave aacute acirc atilde auml aring aelig ccedil egrave eacute ecirc euml igrave iacute " +
  "icirc iuml eth ntilde ograve oacute ocirc otilde ouml divide oslash ugrave uacute ucirc uuml " +
  "yacute thorn yuml"
).split(" ");
const namedEntities = {
  ...Object.fromEntries(latin1.map((name, i) => [name, String.fromCodePoint(0xa0 + i)])),
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'",
  OElig: "Œ", oelig: "œ", Scaron: "Š", scaron: "š", Yuml: "Ÿ", fnof: "ƒ", circ: "ˆ", tilde: "˜",
  ensp: " ", emsp: " ", thinsp: " ", zwnj: "‌", zwj: "‍", lrm: "‎", rlm: "‏",
  ndash: "–", mdash: "—", lsquo: "‘", rsquo: "’", sbquo: "‚", ldquo: "“", rdquo: "”", bdquo: "„",
  dagger: "†", Dagger: "‡", bull: "•", hellip: "…", permil: "‰", prime: "′", Prime: "″",
  lsaquo: "‹", rsaquo: "›", oline: "‾", euro: "€", trade: "™", larr: "←", uarr: "↑", rarr: "→",
  darr: "↓", harr: "↔", lArr: "⇐", rArr: "⇒", hArr: "⇔", minus: "−", infin: "∞", asymp: "≈",
  ne: "≠", le: "≤", ge: "≥", deg: "°",
};

/** Decodes XML/HTML entities in text and attribute values; unknown ones are left as they are. */
export function decodeEntities(text) {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z][a-z0-9]*);/gi, (whole, name) => {
    if (name[0] === "#") {
      const code = name[1].toLowerCase() === "x" ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10);
      return Number.isFinite(code) && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
    }
    return Object.hasOwn(namedEntities, name) ? namedEntities[name] : whole;
  });
}

const tokenPattern =
  /<!\[CDATA\[([\s\S]*?)\]\]>|<!--[\s\S]*?-->|<(\/)?([A-Za-z][\w:.-]*)((?:\s+[^\s=>/]+(?:\s*=\s*(?:"[^"]*"|'[^']*'))?)*)\s*(\/)?>|([^<]+)|(<)/g;

/** Parses storage XHTML into a tree of { name, attrs, children } and { text } nodes. Tolerant. */
export function parseStorage(xml) {
  // Every node keeps its offsets in `xml` (start/end; elements also innerStart/innerEnd, the
  // span of their content), so callers can splice the original text and leave the rest intact.
  const root = { name: "#root", attrs: {}, children: [], start: 0, innerStart: 0, innerEnd: xml.length, end: xml.length };
  const stack = [root];
  const close = (node, innerEnd, end) => Object.assign(node, { innerEnd, end });
  for (const match of xml.matchAll(tokenPattern)) {
    const [whole, cdata, closing, name, rawAttrs, selfClosing, text, stray] = match;
    const start = match.index;
    const end = start + whole.length;
    const parent = stack.at(-1);
    if (cdata !== undefined) parent.children.push({ text: cdata, raw: true, start, end });
    else if (text !== undefined) parent.children.push({ text: decodeEntities(text), start, end });
    else if (stray) parent.children.push({ text: "<", start, end });
    else if (name && closing) {
      const lower = name.toLowerCase();
      const at = stack.findLastIndex((node) => node.name === lower);
      if (at > 0) {
        // anything left open inside it ends where this closing tag starts
        for (const open of stack.slice(at + 1)) close(open, start, start);
        close(stack[at], start, end);
        stack.length = at;
      }
    } else if (name) {
      const attrs = {};
      for (const [, key, , dq, sq] of (rawAttrs ?? "").matchAll(/([^\s=]+)\s*=\s*("([^"]*)"|'([^']*)')/g)) {
        attrs[key.toLowerCase()] = decodeEntities(dq ?? sq ?? "");
      }
      const node = { name: name.toLowerCase(), attrs, children: [], start, innerStart: end, innerEnd: end, end };
      parent.children.push(node);
      if (!selfClosing && !voidElements.has(node.name)) stack.push(node);
    }
  }
  for (const open of stack.slice(1)) close(open, xml.length, xml.length);
  return root;
}

const blockNames = new Set([
  "p", "h1", "h2", "h3", "h4", "h5", "h6", "ul", "ol", "li", "table", "blockquote", "pre", "hr",
  "div", "section", "ac:task-list", "ac:structured-macro", "ac:layout", "ac:layout-section",
  "ac:layout-cell", "ac:rich-text-body", "tbody", "thead", "tr", "td", "th", "ac:adf-extension",
]);
const isBlock = (node) => node.name && blockNames.has(node.name);
const child = (node, name) => node.children?.find((c) => c.name === name);
const param = (macro, name) =>
  textOf(macro.children.find((c) => c.name === "ac:parameter" && c.attrs["ac:name"] === name) ?? {});

/** Plain text of a node, no formatting. */
export function textOf(node) {
  if (node.text !== undefined) return node.text;
  return (node.children ?? []).map(textOf).join("");
}

/**
 * Storage XHTML → Markdown.
 * @param {string} xml
 * @returns {{ markdown: string, lost: string[] }} `lost`: what has no Markdown equivalent.
 */
export function fromStorage(xml) {
  const lost = new Set();

  function inline(nodes) {
    // XML whitespace collapses to one space, except inside `code` spans.
    return nodes
      .map(inlineNode)
      .join("")
      .split(/(`[^`]*`)/)
      .map((part, i) => (i % 2 ? part : part.replace(/ {2,}/g, " ")))
      .join("");
  }

  function inlineNode(node) {
    if (node.text !== undefined) return node.raw ? node.text : node.text.replace(/\s+/g, " ");
    const inner = () => inline(node.children);
    const wrap = (mark) => {
      const text = inner();
      const trimmed = text.trim();
      if (!trimmed) return text;
      // keep surrounding spaces outside the marks: "a **b** c", not "a** b **c"
      return `${text.match(/^\s*/)[0]}${mark}${trimmed}${mark}${text.match(/\s*$/)[0]}`;
    };
    switch (node.name) {
      case "strong":
      case "b":
        return wrap("**");
      case "em":
      case "i":
        return wrap("*");
      case "s":
      case "del":
        return wrap("~~");
      case "code":
        return `\`${textOf(node)}\``;
      case "br":
        return "\n";
      case "a": {
        const href = node.attrs.href ?? "";
        const text = inner().trim();
        if (!href) return text;
        return !text || text === href ? href : `[${text}](${href})`;
      }
      case "ac:link": {
        const pageTitle = child(node, "ri:page")?.attrs["ri:content-title"];
        const user = child(node, "ri:user");
        const body = child(node, "ac:link-body") ?? child(node, "ac:plain-text-link-body");
        lost.add(user ? "mentions" : "links to other pages");
        return (body ? textOf(body).trim() : "") || pageTitle || (user ? "@user" : "");
      }
      case "ac:image": {
        const source =
          child(node, "ri:url")?.attrs["ri:value"] ?? child(node, "ri:attachment")?.attrs["ri:filename"] ?? "";
        lost.add("images");
        return `![${node.attrs["ac:alt"] ?? ""}](${source})`;
      }
      case "ac:emoticon":
        return node.attrs["ac:emoji-fallback"] ?? `:${node.attrs["ac:name"] ?? "emoji"}:`;
      case "time":
        return node.attrs.datetime ?? inner();
      case "ac:placeholder":
        return "";
      case "span":
        return /line-through/.test(node.attrs.style ?? "") ? wrap("~~") : inner();
      case "ac:inline-comment-marker":
      case "u":
      case "sub":
      case "sup":
      case "font":
        return inner();
      case "ac:structured-macro":
        lost.add(`macro "${node.attrs["ac:name"]}"`);
        return textOf(node).trim() ? textOf(node).replace(/\s+/g, " ") : `[${node.attrs["ac:name"]}]`;
      default:
        if (node.name.startsWith("ac:") || node.name.startsWith("ri:")) lost.add(node.name);
        return inner();
    }
  }

  /** Renders a list of nodes as Markdown blocks; loose inline runs become paragraphs. */
  function blocks(nodes, depth = 0) {
    const out = [];
    let run = [];
    const flush = () => {
      const text = inline(run).replace(/[ \t]+\n/g, "\n").trim();
      if (text) out.push(text);
      run = [];
    };
    for (const node of nodes) {
      if (isBlock(node)) {
        flush();
        const rendered = block(node, depth);
        if (rendered) out.push(rendered);
      } else run.push(node);
    }
    flush();
    return out.join("\n\n");
  }

  function list(node, depth) {
    const ordered = node.name === "ol";
    const indent = "  ".repeat(depth);
    return node.children
      .filter((c) => c.name === "li")
      .map((li, i) => {
        const nested = li.children.filter((c) => c.name === "ul" || c.name === "ol");
        // A list item is one line of text plus sub-lists; other blocks get squeezed into the line.
        const otherBlocks = li.children.filter((c) => isBlock(c) && !nested.includes(c));
        if (otherBlocks.length > 1 || otherBlocks.some((c) => c.name !== "p")) lost.add("blocks inside list items");
        const own = blocks(li.children.filter((c) => !nested.includes(c)), depth).replace(/\n\n+/g, " ");
        const line = `${indent}${ordered ? `${i + 1}.` : "-"} ${own}`;
        return [line, ...nested.map((n) => list(n, depth + 1))].join("\n");
      })
      .join("\n");
  }

  function table(node) {
    const rows = [];
    const collect = (n) => {
      for (const c of n.children ?? []) {
        if (c.name === "tr") rows.push(c.children.filter((cell) => cell.name === "td" || cell.name === "th"));
        else if (["tbody", "thead", "tfoot"].includes(c.name)) collect(c);
      }
    };
    collect(node);
    if (!rows.length) return "";
    // Markdown tables are a header row plus plain one-line cells: report anything more.
    const cells = rows.flat();
    if (cells.some((c) => Number(c.attrs.colspan ?? 1) > 1 || Number(c.attrs.rowspan ?? 1) > 1)) lost.add("merged table cells");
    if (cells.some((c) => c.children.filter(isBlock).some((b, n) => b.name !== "p" || n > 0))) lost.add("blocks inside table cells");
    if (rows[0].some((c) => c.name !== "th") || rows.slice(1).some((r) => r.some((c) => c.name === "th"))) {
      lost.add("table header layout (only the first row can be a header)");
    }
    const cell = (c) => blocks(c.children).replace(/\s*\n+\s*/g, " ").replaceAll("|", "\\|") || " ";
    const width = Math.max(...rows.map((r) => r.length));
    const line = (r) => `| ${Array.from({ length: width }, (_, i) => (r[i] ? cell(r[i]) : " ")).join(" | ")} |`;
    return [line(rows[0]), `| ${Array(width).fill("---").join(" | ")} |`, ...rows.slice(1).map(line)].join("\n");
  }

  const quote = (text) => text.split("\n").map((l) => (l ? `> ${l}` : ">")).join("\n");

  function block(node, depth) {
    switch (node.name) {
      case "h1":
      case "h2":
      case "h3":
      case "h4":
      case "h5":
      case "h6":
        return `${"#".repeat(Number(node.name[1]))} ${inline(node.children).replace(/\s+/g, " ").trim()}`;
      case "p":
        return inline(node.children).replace(/[ \t]+\n/g, "\n").trim();
      case "ul":
      case "ol":
        return list(node, depth);
      case "ac:task-list":
        return node.children
          .filter((c) => c.name === "ac:task")
          .map((task) => {
            const done = textOf(child(task, "ac:task-status") ?? {}).trim() === "complete";
            const body = blocks(child(task, "ac:task-body")?.children ?? []).replace(/\s*\n+\s*/g, " ");
            return `- [${done ? "x" : " "}] ${body}`;
          })
          .join("\n");
      case "table":
        if (node.attrs["data-layout"] && node.attrs["data-layout"] !== "default") lost.add("table width");
        if (child(node, "colgroup")) lost.add("table column widths");
        if (JSON.stringify(node).includes('"data-highlight-colour"')) lost.add("table cell colours");
        return table(node);
      case "blockquote":
        return quote(blocks(node.children, depth));
      case "pre":
        return `\`\`\`\n${textOf(node).replace(/\n$/, "")}\n\`\`\``;
      case "hr":
        return "---";
      case "ac:structured-macro": {
        const name = node.attrs["ac:name"];
        if (name === "code" || name === "noformat") {
          const language = name === "code" ? param(node, "language") : "";
          const code = textOf(child(node, "ac:plain-text-body") ?? {}).replace(/\n$/, "");
          return `\`\`\`${language}\n${code}\n\`\`\``;
        }
        lost.add(`macro "${name}"`);
        const body = child(node, "ac:rich-text-body");
        const title = param(node, "title");
        if (body) return quote(`**${title || name}**\n\n${blocks(body.children, depth)}`);
        const plain = child(node, "ac:plain-text-body");
        if (plain) return `\`\`\`\n${textOf(plain).replace(/\n$/, "")}\n\`\`\``;
        return `[${name}${title ? `: ${title}` : ""}]`;
      }
      case "ac:adf-extension":
        lost.add("Confluence editor elements (ac:adf-extension)");
        return blocks(node.children, depth);
      case "ac:layout":
      case "ac:layout-section":
      case "ac:layout-cell":
        lost.add("page layout (columns)");
        return blocks(node.children, depth);
      default:
        return blocks(node.children, depth);
    }
  }

  const markdown = blocks(parseStorage(xml).children).replace(/\n{3,}/g, "\n\n").trim();
  return { markdown, lost: [...lost] };
}
