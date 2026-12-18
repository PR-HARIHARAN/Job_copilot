"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { Play, Save, Sparkles, CheckCircle2, XCircle, Loader2, ShieldCheck, Plus, X, MapPin, Briefcase, KeyRound, Mail, Clock, Trash2, HardDrive } from "lucide-react";
import { Button, SegmentedControl, Switch } from "glisse";
import { WaveBars, type WaveBarsAnimation } from "@/components/ui/wave-bars";
import { supabase, type DigestLog } from "@/lib/supabase";
import {
  cancelWorkflowRun,
  clearUserKey,
  fetchGroqModels,
  getUserKeys,
  listWorkflowRuns,
  resumeWorkflowRunStream,
  saveUserKeys,
  streamPipelineRun,
  testUserKey,
  type GroqModelOption,
  type PipelineEvent,
  type UserKeysStatus,
} from "@/lib/api";

function mapPipelineStepToWave(events: PipelineEvent[]): WaveBarsAnimation {
  const step = events[events.length - 1]?.step;
  if (step === "plan") return "plan";
  if (step === "discover") return "search";
  if (step === "extract") return "read";
  if (step === "filter") return "reason";
  if (step === "analyze") return "write";
  if (step === "email") return "ping";
  return "process";
}

export default function SettingsPage() {
  const [roles, setRoles] = useState<string[]>([]);
  const [roleDraft, setRoleDraft] = useState("");
  const [locations, setLocations] = useState<string[]>([]);
  const [locationDraft, setLocationDraft] = useState("");
  const [yearsExp, setYearsExp] = useState(0);
  const [minComp, setMinComp] = useState("");
  const [logs, setLogs] = useState<DigestLog[]>([]);
  const [saving, setSaving] = useState(false);
  const [savedNotice, setSavedNotice] = useState(false);

  // BYOK Encrypted User API Keys
  const [keyStatus, setKeyStatus] = useState<UserKeysStatus | null>(null);
  const [groqKey, setGroqKey] = useState("");
  const [groqModel, setGroqModel] = useState("openai/gpt-oss-120b");
  const [groqModels, setGroqModels] = useState<GroqModelOption[]>([]);
  const [loadingGroqModels, setLoadingGroqModels] = useState(false);
  const [tavilyKey, setTavilyKey] = useState("");
  const [voyageKey, setVoyageKey] = useState("");
  const [apifyToken, setApifyToken] = useState("");
  const [upstashUrl, setUpstashUrl] = useState("");
  const [upstashToken, setUpstashToken] = useState("");
  const [emailProvider, setEmailProvider] = useState<"smtp" | "resend">("smtp");
  const [smtpEmail, setSmtpEmail] = useState("");
  const [smtpAppPassword, setSmtpAppPassword] = useState("");
  const [resendKey, setResendKey] = useState("");
  const [fromEmail, setFromEmail] = useState("");
  const [s3EndpointUrl, setS3EndpointUrl] = useState("");
  const [s3Bucket, setS3Bucket] = useState("");
  const [s3Region, setS3Region] = useState("");
  const [s3AccessKeyId, setS3AccessKeyId] = useState("");
  const [s3SecretAccessKey, setS3SecretAccessKey] = useState("");
  const [testingResend, setTestingResend] = useState(false);
  const [resendTestNotice, setResendTestNotice] = useState<{ ok: boolean; message: string } | null>(null);
  const [testingS3, setTestingS3] = useState(false);
  const [s3TestNotice, setS3TestNotice] = useState<{ ok: boolean; message: string } | null>(null);
  const [savingKeys, setSavingKeys] = useState(false);
  const [savedKeysNotice, setSavedKeysNotice] = useState<string | null>(null);
  const [keysError, setKeysError] = useState<string | null>(null);
  const [running, setRunning] = useState(false);
  const [activeRunId, setActiveRunId] = useState<string | null>(null);
  const [channels, setChannels] = useState<string[]>(["tavily", "linkedin", "x"]);
  const [streamEvents, setStreamEvents] = useState<PipelineEvent[]>([]);
  const [jobTypes, setJobTypes] = useState<string[]>(["Full-time", "Internship"]);
  const [workplaceTypes, setWorkplaceTypes] = useState<string[]>(["Remote", "Hybrid", "On-site"]);
  const [noticePeriod, setNoticePeriod] = useState<string>("Immediately");
  const [companySizes, setCompanySizes] = useState<string[]>(["Startup", "Small"]);
  const [settingsTab, setSettingsTab] = useState<"search" | "discovery" | "keys">("search");
  const streamContainerRef = useRef<HTMLDivElement>(null);
  const reconnectingRef = useRef(false);

  async function load() {
    const { data: userResp } = await supabase.auth.getUser();
    if (!userResp.user) return;

    const { data: profile } = await supabase
      .from("user_profiles")
      .select("*")
      .eq("user_id", userResp.user.id)
      .single();

    if (profile) {
      setRoles(profile.target_roles || []);
      setLocations(profile.preferred_locations || []);
      setYearsExp(profile.years_experience || 0);
      setMinComp(profile.min_compensation || "");
    }

    try {
      const ks = await getUserKeys();
      setKeyStatus(ks);
      setGroqModel(ks.groq_model || "openai/gpt-oss-120b");
      setUpstashUrl(ks.upstash_vector_rest_url || "");
      setEmailProvider(ks.email_provider || "smtp");
      setSmtpEmail(ks.smtp_email || "");
      setFromEmail(ks.from_email || "");
      setS3EndpointUrl(ks.s3_endpoint_url || "");
      setS3Bucket(ks.s3_bucket || "");
      setS3Region(ks.s3_region || "");
      if (ks.keys.groq_api_key.configured) {
        fetchGroqModels()
          .then((res) => setGroqModels(res.models || []))
          .catch(() => {});
      }
    } catch {
      // ignore if user_api_keys migration hasn't run yet
    }

    const { data: logRows } = await supabase
      .from("digest_logs")
      .select("*")
      .order("sent_at", { ascending: false })
      .limit(15);
    setLogs((logRows as DigestLog[]) || []);

    if (!reconnectingRef.current && !running) {
      try {
        const runs = await listWorkflowRuns("daily_pipeline");
        const liveRun = runs.find((r) => r.status === "queued" || r.status === "running");
        if (liveRun) {
          reconnectingRef.current = true;
          setActiveRunId(liveRun.id);
          setRunning(true);
          setStreamEvents([]);
          try {
            await resumeWorkflowRunStream<PipelineEvent>(liveRun.id, (evt) => {
              if (evt.run_id) setActiveRunId(evt.run_id);
              setStreamEvents((prev) => [...prev, evt]);
            });
          } finally {
            setRunning(false);
            setActiveRunId(null);
            reconnectingRef.current = false;
          }
        }
      } catch {
        // ignore active-run polling errors when unmigrated
      }
    }
  }

  async function handleSaveKeys(e: React.FormEvent) {
    e.preventDefault();
    setSavingKeys(true);
    setKeysError(null);
    setSavedKeysNotice(null);
    try {
      const updated = await saveUserKeys({
        groq_api_key: groqKey || undefined,
        groq_model: groqModel || undefined,
        tavily_api_key: tavilyKey || undefined,
        voyage_api_key: voyageKey || undefined,
        apify_api_token: apifyToken || undefined,
        upstash_vector_rest_url: upstashUrl,
        upstash_vector_rest_token: upstashToken || undefined,
        email_provider: emailProvider,
        smtp_email: smtpEmail,
        smtp_app_password: smtpAppPassword || undefined,
        resend_api_key: resendKey || undefined,
        from_email: fromEmail,
        s3_endpoint_url: s3EndpointUrl,
        s3_bucket: s3Bucket,
        s3_region: s3Region,
        s3_access_key_id: s3AccessKeyId || undefined,
        s3_secret_access_key: s3SecretAccessKey || undefined,
      });
      setKeyStatus(updated);
      setUpstashUrl(updated.upstash_vector_rest_url || "");
      setS3EndpointUrl(updated.s3_endpoint_url || "");
      setS3Bucket(updated.s3_bucket || "");
      setS3Region(updated.s3_region || "");
      setGroqKey("");
      setTavilyKey("");
      setVoyageKey("");
      setApifyToken("");
      setUpstashToken("");
      setSmtpAppPassword("");
      setResendKey("");
      setS3AccessKeyId("");
      setS3SecretAccessKey("");
      setSavedKeysNotice("API keys encrypted and saved to your vault!");
      setTimeout(() => setSavedKeysNotice(null), 3500);
    } catch (err) {
      setKeysError((err as Error).message);
    } finally {
      setSavingKeys(false);
    }
  }

  async function handleClearKey(keyName: string) {
    setKeysError(null);
    try {
      const updated = await clearUserKey(keyName);
      setKeyStatus(updated);
      if (!updated.s3_endpoint_url) setS3EndpointUrl("");
      if (!updated.s3_bucket) setS3Bucket("");
      if (!updated.s3_region) setS3Region("");
    } catch (err) {
      setKeysError((err as Error).message);
    }
  }

  async function handleTestResend() {
    setTestingResend(true);
    setResendTestNotice(null);
    try {
      const { data } = await supabase.auth.getUser();
      const res = await testUserKey({
        provider: "resend",
        resend_api_key: resendKey.trim() || undefined,
        from_email: fromEmail.trim() || undefined,
        test_to_email: data.user?.email || undefined,
      });
      setResendTestNotice({ ok: res.ok, message: res.message });
    } catch (err) {
      setResendTestNotice({ ok: false, message: (err as Error).message });
    } finally {
      setTestingResend(false);
    }
  }

  async function handleTestS3() {
    setTestingS3(true);
    setS3TestNotice(null);
    try {
      const res = await testUserKey({
        provider: "s3",
        s3_endpoint_url: s3EndpointUrl.trim() || undefined,
        s3_bucket: s3Bucket.trim() || undefined,
        s3_region: s3Region.trim() || undefined,
        s3_access_key_id: s3AccessKeyId.trim() || undefined,
        s3_secret_access_key: s3SecretAccessKey.trim() || undefined,
      });
      setS3TestNotice({ ok: res.ok, message: res.message });
    } catch (err) {
      setS3TestNotice({ ok: false, message: (err as Error).message });
    } finally {
      setTestingS3(false);
    }
  }

  useEffect(() => {
    load();
  }, []);

  function addRole(raw?: string) {
    const src = raw ?? roleDraft;
    const items = src
      .split(",")
      .map((s) => s.trim())
      .filter((s) => s && !roles.includes(s));
    if (items.length) setRoles((prev) => [...prev, ...items]);
    setRoleDraft("");
  }

  function addLocation(raw?: string) {
    const src = raw ?? locationDraft;
    const items = src
      .split(",")
      .map((s) => s.trim())
      .filter((s) => s && !locations.includes(s));
    if (items.length) setLocations((prev) => [...prev, ...items]);
    setLocationDraft("");
  }

  async function handleSave() {
    setSaving(true);
    const pendingRoles = roleDraft
      .split(",")
      .map((s) => s.trim())
      .filter((s) => s && !roles.includes(s));
    const finalRoles = [...roles, ...pendingRoles];

    const pendingLocs = locationDraft
      .split(",")
      .map((s) => s.trim())
      .filter((s) => s && !locations.includes(s));
    const finalLocs = [...locations, ...pendingLocs];

    if (pendingRoles.length) {
      setRoles(finalRoles);
      setRoleDraft("");
    }
    if (pendingLocs.length) {
      setLocations(finalLocs);
      setLocationDraft("");
    }

    const { data: userResp } = await supabase.auth.getUser();
    if (userResp.user) {
      await supabase.from("user_profiles").upsert({
        user_id: userResp.user.id,
        email: userResp.user.email || "",
        target_roles: finalRoles,
        preferred_locations: finalLocs,
        years_experience: Number(yearsExp) || 0,
        min_compensation: minComp,
        email_hour_utc: keyStatus?.permanent_digest_hour_utc ?? 3,
        onboarding_completed: true,
        updated_at: new Date().toISOString(),
      });
      setSavedNotice(true);
      setTimeout(() => setSavedNotice(false), 2000);
    }
    setSaving(false);
  }

  useEffect(() => {
    if (streamContainerRef.current) {
      streamContainerRef.current.scrollTop = streamContainerRef.current.scrollHeight;
    }
  }, [streamEvents]);

  async function handleRunScraper() {
    if (channels.length === 0) return;
    setSettingsTab("discovery");
    setRunning(true);
    setActiveRunId(null);
    setStreamEvents([]);
    try {
      await streamPipelineRun((evt) => {
        if (evt.run_id) setActiveRunId(evt.run_id);
        setStreamEvents((prev) => [...prev, evt]);
      }, channels);
      await load();
    } catch (err) {
      setStreamEvents((prev) => [
        ...prev,
        { step: "error", status: "error", message: (err as Error).message },
      ]);
    } finally {
      setRunning(false);
      setActiveRunId(null);
    }
  }

  async function handleCancelRun() {
    if (!activeRunId) return;
    await cancelWorkflowRun(activeRunId).catch(() => {});
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#2b2835] pb-4">
        <div className="flex flex-wrap items-center gap-3">
          <h1 className="text-2xl font-bold tracking-tight text-[#f5f3fa] sm:text-3xl">
            Your search
          </h1>
          <span className="inline-flex items-center gap-1.5 rounded-full border border-[#344637] bg-[#1a2920] px-3 py-1 text-xs font-semibold text-[#9fe6bc]">
            <span className="h-2 w-2 rounded-full bg-[#9fe6bc]" />
            Actively looking
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {running && activeRunId && (
            <button
              type="button"
              onClick={handleCancelRun}
              className="inline-flex items-center gap-1.5 rounded-full border border-[#5d2d37] bg-[#2a1a1f] px-4 py-2 text-xs font-semibold text-[#ffb4be]"
            >
              <XCircle className="h-3.5 w-3.5" />
              Cancel
            </button>
          )}
          <button
            onClick={handleRunScraper}
            disabled={running || channels.length === 0}
            className="inline-flex items-center gap-2 rounded-full bg-[#c7f322] px-5 py-2 text-xs font-bold text-[#151515] hover:bg-[#dcff63] disabled:opacity-50"
          >
            <Play className="h-3.5 w-3.5 fill-current" />
            {running ? "Streaming Agent..." : "Run Scraper Now"}
          </button>
          <Link
            href="/copilot"
            aria-label="Back to Chat"
            className="inline-flex h-8 w-8 items-center justify-center rounded-full border border-[#363244] bg-[#211f2a] text-[#a9a6b5] hover:text-white"
          >
            <X className="h-4 w-4" />
          </Link>
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="inline-flex rounded-full border border-white/10 bg-[#121218] p-0.5 text-xs">
          {[
            { id: "search" as const, label: "Search profile" },
            { id: "discovery" as const, label: "Discovery & Logs" },
            { id: "keys" as const, label: "API Keys" },
          ].map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setSettingsTab(tab.id)}
              className={`rounded-full px-4 py-1.5 font-semibold transition-colors ${
                settingsTab === tab.id
                  ? "bg-[#242432] text-[#f4f4f8]"
                  : "text-[#8e8ea0] hover:text-[#d7d2dc]"
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>
      </div>

      {settingsTab === "search" && (
      <div className="grid gap-4 md:grid-cols-2">
        <div className="origin-card space-y-4 p-5">
          <div className="text-sm font-bold text-[#f5f3fa]">The work</div>
          <div className="space-y-1.5">
            <div className="text-xs font-medium text-[#8d8998]">Job type</div>
            <div className="flex flex-wrap gap-1.5">
              {["Full-time", "Internship", "Part-time", "Freelance"].map((jt) => {
                const selected = jobTypes.includes(jt);
                return (
                  <button
                    key={jt}
                    type="button"
                    onClick={() =>
                      setJobTypes((prev) =>
                        selected ? prev.filter((x) => x !== jt) : [...prev, jt]
                      )
                    }
                    className={`rounded-full border px-3 py-1 text-xs font-medium transition-colors ${
                      selected
                        ? "border-[#c7f322]/60 bg-[#2c3221] text-[#c7f322]"
                        : "border-[#363244] bg-[#211f2a] text-[#a9a6b5] hover:text-white"
                    }`}
                  >
                    {selected ? "✓ " : "+ "}
                    {jt}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="space-y-1.5">
            <div className="text-xs font-medium text-[#8d8998]">Can join (Notice period)</div>
            <div className="flex flex-wrap gap-1.5">
              {["Immediately", "15 days", "1 month", "2 months"].map((np) => {
                const selected = noticePeriod === np;
                return (
                  <button
                    key={np}
                    type="button"
                    onClick={() => setNoticePeriod(np)}
                    className={`rounded-full border px-3 py-1 text-xs font-medium transition-colors ${
                      selected
                        ? "border-[#a78bfa]/70 bg-[#2a223d] text-[#d2b8ff]"
                        : "border-[#363244] bg-[#211f2a] text-[#a9a6b5] hover:text-white"
                    }`}
                  >
                    {selected ? "✓ " : "+ "}
                    {np}
                  </button>
                );
              })}
            </div>
          </div>
        </div>

        <div className="origin-card space-y-4 p-5">
          <div className="text-sm font-bold text-[#f5f3fa]">Where &amp; Companies</div>
          <div className="space-y-1.5">
            <div className="text-xs font-medium text-[#8d8998]">Workplace</div>
            <div className="flex flex-wrap gap-1.5">
              {["Remote", "Hybrid", "On-site"].map((wp) => {
                const selected = workplaceTypes.includes(wp);
                return (
                  <button
                    key={wp}
                    type="button"
                    onClick={() =>
                      setWorkplaceTypes((prev) =>
                        selected ? prev.filter((x) => x !== wp) : [...prev, wp]
                      )
                    }
                    className={`rounded-full border px-3 py-1 text-xs font-medium transition-colors ${
                      selected
                        ? "border-[#c7f322]/60 bg-[#2c3221] text-[#c7f322]"
                        : "border-[#363244] bg-[#211f2a] text-[#a9a6b5] hover:text-white"
                    }`}
                  >
                    {selected ? "✓ " : "+ "}
                    {wp}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="space-y-1.5">
            <div className="text-xs font-medium text-[#8d8998]">Company size</div>
            <div className="flex flex-wrap gap-1.5">
              {["Startup", "Small", "Mid-size", "Large"].map((sz) => {
                const selected = companySizes.includes(sz);
                return (
                  <button
                    key={sz}
                    type="button"
                    onClick={() =>
                      setCompanySizes((prev) =>
                        selected ? prev.filter((x) => x !== sz) : [...prev, sz]
                      )
                    }
                    className={`rounded-full border px-3 py-1 text-xs font-medium transition-colors ${
                      selected
                        ? "border-[#a78bfa]/70 bg-[#2a223d] text-[#d2b8ff]"
                        : "border-[#363244] bg-[#211f2a] text-[#a9a6b5] hover:text-white"
                    }`}
                  >
                    {selected ? "✓ " : "+ "}
                    {sz}
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      </div>
      )}

      {settingsTab === "discovery" && (
      <>
      {/* Manual Run Channel Toggles */}
      <div className="origin-card flex flex-wrap items-center justify-between gap-3 px-6 py-4">
        <div className="text-xs font-medium text-originInk">
          Manual Scrape Channels <span className="text-originSlate">(Daily Cron always runs all 3)</span>
        </div>
        <div className="flex flex-wrap gap-4">
          {[
            { id: "tavily", label: "ATS & Portals (Tavily)" },
            { id: "linkedin", label: "LinkedIn Posts (Apify)" },
            { id: "x", label: "X.com Posts (Apify)" },
          ].map((ch) => {
            const active = channels.includes(ch.id);
            return (
              <label
                key={ch.id}
                className="flex cursor-pointer items-center gap-2.5 rounded-full border border-originMist bg-originCanvas px-3.5 py-1.5 text-xs font-medium text-originInk"
              >
                <Switch
                  aria-label={ch.label}
                  checked={active}
                  onCheckedChange={(checked) =>
                    setChannels((prev) =>
                      checked
                        ? prev.includes(ch.id)
                          ? prev
                          : [...prev, ch.id]
                        : prev.filter((c) => c !== ch.id)
                    )
                  }
                />
                <span>{ch.label}</span>
              </label>
            );
          })}
        </div>
      </div>

      {(running || streamEvents.length > 0) && (
        <div className="origin-card space-y-3 p-6">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2.5">
              {running ? (
                <WaveBars
                  animation={mapPipelineStepToWave(streamEvents)}
                  bars={7}
                  barWidth={3}
                  gap={2}
                  minHeight={5}
                  maxHeight={16}
                  size={24}
                  color="#045991"
                  label="Pipeline Running"
                />
              ) : (
                <Sparkles className="h-4 w-4 text-originSuccess" />
              )}
              <h2 className="font-serif text-xl font-normal text-originInk">
                Discovery progress
              </h2>
            </div>
            <span className="origin-btn-mono rounded-full border border-originMist bg-originCanvas px-3 py-1 text-originDeep">
              {running ? "Streaming..." : "Completed"}
            </span>
          </div>

          <div
            ref={streamContainerRef}
            className="origin-surface max-h-96 space-y-2.5 overflow-y-auto p-4"
          >
            {streamEvents.map((evt, i) => (
              <div
                key={i}
                className="flex items-start gap-3 rounded-xl border border-originMist/60 bg-white px-4 py-3 text-xs"
              >
                {evt.status === "reject" || evt.status === "error" ? (
                  <XCircle className="mt-0.5 h-4 w-4 shrink-0 text-originWarn" />
                ) : evt.status === "keep" || evt.status === "done" ? (
                  <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-originSuccess" />
                ) : (
                  <Sparkles className="mt-0.5 h-4 w-4 shrink-0 text-originCerulean" />
                )}

                <div className="min-w-0 flex-1 space-y-1.5">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="origin-btn-mono rounded-full bg-originDeep px-2.5 py-0.5 text-[10px] text-white">
                      {evt.step}
                    </span>
                    {evt.company && (
                      <span className="inline-flex items-center gap-1 rounded-full bg-originMist/45 px-2.5 py-0.5 text-[10px] font-semibold text-originDeep">
                        <ShieldCheck className="h-3 w-3" />
                        {evt.company} · {evt.company_verified ? "Verified" : "Unverified"}
                      </span>
                    )}
                    {evt.posting_year && (
                      <span className="rounded-full bg-sky-50 px-2.5 py-0.5 text-[10px] font-medium text-originCerulean">
                        Year: {evt.posting_year}
                      </span>
                    )}
                    {typeof evt.experience_matches === "boolean" && (
                      <span
                        className={`rounded-full px-2.5 py-0.5 text-[10px] font-semibold ${
                          evt.experience_matches
                            ? "bg-teal-50 text-originSuccess"
                            : "bg-amber-50 text-originWarn"
                        }`}
                      >
                        Exp Match: {evt.experience_matches ? "Yes" : "No"}
                      </span>
                    )}
                  </div>
                  <p className="leading-relaxed text-originSubtle">{evt.message}</p>
                  {evt.job_id && <Link href={`/jobs/${evt.job_id}`} className="inline-block font-semibold text-originDeep underline">
                    Open application workspace
                  </Link>}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
      </>
      )}

      {settingsTab === "search" && (
      <div className="origin-card space-y-5 p-6">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-bold text-[#f4f4f8]">Roles, Locations &amp; Pay</h2>
          <span className="text-xs text-[#8e8ea0]">Used by Discovery &amp; Copilot</span>
        </div>
        <div className="grid gap-5 sm:grid-cols-2">
          {/* Multiple Target Roles */}
          <div className="space-y-2 sm:col-span-2">
            <label className="flex items-center gap-1.5 text-xs font-medium text-originSubtle">
              <Briefcase className="h-3.5 w-3.5 text-originCerulean" />
              Target Roles (add multiple — all searched simultaneously)
            </label>
            <div className="flex flex-wrap gap-2">
              {roles.map((r) => (
                <span
                  key={r}
                  className="inline-flex items-center gap-1.5 rounded-full bg-originMist/45 px-3.5 py-1 text-xs font-medium text-originDeep"
                >
                  {r}
                  <button
                    type="button"
                    onClick={() => setRoles((prev) => prev.filter((x) => x !== r))}
                    className="rounded-full hover:text-originInk"
                  >
                    <X className="h-3 w-3" />
                  </button>
                </span>
              ))}
            </div>
            <div className="flex gap-2">
              <input
                value={roleDraft}
                onChange={(e) => {
                  const v = e.target.value;
                  if (v.includes(",")) {
                    addRole(v);
                  } else {
                    setRoleDraft(v);
                  }
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === ",") {
                    e.preventDefault();
                    addRole();
                  }
                }}
                placeholder="Type a role and press comma (,) or Enter"
                className="flex-1 rounded-full border border-originSlate/25 bg-originCanvas px-4 py-2 text-sm text-originInk outline-none placeholder:text-originSlate focus:border-originDeep"
              />
              <button
                type="button"
                onClick={() => addRole()}
                className="origin-pill inline-flex items-center gap-1 rounded-full border border-originSlate/25 bg-originCanvas px-4 py-2 text-xs font-medium text-originInk hover:border-originDeep"
              >
                <Plus className="h-3.5 w-3.5" /> Add
              </button>
            </div>
          </div>

          {/* Preferred Locations */}
          <div className="space-y-2 sm:col-span-2">
            <label className="flex items-center gap-1.5 text-xs font-medium text-originSubtle">
              <MapPin className="h-3.5 w-3.5 text-originCerulean" />
              Preferred Locations (e.g., Bangalore, Hyderabad, Remote)
            </label>
            <div className="flex flex-wrap gap-2">
              {locations.map((loc) => (
                <span
                  key={loc}
                  className="inline-flex items-center gap-1.5 rounded-full bg-sky-50 px-3.5 py-1 text-xs font-medium text-originCerulean"
                >
                  {loc}
                  <button
                    type="button"
                    onClick={() => setLocations((prev) => prev.filter((x) => x !== loc))}
                    className="rounded-full hover:text-originInk"
                  >
                    <X className="h-3 w-3" />
                  </button>
                </span>
              ))}
            </div>
            <div className="flex gap-2">
              <input
                value={locationDraft}
                onChange={(e) => {
                  const v = e.target.value;
                  if (v.includes(",")) {
                    addLocation(v);
                  } else {
                    setLocationDraft(v);
                  }
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === ",") {
                    e.preventDefault();
                    addLocation();
                  }
                }}
                placeholder="Type city/remote and press comma (,) or Enter"
                className="flex-1 rounded-full border border-originSlate/25 bg-originCanvas px-4 py-2 text-sm text-originInk outline-none placeholder:text-originSlate focus:border-originDeep"
              />
              <button
                type="button"
                onClick={() => addLocation()}
                className="origin-pill inline-flex items-center gap-1 rounded-full border border-originSlate/25 bg-originCanvas px-4 py-2 text-xs font-medium text-originInk hover:border-originDeep"
              >
                <Plus className="h-3.5 w-3.5" /> Add
              </button>
            </div>
          </div>

          <div>
            <label className="mb-1.5 block text-xs font-medium text-originSubtle">
              Years of Experience
            </label>
            <input
              type="number"
              min={0}
              value={yearsExp}
              onChange={(e) => setYearsExp(Number(e.target.value))}
              className="w-full rounded-full border border-originSlate/25 bg-originCanvas px-4 py-2 text-sm text-originInk outline-none focus:border-originDeep"
            />
          </div>
          <div>
            <label className="mb-1.5 block text-xs font-medium text-originSubtle">
              Minimum Compensation
            </label>
            <input
              value={minComp}
              onChange={(e) => setMinComp(e.target.value)}
              className="w-full rounded-full border border-originSlate/25 bg-originCanvas px-4 py-2 text-sm text-originInk outline-none focus:border-originDeep"
            />
          </div>
          <div>
            <label className="mb-1.5 block text-xs font-medium text-originSubtle">
              Permanent Daily Digest Schedule
            </label>
            <div className="flex items-center gap-2 rounded-full border border-originMist bg-originCanvas px-4 py-2 text-xs font-medium text-originDeep">
              <Clock className="h-3.5 w-3.5 text-originCerulean" />
              <span>
                Every day at{" "}
                {String(keyStatus?.permanent_digest_hour_utc ?? 3).padStart(2, "0")}:
                {String(keyStatus?.permanent_digest_minute_utc ?? 30).padStart(2, "0")} UTC
                {" "}(9:00 AM IST)
              </span>
            </div>
          </div>
        </div>
        <div className="flex justify-end">
          <button
            onClick={handleSave}
            disabled={saving}
            className="origin-pill origin-btn-mono flex items-center gap-1.5 rounded-full bg-originDeep px-5 py-2 text-white hover:bg-originCerulean disabled:opacity-50"
          >
            <Save className="h-4 w-4" />
            {savedNotice ? "Saved!" : saving ? "Saving..." : "Save Preferences"}
          </button>
        </div>
      </div>
      )}

      {settingsTab === "keys" && (
      <form onSubmit={handleSaveKeys} className="origin-card space-y-5 p-6">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="flex items-center gap-2 font-serif text-2xl font-normal text-originInk">
              <KeyRound className="h-5 w-5 text-originCerulean" />
              Your API Keys &amp; Email Delivery (BYOK)
            </h2>
            <p className="mt-1 text-xs text-originSubtle">
              Encrypted with Fernet before storage in Supabase. Leave a field blank to keep its existing saved key.
            </p>
          </div>
          {keyStatus?.updated_at && (
            <span className="origin-btn-mono rounded-full bg-teal-50 px-3 py-1 text-originSuccess">
              Vault Active
            </span>
          )}
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          {[
            {
              field: "groq_api_key" as const,
              label: "Groq API Key (Required — LLM)",
              value: groqKey,
              setValue: setGroqKey,
              placeholder: "gsk_...",
              link: "https://console.groq.com/keys",
            },
            {
              field: "tavily_api_key" as const,
              label: "Tavily API Key (Required — Search & Extract)",
              value: tavilyKey,
              setValue: setTavilyKey,
              placeholder: "tvly-...",
              link: "https://app.tavily.com/home",
            },
            {
              field: "voyage_api_key" as const,
              label: "Voyage AI Key (Required — KB Embeddings)",
              value: voyageKey,
              setValue: setVoyageKey,
              placeholder: "pa-...",
              link: "https://dash.voyageai.com/api-keys",
            },
            {
              field: "apify_api_token" as const,
              label: "Apify Token (Optional — LinkedIn & X.com)",
              value: apifyToken,
              setValue: setApifyToken,
              placeholder: "apify_api_...",
              link: "https://console.apify.com/settings/integrations",
            },
          ].map((cfg) => {
            const st = keyStatus?.keys[cfg.field];
            return (
              <div key={cfg.field} className="origin-surface space-y-2 p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <label className="text-xs font-semibold text-originInk">
                    {cfg.label}
                  </label>
                  <a
                    href={cfg.link}
                    target="_blank"
                    rel="noreferrer"
                    className="text-[11px] font-medium text-originCerulean hover:underline"
                  >
                    Get free key &rarr;
                  </a>
                </div>
                <div className="flex items-center gap-2">
                  <input
                    type="password"
                    autoComplete="off"
                    value={cfg.value}
                    onChange={(e) => cfg.setValue(e.target.value)}
                    placeholder={
                      st?.configured
                        ? `Saved (${st.masked}) — paste to replace`
                        : cfg.placeholder
                    }
                    className="min-w-0 flex-1 rounded-full border border-originSlate/25 bg-white px-4 py-2 text-xs text-originInk outline-none placeholder:text-originSlate focus:border-originDeep"
                  />
                  {st?.configured && (
                    <Button
                      type="button"
                      size="sm"
                      destructive
                      icon={<Trash2 />}
                      onClick={() => handleClearKey(cfg.field)}
                      aria-label={`Clear ${cfg.label}`}
                    />
                  )}
                </div>
                <div className="text-[11px]">
                  {st?.configured ? (
                    <span className="font-medium text-originSuccess">
                      Saved in your vault ({st.masked})
                    </span>
                  ) : (
                    <span className="text-originWarn">Not configured yet</span>
                  )}
                </div>
              </div>
            );
          })}
        </div>

        {/* Groq Model Picker */}
        <div className="origin-surface space-y-2.5 p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-semibold text-originInk">
                Groq AI Model
              </h3>
              <p className="text-xs text-originSubtle">
                Pick a lighter model like <strong>openai/gpt-oss-20b</strong> or <strong>qwen/qwen3-32b</strong> for higher free rate-limit headroom, or <strong>openai/gpt-oss-120b</strong> for maximum quality.
              </p>
            </div>
            <button
              type="button"
              disabled={loadingGroqModels}
              onClick={async () => {
                setLoadingGroqModels(true);
                setKeysError(null);
                try {
                  const res = await fetchGroqModels(groqKey);
                  setGroqModels(res.models || []);
                } catch (err) {
                  setKeysError((err as Error).message);
                } finally {
                  setLoadingGroqModels(false);
                }
              }}
              className="origin-pill rounded-full border border-originSlate/25 bg-white px-3.5 py-1.5 text-[11px] font-medium text-originDeep hover:border-originDeep disabled:opacity-50"
            >
              {loadingGroqModels ? "Checking Groq..." : "Refresh Models"}
            </button>
          </div>
          <select
            value={groqModel}
            onChange={(e) => setGroqModel(e.target.value)}
            className="w-full rounded-full border border-originSlate/25 bg-white px-4 py-2 text-xs text-originInk outline-none focus:border-originDeep"
          >
            {(groqModels.length > 0
              ? groqModels
              : [
                  { id: "openai/gpt-oss-20b", label: "OpenAI GPT-OSS 20B", tag: "Higher Free Headroom" },
                  { id: "qwen/qwen3.8-27b", label: "Qwen 3.8 27B", tag: "Higher Throughput" },
                  { id: "openai/gpt-oss-120b", label: "OpenAI GPT-OSS 120B", tag: "Best Quality" },
                ]
            ).map((m) => (
              <option key={m.id} value={m.id}>
                {m.id} — {m.tag}
              </option>
            ))}
          </select>
        </div>

        {/* Upstash Vector BYOK Storage */}
        <div className="origin-surface space-y-3 p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-semibold text-originInk">
                Upstash Vector Database (Required — Knowledge Base Storage)
              </h3>
              <p className="text-xs text-originSubtle">
                Create a free index with <strong>512 dimensions</strong> and <strong>Cosine</strong> metric. Your Knowledge Base vectors &amp; metadata live in your own Upstash index.
              </p>
            </div>
            <a
              href="https://console.upstash.com/vector"
              target="_blank"
              rel="noreferrer"
              className="text-[11px] font-medium text-originCerulean hover:underline"
            >
              Create free 512-dim index &rarr;
            </a>
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-xs font-medium text-originSubtle">
                UPSTASH_VECTOR_REST_URL
              </label>
              <input
                type="url"
                value={upstashUrl}
                onChange={(e) => setUpstashUrl(e.target.value)}
                placeholder="https://xxxxx-us1-vector.upstash.io"
                className="w-full rounded-full border border-originSlate/25 bg-white px-4 py-2 text-xs text-originInk outline-none placeholder:text-originSlate focus:border-originDeep"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-originSubtle">
                UPSTASH_VECTOR_REST_TOKEN
              </label>
              <div className="flex items-center gap-2">
                <input
                  type="password"
                  autoComplete="off"
                  value={upstashToken}
                  onChange={(e) => setUpstashToken(e.target.value)}
                  placeholder={
                    keyStatus?.keys.upstash_vector_rest_token?.configured
                      ? `Saved (${keyStatus.keys.upstash_vector_rest_token.masked}) — paste to replace`
                      : "ABcDEF..."
                  }
                  className="min-w-0 flex-1 rounded-full border border-originSlate/25 bg-white px-4 py-2 text-xs text-originInk outline-none placeholder:text-originSlate focus:border-originDeep"
                />
                {keyStatus?.keys.upstash_vector_rest_token?.configured && (
                  <Button
                    type="button"
                    size="sm"
                    destructive
                    icon={<Trash2 />}
                    onClick={() => handleClearKey("upstash_vector_rest_token")}
                    aria-label="Clear Upstash Vector Token"
                  />
                )}
              </div>
              <div className="mt-1 text-[11px]">
                {keyStatus?.keys.upstash_vector_rest_token?.configured ? (
                  <span className="font-medium text-originSuccess">
                    Saved in your vault ({keyStatus.keys.upstash_vector_rest_token.masked})
                  </span>
                ) : (
                  <span className="text-originWarn">Not configured yet</span>
                )}
              </div>
            </div>
          </div>
        </div>

        {/* Personal Email Delivery Settings */}
        <div className="origin-surface space-y-4 p-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="flex items-center gap-1.5 text-sm font-semibold text-originInk">
                <Mail className="h-4 w-4 text-originCerulean" />
                Daily Digest Email Sender
              </h3>
              <p className="text-xs text-originSubtle">
                Use Gmail SMTP (free 500/day, no domain needed) or your own verified Resend key.
              </p>
            </div>
            <SegmentedControl
              size="sm"
              aria-label="Email delivery provider"
              className="max-w-full [--lg-tab-width:clamp(108px,34vw,138px)]"
              value={emailProvider}
              onValueChange={(val) => setEmailProvider(val as "smtp" | "resend")}
              items={[
                { value: "smtp", label: "Gmail SMTP" },
                { value: "resend", label: "Resend API" },
              ]}
            />
          </div>

          {emailProvider === "smtp" ? (
            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <label className="mb-1 block text-xs font-medium text-originSubtle">
                  Sender Gmail Address
                </label>
                <input
                  type="email"
                  value={smtpEmail}
                  onChange={(e) => setSmtpEmail(e.target.value)}
                  placeholder="your-alerts@gmail.com"
                  className="w-full rounded-full border border-originSlate/25 bg-white px-4 py-2 text-xs text-originInk outline-none focus:border-originDeep"
                />
              </div>
              <div>
                <div className="mb-1 flex items-center justify-between">
                  <label className="text-xs font-medium text-originSubtle">
                    Gmail 16-char App Password
                  </label>
                  <a
                    href="https://myaccount.google.com/apppasswords"
                    target="_blank"
                    rel="noreferrer"
                    className="text-[11px] font-medium text-originCerulean hover:underline"
                  >
                    Create App Password &rarr;
                  </a>
                </div>
                <div className="flex items-center gap-2">
                  <input
                    type="password"
                    autoComplete="off"
                    value={smtpAppPassword}
                    onChange={(e) => setSmtpAppPassword(e.target.value)}
                    placeholder={
                      keyStatus?.keys.smtp_app_password.configured
                        ? `Saved (${keyStatus.keys.smtp_app_password.masked})`
                        : "xxxx xxxx xxxx xxxx"
                    }
                    className="min-w-0 flex-1 rounded-full border border-originSlate/25 bg-white px-4 py-2 text-xs text-originInk outline-none focus:border-originDeep"
                  />
                  {keyStatus?.keys.smtp_app_password.configured && (
                    <Button
                      type="button"
                      size="sm"
                      destructive
                      icon={<Trash2 />}
                      onClick={() => handleClearKey("smtp_app_password")}
                      aria-label="Clear SMTP password"
                    />
                  )}
                </div>
              </div>
            </div>
          ) : (
            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <label className="mb-1 block text-xs font-medium text-originSubtle">
                  Resend API Key
                </label>
                <div className="flex items-center gap-2">
                  <input
                    type="password"
                    autoComplete="off"
                    value={resendKey}
                    onChange={(e) => setResendKey(e.target.value)}
                    placeholder={
                      keyStatus?.keys.resend_api_key.configured
                        ? `Saved (${keyStatus.keys.resend_api_key.masked})`
                        : "re_..."
                    }
                    className="min-w-0 flex-1 rounded-full border border-originSlate/25 bg-white px-4 py-2 text-xs text-originInk outline-none focus:border-originDeep"
                  />
                  {keyStatus?.keys.resend_api_key.configured && (
                    <Button
                      type="button"
                      size="sm"
                      destructive
                      icon={<Trash2 />}
                      onClick={() => handleClearKey("resend_api_key")}
                      aria-label="Clear Resend key"
                    />
                  )}
                </div>
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-originSubtle">
                  Verified From Email
                </label>
                <input
                  value={fromEmail}
                  onChange={(e) => setFromEmail(e.target.value)}
                  placeholder="Job Copilot <alerts@yourdomain.com>"
                  className="w-full rounded-full border border-originSlate/25 bg-white px-4 py-2 text-xs text-originInk outline-none focus:border-originDeep"
                />
              </div>
              <div className="sm:col-span-2 flex flex-wrap items-center justify-between gap-2 pt-1">
                <Button
                  type="button"
                  size="sm"
                  loading={testingResend}
                  icon={<ShieldCheck />}
                  onClick={handleTestResend}
                >
                  Test Resend Key
                </Button>
                {resendTestNotice && (
                  <span
                    className={`inline-flex items-center gap-1.5 text-xs font-medium ${
                      resendTestNotice.ok ? "text-originSuccess" : "text-originDanger"
                    }`}
                  >
                    {resendTestNotice.ok ? (
                      <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                    ) : (
                      <XCircle className="h-3.5 w-3.5 shrink-0" />
                    )}
                    {resendTestNotice.message}
                  </span>
                )}
              </div>
            </div>
          )}
        </div>

        {/* Free S3 Cloud Storage for Resumes */}
        <div className="origin-surface space-y-4 p-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h3 className="flex items-center gap-1.5 text-sm font-semibold text-originInk">
                <HardDrive className="h-4 w-4 text-originCerulean" />
                Free S3 Cloud Storage (Resumes &amp; Tailored PDFs)
              </h3>
              <p className="text-xs text-originSubtle">
                Recommended: Backblaze B2 gives 10 GB permanently free without a credit card. Leave empty to use built-in storage.
              </p>
            </div>
            {keyStatus?.keys.s3_access_key_id?.configured &&
              keyStatus?.keys.s3_secret_access_key?.configured &&
              keyStatus?.s3_bucket && (
                <span className="inline-flex items-center gap-1 rounded-full bg-originSuccess/15 px-2.5 py-1 text-[11px] font-medium text-originSuccess">
                  <CheckCircle2 className="h-3 w-3" />
                  Connected ({keyStatus.s3_bucket})
                </span>
              )}
          </div>

          <div className="grid gap-3 sm:grid-cols-3">
            <div className="sm:col-span-2">
              <label className="mb-1 block text-xs font-medium text-originSubtle">
                S3 Endpoint URL
              </label>
              <input
                type="url"
                value={s3EndpointUrl}
                onChange={(e) => {
                  setS3EndpointUrl(e.target.value);
                  setS3TestNotice(null);
                }}
                placeholder="https://s3.us-west-004.backblazeb2.com"
                className="w-full rounded-full border border-originSlate/25 bg-white px-4 py-2 text-xs text-originInk outline-none focus:border-originDeep"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-originSubtle">
                Region (optional)
              </label>
              <input
                value={s3Region}
                onChange={(e) => {
                  setS3Region(e.target.value);
                  setS3TestNotice(null);
                }}
                placeholder="us-west-004"
                className="w-full rounded-full border border-originSlate/25 bg-white px-4 py-2 text-xs text-originInk outline-none focus:border-originDeep"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-originSubtle">
                Bucket Name
              </label>
              <input
                value={s3Bucket}
                onChange={(e) => {
                  setS3Bucket(e.target.value);
                  setS3TestNotice(null);
                }}
                placeholder="job-copilot-resumes"
                className="w-full rounded-full border border-originSlate/25 bg-white px-4 py-2 text-xs text-originInk outline-none focus:border-originDeep"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-originSubtle">
                Access Key ID (keyID)
              </label>
              <div className="flex items-center gap-2">
                <input
                  type="password"
                  autoComplete="off"
                  value={s3AccessKeyId}
                  onChange={(e) => {
                    setS3AccessKeyId(e.target.value);
                    setS3TestNotice(null);
                  }}
                  placeholder={
                    keyStatus?.keys.s3_access_key_id?.configured
                      ? `Saved (${keyStatus.keys.s3_access_key_id.masked})`
                      : "005..."
                  }
                  className="min-w-0 flex-1 rounded-full border border-originSlate/25 bg-white px-4 py-2 text-xs text-originInk outline-none focus:border-originDeep"
                />
                {keyStatus?.keys.s3_access_key_id?.configured && (
                  <Button
                    type="button"
                    size="sm"
                    destructive
                    icon={<Trash2 />}
                    onClick={() => handleClearKey("s3_access_key_id")}
                    aria-label="Clear S3 access key ID"
                  />
                )}
              </div>
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-originSubtle">
                Secret Access Key (applicationKey)
              </label>
              <div className="flex items-center gap-2">
                <input
                  type="password"
                  autoComplete="off"
                  value={s3SecretAccessKey}
                  onChange={(e) => {
                    setS3SecretAccessKey(e.target.value);
                    setS3TestNotice(null);
                  }}
                  placeholder={
                    keyStatus?.keys.s3_secret_access_key?.configured
                      ? `Saved (${keyStatus.keys.s3_secret_access_key.masked})`
                      : "K005..."
                  }
                  className="min-w-0 flex-1 rounded-full border border-originSlate/25 bg-white px-4 py-2 text-xs text-originInk outline-none focus:border-originDeep"
                />
                {keyStatus?.keys.s3_secret_access_key?.configured && (
                  <Button
                    type="button"
                    size="sm"
                    destructive
                    icon={<Trash2 />}
                    onClick={() => handleClearKey("s3_secret_access_key")}
                    aria-label="Clear S3 secret access key"
                  />
                )}
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
            <Button
              type="button"
              size="sm"
              loading={testingS3}
              icon={<ShieldCheck />}
              onClick={handleTestS3}
            >
              Test S3 Bucket
            </Button>
            {s3TestNotice && (
              <span
                className={`inline-flex items-center gap-1.5 text-xs font-medium ${
                  s3TestNotice.ok ? "text-originSuccess" : "text-originDanger"
                }`}
              >
                {s3TestNotice.ok ? (
                  <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                ) : (
                  <XCircle className="h-3.5 w-3.5 shrink-0" />
                )}
                {s3TestNotice.message}
              </span>
            )}
          </div>
        </div>

        {keysError && (
          <p className="text-xs font-medium text-originDanger">{keysError}</p>
        )}
        {savedKeysNotice && (
          <p className="text-xs font-medium text-originSuccess">{savedKeysNotice}</p>
        )}

        <div className="flex justify-end">
          <Button
            type="submit"
            variant="filled"
            loading={savingKeys}
            icon={<Save />}
          >
            Save API Keys
          </Button>
        </div>
      </form>
      )}

      {settingsTab === "discovery" && (
      <>
      <div className="origin-card p-6">
        <h2 className="mb-4 font-serif text-2xl font-normal text-originInk">
          Digest Run History
        </h2>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead>
              <tr className="border-b border-originMist text-xs font-medium text-originSlate">
                <th className="pb-2.5">Sent At</th>
                <th className="pb-2.5">Jobs Found</th>
                <th className="pb-2.5">Email Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-originMist/60">
              {logs.map((log) => (
                <tr key={log.id}>
                  <td className="py-3 text-xs text-originSubtle">
                    {new Date(log.sent_at).toLocaleString()}
                  </td>
                  <td className="tabular-nums py-3 text-xs font-semibold text-originInk">
                    {log.jobs_found}
                  </td>
                  <td className="py-3 text-xs">
                    <span className="rounded-full bg-originMist/45 px-2.5 py-0.5 font-medium text-originDeep">
                      {log.email_status}
                    </span>
                  </td>
                </tr>
              ))}
              {logs.length === 0 && (
                <tr>
                  <td colSpan={3} className="py-6 text-center text-xs text-originSlate">
                    No digest runs recorded yet.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
      </>
      )}
    </div>
  );
}
