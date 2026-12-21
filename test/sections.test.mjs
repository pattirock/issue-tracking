import assert from "node:assert/strict";
import { test } from "node:test";

import { editSection, findSection, formatOutline, outline, replaceText } from "../lib/sections.mjs";
import { parseStorage } from "../lib/storage.mjs";

const page =
  "<p>Intro</p><h2>Setup</h2><p>Paso <strong>uno</strong></p><h3>Database</h3><p>Host: db1</p>" +
  '<ac:structured-macro ac:name="info"><ac:parameter ac:name="title">db1</ac:parameter>' +
  "<ac:rich-text-body><p>Usa db1</p></ac:rich-text-body></ac:structured-macro>" +
  "<h2>Deploy</h2><h3>Database</h3><p>Migrar c&oacute;digo db1</p>" +
  "<ac:task-list><ac:task><ac:task-status>incomplete</ac:task-status><ac:task-body>incomplete db1</ac:task-body></ac:task></ac:task-list>";

test("parseStorage keeps the offsets of every node", () => {
  const root = parseStorage(page);
  const h2 = root.children[1];
  assert.equal(page.slice(h2.start, h2.end), "<h2>Setup</h2>");
  assert.equal(page.slice(h2.innerStart, h2.innerEnd), "Setup");
  const unclosed = parseStorage("<p>a<strong>b</p>c").children[0];
  assert.equal(unclosed.children[1].end, "<p>a<strong>b".length); // closed where </p> starts
});

test("outline lists headings with their nesting", () => {
  assert.equal(formatOutline(outline(page)), "Setup\n  Database\nDeploy\n  Database");
  assert.equal(formatOutline(outline("<p>x</p>")), "(the page has no headings)");
});

test("findSection: by text, by path, case-insensitive; ambiguous and missing headings fail", () => {
  const setup = findSection(page, "Setup");
  assert.ok(page.slice(setup.bodyEnd).startsWith("<h2>Deploy</h2>")); // includes its sub-sections
  const db = findSection(page, "setup >  DATABASE");
  assert.deepEqual(db.path, ["Setup", "Database"]);
  assert.ok(page.slice(db.bodyStart, db.bodyEnd).endsWith("</ac:structured-macro>"));
  assert.throws(() => findSection(page, "Database"), /matches 2 headings:\n  Setup > Database\n  Deploy > Database/);
  assert.throws(() => findSection(page, "Nope"), /No heading "Nope" on the page\. Its headings:\nSetup/);
  // the last section runs to the end of the page
  assert.equal(findSection(page, "Deploy > Database").bodyEnd, page.length);
});

test("editSection changes only the section; the rest stays byte for byte", () => {
  const db = findSection(page, "Setup > Database");
  const keepsOutside = (out) => out.startsWith(page.slice(0, db.bodyStart)) && out.endsWith(page.slice(db.bodyEnd));
  const replaced = editSection(page, db, "replace", "<p>Host: db2</p>");
  assert.ok(keepsOutside(replaced));
  assert.ok(replaced.includes("<h3>Database</h3><p>Host: db2</p><h2>Deploy</h2>"));
  assert.ok(keepsOutside(editSection(page, db, "append", "<p>+</p>")));
  assert.ok(editSection(page, db, "append", "<p>+</p>").includes("</ac:structured-macro><p>+</p><h2>Deploy"));
  assert.ok(editSection(page, db, "prepend", "<p>+</p>").includes("<h3>Database</h3><p>+</p><p>Host: db1</p>"));
  assert.equal(editSection(page, db, "delete"), page.slice(0, db.start) + page.slice(db.bodyEnd));
});

test("replaceText: only in content text; one match, or --all; reports each match", () => {
  const many = replaceText(page, "db1", "db2");
  assert.equal(many.count, 4);
  assert.equal(many.storage, undefined); // ambiguous without --all
  assert.deepEqual(many.contexts, ["…Host: [db1]…", "…Usa [db1]…", "…Migrar código [db1]…", "…incomplete [db1]…"]);

  const all = replaceText(page, "db1", "db2", { all: true }).storage;
  assert.ok(all.includes('<ac:parameter ac:name="title">db1</ac:parameter>')); // macro settings untouched
  assert.ok(all.includes("<ac:task-status>incomplete</ac:task-status><ac:task-body>incomplete db2"));
  assert.equal(all.match(/db2/g).length, 4);

  const ranged = replaceText(page, "db1", "db2", { range: { start: findSection(page, "Deploy").bodyStart, end: page.length } });
  assert.equal(ranged.count, 2);
  assert.equal(replaceText(page, "incomplete", "x").count, 1); // the task status is markup, not text
});

test("replaceText escapes the new text and decodes entities when matching", () => {
  const { storage } = replaceText(page, "código", "<code> & co");
  assert.ok(storage.includes("<p>Migrar &lt;code&gt; &amp; co db1</p>"));
  assert.equal(replaceText(page, "Paso uno", "x").count, 0); // split by <strong>
  assert.throws(() => replaceText(page, "", "x"), /empty/);
});
