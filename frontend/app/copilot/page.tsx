"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Button } from "glisse";
import { Sparkles, Send, CheckCircle2 } from "lucide-react";
import { apiFetch, resolveCopilotProposal, streamWorkspaceCopilot, type CopilotProposal } from "@/lib/api";
import { MarkdownRenderer } from "@/components/MarkdownRenderer";
import type { JobMatch } from "@/lib/supabase";

type Turn = { role: "user" | "assistant"; text: string; proposal?: CopilotProposal; outcome?: string };

export default function CopilotPage() {
  const params = useSearchParams();
  const [jobs, setJobs] = useState<JobMatch[]>([]);
  const [jobId, setJobId] = useState<string | null>(params.get("job"));
  const [input, setInput] = useState("");
  const [turns, setTurns] = useState<Turn[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [progress, setProgress] = useState("");
  const [resolving, setResolving] = useState<string | null>(null);
  const [pending, setPending] = useState<CopilotProposal[]>([]);

  useEffect(() => {
    apiFetch<{ jobs: JobMatch[] }>("/api/jobs").then(res => setJobs(res.jobs || []))
      .catch(err => setError((err as Error).message));
  }, []);

  useEffect(() => {
    Promise.all([
      apiFetch<{ proposals: CopilotProposal[] }>("/api/copilot/proposals"),
      apiFetch<{ messages: {role: "user" | "assistant"; content: string}[] }>("/api/copilot/messages"),
    ]).then(([proposalData, messageData]) => {
      setPending(proposalData.proposals || []);
      setTurns((messageData.messages || []).map(item => ({role: item.role, text: item.content})));
    })
      .catch(err => setError((err as Error).message));
  }, []);

  async function send(message: string) {
    if (busy || !message.trim()) return;
    setBusy(true);
    setError("");
    setInput("");
    const next = turns.length + 1;
    setTurns(previous => [...previous, {role: "user", text: message}, {role: "assistant", text: ""}]);
    try {
      await streamWorkspaceCopilot(message, jobId, event => {
        if (event.type === "tool") setProgress(event.detail || "Working…");
        if (event.type === "token") setTurns(previous => previous.map((turn, index) =>
          index === next ? {...turn, text: turn.text + (event.token || "")} : turn));
        if (event.type === "proposal") setTurns(previous => previous.map((turn, index) =>
          index === next ? {...turn, proposal: event.proposal,
            text: "Review this change before applying it."} : turn));
      });
    } catch (err) {
      setError((err as Error).message);
      setTurns(previous => previous.map((turn, index) => index === next && !turn.text
        ? {...turn, text: "The request could not be completed."} : turn));
    } finally {
      setBusy(false);
      setProgress("");
    }
  }

  async function resolve(proposal: CopilotProposal, approve: boolean) {
    setResolving(proposal.id);
    setError("");
    try {
      await resolveCopilotProposal(proposal.id, approve);
      setPending(previous => previous.filter(item => item.id !== proposal.id));
      setTurns(previous => previous.map(turn => turn.proposal?.id === proposal.id
        ? {...turn, outcome: approve ? "Applied to this workspace" : "Declined"} : turn));
      if (approve) {
        const refreshed = await apiFetch<{ jobs: JobMatch[] }>("/api/jobs");
        setJobs(refreshed.jobs || []);
      }
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setResolving(null);
    }
  }

  return <div className="mx-auto max-w-5xl space-y-5 pb-8">
    <header className="origin-card flex flex-wrap items-center gap-4 p-5 sm:p-7">
      <Sparkles className="h-6 w-6 text-originDeep" />
      <div className="flex-1"><h1 className="font-serif text-3xl text-originInk">Your application copilot</h1>
        <p className="text-sm text-originSubtle">Explore your matches and prepare applications in one conversation.</p></div>
      <label className="text-sm font-medium text-originInk">Application
        <select className="ml-2 max-w-[270px] rounded-xl border border-originMist bg-white p-2" value={jobId || ""}
          onChange={event => setJobId(event.target.value || null)}>
          <option value="">All applications</option>
          {jobs.map(job => <option key={job.id} value={job.id}>{job.company} · {job.title}</option>)}
        </select>
      </label>
    </header>
    <main className="origin-card min-h-[58vh] space-y-5 p-5 sm:p-7" aria-live="polite">
      {pending.length > 0 && <section className="space-y-3 rounded-xl border border-originMist bg-white p-4">
        <h2 className="font-semibold">Awaiting your review</h2>
        {pending.map(proposal => <div key={proposal.id} className="space-y-2 border-t border-originMist pt-3 text-sm">
          <p>{proposal.detail || (proposal.action === "set_status" ? `Set application status to ${proposal.payload.status}` : `Save answer to application`)}</p>
          {proposal.action === "save_answer" && <p className="whitespace-pre-wrap">{proposal.payload.question}<br />{proposal.payload.answer}</p>}
          <div className="flex gap-2"><Button size="sm" loading={resolving === proposal.id} onClick={() => resolve(proposal, true)}>Approve</Button>
            <Button size="sm" disabled={Boolean(resolving)} onClick={() => resolve(proposal, false)}>Decline</Button></div>
        </div>)}
      </section>}
      {turns.length === 0 && <div className="space-y-4">
        <p className="font-serif text-xl">What would you like to work on?</p>
        <div className="flex flex-wrap gap-2">
          <Button onClick={() => send("Which of my recent matches should I prioritize, and why?")}>Prioritize matches</Button>
          <Button onClick={() => send("What evidence in my resume is strongest for my recent roles?")}>Review my resume</Button>
          <Link href="/scraped" className="rounded-xl border border-originMist px-4 py-2 text-sm text-originDeep">Find or add a role</Link>
          <Link href="/resume" className="rounded-xl border border-originMist px-4 py-2 text-sm text-originDeep">Open Resume Studio</Link>
          <Link href="/knowledge" className="rounded-xl border border-originMist px-4 py-2 text-sm text-originDeep">Manage knowledge</Link>
        </div>
      </div>}
      {turns.map((turn, index) => <div key={index} className={turn.role === "user" ? "ml-auto max-w-[85%] rounded-2xl bg-originDeep p-4 text-white" : "max-w-[90%] rounded-2xl border border-originMist bg-originCanvas p-4 text-originInk"}>
        <MarkdownRenderer content={turn.text || (busy ? "Working…" : "")} inverted={turn.role === "user"} />
        {turn.proposal && <div className="mt-4 space-y-3 border-t border-originMist pt-4 text-sm">
          <p className="font-semibold">{turn.proposal.detail}</p>
          {turn.proposal.action === "save_answer" && <><p>{turn.proposal.payload.question}</p>
            <p className="whitespace-pre-wrap rounded-xl bg-white p-3">{turn.proposal.payload.answer}</p></>}
          {turn.outcome ? <p className="flex items-center gap-2 text-originSuccess"><CheckCircle2 className="h-4 w-4" />{turn.outcome}</p> : <div className="flex gap-2">
            <Button variant="filled" loading={resolving === turn.proposal.id} onClick={() => resolve(turn.proposal!, true)}>Approve</Button>
            <Button disabled={Boolean(resolving)} onClick={() => resolve(turn.proposal!, false)}>Decline</Button>
          </div>}
          <Link className="text-originDeep underline" href={`/jobs/${turn.proposal.job_match_id}`}>Open application</Link>
        </div>}
      </div>)}
      {progress && <p className="text-sm text-originDeep" role="status">{progress}</p>}
      {error && <p className="text-sm text-originDanger" role="alert">{error}</p>}
    </main>
    <form className="origin-card flex gap-3 p-3" onSubmit={event => {event.preventDefault(); send(input);}}>
      <input aria-label="Ask your copilot" className="min-w-0 flex-1 rounded-xl bg-originCanvas px-4 py-3 text-sm" value={input}
        onChange={event => setInput(event.target.value)} maxLength={8000} placeholder="Ask about a role, answer, resume, or application status…" />
      <Button variant="filled" loading={busy} disabled={!input.trim()} icon={<Send />} aria-label="Send request" type="submit" />
    </form>
  </div>;
}
