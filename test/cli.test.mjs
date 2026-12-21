// Runs cli.mjs against a local fake of the Jira and Confluence REST APIs and checks
// the requests it sends.

import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:http";
import { after, before, beforeEach, test } from "node:test";
import { fileURLToPath } from "node:url";

const cli = fileURLToPath(new URL("../cli.mjs", import.meta.url));

let server;
let baseUrl;
let requests;
let issue;
let page;
let issueGets;
let editOnGet; // simulates someone else editing the description: on that GET, before answering
let failFirst; // "METHOD /path" → responses to give before the real one, e.g. [{ status: 429 }]

function freshState() {
  requests = [];
  failFirst = {};
  issueGets = 0;
  editOnGet = undefined;
  issue = {
    key: "WOI-10",
    fields: {
      summary: "Fase 1 · Style Dictionary",
      status: { name: "In Progress" },
      parent: { key: "WOI-8" },
      description: {
        type: "doc",
        version: 1,
        content: [
          {
            type: "taskList",
            attrs: { localId: "l" },
            content: ["Configurar", "Formato"].map((text, i) => ({
              type: "taskItem",
              attrs: { localId: `t${i}`, state: "TODO" },
              content: [{ type: "text", text }],
            })),
          },
        ],
      },
    },
  };
  page = { id: "42", spaceId: "900", title: "Plan", version: { number: 3 }, body: { storage: { value: "<p>Hola</p>" } } };
}

before(async () => {
  server = createServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const body = raw ? JSON.parse(raw) : undefined;
    requests.push({ method: req.method, url: req.url, auth: req.headers.authorization, body });
    const send = (status, json) => {
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(json === undefined ? "" : JSON.stringify(json));
    };
    const { pathname } = new URL(req.url, "http://x");

    const failure = failFirst[`${req.method} ${pathname}`]?.shift();
    if (failure) {
      res.writeHead(failure.status, { "Content-Type": "application/json", ...(failure.headers ?? {}) });
      return res.end(JSON.stringify({ message: `fake ${failure.status}` }));
    }
    if (pathname === "/rest/api/3/issue/WOI-77") return; // never answers: for the time limit

    if (req.method === "POST" && pathname === "/rest/api/3/search/jql" && body.jql.includes("BIG")) {
      // 250 matching issues, served in pages of at most maxResults (and never more than 100)
      const all = Array.from({ length: 250 }, (_, i) => ({
        key: `BIG-${i + 1}`,
        fields: { summary: `Tarea ${i + 1}`, status: { name: "To Do" }, issuetype: { name: "Task" } },
      }));
      const start = Number(body.nextPageToken ?? 0);
      const end = Math.min(start + Math.min(body.maxResults, 100), all.length);
      return send(200, {
        issues: all.slice(start, end),
        ...(end < all.length ? { nextPageToken: String(end), isLast: false } : { isLast: true }),
      });
    }

    if (req.method === "GET" && pathname === "/rest/api/3/issue/WOI-10") {
      if (++issueGets === editOnGet) {
        issue.fields.description.content.push({ type: "paragraph", content: [{ type: "text", text: "Nota ajena" }] });
      }
      return send(200, issue);
    }
    if (req.method === "PUT" && pathname === "/rest/api/3/issue/WOI-10") {
      issue.fields.description = body.fields.description;
      res.writeHead(204);
      return res.end();
    }
    if (req.method === "POST" && pathname === "/rest/api/3/issue/WOI-10/comment") return send(201, { id: "1" });
    if (req.method === "GET" && pathname === "/rest/api/3/issue/WOI-10/transitions") {
      return send(200, {
        transitions: [
          { id: "21", name: "Start", to: { name: "In Progress" } },
          { id: "31", name: "Finish", to: { name: "Done" } },
          { id: "41", name: "Cerrar", to: { name: "Hecho" } },
        ],
      });
    }
    if (req.method === "POST" && pathname === "/rest/api/3/issue/WOI-10/transitions") {
      issue.fields.status = { name: { 21: "In Progress", 31: "Done", 41: "Hecho" }[body.transition.id] };
      res.writeHead(204);
      return res.end();
    }
    if (req.method === "GET" && pathname === "/rest/api/3/myself") {
      return send(200, { displayName: "Me", emailAddress: "me@example.com", active: true });
    }
    if (req.method === "POST" && pathname === "/rest/api/3/search/jql") {
      return send(200, {
        issues: [
          { key: "WOI-10", fields: { summary: "Fase 1", status: { name: "In Progress" }, issuetype: { name: "Task" } } },
          { key: "WOI-11", fields: { summary: "Fase 2", status: { name: "To Do" }, issuetype: { name: "Task" } } },
        ],
      });
    }
    if (req.method === "GET" && pathname === "/wiki/api/v2/pages/42") return send(200, page);
    if (req.method === "GET" && pathname === "/wiki/rest/api/search") {
      const result = (id, title, day) => ({
        content: { id, type: "page", title },
        title: `@@@hl@@@${title}@@@endhl@@@`,
        resultGlobalContainer: { title: "Documentación" },
        lastModified: `2026-12-${day}T10:00:00.000Z`,
      });
      const cursor = new URL(req.url, "http://x").searchParams.get("cursor");
      if (!cursor) {
        return send(200, {
          results: [result("42", "Plan", "15"), result("43", "Plan B", "14")],
          _links: { next: "/rest/api/search?cql=x&limit=2&cursor=c2" },
        });
      }
      return send(200, { results: [result("44", "Plan C", "01")], _links: {} });
    }
    if (req.method === "GET" && pathname === "/rest/api/3/issue/createmeta/WOI/issuetypes") {
      return send(200, {
        issueTypes: [
          { id: "10001", name: "Task", subtask: false },
          { id: "10002", name: "Epic", subtask: false },
          { id: "10003", name: "Subtarea", subtask: true },
        ],
      });
    }
    if (req.method === "POST" && pathname === "/rest/api/3/issue") return send(201, { id: "100", key: "WOI-13" });
    if (req.method === "PUT" && pathname === "/wiki/api/v2/pages/42") return send(200, body);
    if (req.method === "DELETE" && pathname === "/wiki/api/v2/pages/42") {
      res.writeHead(204);
      return res.end();
    }
    if (req.method === "GET" && pathname === "/wiki/api/v2/spaces") {
      const key = new URL(req.url, "http://x").searchParams.get("keys");
      return send(200, { results: key === "DOC" ? [{ id: "900", key: "DOC" }] : [] });
    }
    if (req.method === "POST" && pathname === "/wiki/api/v2/pages") {
      return send(200, { id: "77", ...body, _links: { base: "https://example.atlassian.net/wiki", webui: "/spaces/DOC/pages/77" } });
    }
    if (pathname === "/rest/api/3/issue/WOI-99") return send(404, { errorMessages: ["Issue does not exist"] });
    return send(500, { message: `unexpected ${req.method} ${req.url}` });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(() => {
  server.closeAllConnections();
  server.close();
});
beforeEach(freshState);

/** A fake HOME with ~/.config/issue-tracking/config.json. */
function homeWith(config) {
  const home = mkdtempSync(join(tmpdir(), "issue-tracking-"));
  mkdirSync(join(home, ".config", "issue-tracking"), { recursive: true });
  writeFileSync(join(home, ".config", "issue-tracking", "config.json"), JSON.stringify(config));
  return home;
}

const defaultHome = homeWith({ site: "example.atlassian.net", email: "me@example.com", defaultProject: "WOI" });

function woi(args, input, home = defaultHome, extraEnv = {}) {
  return new Promise((resolve) => {
    const env = { ...process.env, HOME: home, ISSUE_TRACKING_BASE_URL: baseUrl, ATLASSIAN_API_TOKEN: "secret-token" };
    for (const name of ["ATLASSIAN_SITE", "ATLASSIAN_EMAIL", "ISSUE_TRACKING_PROJECT", "CONFLUENCE_SPACE"]) delete env[name];
    Object.assign(env, extraEnv);
    const child = execFile(
      process.execPath,
      [cli, ...args],
      { env },
      (error, stdout, stderr) => resolve({ code: error?.code ?? 0, stdout, stderr }),
    );
    if (input !== undefined) child.stdin.end(input);
    else child.stdin.end();
  });
}

const jiraWrites = () => requests.filter((r) => r.method !== "GET");

test("show prints the checklist and sends basic auth", async () => {
  const { code, stdout } = await woi(["show", "10"]);
  assert.equal(code, 0);
  assert.match(stdout, /WOI-10 · Fase 1/);
  assert.match(stdout, / 1\. \[ \] Configurar/);
  assert.equal(requests[0].auth, `Basic ${Buffer.from("me@example.com:secret-token").toString("base64")}`);
});

test("check ticks the given items", async () => {
  const { code } = await woi(["check", "10", "2"]);
  assert.equal(code, 0);
  const [put] = jiraWrites();
  assert.equal(put.method, "PUT");
  const states = put.body.fields.description.content[0].content.map((item) => item.attrs.state);
  assert.deepEqual(states, ["TODO", "DONE"]);
});

test("comment sends Markdown from stdin as ADF", async () => {
  const { code, stdout } = await woi(["comment", "WOI-10"], "**PR #15**: listo\n\n- uno\n");
  assert.equal(code, 0);
  assert.match(stdout, /✓ Comment added to WOI-10\n +https:\/\/example\.atlassian\.net\/browse\/WOI-10\?focusedCommentId=1\n/);
  const [post] = jiraWrites();
  assert.equal(post.url, "/rest/api/3/issue/WOI-10/comment");
  assert.deepEqual(
    post.body.body.content.map((node) => node.type),
    ["paragraph", "bulletList"],
  );
});

test("close ticks everything, writes Resultado and moves to Done", async () => {
  const { code, stdout } = await woi(["close", "10"], "- PR #15 fusionado\n");
  assert.equal(code, 0, stdout);
  const writes = jiraWrites();
  assert.deepEqual(
    writes.map((r) => `${r.method} ${r.url}`),
    ["PUT /rest/api/3/issue/WOI-10", "POST /rest/api/3/issue/WOI-10/transitions"],
  );
  assert.equal(writes[1].body.transition.id, "31");
  assert.match(stdout, /Status: Done/);
  assert.match(stdout, / 2\. \[x\] Formato/);
});

test("close with no transition to the done status writes nothing", async () => {
  const home = homeWith({ site: "example.atlassian.net", email: "me@example.com", defaultProject: "WOI", doneStatus: "Archivado" });
  const { code, stderr } = await woi(["close", "10"], "- listo\n", home);
  assert.equal(code, 1);
  assert.match(stderr, /No transition to "Archivado" from the current status of WOI-10\. Available: In Progress, Done, Hecho/);
  assert.deepEqual(jiraWrites(), []);
  assert.equal(issue.fields.description.content[0].content[0].attrs.state, "TODO");
});

test("close --dry-run shows the description and the transition", async () => {
  const { code, stdout } = await woi(["close", "10", "--dry-run"], "- nada\n");
  assert.equal(code, 0);
  assert.match(stdout, /\[dry-run\] description:[\s\S]*\[dry-run\] transition:[\s\S]*"id": "31"/);
  assert.deepEqual(jiraWrites(), []);
});

test("a description edited by someone else meanwhile is never overwritten", async () => {
  for (const [args, input] of [[["check", "10", "1"]], [["result", "10"], "Hecho"], [["close", "10"], "Hecho"]]) {
    freshState();
    editOnGet = 2; // the re-read just before writing sees the other person's change
    const { code, stderr } = await woi(args, input);
    assert.equal(code, 1, args.join(" "));
    assert.match(stderr, /description of WOI-10 changed while this command ran.*Nothing was written/, args.join(" "));
    assert.deepEqual(jiraWrites(), [], args.join(" "));
    assert.equal(issue.fields.description.content.at(-1).content[0].text, "Nota ajena");
  }
});

test("when nothing changes, the description is not rewritten", async () => {
  assert.equal((await woi(["close", "10"], "Hecho")).code, 0);
  requests = [];
  const again = await woi(["close", "10"], "");
  assert.equal(again.code, 0, again.stderr);
  assert.deepEqual(jiraWrites().map((r) => r.url), ["/rest/api/3/issue/WOI-10/transitions"]);
  const check = await woi(["check", "10", "1"]);
  assert.equal(check.code, 0);
  assert.equal(jiraWrites().length, 1); // still only the transition
});

test("check rejects 0, negatives and decimals before calling the API", async () => {
  for (const n of ["0", "-1", "1.5", "x"]) {
    const { code } = await woi(["check", "10", n]);
    assert.equal(code, 1, n);
  }
  assert.deepEqual(requests, []);
});

test("move fails with the available statuses when there is no match", async () => {
  const { code, stderr } = await woi(["move", "10", "Blocked"]);
  assert.equal(code, 1);
  assert.match(stderr, /Available: In Progress, Done/);
});

test("--dry-run changes nothing", async () => {
  const { code, stdout } = await woi(["close", "10", "--dry-run"], "- nada\n");
  assert.equal(code, 0);
  assert.match(stdout, /\[dry-run\] description/);
  assert.deepEqual(jiraWrites(), []);
});

test("page-append adds storage XHTML and bumps the version", async () => {
  const { code } = await woi(["page-append", "42"], "## Nota\n\nTexto");
  assert.equal(code, 0);
  const [put] = jiraWrites();
  assert.equal(put.body.version.number, 4);
  assert.equal(put.body.body.value, "<p>Hola</p><h2>Nota</h2><p>Texto</p>");
});

test("page-create looks up the space and posts storage XHTML", async () => {
  const { code, stdout } = await woi(["page-create", "--space", "DOC", "--title", "Notas", "--parent", "42"], "## Hola\n");
  assert.equal(code, 0, stdout);
  const [post] = jiraWrites();
  assert.equal(post.url, "/wiki/api/v2/pages");
  assert.deepEqual(post.body, {
    spaceId: "900",
    status: "current",
    title: "Notas",
    parentId: "42",
    body: { representation: "storage", value: "<h2>Hola</h2>" },
  });
  assert.match(stdout, /Page 77 .*created\n +https:\/\/example\.atlassian\.net\/wiki\/spaces\/DOC\/pages\/77/);
});

test("page-create takes the space from the parent page, and fails without any", async () => {
  const fromParent = await woi(["page-create", "--title", "Hija", "--parent", "https://x.atlassian.net/wiki/spaces/DOC/pages/42/Plan"], "Texto");
  assert.equal(fromParent.code, 0, fromParent.stderr);
  assert.equal(jiraWrites()[0].body.spaceId, "900");
  const none = await woi(["page-create", "--title", "Suelta"], "Texto");
  assert.equal(none.code, 1);
  assert.match(none.stderr, /Give a space/);
  const missing = await woi(["page-create", "--space", "NOPE", "--title", "X"], "Texto");
  assert.match(missing.stderr, /space "NOPE" not found/);
});

test("page-edit replaces the body, renames and bumps the version", async () => {
  const edit = await woi(["page-edit", "42", "--title", "Plan v2"], "Nuevo");
  assert.equal(edit.code, 0, edit.stderr);
  const [put] = jiraWrites();
  assert.equal(put.body.title, "Plan v2");
  assert.equal(put.body.version.number, 4);
  assert.equal(put.body.body.value, "<p>Nuevo</p>");
});

test("page-edit with only --title renames and keeps the body; without --title, empty text fails", async () => {
  const rename = await woi(["page-edit", "42", "--title", "Plan v2"], "");
  assert.equal(rename.code, 0, rename.stderr);
  assert.equal(jiraWrites()[0].body.body.value, "<p>Hola</p>");
  const empty = await woi(["page-edit", "42"], "  \n");
  assert.equal(empty.code, 1);
  assert.match(empty.stderr, /content is empty/);
  assert.equal(jiraWrites().length, 1);
});

test("page-delete needs --yes and then moves the page to the trash", async () => {
  const unconfirmed = await woi(["page-delete", "42"]);
  assert.equal(unconfirmed.code, 1);
  assert.match(unconfirmed.stderr, /--yes/);
  assert.deepEqual(jiraWrites(), []);
  const confirmed = await woi(["page-delete", "42", "--yes"]);
  assert.equal(confirmed.code, 0, confirmed.stderr);
  assert.deepEqual(jiraWrites().map((r) => `${r.method} ${r.url}`), ["DELETE /wiki/api/v2/pages/42"]);
});

test("create posts summary, type id, parent and a Markdown description", async () => {
  const { code, stdout } = await woi(["create", "Arreglar login", "--type", "task", "--parent", "8"], "## Pasos\n\n- [ ] uno\n");
  assert.equal(code, 0, stdout);
  const [post] = jiraWrites();
  assert.equal(post.url, "/rest/api/3/issue");
  const { description, ...fields } = post.body.fields;
  assert.deepEqual(fields, {
    project: { key: "WOI" },
    summary: "Arreglar login",
    issuetype: { id: "10001" },
    parent: { key: "WOI-8" },
  });
  assert.deepEqual(description.content.map((n) => n.type), ["heading", "taskList"]);
  assert.match(stdout, /✓ WOI-13 created: Arreglar login \[Task\] · parent WOI-8\n +https:\/\/example\.atlassian\.net\/browse\/WOI-13/);
});

test("create without description, and with an unknown type, lists the valid types", async () => {
  const plain = await woi(["create", "Solo título"], "");
  assert.equal(plain.code, 0, plain.stderr);
  assert.equal(jiraWrites()[0].body.fields.description, undefined);

  requests = [];
  const bad = await woi(["create", "X", "--type", "Bug"]);
  assert.equal(bad.code, 1);
  assert.match(bad.stderr, /no issue type "Bug"\. Available: Task, Epic, Subtarea\./);
  assert.deepEqual(jiraWrites(), []);
  assert.equal((await woi(["create", "  "])).code, 1);
  assert.match((await woi(["create", "x".repeat(256)])).stderr, /256 characters; Jira allows 255/);
});

test("create uses defaultIssueType from the config", async () => {
  const home = homeWith({ site: "example.atlassian.net", email: "me@example.com", defaultProject: "WOI", defaultIssueType: "Epic" });
  const { code } = await woi(["create", "Épica nueva"], "", home);
  assert.equal(code, 0);
  assert.equal(jiraWrites()[0].body.fields.issuetype.id, "10002");
});

test("page-find builds the CQL, follows the cursor and stops at --limit", async () => {
  const { code, stdout } = await woi(["page-find", "plan", "de", "release", "--space", "DOC"]);
  assert.equal(code, 0, stdout);
  const cql = new URL(requests[0].url, "http://x").searchParams.get("cql");
  assert.equal(cql, 'type = page AND space = "DOC" AND (title ~ "plan de release" OR text ~ "plan de release") ORDER BY lastmodified DESC');
  assert.equal(requests[1].url, "/wiki/rest/api/search?cql=x&limit=2&cursor=c2");
  assert.equal(stdout, "42  2026-12-15  Documentación  Plan\n43  2026-12-14  Documentación  Plan B\n44  2026-12-01  Documentación  Plan C\n");

  requests = [];
  const limited = await woi(["page-find", "plan", "--limit", "2"]);
  assert.equal(requests.length, 1);
  assert.match(limited.stdout, /… more pages match: showing the first 2/);
});

test("page-find: --cql is the whole query; bad space keys and empty searches fail", async () => {
  const cqlRun = await woi(["page-find", "--cql", "label = runbook", "--dry-run"]);
  assert.match(cqlRun.stdout, /\[dry-run\] cql:\nlabel = runbook/);
  assert.match((await woi(["page-find", "x", "--cql", "y"])).stderr, /--cql is the whole query/);
  assert.match((await woi(["page-find", "--space", 'DOC" OR space = "X'])).stderr, /is not a space key/);
  assert.match((await woi(["page-find"])).stderr, /Give a text to search/);
  const home = homeWith({ site: "example.atlassian.net", email: "me@example.com", defaultSpace: "~abc123" });
  const listed = await woi(["page-find", "--dry-run"], undefined, home);
  assert.match(listed.stdout, /type = page AND space = "~abc123" ORDER BY lastmodified DESC/);
  assert.deepEqual(requests, []);
});

test("page-show prints the page as Markdown and warns about what page-edit would lose", async () => {
  page.body.storage.value =
    '<h2>Hola</h2><p>Texto <strong>fuerte</strong></p><ac:structured-macro ac:name="toc"/><table><tbody><tr><th>A</th></tr><tr><td>1</td></tr></tbody></table>';
  page._links = { base: "https://example.atlassian.net/wiki", webui: "/spaces/DOC/pages/42/Plan" };
  const { code, stdout } = await woi(["page-show", "42"]);
  assert.equal(code, 0);
  assert.equal(
    stdout,
    'Plan\nPage 42 · version 3\nhttps://example.atlassian.net/wiki/spaces/DOC/pages/42/Plan\n⚠ Not shown as Markdown, and lost if this text is written back with page-edit: macro "toc".\n\n## Hola\n\nTexto **fuerte**\n\n[toc]\n\n| A |\n| --- |\n| 1 |\n',
  );
});

test("page-show --body is clean Markdown on stdout (warning on stderr); --raw is the storage", async () => {
  page.body.storage.value = '<p>a</p><blockquote><p>cita</p></blockquote><p><ac:link><ri:user ri:account-id="1"/></ac:link></p>';
  const body = await woi(["page-show", "42", "--body"]);
  assert.equal(body.stdout, "a\n\n> cita\n\n@user\n");
  assert.match(body.stderr, /lost if .*: mentions\./);
  const raw = await woi(["page-show", "42", "--raw"]);
  assert.equal(raw.stdout, `${page.body.storage.value}\n`);
  assert.equal((await woi(["page-show", "42", "--raw", "--body"])).code, 1);
});

const sectioned =
  '<p>Intro</p><h2>Setup</h2><p>Host: db1</p><ac:structured-macro ac:name="toc"/><h2>Deploy</h2><p>Paso <strong>uno</strong> db1</p>';

test("page-show --outline and --section", async () => {
  page.body.storage.value = sectioned;
  const outlined = await woi(["page-show", "42", "--outline"]);
  assert.equal(outlined.stdout, "Setup\nDeploy\n");
  const one = await woi(["page-show", "42", "--section", "deploy", "--body"]);
  assert.equal(one.stdout, "## Deploy\n\nPaso **uno** db1\n");
  assert.equal((await woi(["page-show", "42", "--outline", "--section", "x"])).code, 1);
});

test("page-section replaces one section and leaves the rest of the page as it was", async () => {
  page.body.storage.value = sectioned;
  const { code, stdout } = await woi(["page-section", "42", "Setup"], "Host: **db2**");
  assert.equal(code, 0, stdout);
  const [put] = jiraWrites();
  assert.equal(put.body.body.value, '<p>Intro</p><h2>Setup</h2><p>Host: <strong>db2</strong></p><h2>Deploy</h2><p>Paso <strong>uno</strong> db1</p>');
  assert.equal(put.body.version.message, "issue-tracking: section “Setup” replaced");
  assert.match(stdout, /✓ Page 42: section “Setup” replaced · version 4/);
});

test("page-section --append, --prepend, --delete and --create", async () => {
  const run = async (args, input) => {
    freshState();
    page.body.storage.value = sectioned;
    const result = await woi(["page-section", "42", ...args], input);
    assert.equal(result.code, 0, result.stderr);
    return jiraWrites()[0].body.body.value;
  };
  assert.ok((await run(["Setup", "--append"], "más")).includes('<ac:structured-macro ac:name="toc"/><p>más</p><h2>Deploy</h2>'));
  assert.ok((await run(["Deploy", "--prepend"], "antes")).includes("<h2>Deploy</h2><p>antes</p><p>Paso"));
  assert.equal(await run(["Setup", "--delete"]), "<p>Intro</p><h2>Deploy</h2><p>Paso <strong>uno</strong> db1</p>");
  assert.ok((await run(["Rollback", "--create", "--after", "Setup"], "volver")).includes('ac:name="toc"/><h2>Rollback</h2><p>volver</p><h2>Deploy</h2>'));
  assert.ok((await run(["Notas", "--create"], "fin")).endsWith("db1</p><h2>Notas</h2><p>fin</p>"));
});

test("page-section refuses what would surprise: empty text, duplicate new heading, mixed modes", async () => {
  page.body.storage.value = sectioned;
  assert.match((await woi(["page-section", "42", "Setup"], " \n")).stderr, /empty\. To remove the section use --delete/);
  assert.match((await woi(["page-section", "42", "setup", "--create"], "x")).stderr, /already has a heading "setup"/);
  assert.match((await woi(["page-section", "42", "Setup", "--append", "--delete"])).stderr, /only one of --append, --delete/);
  assert.match((await woi(["page-section", "42", "Setup", "--after", "Deploy"], "x")).stderr, /--after is only for --create/);
  assert.match((await woi(["page-section", "42", "Nada"], "x")).stderr, /No heading "Nada".*\nSetup\nDeploy/);
  assert.deepEqual(jiraWrites(), []);
});

test("page-section --dry-run shows the section before and after", async () => {
  page.body.storage.value = sectioned;
  const { stdout } = await woi(["page-section", "42", "Deploy", "--dry-run"], "Paso dos");
  assert.match(stdout, /\[dry-run\] section now:\n## Deploy\n\nPaso \*\*uno\*\* db1\n\[dry-run\] section after the change:\n## Deploy\n\nPaso dos/);
  assert.deepEqual(jiraWrites(), []);
});

test("page-replace changes one piece of text; ambiguous or split text is explained", async () => {
  page.body.storage.value = sectioned;
  const twice = await woi(["page-replace", "42", "db1", "db2"]);
  assert.equal(twice.code, 1);
  assert.match(twice.stderr, /“db1” appears 2 times:\n  …Host: \[db1\]…\n  …Paso uno \[db1\]…\nUse --all/);
  const inSection = await woi(["page-replace", "42", "db1", "db2", "--section", "Deploy"]);
  assert.equal(inSection.code, 0, inSection.stderr);
  assert.equal(jiraWrites()[0].body.body.value, sectioned.replace("</strong> db1", "</strong> db2"));
  assert.match(inSection.stdout, /1 replacement\(s\) in section “Deploy”/);

  const split = await woi(["page-replace", "42", "Paso uno", "x"]);
  assert.match(split.stderr, /not found\.\n  It is there, but split by formatting/);
  assert.match((await woi(["page-replace", "42", "nada", "x"])).stderr, /“nada” not found\.$/m);
  assert.equal((await woi(["page-replace", "42", "a", "b", "c"])).code, 1);
});

test("a misspelt or foreign option is refused before anything is sent", async () => {
  for (const args of [
    ["comment", "10", "--dryrun"], // typo of --dry-run: must not post for real
    ["check", "10", "1", "--udno"], // typo of --undo: must not tick instead
    ["page-edit", "42", "--yes"], // --yes belongs to page-delete
    ["show", "10", "--project"], // missing value
    ["page-create", "--title", "--dry-run"], // value that is really an option
    ["comment", "10", "--dry-run", "--dry-run"], // repeated
    ["show", "10", "--all=1"], // value on a switch
  ]) {
    const { code, stderr } = await woi(args, "texto");
    assert.equal(code, 1, `${args.join(" ")} should fail`);
    assert.match(stderr, /Unknown option|needs a value|given twice|takes no value/, args.join(" "));
  }
  assert.deepEqual(requests, []);
});

test("unknown options name the ones the command accepts; --name=value works", async () => {
  const { stderr } = await woi(["list", "--stauts", "Done"]);
  assert.match(stderr, /Unknown option --stauts for list\. Options for list: --project, --status, --all, --jql, --limit, --dry-run, --help\./);
  const { code } = await woi(["page-edit", "42", "--title=--Plan--"], "Nuevo");
  assert.equal(code, 0);
  assert.equal(jiraWrites()[0].body.title, "--Plan--");
});

test("the token only goes to an *.atlassian.net site", async () => {
  for (const site of ["evil.example", "x.atlassian.net.evil.example", "x.atlassian.net@evil.example", "x.atlassian.net:8443", "x.atlassian.net/wiki"]) {
    const { code, stderr } = await woi(["show", "10"], undefined, defaultHome, { ATLASSIAN_SITE: site });
    assert.equal(code, 1, site);
    assert.match(stderr, /\(from ATLASSIAN_SITE\) is not an Atlassian Cloud site/, site);
  }
  const ok = await woi(["show", "10"], undefined, defaultHome, { ATLASSIAN_SITE: "https://My-Site.atlassian.net/" });
  assert.equal(ok.code, 0, ok.stderr);
  assert.equal(requests.length, 1); // only the accepted run reached the server
});

test("ISSUE_TRACKING_BASE_URL is refused unless it points to this machine", async () => {
  for (const url of ["https://evil.example", "http://127.0.0.1.evil.example:80", "http://user@127.0.0.1:9", "http://127.0.0.1:9/api", "file:///tmp", "nope"]) {
    const { code, stderr } = await woi(["show", "10"], undefined, defaultHome, { ISSUE_TRACKING_BASE_URL: url });
    assert.equal(code, 1, url);
    assert.match(stderr, /ISSUE_TRACKING_BASE_URL/, url);
  }
  assert.deepEqual(requests, []);
});

test("API errors are reported without a stack trace", async () => {
  const { code, stderr } = await woi(["show", "WOI-99"]);
  assert.equal(code, 1);
  assert.match(stderr, /404 .*Issue does not exist/);
  assert.match(stderr, /issue-tracking whoami/);
  assert.doesNotMatch(stderr, /secret-token/);
});

test("list shows open issues of a project with a JQL search", async () => {
  const { code, stdout } = await woi(["list", "woi"]);
  assert.equal(code, 0);
  const [search] = requests;
  assert.equal(search.body.jql, 'project = "WOI" AND statusCategory != Done ORDER BY key ASC');
  assert.match(stdout, /WOI-10 +In Progress +\[Task\] Fase 1/);
});

test("list follows every page, and --limit stops early with a notice", async () => {
  const all = await woi(["list", "big", "--all"]);
  assert.equal(all.code, 0, all.stderr);
  assert.equal(all.stdout.trim().split("\n").length, 250);
  assert.match(all.stdout, /BIG-250 /);
  assert.deepEqual(requests.map((r) => r.body.nextPageToken), [undefined, "100", "200"]);

  requests = [];
  const some = await woi(["list", "big", "--limit", "120"]);
  assert.equal(some.code, 0, some.stderr);
  const lines = some.stdout.trim().split("\n");
  assert.equal(lines.length, 121);
  assert.match(lines.at(-1), /more issues match: showing the first 120/);
  assert.deepEqual(requests.map((r) => r.body.maxResults), [100, 20]);
});

test("list --jql sends the query as given; it cannot be mixed with the other filters", async () => {
  const { code } = await woi(["list", "--jql", 'assignee = currentUser() AND text ~ "\\"x\\""']);
  assert.equal(code, 0);
  assert.equal(requests[0].body.jql, 'assignee = currentUser() AND text ~ "\\"x\\""');
  const mixed = await woi(["list", "WOI", "--jql", "x = 1", "--all"]);
  assert.equal(mixed.code, 1);
  assert.match(mixed.stderr, /--jql is the whole query: drop WOI, --all/);
  for (const bad of ["0", "-3", "2.5", "x"]) assert.equal((await woi(["list", "--limit", bad])).code, 1, bad);
});

test("list escapes the status and refuses a project that is not a key", async () => {
  const { code, stdout } = await woi(["list", "woi", "--status", 'Esperando "QA" \\ ok', "--dry-run"]);
  assert.equal(code, 0);
  assert.match(stdout, /project = "WOI" AND status = "Esperando \\"QA\\" \\\\ ok" ORDER BY key ASC/);
  for (const args of [["list", 'WOI" OR project = "X'], ["show", "10", "--project", "../x"]]) {
    const bad = await woi(args);
    assert.equal(bad.code, 1);
    assert.match(bad.stderr, /is not a project key/);
  }
  assert.deepEqual(requests, []);
});

test("a rate-limited request is retried, honouring Retry-After", async () => {
  failFirst["POST /rest/api/3/issue/WOI-10/comment"] = [
    { status: 429, headers: { "Retry-After": "0" } },
    { status: 429, headers: { "Retry-After": "0" } },
  ];
  const { code, stdout } = await woi(["comment", "10"], "hola");
  assert.equal(code, 0, stdout);
  assert.equal(requests.filter((r) => r.url.endsWith("/comment")).length, 3);
});

test("after 3 retries the error says so; a 503 on a write is not retried", async () => {
  failFirst["GET /rest/api/3/myself"] = Array(4).fill({ status: 429, headers: { "Retry-After": "0" } });
  const limited = await woi(["whoami"]);
  assert.equal(limited.code, 1);
  assert.match(limited.stderr, /429 Too Many Requests \(after 3 retries\)/);
  assert.equal(requests.length, 4);

  requests = [];
  failFirst["POST /rest/api/3/issue/WOI-10/comment"] = [{ status: 503 }];
  const unavailable = await woi(["comment", "10"], "hola");
  assert.equal(unavailable.code, 1);
  assert.match(unavailable.stderr, /503 Service Unavailable: fake 503/);
  assert.equal(requests.length, 1);
});

test("a request with no answer stops at the time limit", async () => {
  const started = Date.now();
  const { code, stderr } = await woi(["show", "WOI-77"], undefined, defaultHome, { ISSUE_TRACKING_TIMEOUT_MS: "300" });
  assert.equal(code, 1);
  assert.match(stderr, /GET \/rest\/api\/3\/issue\/WOI-77.* → no answer after 0\.3 s\./);
  assert.ok(Date.now() - started < 5000);
});

test("network failures are reported plainly", async () => {
  // A port that was free a moment ago, so nothing listens on it.
  const probe = createServer();
  await new Promise((resolve) => probe.listen(0, "127.0.0.1", resolve));
  const { port } = probe.address();
  await new Promise((resolve) => probe.close(resolve));
  const { code, stderr } = await woi(["whoami"], undefined, defaultHome, { ISSUE_TRACKING_BASE_URL: `http://127.0.0.1:${port}` });
  assert.equal(code, 1);
  assert.match(stderr, /GET \/rest\/api\/3\/myself → network error: .*ECONNREFUSED/);
});

test("full keys work for any project; bare numbers need a project", async () => {
  const home = homeWith({ site: "example.atlassian.net", email: "me@example.com" });
  const bare = await woi(["show", "10"], undefined, home);
  assert.equal(bare.code, 1);
  assert.match(bare.stderr, /needs a project/);
  const flagged = await woi(["show", "10", "--project", "woi"], undefined, home);
  assert.equal(flagged.code, 0, flagged.stderr);
  const full = await woi(["show", "woi-10"], undefined, home);
  assert.equal(full.code, 0, full.stderr);
});

test("doneStatus and resultHeading come from the config", async () => {
  const home = homeWith({
    site: "example.atlassian.net",
    email: "me@example.com",
    defaultProject: "WOI",
    doneStatus: "Hecho",
    resultHeading: "Resultado",
  });
  const { code, stdout } = await woi(["close", "10"], "- listo\n", home);
  assert.equal(code, 0, stdout);
  const [put, transition] = jiraWrites();
  assert.equal(transition.body.transition.id, "41");
  assert.ok(put.body.fields.description.content.some((node) => node.type === "heading" && node.content[0].text === "Resultado"));
  assert.match(stdout, /Status: Hecho/);
});

test("whoami shows the site, the token source (never the token) and the Jira account", async () => {
  const { code, stdout } = await woi(["whoami"]);
  assert.equal(code, 0);
  assert.match(stdout, /Site: +example\.atlassian\.net/);
  assert.match(stdout, /Token: +ATLASSIAN_API_TOKEN \(12 characters\)/);
  assert.match(stdout, /Jira: +Me \(me@example\.com\)/);
  assert.doesNotMatch(stdout, /secret-token/);
});

test("comment takes short text as the argument", async () => {
  const { code } = await woi(["comment", "10", "PR #20 ampliado: sincronización Figma → repo."]);
  assert.equal(code, 0);
  const [post] = jiraWrites();
  assert.equal(post.body.body.content[0].content[0].text, "PR #20 ampliado: sincronización Figma → repo.");
});

test("a missing file name is an error, not a comment", async () => {
  const { code, stderr } = await woi(["comment", "10", "notes.md"]);
  assert.equal(code, 1);
  assert.match(stderr, /File not found: notes\.md/);
  assert.equal(jiraWrites().length, 0);
});
