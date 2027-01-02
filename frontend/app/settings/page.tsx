"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { Check, Play, Plus, X } from "lucide-react";
import { supabase, type DigestLog } from "@/lib/supabase";
import { streamPipelineRun, type PipelineEvent } from "@/lib/api";
import { commitChips, preferenceFields, type ChipValues } from "@/lib/search-settings";
import { Connections } from "./Connections";

function Chips({ id, values, onChange, placeholder }: {
  id: string;
  values: ChipValues;
  onChange: (value: ChipValues) => void;
  placeholder: string;
}) {
  return <div className="chip-list">
    {values.items.map(item => <span className="chip" key={item}>{item}
      <button type="button" onClick={() => onChange({ ...values, items: values.items.filter(v => v !== item) })}
        aria-label={`Remove ${item}`}><X size={12}/></button>
    </span>)}
    <div className="chip-entry focus-within:ring-2 focus-within:ring-[var(--action)]">
      <Plus size={13}/>
      <input id={id} value={values.draft} onChange={e => onChange({ ...values, draft: e.target.value })}
        placeholder={placeholder} onKeyDown={e => {
          if (!e.nativeEvent.isComposing && (e.key === "Enter" || e.key === ",")) {
            e.preventDefault();
            onChange({ items: commitChips(values), draft: "" });
          }
        }} />
    </div>
  </div>;
}

const tabs = [["search", "Preferences"], ["discovery", "Discovery"], ["connections", "Connections"]] as const;

export default function SearchPage() {
  const [tab, setTab] = useState<typeof tabs[number][0]>("search");
  const [roles, setRoles] = useState<ChipValues>({ items: [], draft: "" });
  const [locations, setLocations] = useState<ChipValues>({ items: [], draft: "" });
  const [years, setYears] = useState(0), [comp, setComp] = useState("");
  const [profile, setProfile] = useState<{ id: string; email: string }>();
  const [loadError, setLoadError] = useState("");
  const [retry, setRetry] = useState(0);
  const [logs,setLogs]=useState<DigestLog[]>([]);
  const [channels,setChannels]=useState<string[]>(["tavily","linkedin","x"]);
  const [events,setEvents]=useState<PipelineEvent[]>([]);
  const [busy,setBusy]=useState(false),[saving,setSaving]=useState(false);
  const [notice,setNotice]=useState(""),[error,setError]=useState("");
  const [searchError, setSearchError] = useState("");
  const [saved, setSaved] = useState(false);
  const [showConnections, setShowConnections] = useState(false);

  useEffect(() => {
    let active = true;
    async function load() {
      setLoadError("");
      const { data: { user } } = await supabase.auth.getUser();
      if (!active) return;
      if (!user) throw new Error("Sign in to view your preferences.");
      const { data, error } = await supabase.from("user_profiles")
        .select("target_roles, preferred_locations, years_experience, min_compensation")
        .eq("user_id", user.id).single();
      if (!active) return;
      if (error || !data) throw new Error("Could not load your preferences.");
      setRoles({ items: data.target_roles || [], draft: "" });
      setLocations({ items: data.preferred_locations || [], draft: "" });
      setYears(data.years_experience ?? 0);
      setComp(data.min_compensation ?? "");
      setProfile({ id: user.id, email: user.email ?? "" });
      const { data: history } = await supabase.from("digest_logs").select("*")
        .eq("user_id", user.id).order("sent_at", { ascending: false }).limit(8);
      if (active) setLogs((history as DigestLog[]) || []);
    }
    void load().catch(cause => {
      if (active) setLoadError(cause instanceof Error ? cause.message : "Could not load your preferences.");
    });
    return () => { active = false; };
  }, [retry]);

  async function saveSearch() {
    if (!profile || saving) return;
    setSaving(true);
    setSearchError("");
    setSaved(false);
    try {
      const fields = preferenceFields(roles, locations, years, comp);
      const { error } = await supabase.from("user_profiles")
        .update({ ...fields, updated_at: new Date().toISOString() })
        .eq("user_id", profile.id).select("user_id").single();
      if (error) throw new Error("Could not save your preferences. Your changes are still here. Try again.");
      setRoles({ items: fields.target_roles, draft: "" });
      setLocations({ items: fields.preferred_locations, draft: "" });
      setComp(fields.min_compensation);
      setSaved(true);
    } catch (cause) {
      setSearchError(cause instanceof Error ? cause.message : "Could not save preferences.");
    } finally {
      setSaving(false);
    }
  }
  async function run(){setBusy(true);setNotice("");setEvents([]);setError("");try{await streamPipelineRun(evt=>setEvents(list=>[...list,evt]),channels);setNotice("Discovery finished") }catch(cause){setError((cause as Error).message)}finally{setBusy(false)}}

  return <div className="panel-page">
    <header className="panel-header">
      <h1>Your search</h1>
      <Link className="icon-button" href="/copilot" aria-label="Back to chat"><X size={16}/></Link>
    </header>
    <div className="panel-toolbar">
      <div className="segmented">
        {tabs.map(([key,label]) => <button key={key} type="button" aria-pressed={tab === key}
          className={tab === key ? "is-active" : ""}
          onClick={() => {
            if (key === "connections") setShowConnections(true);
            setTab(key);
          }}>{label}</button>)}
      </div>
    </div>
    {tab === "search" && (!profile ? (
      loadError ? <div className="chat-error" role="alert">{loadError}
        <button type="button" onClick={() => setRetry(n => n + 1)}>Retry</button>
      </div> : <p role="status" className="panel-intro">Loading preferences…</p>
    ) : <form onSubmit={e => { e.preventDefault(); void saveSearch(); }}>
      <fieldset className="min-w-0" disabled={saving} onChange={() => setSaved(false)}>
        <section className="preference-card">
          <h2>The work</h2>
          <p className="panel-intro">Use commas or Enter to add multiple roles or locations.</p>
          <div className="preference-row">
            <label htmlFor="roles">Target roles</label>
            <Chips id="roles" values={roles} onChange={value => {setRoles(value); setSaved(false);}} placeholder="Add role" />
          </div>
          <div className="preference-row">
            <label htmlFor="years">Years of experience</label>
            <input id="years" type="number" min="0" max="60" value={years} onChange={e => setYears(Number(e.target.value))} />
          </div>
        </section>
        <section className="preference-card">
          <h2>Where and what matters</h2>
          <div className="preference-row">
            <label htmlFor="locations">Locations</label>
            <Chips id="locations" values={locations} onChange={value => {setLocations(value); setSaved(false);}} placeholder="Add location" />
          </div>
          <div className="preference-row">
            <label htmlFor="comp">Preferred compensation (informational)</label>
            <input id="comp" value={comp} onChange={e => setComp(e.target.value)} placeholder="Your target compensation"/>
          </div>
        </section>
        <section className="preference-card">
          <h2>Daily digest</h2>
          <p className="panel-intro">The daily search is scheduled for 9:30 AM IST (04:00 UTC). You will receive an email after the search finishes if it finds new matches.</p>
        </section>
        {searchError && <p className="chat-error" role="alert">{searchError}</p>}
        {saved && <p className="panel-notice" role="status"><Check size={13}/> Search preferences saved</p>}
        <button type="submit" className="dark-button">{saving ? "Saving…" : "Save preferences"}</button>
      </fieldset>
    </form>)}
    {tab === "discovery" && error && <div className="chat-error" role="alert">{error}<button onClick={()=>setError("")} aria-label="Dismiss"><X size={14}/></button></div>}
    {tab === "discovery" && notice && <div className="panel-notice" role="status"><Check size={13}/> {notice}</div>}
    {tab==="discovery"&&<><section className="preference-card"><h2>Find matching roles</h2><p className="panel-intro">Run the agent across your selected sources. New roles appear in Jobs.</p><div className="preference-row"><label>Sources</label><div className="chip-list">{["tavily","linkedin","x"].map(channel=><button type="button" key={channel} className={`chip ${channels.includes(channel)?"chip-selected":""}`} onClick={()=>setChannels(v=>v.includes(channel)?v.filter(c=>c!==channel):[...v,channel])}>{channels.includes(channel)&&<Check size={12}/>} {channel}</button>)}</div></div><button className="dark-button" type="button" disabled={busy||!channels.length} onClick={()=>void run()}><Play size={13}/>{busy?"Running discovery…":"Find jobs now"}</button></section>{events.length>0&&<section className="preference-card"><h2>Agent activity</h2><div className="event-list">{events.map((event,index)=><div key={index}><span className="activity-dot"/>{event.message}</div>)}</div></section>}{logs.length>0&&<section className="preference-card"><h2>Recent digests</h2><div className="event-list">{logs.map(log=><div key={log.id}>{new Date(log.sent_at).toLocaleDateString()} · {log.jobs_found} jobs · {log.email_status}</div>)}</div></section>}</>}

    {showConnections && <div hidden={tab !== "connections"}><Connections email={profile?.email ?? ""} /></div>}
  </div>;
}
