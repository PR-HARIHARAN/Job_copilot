const assert = require("node:assert/strict");
const test = require("node:test");
const { renderToStaticMarkup } = require("react-dom/server");

const load = require("./load-ts.cjs");

function storage() {
  const data = new Map();
  return {
    data,
    setItem: (key, value) => data.set(key, value),
    getItem: key => data.get(key) ?? null,
    removeItem: key => data.delete(key),
  };
}

const settings = load("../lib/search-settings.ts");
const localStorage = storage();
const setup = load("../lib/setup.ts", { "./search-settings": settings }, { localStorage });

test("resuming setup is account scoped and limited to valid steps for a saved profile", () => {
  assert.equal(setup.rememberStep("alice", 6), true);
  assert.equal(setup.resumeStep("alice", true), 6);
  assert.equal(setup.resumeStep("alice", false), 1);
  assert.equal(setup.resumeStep("bob", true), 1);
  assert.deepEqual([...localStorage.data.values()], ["6"]);
  setup.rememberStep("alice", null);
  assert.equal(localStorage.data.size, 0);
  for (const bad of [0, 1.5, 10, "wrong"]) {
    localStorage.setItem("jobcopilot:setup:alice", bad);
    assert.equal(setup.resumeStep("alice", true), 1);
  }
  const blocked = load("../lib/setup.ts", { "./search-settings": settings });
  assert.equal(blocked.rememberStep("alice", 7), false);
  assert.equal(blocked.resumeStep("alice", true), 1);
});

test("revisiting setup never overwrites completion or resume data when saving preferences", () => {
  const previous = { onboarding_completed: true, resume_text: "keep", target_roles: ["Old role"] };
  const patch = setup.profileUpdate("alice", "alice@example.org",
    { items: ["Developer"], draft: "developer, Analyst" },
    { items: [], draft: "Remote" }, 2, " 50k ");
  const result = { ...previous, ...patch };
  assert.ok(!("onboarding_completed" in patch));
  assert.equal(result.onboarding_completed, true);
  assert.equal(result.resume_text, "keep");
  assert.deepEqual([...result.target_roles], ["Developer", "Analyst"]);
  assert.deepEqual([...result.preferred_locations], ["Remote"]);
  assert.equal(result.min_compensation, "50k");
});

test("a failed story save leaves the same draft available to retry and blocks a title-only save", async () => {
  const draft = Object.freeze({ title: "  Reliability  ", category: "failure", content: "  Retried after timeout. " });
  const requests = [];
  const save = async body => {
    requests.push({ ...body });
    if (requests.length === 1) throw new Error("Network timeout");
  };
  await assert.rejects(setup.saveStoryDraft(draft, save), /Network timeout/);
  assert.equal(setup.hasStoryDraft(draft), true);
  await setup.saveStoryDraft(draft, save);
  assert.deepEqual(requests[0], { title: "Reliability", category: "failure", content: "Retried after timeout." });
  assert.deepEqual(requests[0], requests[1]);
  const titleOnly = { ...draft, content: " " };
  assert.ok(setup.hasStoryDraft(titleOnly));
  await assert.rejects(setup.saveStoryDraft(titleOnly, save), /description/);
  assert.equal(requests.length, 2);
  assert.equal(setup.hasStoryDraft({ title: "", content: " " }), false);
});

test("a resumed provider step can test saved credentials and only submits that provider's edits", () => {
  const saved = { keys: { upstash_vector_rest_token: { configured: true } },
    upstash_vector_rest_url: "https://example.upstash.io" };
  assert.equal(setup.setupConnection(6, null), null);
  const unchanged = setup.setupConnection(6, saved, { upstash_vector_rest_token: "", groq_api_key: "other" });
  assert.equal(unchanged.provider, "upstash");
  assert.ok(unchanged.ready && unchanged.saved);
  assert.deepEqual({ ...unchanged.changes }, {});
  const incomplete = setup.setupConnection(8, saved, { s3_access_key_id: "example" });
  assert.equal(incomplete.ready, false);
  const edited = setup.setupConnection(4, saved, { tavily_api_key: " example ", s3_secret_access_key: "unrelated" });
  assert.equal(edited.ready, true);
  assert.deepEqual({ ...edited.changes }, { tavily_api_key: "example" });
});

function github({ failExchange = false, noBackend = false, linked = false } = {}) {
  const calls = [];
  const origin = "https://example.org";
  const sessionStorage = storage();
  const location = { origin, assign: url => calls.push(["assign", url]), replace: url => calls.push(["replace", url]) };
  const history = { replaceState: (_, __, url) => calls.push(["scrub", url]) };
  const api = {
    async getGitHubOAuthUrl(uri) {
      if (noBackend) throw new Error("OAuth keys are not configured");
      assert.equal(uri, origin + "/knowledge");
      return { url: "https://github.com/login/oauth/authorize?state=nonce" };
    },
    async completeGitHubOAuth(...args) {
      calls.push(["exchange", ...args]);
      if (failExchange) throw new Error("expired");
    },
  };
  const auth = {
    getUser: async () => ({ data: { user: { identities: linked ? [{ provider: "github" }] : [] } } }),
    linkIdentity: async params => { calls.push(["link", params]); return {}; },
    signInWithOAuth: async params => { calls.push(["signin", params]); return {}; },
  };
  const connection = load("../lib/githubConnection.ts", { "./api": api, "./supabase": { supabase: { auth } } },
    { window: { location, history }, sessionStorage });
  return { ...connection, calls, location, sessionStorage };
}

test("GitHub setup redeems the code once for the initiating account before the onboarding redirect", async () => {
  const client = github();
  await client.connectGitHub("alice");
  assert.deepEqual([...client.sessionStorage.data.values()], ["alice"]);
  client.location.search = "?state=nonce&code=once";
  assert.equal(client.setupGitHubCallback("bob"), null);
  await client.setupGitHubCallback("alice");
  assert.equal(client.setupGitHubCallback("alice"), null);
  assert.deepEqual(client.calls.slice(1), [
    ["scrub", "/knowledge"],
    ["exchange", "once", "nonce", "https://example.org/knowledge"],
    ["replace", "/onboarding?github=return"],
  ]);
  assert.equal(client.sessionStorage.data.size, 0);
});

test("cancellation, exchange errors and ordinary Knowledge callbacks have distinct outcomes", async () => {
  const client = github({ failExchange: true });
  await client.connectGitHub("alice");
  client.location.search = "?state=nonce&error=access_denied";
  await client.setupGitHubCallback("alice");
  assert.deepEqual(client.calls.at(-1), ["replace", "/onboarding?github=cancelled"]);
  assert.ok(!client.calls.some(([name]) => name === "exchange"));
  await client.connectGitHub("alice");
  client.location.search = "?code=expired&state=nonce";
  await client.setupGitHubCallback("alice");
  assert.deepEqual(client.calls.at(-1), ["replace", "/onboarding?github=failed"]);
  await client.connectGitHub();
  assert.equal(client.setupGitHubCallback("alice"), null);
});

test("Supabase auth fallback preserves the return route and asks for public GitHub access", async () => {
  for (const linked of [true, false]) {
    const client = github({ linked, noBackend: true });
    await client.connectGitHub("alice");
    const [action, params] = client.calls[0];
    assert.equal(action, linked ? "signin" : "link");
    assert.equal(params.provider, "github");
    assert.equal(params.options.scopes, "read:user");
    const callback = new URL(params.options.redirectTo);
    assert.equal(callback.pathname, "/auth/callback");
    assert.equal(callback.searchParams.get("next"), "/onboarding?github=return");
  }
});

test("repository access failures offer reconnection, rate limits only offer retry and unknown counts stay unknown", () => {
  const { GitHubLoadStatus, GitHubProfilePreview } = load("../components/GitHubPreview.tsx", { "next/image": { default: () => null } });
  const { needsGitHubReconnect } = github();
  const status = error => renderToStaticMarkup(GitHubLoadStatus({ loading: false, error, reconnect: needsGitHubReconnect(error) }));
  for (const error of ["GitHub did not authorize repository access. Reconnect GitHub.", "Could not load GitHub repositories (HTTP 403)."]) {
    const html = status(error);
    assert.match(html, /role="alert"/);
    assert.match(html, />Reconnect GitHub<\/button>/);
    assert.match(html, />Retry<\/button>/);
  }
  const throttled = status("GitHub is temporarily limiting repository requests. Try again later.");
  assert.doesNotMatch(throttled, /Reconnect GitHub/);
  assert.match(throttled, />Retry<\/button>/);
  const profile = repoCount => renderToStaticMarkup(GitHubProfilePreview({ username: "alice", repoCount }));
  assert.doesNotMatch(profile(undefined), /0 repositories/);
  assert.match(profile(0), /0 repositories/);
  assert.match(profile(1), /1 repository /);
});
