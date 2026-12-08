"use client";

import { useEffect, useRef, useState } from "react";
import { Play, Save, Sparkles, CheckCircle2, XCircle, Loader2, ShieldCheck, Plus, X, MapPin, Briefcase } from "lucide-react";
import { Switch } from "glisse";
import { WaveBars, type WaveBarsAnimation } from "@/components/ui/wave-bars";
import { supabase, type DigestLog } from "@/lib/supabase";
import { streamPipelineRun, type PipelineEvent } from "@/lib/api";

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
  const [emailHourUtc, setEmailHourUtc] = useState(13);
  const [logs, setLogs] = useState<DigestLog[]>([]);
  const [saving, setSaving] = useState(false);
  const [savedNotice, setSavedNotice] = useState(false);
  const [running, setRunning] = useState(false);
  const [channels, setChannels] = useState<string[]>(["tavily", "linkedin", "x"]);
  const [streamEvents, setStreamEvents] = useState<PipelineEvent[]>([]);
  const streamContainerRef = useRef<HTMLDivElement>(null);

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
      setEmailHourUtc(profile.email_hour_utc ?? 13);
    }

    const { data: logRows } = await supabase
      .from("digest_logs")
      .select("*")
      .order("sent_at", { ascending: false })
      .limit(15);
    setLogs((logRows as DigestLog[]) || []);
  }

  useEffect(() => {
    load();
  }, []);

  function addRole() {
    const items = roleDraft
      .split(",")
      .map((s) => s.trim())
      .filter((s) => s && !roles.includes(s));
    if (items.length) setRoles((prev) => [...prev, ...items]);
    setRoleDraft("");
  }

  function addLocation() {
    const items = locationDraft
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
        email_hour_utc: Number(emailHourUtc) || 13,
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
    setRunning(true);
    setStreamEvents([]);
    try {
      await streamPipelineRun((evt) => {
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
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="font-serif text-4xl font-light tracking-tight text-originInk">
            Settings &amp; Digest Logs
          </h1>
          <p className="mt-1 text-sm text-originSubtle">
            Configure search criteria, daily email schedule, or stream a live scrape.
          </p>
        </div>
        <button
          onClick={handleRunScraper}
          disabled={running || channels.length === 0}
          className="origin-pill origin-btn-mono flex items-center gap-2 rounded-full bg-originDeep px-6 py-2.5 text-white hover:bg-originCerulean disabled:opacity-50"
        >
          <Play className="h-3.5 w-3.5 fill-current" />
          {running ? "Streaming Agent..." : "Run Scraper Now"}
        </button>
      </div>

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
                Live Agent Thinking &amp; Verification Stream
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
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      <div className="origin-card space-y-5 p-6">
        <h2 className="font-serif text-2xl font-normal text-originInk">Search Preferences</h2>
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
                onChange={(e) => setRoleDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    addRole();
                  }
                }}
                placeholder="Add role (e.g., AI Engineer, Backend Intern) and press Enter"
                className="flex-1 rounded-full border border-originSlate/25 bg-originCanvas px-4 py-2 text-sm text-originInk outline-none placeholder:text-originSlate focus:border-originDeep"
              />
              <button
                type="button"
                onClick={addRole}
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
                onChange={(e) => setLocationDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    addLocation();
                  }
                }}
                placeholder="Add location (e.g., Bangalore, Remote) and press Enter"
                className="flex-1 rounded-full border border-originSlate/25 bg-originCanvas px-4 py-2 text-sm text-originInk outline-none placeholder:text-originSlate focus:border-originDeep"
              />
              <button
                type="button"
                onClick={addLocation}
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
              Daily Email Hour (UTC, 0–23)
            </label>
            <input
              type="number"
              min={0}
              max={23}
              value={emailHourUtc}
              onChange={(e) => setEmailHourUtc(Number(e.target.value))}
              className="w-full rounded-full border border-originSlate/25 bg-originCanvas px-4 py-2 text-sm text-originInk outline-none focus:border-originDeep"
            />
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
    </div>
  );
}
