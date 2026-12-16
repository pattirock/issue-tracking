// Minimal Atlassian Cloud REST client (Jira v3 + Confluence v2) using a classic API token.
//
// Configuration, in this order:
//   settings:   ~/.config/issue-tracking/config.json, overridden by environment variables
//               (ATLASSIAN_SITE, ATLASSIAN_EMAIL, ISSUE_TRACKING_PROJECT, CONFLUENCE_SPACE)
//   API token:  ATLASSIAN_API_TOKEN, or the macOS Keychain item "issue-tracking" for that email
// The token is never printed or written to disk by this script.

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export const configPath = join(homedir(), ".config", "issue-tracking", "config.json");
export const keychainService = "issue-tracking";

// One DNS label + .atlassian.net: no paths, ports, user info or other domains.
const atlassianSite = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.atlassian\.net$/i;

/**
 * ISSUE_TRACKING_BASE_URL exists only for the tests, which run a fake API on this machine.
 * It is refused for any other host, so it can never send the token somewhere else.
 */
function localTestUrl(value) {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`ISSUE_TRACKING_BASE_URL is not a URL: "${value}".`);
  }
  const local = ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname);
  if (!local || !["http:", "https:"].includes(url.protocol) || url.username || url.password || url.pathname !== "/") {
    throw new Error(
      `ISSUE_TRACKING_BASE_URL is only for the tests and must be http://127.0.0.1:PORT (got "${value}"). Unset it.`,
    );
  }
  return url.origin;
}

const maxRetries = 3;

// 429 = rate limited: the request was not processed, so retrying is safe even for writes.
// 503 is retried only for reads, as a write might have gone through.
const isRetryable = (method, status) => status === 429 || (status === 503 && method === "GET");

/** Wait before a retry: the server's Retry-After (seconds, capped at 60), else 1 s, 2 s, 4 s. */
function retryDelay(retryAfter, attempt) {
  const seconds = Number(retryAfter);
  if (retryAfter !== null && Number.isFinite(seconds) && seconds >= 0) return Math.min(seconds, 60) * 1000;
  return 1000 * 2 ** attempt;
}

function readConfigFile() {
  try {
    return JSON.parse(readFileSync(configPath, "utf8"));
  } catch {
    return {};
  }
}

function tokenFromKeychain(email) {
  if (process.platform !== "darwin") return undefined;
  try {
    return execFileSync(
      "security",
      ["find-generic-password", "-s", keychainService, "-a", email, "-w"],
      { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
    ).trim();
  } catch {
    return undefined;
  }
}

export function loadConfig() {
  const file = readConfigFile();
  const site = (process.env.ATLASSIAN_SITE ?? file.site ?? "").replace(/^https?:\/\//, "").replace(/\/+$/, "");
  const email = process.env.ATLASSIAN_EMAIL ?? file.email;
  const defaultProject = process.env.ISSUE_TRACKING_PROJECT ?? file.defaultProject;
  const doneStatus = file.doneStatus ?? "Done";
  const resultHeading = file.resultHeading ?? "Result";
  const defaultSpace = process.env.CONFLUENCE_SPACE ?? file.defaultSpace;
  const defaultIssueType = file.defaultIssueType ?? "Task";
  if (!site || !email) {
    throw new Error(`Missing site or email. Create ${configPath} (see README) or set ATLASSIAN_SITE and ATLASSIAN_EMAIL.`);
  }
  // The token goes to this host in every request, so only an Atlassian Cloud site is accepted.
  if (!atlassianSite.test(site)) {
    const from = process.env.ATLASSIAN_SITE ? "ATLASSIAN_SITE" : configPath;
    throw new Error(`"${site}" (from ${from}) is not an Atlassian Cloud site: expected something like your-site.atlassian.net.`);
  }
  const envToken = process.env.ATLASSIAN_API_TOKEN;
  const token = envToken ?? tokenFromKeychain(email);
  const tokenSource = envToken
    ? `ATLASSIAN_API_TOKEN (${envToken.length} characters)`
    : `macOS Keychain "${keychainService}" / ${email} (${token?.length ?? 0} characters)`;
  if (!token) {
    throw new Error(
      `No API token. Copy it, then store it with:\n  security add-generic-password -s ${keychainService} -a ${email} -w "$(pbpaste)" && pbcopy < /dev/null\n(or set ATLASSIAN_API_TOKEN).`,
    );
  }
  const baseUrl = process.env.ISSUE_TRACKING_BASE_URL
    ? localTestUrl(process.env.ISSUE_TRACKING_BASE_URL)
    : `https://${site}`;
  const timeoutMs = Number(process.env.ISSUE_TRACKING_TIMEOUT_MS ?? (file.timeoutSeconds ?? 30) * 1000);
  if (!(timeoutMs > 0)) throw new Error("timeoutSeconds (or ISSUE_TRACKING_TIMEOUT_MS) must be a positive number.");
  return {
    site, email, token, tokenSource, defaultProject, defaultSpace, defaultIssueType,
    doneStatus, resultHeading, baseUrl, timeoutMs,
  };
}

export function createClient(config = loadConfig()) {
  const auth = `Basic ${Buffer.from(`${config.email}:${config.token}`).toString("base64")}`;

  /**
   * One HTTP call, body included, within the time limit; network failures become readable errors.
   * @returns {Promise<{ status: number, statusText: string, ok: boolean, retryAfter: string | null, text: string }>}
   */
  async function send(method, path, body) {
    try {
      const response = await fetch(`${config.baseUrl}${path}`, {
        method,
        headers: {
          Authorization: auth,
          Accept: "application/json",
          ...(body ? { "Content-Type": "application/json" } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(config.timeoutMs),
      });
      const { status, statusText, ok } = response;
      return { status, statusText, ok, retryAfter: response.headers.get("retry-after"), text: await response.text() };
    } catch (error) {
      const write = method !== "GET";
      if (error.name === "TimeoutError") {
        throw new Error(
          `${method} ${path} → no answer after ${config.timeoutMs / 1000} s.${
            write ? "\n  The change may or may not have been applied: check before running it again." : ""
          }`,
        );
      }
      throw new Error(`${method} ${path} → network error: ${error.cause?.message ?? error.message}`);
    }
  }

  async function request(method, path, body) {
    let response;
    for (let attempt = 0; ; attempt++) {
      response = await send(method, path, body);
      if (!isRetryable(method, response.status) || attempt >= maxRetries) break;
      await new Promise((resolve) => setTimeout(resolve, retryDelay(response.retryAfter, attempt)));
    }
    const { text } = response;
    if (!response.ok) {
      let detail = text;
      try {
        const json = JSON.parse(text);
        detail = [...(json.errorMessages ?? []), ...Object.values(json.errors ?? {}), json.message]
          .filter(Boolean)
          .join("; ") || text;
      } catch {
        // keep raw text
      }
      const hint =
        response.status === 401
          ? "\n  The API token was rejected: check it with `issue-tracking whoami` (see README, step 2)."
          : [403, 404].includes(response.status)
            ? "\n  If it exists, the request may not be authenticated: run `issue-tracking whoami`."
            : "";
      const retried = isRetryable(method, response.status) ? ` (after ${maxRetries} retries)` : "";
      throw new Error(`${method} ${path} → ${response.status} ${response.statusText}${retried}: ${detail.slice(0, 500)}${hint}`);
    }
    return text ? JSON.parse(text) : undefined;
  }

  return {
    config,
    // Jira
    myself: () => request("GET", "/rest/api/3/myself"),
    /** All issues matching `jql`, page by page, up to `limit`. `more` says whether some were left out. */
    search: async (jql, limit = Infinity) => {
      const issues = [];
      let nextPageToken;
      do {
        const page = await request("POST", "/rest/api/3/search/jql", {
          jql,
          maxResults: Math.min(100, limit - issues.length),
          fields: ["summary", "status", "issuetype"],
          ...(nextPageToken ? { nextPageToken } : {}),
        });
        issues.push(...(page.issues ?? []));
        nextPageToken = page.isLast ? undefined : page.nextPageToken;
      } while (nextPageToken && issues.length < limit);
      return { issues: issues.slice(0, limit), more: Boolean(nextPageToken) || issues.length > limit };
    },
    getIssue: (key) => request("GET", `/rest/api/3/issue/${key}?fields=summary,status,description,parent`),
    /** Issue types that can be created in a project: [{ id, name, subtask }]. */
    getIssueTypes: async (project) => {
      const answer = await request("GET", `/rest/api/3/issue/createmeta/${project}/issuetypes?maxResults=200`);
      return answer.issueTypes ?? answer.values ?? [];
    },
    createIssue: (fields) => request("POST", "/rest/api/3/issue", { fields }),
    issueUrl: (key) => `https://${config.site}/browse/${key}`,
    setDescription: (key, adf) => request("PUT", `/rest/api/3/issue/${key}`, { fields: { description: adf } }),
    addComment: (key, adf) => request("POST", `/rest/api/3/issue/${key}/comment`, { body: adf }),
    getTransitions: (key) => request("GET", `/rest/api/3/issue/${key}/transitions`),
    transition: (key, id) => request("POST", `/rest/api/3/issue/${key}/transitions`, { transition: { id } }),
    // Confluence
    getPage: (id) => request("GET", `/wiki/api/v2/pages/${id}?body-format=storage`),
    /** Pages matching a CQL query, following the result cursor up to `limit`. */
    searchPages: async (cql, limit = 25) => {
      const results = [];
      let path = `/wiki/rest/api/search?cql=${encodeURIComponent(cql)}&limit=${Math.min(50, limit)}`;
      while (path && results.length < limit) {
        const page = await request("GET", path);
        results.push(...(page.results ?? []));
        const next = page._links?.next;
        // The cursor link is relative to /wiki; anything else is ignored rather than followed.
        path = typeof next === "string" && next.startsWith("/rest/api/search?") ? `/wiki${next}` : undefined;
      }
      return { results: results.slice(0, limit), more: Boolean(path) || results.length > limit };
    },
    getSpaceByKey: async (key) => {
      const { results } = await request("GET", `/wiki/api/v2/spaces?keys=${encodeURIComponent(key)}`);
      if (!results?.length) throw new Error(`Confluence space "${key}" not found (or not visible to this account).`);
      return results[0];
    },
    createPage: ({ spaceId, parentId, title, storage }) =>
      request("POST", "/wiki/api/v2/pages", {
        spaceId,
        status: "current",
        title,
        ...(parentId ? { parentId } : {}),
        body: { representation: "storage", value: storage },
      }),
    updatePage: (page, storage, message, title = page.title) =>
      request("PUT", `/wiki/api/v2/pages/${page.id}`, {
        id: page.id,
        status: "current",
        title,
        body: { representation: "storage", value: storage },
        version: { number: page.version.number + 1, message },
      }),
    // Moves the page to the space's trash (it can be restored from there).
    deletePage: (id) => request("DELETE", `/wiki/api/v2/pages/${id}`),
    pageUrl: (page) =>
      page?._links?.webui ? `${page._links.base ?? `https://${config.site}/wiki`}${page._links.webui}` : undefined,
  };
}
