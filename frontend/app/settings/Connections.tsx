"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { ConnectionCheck, ResendSender } from "@/components/ConnectionControls";
import {
  getUserKeys, saveUserKeys, testUserKey,
  type KeyTestResponse, type UserKeysStatus, type UserKeysUpdatePayload,
} from "@/lib/api";
import {
  changedConnection, connectionFields, connectionReady, type ConnectionField, type Provider,
} from "@/lib/search-settings";

const labels: Record<ConnectionField, string> = {
  groq_api_key: "Groq API key",
  groq_model: "Default AI model",
  tavily_api_key: "Tavily API key",
  voyage_api_key: "Voyage API key",
  apify_api_token: "Apify token",
  upstash_vector_rest_token: "Upstash REST token",
  upstash_vector_rest_url: "Upstash Vector REST URL",
  resend_api_key: "Resend API key",
  from_email: "Custom sender",
  smtp_app_password: "Gmail app password",
  smtp_email: "Gmail address",
  s3_access_key_id: "S3 access key ID",
  s3_secret_access_key: "S3 secret access key",
  s3_endpoint_url: "Endpoint URL",
  s3_bucket: "Bucket",
  s3_region: "Region (optional)",
};

const providers = [
  ["groq", "Groq", "Language model"],
  ["apify", "Apify", "Social job discovery"],
  ["tavily", "Tavily", "Web search"],
  ["voyage", "Voyage", "Embeddings"],
  ["upstash", "Upstash", "Vector storage"],
  ["email", "Daily email alerts", "Email delivery"],
  ["s3", "S3 storage", "Resume files"],
] as const;

type Group = typeof providers[number][0];
type Props = {
  group: Group;
  name: string;
  description: string;
  keys: UserKeysStatus;
  email: string;
  disabled: boolean;
  onSave: (changes: UserKeysUpdatePayload) => Promise<void>;
};

function ConnectionCard({ group, name, description, keys, email, disabled, onSave }: Props) {
  const [draft, setDraft] = useState<UserKeysUpdatePayload>({});
  const [result, setResult] = useState<KeyTestResponse>();
  const [busy, setBusy] = useState<"test" | "save" | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const provider: Provider = group === "email" ? draft.email_provider ?? keys.email_provider : group;
  const { secrets, settings } = connectionFields[provider];
  const changes = changedConnection(provider, keys, draft);
  const edited = Object.keys(changes).length > 0;
  const hasEmailEdits = group === "email" && Object.keys(changes).some(field => field !== "email_provider");
  const configured = connectionReady(provider, keys);
  const ready = connectionReady(provider, keys, draft);
  const needsTest = (provider === "upstash" && result?.ok !== true) || result?.ok === false;
  const state = edited ? "Unsaved" : configured ? "Saved" : "Not set up";

  function update(patch: UserKeysUpdatePayload) {
    setDraft(prev => ({ ...prev, ...patch }));
    setError("");
    setNotice("");
    setResult(undefined);
  }

  async function test() {
    if (provider === "smtp" || busy || disabled || !ready) return;
    setBusy("test");
    setError("");
    setNotice("");
    setResult(undefined);
    try {
      setResult(await testUserKey({ ...changes, provider }));
    } catch (cause) {
      setResult({ ok: false, provider, message: cause instanceof Error ? cause.message : "Could not test this connection. Try again." });
    } finally {
      setBusy(null);
    }
  }

  async function save() {
    if (busy || disabled || !ready || needsTest || !edited) return;
    setBusy("save");
    setError("");
    try {
      await onSave(changes);
      setDraft({});
      setNotice(`${name} saved`);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not save this connection. Try again.");
    } finally {
      setBusy(null);
    }
  }

  return (
    <details className="preference-card">
      <summary className="cursor-pointer text-sm font-semibold">
        {name}
        <span className="ml-2 text-xs font-normal text-originSubtle">
          {group === "email" ? (provider === "resend" ? "Resend" : "Gmail SMTP") : description}
        </span>
        <span className={`ml-2 text-xs ${edited ? "text-originWarn" : "text-originSubtle"}`}>{state}</span>
        {result && <span className={`ml-2 text-xs ${result.ok ? "text-originSuccess" : "text-originDanger"}`}>
          {result.ok ? "Verified" : "Check failed"}
        </span>}
      </summary>
      <fieldset disabled={disabled || busy !== null} className="mt-4 min-w-0">
        {group === "email" && (
          <div className="preference-row">
            <label htmlFor="email-provider">Email provider</label>
            <div>
              <select id="email-provider" value={provider} disabled={hasEmailEdits} onChange={e => {
                update({ email_provider: e.target.value === "smtp" ? "smtp" : "resend" });
              }}>
                <option value="resend">Resend</option>
                <option value="smtp">Gmail SMTP</option>
              </select>
              {hasEmailEdits && <p className="mt-2 text-xs text-originSubtle">Save or discard changes before switching providers.</p>}
            </div>
          </div>
        )}
        {secrets.map(field => (
          <div className="preference-row" key={field}>
            <label htmlFor={field}>{labels[field]}</label>
            <input id={field} type="password" autoComplete="off" maxLength={512}
              value={draft[field] ?? ""} onChange={e => update({ [field]: e.target.value })}
              placeholder={keys.keys[field]?.configured ? "Saved · enter a replacement" : "Enter credential"} />
          </div>
        ))}
        {settings.map(field => field === "from_email" ? (
          <ResendSender key={field} value={draft[field] ?? keys[field]} email={email}
            onChange={value => update({ from_email: value })} />
        ) : (
          <div className="preference-row" key={field}>
            <label htmlFor={field}>{labels[field]}</label>
            <input id={field} type={field === "smtp_email" ? "email" : "text"}
              list={field === "groq_model" && result?.models ? "available-models" : undefined}
              value={draft[field] ?? keys[field] ?? ""}
              onChange={e => update({ [field]: e.target.value })} />
            {field === "groq_model" && result?.models && (
              <datalist id="available-models">
                {result.models.map(model => <option key={model.id} value={model.id}>{model.label}</option>)}
              </datalist>
            )}
          </div>
        ))}
        <div className="mt-4 space-y-3">
          {provider !== "smtp" && <ConnectionCheck resend={provider === "resend"} testing={busy === "test"}
            disabled={!ready || disabled || !!busy} onTest={() => void test()} result={result} />}
          {edited && !ready && <p className="text-xs text-originWarn">Complete the required fields before saving.</p>}
          {edited && ready && needsTest && <p className="text-xs text-originWarn">Test this connection successfully before saving.</p>}
          {error && <p className="chat-error" role="alert">{error}</p>}
          {notice && <p className="panel-notice" role="status">{notice}</p>}
          <div className="flex flex-wrap gap-2">
            <button type="button" className="dark-button" disabled={!edited || !ready || needsTest}
              onClick={() => void save()}>{busy === "save" ? "Saving…" : `Save ${name}`}</button>
            {edited && <button type="button" className="subtle-button" onClick={() => {
              setDraft({});
              setResult(undefined);
              setError("");
              setNotice("");
            }}>Discard changes</button>}
          </div>
        </div>
      </fieldset>
    </details>
  );
}

export function Connections({ email }: { email: string }) {
  const [keys, setKeys] = useState<UserKeysStatus>();
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let active = true;
    setError("");
    getUserKeys().then(data => {
      if (active) setKeys(data);
    }).catch(() => {
      if (active) setError("Could not load your connections.");
    });
    return () => { active = false; };
  }, [retry]);

  async function save(changes: UserKeysUpdatePayload) {
    setSaving(true);
    try {
      setKeys(await saveUserKeys(changes));
    } finally {
      setSaving(false);
    }
  }

  if (error) return <p className="chat-error" role="alert">{error}
    <button type="button" onClick={() => setRetry(n => n + 1)}>Retry</button></p>;
  if (!keys) return <p className="panel-intro" role="status">Loading connections…</p>;
  return <>
    <div className="mb-4 flex max-w-[760px] flex-wrap items-center justify-between gap-2">
      <p className="panel-intro">Blank credential fields keep your saved keys.</p>
      <Link href="/onboarding" className="subtle-button">Review setup</Link>
    </div>
    {providers.map(([group, name, description]) => (
      <ConnectionCard key={group} group={group} name={name} description={description}
        keys={keys} email={email} disabled={saving} onSave={save} />
    ))}
  </>;
}
