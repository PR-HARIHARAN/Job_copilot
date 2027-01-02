const assert = require("node:assert/strict");
const test = require("node:test");
const { renderToStaticMarkup } = require("react-dom/server");

const load = require("./load-ts.cjs");

const settings = load("../lib/search-settings.ts");
const { changedConnection, connectionReady, preferenceFields, commitChips } = settings;
const { ConnectionCheck, ResendSender } = load("../components/ConnectionControls.tsx", {
  "@/lib/search-settings": settings, "@/components/ui/wave-bars": {},
});
const plain = obj => JSON.parse(JSON.stringify(obj));

test("Save includes both pending fields without Enter and keeps the original edit state for retry", () => {
  const roles = { items: ["Developer"], draft: " Engineer,developer, Designer , engineer " };
  const locations = { items: [], draft: " Remote,  ,Bangalore" };
  const fields = preferenceFields(roles, locations, 0, " 25,000/month  ");
  assert.deepEqual(plain(fields), {
    target_roles: ["Developer", "Engineer", "Designer"],
    preferred_locations: ["Remote", "Bangalore"],
    years_experience: 0,
    min_compensation: "25,000/month",
  });
  assert.deepEqual(roles.items, ["Developer"]);
  assert.equal(locations.draft, " Remote,  ,Bangalore");
  assert.deepEqual(plain(commitChips(roles)), plain(fields.target_roles));
});

test("invalid fields never produce an empty or malformed save payload", () => {
  const empty = { items: [], draft: " , " };
  assert.throws(() => preferenceFields(empty, empty, 0, ""), /target role/);
  assert.throws(() => preferenceFields({ ...empty, draft: "Designer" }, empty, 2.5, ""), /whole number/);
});

const saved = {
  keys: { groq_api_key: { configured: true }, upstash_vector_rest_token: { configured: true },
    resend_api_key: { configured: true }, s3_access_key_id: { configured: true } },
  upstash_vector_rest_url: "https://example.upstash.io",
  groq_model: "existing", email_provider: "smtp", from_email: "Team <hello@example.org>",
  s3_endpoint_url: "https://example.org", s3_bucket: "bucket", s3_region: "us-east-1",
};

test("testing or updating one provider cannot send another provider's keys or blank replacements", () => {
  const draft = { groq_api_key: "  ", groq_model: " new-model ", tavily_api_key: " tvly-example " };
  assert.deepEqual(plain(changedConnection("groq", saved, draft)), { groq_model: "new-model" });
  assert.deepEqual(plain(changedConnection("tavily", saved, draft)), { tavily_api_key: "tvly-example" });
  assert.deepEqual(plain(changedConnection("groq", saved, { groq_model: "existing" })), {});
  assert.ok(connectionReady("groq", saved, draft));
});

test("incomplete Upstash and S3 settings are kept out of the save flow", () => {
  assert.ok(connectionReady("upstash", saved));
  assert.equal(connectionReady("upstash", saved, { upstash_vector_rest_url: " " }), false);
  assert.equal(connectionReady("s3", saved), false);
  assert.ok(connectionReady("s3", saved, { s3_secret_access_key: "replacement" }));
  assert.deepEqual(plain(changedConnection("s3", saved, { s3_region: "" })), { s3_region: "auto" });
});

test("resetting a custom sender tests the new default rather than the previously stored sender", () => {
  const changes = changedConnection("resend", saved, { from_email: "", smtp_email: "other@example.org" });
  assert.deepEqual(plain(changes), { email_provider: "resend", from_email: "JobCopilot <onboarding@resend.dev>" });
  assert.ok(connectionReady("resend", saved, changes));
  const html = renderToStaticMarkup(ResendSender({ email: "owner@example.org", value: "", onChange() {} }));
  assert.match(html, /owner@example.org/);
  assert.match(html, /<details>.*Custom sender \(optional\)/);
});

test("both connection screens expose Resend test side effects and announce failures", () => {
  const html = renderToStaticMarkup(ConnectionCheck({
    resend: true, testing: false, disabled: false, onTest() {},
    result: { ok: false, message: "Unverified domain" },
  }));
  assert.match(html, /may send a test email/);
  assert.match(html, /role="alert".*Unverified domain/);
});
