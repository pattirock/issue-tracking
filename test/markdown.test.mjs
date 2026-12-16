import assert from "node:assert/strict";
import { test } from "node:test";

import { adfText, parseInline, toAdf, toStorage } from "../lib/markdown.mjs";
import { formatIssue, setResult, setTasks, taskItems } from "../lib/issue.mjs";

test("inline: bold, code, links and bare URLs", () => {
  assert.deepEqual(parseInline("**PR #15**: `theme.css` en [GitHub](https://github.com/x) y https://a.b/c"), [
    { text: "PR #15", bold: true },
    { text: ": " },
    { text: "theme.css", code: true },
    { text: " en " },
    { text: "GitHub", href: "https://github.com/x" },
    { text: " y " },
    { text: "https://a.b/c", href: "https://a.b/c" },
  ]);
});

test("ADF: headings, lists, tasks, code and joined paragraphs", () => {
  const doc = toAdf(`## Resultado

Línea uno
línea dos.

- **Uno**
- Dos

- [x] hecho
- [ ] pendiente

\`\`\`bash
pnpm test
\`\`\``);
  assert.equal(doc.type, "doc");
  assert.deepEqual(
    doc.content.map((node) => node.type),
    ["heading", "paragraph", "bulletList", "taskList", "codeBlock"],
  );
  assert.equal(adfText(doc.content[1]), "Línea uno línea dos.");
  assert.deepEqual(doc.content[2].content[0].content[0].content[0].marks, [{ type: "strong" }]);
  assert.deepEqual(
    doc.content[3].content.map((item) => item.attrs.state),
    ["DONE", "TODO"],
  );
  assert.equal(doc.content[4].attrs.language, "bash");
});

test("ADF: nested lists, quotes, tables, rules and strikethrough", () => {
  const doc = toAdf(`- a
  - b
    \`\`\`
    code
    \`\`\`
- c

> ## No heading allowed here
> texto

| H1 | H2 \\| x |
| :--- | ---: |
| 1 |

---

~~viejo~~`);
  assert.deepEqual(doc.content.map((n) => n.type), ["bulletList", "blockquote", "table", "rule", "paragraph"]);
  const [first] = doc.content[0].content;
  assert.deepEqual(first.content.map((n) => n.type), ["paragraph", "bulletList"]);
  assert.deepEqual(first.content[1].content[0].content.map((n) => n.type), ["paragraph", "codeBlock"]);
  // ADF quotes cannot hold headings: it becomes a paragraph with the same text
  assert.deepEqual(doc.content[1].content.map((n) => [n.type, adfText(n)]), [
    ["paragraph", "No heading allowed here"],
    ["paragraph", "texto"],
  ]);
  const [header, row] = doc.content[2].content;
  assert.deepEqual(header.content.map((c) => [c.type, adfText(c)]), [["tableHeader", "H1"], ["tableHeader", "H2 | x"]]);
  assert.deepEqual(row.content.map((c) => [c.type, adfText(c)]), [["tableCell", "1"], ["tableCell", ""]]);
  assert.deepEqual(doc.content[4].content[0].marks, [{ type: "strike" }]);
});

test("a table needs its separator row; a lone | line is a paragraph", () => {
  assert.deepEqual(toAdf("| no es tabla |\ntexto").content.map((n) => n.type), ["paragraph"]);
  assert.equal(toStorage("a\n---\nb"), "<p>a</p><hr /><p>b</p>");
});

test("storage: escapes text and builds Confluence markup", () => {
  const html = toStorage("Uso de `<Toaster>` & **más**\n\n- [x] listo");
  assert.match(html, /<p>Uso de <code>&lt;Toaster&gt;<\/code> &amp; <strong>más<\/strong><\/p>/);
  assert.match(html, /<ac:task-status>complete<\/ac:task-status>/);
});

const description = {
  type: "doc",
  version: 1,
  content: [
    { type: "paragraph", content: [{ type: "text", text: "Semana 2." }] },
    {
      type: "taskList",
      attrs: { localId: "a" },
      content: ["Uno", "Dos", "Tres"].map((text, i) => ({
        type: "taskItem",
        attrs: { localId: `t${i}`, state: "TODO" },
        content: [{ type: "text", text }],
      })),
    },
    { type: "heading", attrs: { level: 3 }, content: [{ type: "text", text: "Resultado" }] },
    { type: "paragraph", content: [{ type: "text", text: "Viejo" }] },
    { type: "heading", attrs: { level: 2 }, content: [{ type: "text", text: "Notas" }] },
  ],
};

test("setTasks ticks by 1-based index, keeps the original untouched", () => {
  const updated = setTasks(description, [1, 3]);
  assert.deepEqual(
    taskItems(updated).map((item) => item.attrs.state),
    ["DONE", "TODO", "DONE"],
  );
  assert.equal(taskItems(description)[0].attrs.state, "TODO");
  assert.deepEqual(
    taskItems(setTasks(updated, [1], false)).map((item) => item.attrs.state),
    ["TODO", "TODO", "DONE"],
  );
  assert.throws(() => setTasks(description, [4]), /has 3/);
});

test("setResult replaces the existing section and keeps what follows", () => {
  const updated = setResult(description, toAdf("Nuevo").content, "Resultado");
  assert.deepEqual(
    updated.content.map((node) => adfText(node)),
    ["Semana 2.", "UnoDosTres", "Resultado", "Nuevo", "Notas"],
  );
});

test("setResult appends a section when there is none", () => {
  const updated = setResult({ type: "doc", version: 1, content: [] }, toAdf("Hecho").content);
  assert.deepEqual(
    updated.content.map((node) => [node.type, adfText(node)]),
    [
      ["heading", "Result"],
      ["paragraph", "Hecho"],
    ],
  );
});

test("formatIssue shows status and a numbered checklist", () => {
  const text = formatIssue({
    key: "WOI-10",
    fields: { summary: "Fase 1", status: { name: "In Progress" }, description: setTasks(description, [2]) },
  });
  assert.equal(
    text,
    "WOI-10 · Fase 1\nStatus: In Progress\n\nChecklist:\n   1. [ ] Uno\n   2. [x] Dos\n   3. [ ] Tres",
  );
});
