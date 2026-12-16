import assert from "node:assert/strict";
import { test } from "node:test";

import { toStorage } from "../lib/markdown.mjs";
import { decodeEntities, fromStorage } from "../lib/storage.mjs";

test("Markdown → storage → Markdown gives back the same text, with nothing lost", () => {
  const markdown = `## Plan

Texto con **negrita**, *cursiva*, ~~tachado~~, \`código <x>\`, [enlace](https://a.b/c) y https://x.y/z.

- uno
  - uno.a
    1. hondo
- dos & tres

> Cita con **negrita**
>
> - y lista

| Campo | Tipo | Notas |
| --- | --- | --- |
| id | uuid | clave \\| primaria |
| email | text |   |

---

1. primero
2. segundo

- [x] hecho
- [ ] pendiente

\`\`\`bash
echo "a]]>b" < in
\`\`\``;
  assert.deepEqual(fromStorage(toStorage(markdown)), { markdown, lost: [] });
});

test("Latin-1 entities as Confluence stores them, case-sensitive", () => {
  // Real storage returned by Confluence for "Página … código <x>" (it encodes accents by name)
  assert.equal(
    fromStorage("<p>P&aacute;gina de <code>c&oacute;digo &lt;x&gt;</code>: &Aacute;NGEL, &ntilde;, &uuml;, &iquest;s&iacute;?</p>").markdown,
    "Página de `código <x>`: ÁNGEL, ñ, ü, ¿sí?",
  );
  assert.equal(decodeEntities("&yuml; &Yuml; &frac12; &sup2; &szlig; &AElig;"), "ÿ Ÿ ½ ² ß Æ");
  assert.equal(decodeEntities("&constructor; &toString; &AACUTE;"), "&constructor; &toString; &AACUTE;");
});

test("entities, line breaks and spaces around marks", () => {
  assert.equal(decodeEntities("&lt;a&gt; &amp;amp; &#241; &#x1F600; &rsquo; &bogus;"), "<a> &amp; ñ 😀 ’ &bogus;");
  assert.equal(fromStorage("<p>a<br/>b&nbsp;c <strong> fuerte </strong>fin</p>").markdown, "a\nb c **fuerte** fin");
});

test("macros, page links and mentions are shown, and reported as lost; lists and tables are not", () => {
  const { markdown, lost } = fromStorage(
    '<ul><li><p>x</p><ol><li>y</li></ol></li></ul>' +
      "<table><tbody><tr><th>A</th><th>B|c</th></tr><tr><td><p>1</p></td></tr></tbody></table>" +
      '<ac:structured-macro ac:name="info"><ac:parameter ac:name="title">Ojo</ac:parameter><ac:rich-text-body><p>cuidado</p></ac:rich-text-body></ac:structured-macro>' +
      '<p><ac:link><ri:page ri:content-title="Otra"/></ac:link> y <ac:link><ri:user ri:account-id="1"/></ac:link></p>' +
      '<ac:structured-macro ac:name="toc"/>',
  );
  assert.equal(markdown, "- x\n  1. y\n\n| A | B\\|c |\n| --- | --- |\n| 1 |   |\n\n> **Ojo**\n>\n> cuidado\n\nOtra y @user\n\n[toc]");
  assert.deepEqual(lost, ['macro "info"', "links to other pages", "mentions", 'macro "toc"']);
});

test("tables Markdown cannot hold are reported: merged cells, blocks in cells, header layout, widths", () => {
  const lostFor = (xml) => fromStorage(xml).lost;
  assert.deepEqual(lostFor('<table><tbody><tr><th colspan="2">A</th></tr><tr><td>1</td><td>2</td></tr></tbody></table>'), [
    "merged table cells",
  ]);
  assert.deepEqual(lostFor("<table><tbody><tr><th>A</th></tr><tr><td><ul><li>x</li></ul></td></tr></tbody></table>"), [
    "blocks inside table cells",
  ]);
  assert.deepEqual(lostFor("<table><tbody><tr><td>A</td></tr><tr><th>B</th></tr></tbody></table>"), [
    "table header layout (only the first row can be a header)",
  ]);
  assert.deepEqual(
    lostFor('<table data-layout="wide"><colgroup><col style="width: 80px"/></colgroup><tbody><tr><th data-highlight-colour="#eee">A</th></tr></tbody></table>'),
    ["table width", "table column widths", "table cell colours"],
  );
  assert.deepEqual(lostFor("<ul><li><p>a</p><p>b</p></li></ul>"), ["blocks inside list items"]);
});

test("code and noformat macros keep their text untouched", () => {
  const { markdown, lost } = fromStorage(
    '<ac:structured-macro ac:name="noformat"><ac:plain-text-body><![CDATA[  a  <b>\n]]></ac:plain-text-body></ac:structured-macro>',
  );
  assert.equal(markdown, "```\n  a  <b>\n```");
  assert.deepEqual(lost, []);
});

test("broken markup does not throw", () => {
  assert.equal(fromStorage("<p>sin cerrar <strong>x</p><p>a < b</p>").markdown, "sin cerrar **x**\n\na < b");
});
