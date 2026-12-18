"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import {
  Send,
  Sparkles,
  Copy,
  Check,
  ExternalLink,
  Plus,
  Trash2,
  Wand2,
  Loader2,
  CheckCircle2,
  AlertTriangle,
  Download,
  FileText,
  Eye,
  X,
} from "lucide-react";
import {
  apiFetch,
  approveApplicationPacket,
  createApplicationPacket,
  fetchJobResumeSuggestions,
  listWorkflowRuns,
  recordApplicationOutcome,
  resumeWorkflowRunStream,
  reviewTailoredResume,
  streamJobChat,
  streamTailorResume,
  type ApplicationPacket,
  type ChatToolEvent,
  type RenderCVTheme,
  type TailorEvent,
} from "@/lib/api";
import type {
  ApplicationAnswer,
  ChatMessage,
  JobMatch,
  ResumeVersion,
} from "@/lib/supabase";
import { PdfViewerModal, type PdfViewerTarget } from "@/components/PdfViewerModal";
import { MarkdownRenderer } from "@/components/MarkdownRenderer";
import { ReviewAnswerModal, type AnswerReview } from "@/components/ReviewAnswerModal";
import { Button, SegmentedControl } from "glisse";
import { WaveBars, type WaveBarsAnimation } from "@/components/ui/wave-bars";

type UiChatMessage = ChatMessage & { tools?: ChatToolEvent[]; question?: string; failed?: boolean };

function mapChatToolToWave(tools?: ChatToolEvent[]): WaveBarsAnimation {
  const running = tools?.find((t) => t.status === "running")?.tool;
  if (running === "search_knowledge_base") return "search";
  if (running === "groq_generate") return "write";
  if (running?.startsWith("load_")) return "read";
  return "think";
}

function mapTailorStepToWave(events: TailorEvent[]): WaveBarsAnimation {
  const step = events[events.length - 1]?.step;
  if (step === "retrieve") return "read";
  if (step === "edit") return "edit";
  if (step === "verify_groundedness") return "reason";
  if (step === "compile_a4") return "process";
  if (step === "store") return "upload";
  return "think";
}

export default function JobCopilotPage() {
  const { id } = useParams<{ id: string }>();
  return <JobWorkspace key={id} id={id} />;
}

function JobWorkspace({ id }: { id: string }) {
  const router = useRouter();
  const [job, setJob] = useState<JobMatch | null>(null);
  const [answers, setAnswers] = useState<ApplicationAnswer[]>([]);
  const [messages, setMessages] = useState<UiChatMessage[]>([]);
  const [mappedResume, setMappedResume] = useState<ResumeVersion | null>(null);
  const [packet, setPacket] = useState<ApplicationPacket | null>(null);
  const [packetBusy, setPacketBusy] = useState(false);
  const [reviewingResume, setReviewingResume] = useState(false);
  const [mobilePane, setMobilePane] = useState<"workspace" | "chat">("workspace");

  const [section, setSection] = useState("brief");
  const [review, setReview] = useState<AnswerReview | null>(null);
  const [loadError, setLoadError] = useState("");
  const [notice, setNotice] = useState("");
  const [marking, setMarking] = useState(false);
  const [suggestionError, setSuggestionError] = useState("");
  const [suggestionsLoaded, setSuggestionsLoaded] = useState(false);
  const [suggestions, setSuggestions] = useState<string[]>([]);
  const [skillsToAdd, setSkillsToAdd] = useState<string[]>([]);
  const [lowWeightSkills, setLowWeightSkills] = useState<string[]>([]);
  const [skillsToRemove, setSkillsToRemove] = useState<string[]>([]);
  const [loadingSuggestions, setLoadingSuggestions] = useState(false);

  const [tailoring, setTailoring] = useState(false);
  const [resumeTheme, setResumeTheme] = useState<RenderCVTheme>("engineeringresumes");
  const [tailorEvents, setTailorEvents] = useState<TailorEvent[]>([]);

  const [input, setInput] = useState("");
  const [customQuestion, setCustomQuestion] = useState("");
  const [streaming, setStreaming] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [popupTarget, setPopupTarget] = useState<PdfViewerTarget | null>(null);
  const chatEndRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!id) return;
    apiFetch<{
      job: JobMatch;
      answers: ApplicationAnswer[];
      messages: ChatMessage[];
      mapped_resume: ResumeVersion | null;
    }>(`/api/jobs/${id}`).then((res) => {
      setJob(res.job);
      setAnswers(res.answers);
      setMessages(res.messages);
      setMappedResume(res.mapped_resume);
      const cached = res.job.resume_suggestions;
      if (Array.isArray(cached) && cached.length > 0) {
        setSuggestionsLoaded(true);
        setSuggestions(cached);
      } else if (cached && !Array.isArray(cached)) {
        setSuggestions(cached.suggestions || []);
        setLowWeightSkills(cached.low_weight_skills || []);
        setSuggestionsLoaded(true);
      }

      listWorkflowRuns("tailor_resume")
        .then(async (runs) => {
          const liveTailor = runs.find(
            (r) =>
              (r.status === "queued" || r.status === "running") &&
              r.payload?.job_match_id === id
          );
          if (!liveTailor) return;
          setTailoring(true);
          setTailorEvents([]);
          try {
            await resumeWorkflowRunStream<TailorEvent>(liveTailor.id, (evt) => {
              setTailorEvents((prev) => [...prev, evt]);
              if (evt.saved_resume) setMappedResume(evt.saved_resume);
            });
          } finally {
            setTailoring(false);
          }
        })
        .catch(() => {});
    }).catch(err => setLoadError((err as Error).message));
  }, [id]);

  async function loadSuggestions() {
    setLoadingSuggestions(true);
    setSuggestionError("");
    try {
      const result = await fetchJobResumeSuggestions(id);
      setSuggestions(result.suggestions);
      setLowWeightSkills(result.low_weight_skills);
      setSuggestionsLoaded(true);
    } catch (err) {
      setSuggestionError((err as Error).message);
    } finally {
      setLoadingSuggestions(false);
    }
  }

  useEffect(() => {
    const pane = chatEndRef.current?.parentElement;
    if (pane) pane.scrollTop = pane.scrollHeight;
  }, [messages]);

  async function handleSend(promptText: string, customQ?: string) {
    if (!id || (!promptText.trim() && !customQ?.trim()) || streaming) return;

    const userDisplay = customQ
      ? `[Custom Question] ${customQ}${promptText ? `\n${promptText}` : ""}`
      : promptText;

    const tempUserMsg: UiChatMessage = {
      id: `u-${Date.now()}`,
      job_match_id: id,
      user_id: "",
      role: "user",
      content: userDisplay,
      created_at: new Date().toISOString(),
    };
    const tempAssistantId = `a-${Date.now()}`;
    const tempAssistantMsg: UiChatMessage = {
      id: tempAssistantId,
      job_match_id: id,
      user_id: "",
      role: "assistant",
      content: "",
      tools: [],
      question: customQ,
      created_at: new Date().toISOString(),
    };

    setMessages((prev) => [...prev, tempUserMsg, tempAssistantMsg]);
    setInput("");
    if (customQ) setCustomQuestion("");
    setMobilePane("chat");
    setStreaming(true);

    try {
      await streamJobChat(
        {
          job_match_id: id,
          message: promptText || "Draft a concise, metric-backed answer.",
          custom_question: customQ || undefined,
        },
        (token) => {
          setMessages((prev) =>
            prev.map((m) =>
              m.id === tempAssistantId
                ? { ...m, content: m.content + token }
                : m
            )
          );
        },
        (toolEvt) => {
          setMessages((prev) =>
            prev.map((m) => {
              if (m.id !== tempAssistantId) return m;
              const existing = m.tools || [];
              const idx = existing.findIndex((t) => t.tool === toolEvt.tool);
              const nextTools =
                idx >= 0
                  ? existing.map((t, i) => (i === idx ? toolEvt : t))
                  : [...existing, toolEvt];
              return { ...m, tools: nextTools };
            })
          );
        }
      );
    } catch (err) {
      setMessages((prev) =>
        prev.map((m) =>
          m.id === tempAssistantId
            ? { ...m, content: `Error: ${(err as Error).message}`, failed: true }
            : m
        )
      );
    } finally {
      setStreaming(false);
    }
  }

  function reviewReply(msg: UiChatMessage, previous?: UiChatMessage) {
    const prefix = "[Custom Question] ";
    const userText = previous?.role === "user" ? previous.content : "";
    const question = msg.question || (userText.startsWith(prefix) ? userText.slice(prefix.length).split("\n")[0] : "");
    const match = answers.find(a => a.question === question || userText.startsWith(`${prefix}${a.question}\n`));
    setReview({ question: match?.question || question, answerId: match?.id, text: msg.content });
  }

  async function handleMakeResumeChanges() {
    if (!id || tailoring) return;
    setTailoring(true);
    setTailorEvents([]);
    try {
      await streamTailorResume(
        id,
        skillsToAdd,
        skillsToRemove,
        (evt) => {
          setTailorEvents((prev) => [...prev, evt]);
          if (evt.saved_resume) {
            setMappedResume(evt.saved_resume);
          }
        },
        resumeTheme
      );
    } catch (err) {
      setTailorEvents((prev) => [
        ...prev,
        { step: "error", status: "error", message: (err as Error).message },
      ]);
    } finally {
      setTailoring(false);
    }
  }

  async function handleRejectAndDeleteSession() {
    if (!id || deleting) return;
    const confirmed = window.confirm(
      "Reject & delete this job session? This will permanently remove the job, chat history, draft answers, and any tailored resume mapped to this session."
    );
    if (!confirmed) return;

    setDeleting(true);
    try {
      await apiFetch(`/api/jobs/${id}`, { method: "DELETE" });
      router.push("/scraped");
    } catch (err) {
      alert((err as Error).message);
      setDeleting(false);
    }
  }

  async function markApplied() {
    setMarking(true);
    setNotice("");
    try {
      const res = await apiFetch<{ job: JobMatch }>(`/api/jobs/${id}`, {
        method: "PATCH", body: JSON.stringify({status: "applied"}),
      });
      setJob(res.job);
      setNotice("Application tracker updated.");
    } catch (err) {
      setNotice((err as Error).message);
    } finally {
      setMarking(false);
    }
  }

  async function copyText(key: string, text: string) {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(key);
      setTimeout(() => setCopiedId(null), 1500);
    } catch {
      setNotice("Copy unavailable. Open Edit answer to select and copy the text.");
    }
  }

  if (!job) {
    return (
      <div className="origin-card p-10 text-center text-sm text-originSubtle">
        {loadError || "Loading application workspace…"}
        {loadError && <Link className="ml-2 underline" href="/scraped">Back to matches</Link>}
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {/* Mobile View Switcher (Glisse Spring SegmentedControl) */}
      <div className="flex justify-center lg:hidden">
        <SegmentedControl
          size="md"
          aria-label="Workspace view"
          className="max-w-full [--lg-tab-width:clamp(118px,40vw,156px)]"
          value={mobilePane}
          onValueChange={(val) => setMobilePane(val as "workspace" | "chat")}
          items={[
            { value: "workspace", label: "Workspace" },
            { value: "chat", label: "Copilot Chat" },
          ]}
        />
      </div>

      <div className="grid gap-6 lg:grid-cols-12">
        {/* Left Pane: Workspace Controls */}
        <div
          className={`space-y-4 lg:col-span-6 ${
            mobilePane === "workspace" ? "block" : "hidden lg:block"
          }`}
        >
        <div className="origin-card space-y-5 p-4 sm:p-6">
          <div className="flex items-center justify-between border-b border-[#2b2835] pb-3 text-xs text-[#a9a6b5]">
            <div className="flex items-center gap-1.5">
              <Link href="/applications" className="hover:text-white">
                Tracker
              </Link>
              <span>/</span>
              <span className="font-medium text-[#f5f3fa]">{job.company}</span>
            </div>
            <Link
              href="/copilot"
              aria-label="Back to Chat"
              className="inline-flex h-7 w-7 items-center justify-center rounded-full border border-[#363244] bg-[#211f2a] text-[#a9a6b5] hover:text-white"
            >
              <X className="h-3.5 w-3.5" />
            </Link>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-[#322c44] text-sm font-extrabold text-[#c7f322]">
                {(job.company || "J").charAt(0).toUpperCase()}
              </div>
              <div>
                <div className="text-sm font-semibold text-[#f5f3fa]">{job.company}</div>
                <div className="text-xs uppercase text-[#a9a6b5]">
                  {job.source_ats}
                </div>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1.5 rounded-full border border-[#383447] bg-[#22212b] px-3 py-1 text-xs font-medium text-[#9fe6bc]">
                <span className="h-1.5 w-1.5 rounded-full bg-[#9fe6bc]" />
                <span className="capitalize">{job.status.replace(/_/g, " ")}</span>
                <span className="text-[#8d8998]">·</span>
                <span className="tabular-nums text-[#c7f322]">{job.match_score}%</span>
              </span>
              {/^https?:\/\//i.test(job.url) && (
                <a
                  href={job.url}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1.5 rounded-full border border-[#3c384b] bg-[#262331] px-3.5 py-1.5 text-xs font-semibold text-[#f5f3fa] hover:border-[#c7f322]/60"
                >
                  Open {job.source_ats} <ExternalLink className="h-3 w-3" />
                </a>
              )}
            </div>
          </div>

          <div>
            <h1 className="text-2xl font-bold leading-tight tracking-tight text-[#f5f3fa] sm:text-3xl">
              {job.title}
            </h1>
            <p className="mt-2 text-sm leading-relaxed text-[#b5b2bf]">{job.summary}</p>
          </div>

          {/* 3-Column Metadata Strip (Pay | Work | Type) matching reference 03 */}
          <div className="grid grid-cols-3 divide-x divide-[#2f2c3a] rounded-2xl border border-[#343040] bg-[#211f2a]">
            <div className="p-3.5">
              <div className="text-[11px] font-medium text-[#8d8998]">Pay</div>
              <div className="mt-0.5 truncate text-xs font-semibold text-[#f5f3fa] sm:text-sm">
                {job.compensation || "Not listed"}
              </div>
            </div>
            <div className="p-3.5">
              <div className="text-[11px] font-medium text-[#8d8998]">Work</div>
              <div className="mt-0.5 truncate text-xs font-semibold text-[#f5f3fa] sm:text-sm">
                Remote / Flexible
              </div>
            </div>
            <div className="p-3.5">
              <div className="text-[11px] font-medium text-[#8d8998]">Source</div>
              <div className="mt-0.5 truncate text-xs font-semibold capitalize text-[#f5f3fa] sm:text-sm">
                {job.source_ats}
              </div>
            </div>
          </div>

          {/* Copilot's Take Assessment Box matching reference 03 */}
          <div className="rounded-2xl border border-[#463664] bg-[#231d32] p-4">
            <div className="flex items-start gap-3">
              <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-[#372854] text-[#a78bfa]">
                <Sparkles className="h-3.5 w-3.5" />
              </span>
              <div className="space-y-1">
                <div className="text-xs font-semibold text-[#a78bfa]">Copilot&apos;s take</div>
                <p className="text-xs leading-relaxed text-[#e4e1ee]">
                  {job.why_match || job.summary}
                </p>
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 pt-1">
            <Link
              href={`/copilot?job=${id}`}
              className="rounded-full bg-[#c7f322] px-4 py-2 text-xs font-bold text-[#151515] hover:bg-[#dcff63]"
            >
              Open in Master Chat
            </Link>
            {["new", "saved"].includes(job.status) && (
              <Button size="sm" loading={marking} onClick={markApplied}>
                Mark applied
              </Button>
            )}
            <Link className="text-xs font-semibold text-[#c7f322] underline" href="/applications">
              Tracker · {job.status.replace(/_/g, " ")}
            </Link>
            <button
              onClick={handleRejectAndDeleteSession}
              disabled={deleting}
              className="ml-auto inline-flex items-center gap-1.5 rounded-full border border-[#5d2d37] bg-[#2a1a1f] px-3.5 py-1.5 text-xs font-semibold text-[#ffb4be] hover:bg-[#5d2d37] hover:text-white disabled:opacity-50"
            >
              <Trash2 className="h-3.5 w-3.5" />
              {deleting ? "Deleting..." : "Reject & Delete"}
            </button>
          </div>
        </div>

        {notice && <p role="status" className="origin-surface p-3 text-sm">{notice}</p>}
        <SegmentedControl aria-label="Application materials" value={section} onValueChange={setSection}
          items={[{value: "brief", label: "Job brief"}, {value: "answers", label: `Answers (${answers.length})`}, {value: "resume", label: "Resume"}]} />
        {section === "brief" && <>
        <details className="origin-card p-5"><summary className="cursor-pointer text-sm font-semibold">Read the job description</summary>
          <div className="mt-3"><MarkdownRenderer content={job.jd_markdown || job.summary} /></div>
        </details>
        {/* Missing ATS Keyword Pills */}
        <div className="origin-card p-6">
          <h2 className="mb-3 text-sm font-semibold text-originInk">
            Explore missing keywords
          </h2>
          <div className="flex flex-wrap gap-2">
            {(job.missing_keywords || []).map((kw) => (
              <button
                key={kw}
                onClick={() =>
                  handleSend(
                    `How can I authentically weave "${kw}" into my resume bullets or application answers for this role using my Knowledge Base?`
                  )
                }
                className="origin-pill rounded-full border border-amber-200 bg-amber-50 px-3.5 py-1.5 text-xs font-medium text-originWarn hover:bg-amber-100"
              >
                + {kw}
              </button>
            ))}
            {(!job.missing_keywords || job.missing_keywords.length === 0) && (
              <span className="text-xs text-originSlate">No major ATS gaps detected.</span>
            )}
          </div>
        </div>

        </>}
        {section === "resume" && <>
        {/* Resume Suggestions & RenderCV FAANG ATS A4 Resume Builder */}
        <div className="origin-card space-y-4 p-6">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="flex items-center gap-1.5 text-sm font-semibold text-originInk">
                <FileText className="h-4 w-4 text-originCerulean" />
                Tailor your resume
              </h2>
              <p className="text-xs text-originSubtle">
                Choose skills to highlight alongside projects from your knowledge base.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <select
                aria-label="Formal RenderCV Template"
                value={resumeTheme}
                onChange={(e) => setResumeTheme(e.target.value as RenderCVTheme)}
                className="rounded-full border border-originSlate/25 bg-originCanvas px-3 py-2 text-xs font-medium text-originInk outline-none focus:border-originDeep"
              >
                <option value="engineeringresumes">FAANG ATS (EngineeringResumes)</option>
                <option value="engineeringclassic">FAANG Classic Blue (EngineeringClassic)</option>
                <option value="classic">Formal Executive (Classic)</option>
                <option value="sb2nov">Google / SWE Classic (sb2nov)</option>
                <option value="harvard">Harvard Formal (Harvard)</option>
              </select>
              <button
                onClick={handleMakeResumeChanges}
                disabled={tailoring}
                className="origin-pill origin-btn-mono inline-flex items-center gap-1.5 rounded-full bg-originDeep px-4 py-2 text-white hover:bg-originCerulean disabled:opacity-50"
              >
                {tailoring ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Wand2 className="h-3.5 w-3.5" />
                )}
                {tailoring ? "Building PDF…" : "Build Tailored A4 PDF"}
              </button>
            </div>
          </div>

          {!suggestionsLoaded && !loadingSuggestions && <Button size="sm" onClick={loadSuggestions}>Suggest skill changes</Button>}
          {suggestionError && <p role="alert" className="text-xs text-originDanger">{suggestionError}</p>}
          <div className="flex gap-3 text-xs text-originDeep underline"><Link href="/resume">Edit master resume</Link><Link href="/knowledge">Manage project evidence</Link></div>
          {suggestionsLoaded && !suggestions.length && !lowWeightSkills.length && <p className="text-xs text-originSubtle">No skill suggestions returned.</p>}
          {loadingSuggestions ? (
            <p className="text-xs text-originSubtle">Analyzing grounded resume improvements...</p>
          ) : suggestions.length + lowWeightSkills.length > 0 ? (
            <div className="space-y-3">
              <div className="origin-surface space-y-2 p-4">
                <div className="origin-btn-mono text-originDeep">
                  Select Skills to Add to Resume
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {suggestions.map((skill) => {
                    const selected = skillsToAdd.includes(skill);
                    return (
                      <button
                        key={skill}
                          aria-pressed={selected}
                        type="button"
                        onClick={() =>
                          setSkillsToAdd((prev) =>
                            selected
                              ? prev.filter((x) => x !== skill)
                              : [...prev, skill]
                          )
                        }
                        className={`rounded-full px-3 py-1 text-[11px] font-medium transition ${
                          selected
                            ? "bg-originSuccess text-white font-semibold"
                            : "border border-originSlate/25 bg-white text-originInk hover:border-originDeep"
                        }`}
                      >
                        {selected ? `Add: ${skill}` : `+ ${skill}`}
                      </button>
                    );
                  })}
                </div>
              </div>

              {lowWeightSkills.length > 0 && (
                <div className="space-y-2 rounded-xl border border-amber-200 bg-amber-50/70 p-4">
                  <div className="origin-btn-mono text-originWarn">
                    Optional: Select low-weight skills to remove (keeps 1-page A4 fit)
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {lowWeightSkills.map((skill) => {
                      const selected = skillsToRemove.includes(skill);
                      return (
                        <button
                          key={skill}
                        aria-pressed={selected}
                          type="button"
                          onClick={() =>
                            setSkillsToRemove((prev) =>
                              selected
                                ? prev.filter((x) => x !== skill)
                                : [...prev, skill]
                            )
                          }
                          className={`rounded-full px-3 py-1 text-[11px] font-medium transition ${
                            selected
                              ? "bg-originWarn text-white line-through"
                              : "border border-amber-200 bg-white text-originInk hover:border-originWarn"
                          }`}
                        >
                          {selected ? `Remove: ${skill}` : skill}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          ) : null}

          {tailorEvents.length > 0 && (
            <div className="origin-surface space-y-2 p-3.5 font-mono text-xs">
              {tailoring && (
                <div className="flex items-center gap-2 pb-1 text-originDeep">
                  <WaveBars
                    animation={mapTailorStepToWave(tailorEvents)}
                    bars={7}
                    barWidth={3}
                    gap={2}
                    minHeight={5}
                    maxHeight={16}
                    size={24}
                    color="#045991"
                    label="Tailoring A4 Resume"
                  />
                  <span className="text-[11px] font-medium">
                    Agent running ({tailorEvents[tailorEvents.length - 1]?.step})...
                  </span>
                </div>
              )}
              {tailorEvents.map((evt, idx) => (
                <div key={idx} className="flex items-start gap-2">
                  {evt.status === "error" || evt.status === "warning" ? (
                    <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-originWarn" />
                  ) : evt.status === "done" ? (
                    <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-originSuccess" />
                  ) : (
                    <Loader2 className="mt-0.5 h-3.5 w-3.5 shrink-0 animate-spin text-originCerulean" />
                  )}
                  <span className="text-originSubtle">
                    <strong className="uppercase text-originInk">[{evt.step}]</strong> {evt.message}
                  </span>
                </div>
              ))}
            </div>
          )}

          {mappedResume && (mappedResume.pdf_url || mappedResume.latex_content) && (
            <div className="space-y-3 pt-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="rounded-full bg-teal-50 px-3 py-1 text-[11px] font-semibold text-originSuccess">
                  {mappedResume.name}
                </span>
                <Button size="sm" disabled={streaming} onClick={() => handleSend("Review my tailored resume for this role. Identify the strongest evidence and one remaining gap.")}>Review in chat</Button>
                {mappedResume.pdf_url && (
                  <a
                    href={mappedResume.pdf_url}
                    target="_blank"
                    rel="noreferrer"
                    className="origin-pill origin-btn-mono inline-flex items-center gap-1 rounded-full bg-originDeep px-3.5 py-1.5 text-white hover:bg-originCerulean"
                  >
                    <Download className="h-3 w-3" /> Download PDF
                  </a>
                )}
              </div>
              {mappedResume.change_set && mappedResume.change_set.length > 0 && (
                <div className="mb-3 space-y-2 rounded-xl border border-originMist/60 bg-originCanvas p-3 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-semibold text-originInk">
                      Tailored Changes ({mappedResume.review_status || "needs_review"})
                    </span>
                    {mappedResume.review_status !== "approved" && (
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          disabled={reviewingResume}
                          onClick={async () => {
                            setReviewingResume(true);
                            try {
                              const r = await reviewTailoredResume(mappedResume.id, "approve");
                              setMappedResume((prev) => (prev ? { ...prev, ...r.resume } : prev));
                            } finally {
                              setReviewingResume(false);
                            }
                          }}
                          className="rounded-full bg-originDeep px-3 py-1 text-[11px] font-semibold text-black disabled:opacity-50"
                        >
                          Approve Version
                        </button>
                        <button
                          type="button"
                          disabled={reviewingResume}
                          onClick={async () => {
                            setReviewingResume(true);
                            try {
                              const r = await reviewTailoredResume(mappedResume.id, "reject");
                              setMappedResume((prev) => (prev ? { ...prev, ...r.resume } : prev));
                            } finally {
                              setReviewingResume(false);
                            }
                          }}
                          className="rounded-full border border-originDanger/40 px-3 py-1 text-[11px] font-semibold text-originDanger disabled:opacity-50"
                        >
                          Reject
                        </button>
                      </div>
                    )}
                  </div>
                  {mappedResume.change_set.map((chg, idx) => (
                    <div key={idx} className="rounded-lg border border-originMist/40 p-2">
                      <p className="font-semibold text-originDeep">{chg.section}</p>
                      <p className="text-[11px] text-originSubtle">{chg.evidence}</p>
                    </div>
                  ))}
                </div>
              )}

              <div className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-originMist/60 bg-originCanvas p-3 text-xs">
                <div>
                  <p className="font-semibold text-originInk">
                    Application Packet {packet ? `(${packet.status})` : ""}
                  </p>
                  <p className="text-[11px] text-originSubtle">
                    Lock your resume + answers before applying externally, then record your confirmed outcome.
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    disabled={packetBusy}
                    onClick={async () => {
                      setPacketBusy(true);
                      try {
                        const res = await createApplicationPacket(id, { resume_id: mappedResume.id });
                        setPacket(res.packet);
                      } finally {
                        setPacketBusy(false);
                      }
                    }}
                    className="rounded-full border border-originMist px-3 py-1 text-[11px] font-semibold text-originInk hover:border-originDeep disabled:opacity-50"
                  >
                    {packet ? "Refresh Packet" : "Prepare Packet"}
                  </button>
                  {packet && packet.status === "draft" && (
                    <button
                      type="button"
                      disabled={packetBusy}
                      onClick={async () => {
                        setPacketBusy(true);
                        try {
                          const res = await approveApplicationPacket(packet.id);
                          setPacket(res.packet);
                          setJob((prev) => (prev ? { ...prev, status: "ready_to_apply" } : prev));
                        } finally {
                          setPacketBusy(false);
                        }
                      }}
                      className="rounded-full bg-originDeep px-3 py-1 text-[11px] font-semibold text-black disabled:opacity-50"
                    >
                      Approve &amp; Ready
                    </button>
                  )}
                  {packet && packet.status === "ready" && (
                    <>
                      <button
                        type="button"
                        disabled={packetBusy}
                        onClick={async () => {
                          setPacketBusy(true);
                          try {
                            const out = await recordApplicationOutcome(packet.id, { outcome: "submitted" });
                            setPacket((prev) => (prev ? { ...prev, status: "submitted" } : prev));
                            setJob((prev) => (prev ? { ...prev, status: out.job_status as JobMatch["status"] } : prev));
                          } finally {
                            setPacketBusy(false);
                          }
                        }}
                        className="rounded-full bg-originDeep px-3 py-1 text-[11px] font-semibold text-black disabled:opacity-50"
                      >
                        Confirm Submitted
                      </button>
                      <button
                        type="button"
                        disabled={packetBusy}
                        onClick={async () => {
                          setPacketBusy(true);
                          try {
                            const out = await recordApplicationOutcome(packet.id, { outcome: "needs_follow_up" });
                            setPacket((prev) => (prev ? { ...prev, status: "needs_follow_up" } : prev));
                            setJob((prev) => (prev ? { ...prev, status: out.job_status as JobMatch["status"] } : prev));
                          } finally {
                            setPacketBusy(false);
                          }
                        }}
                        className="rounded-full border border-originMist px-3 py-1 text-[11px] font-semibold text-originSubtle disabled:opacity-50"
                      >
                        Needs Follow-up
                      </button>
                    </>
                  )}
                </div>
              </div>

              {mappedResume.pdf_url ? (
                <iframe
                  src={mappedResume.pdf_url}
                  title="Job Tailored A4 Resume PDF"
                  className="h-[380px] w-full rounded-xl border border-originMist bg-white sm:h-[540px]"
                />
              ) : (
                <button
                  type="button"
                  onClick={() =>
                    setPopupTarget({
                      title: mappedResume.name,
                      latexContent: mappedResume.latex_content,
                    })
                  }
                  className="flex w-full items-center justify-center gap-2 rounded-xl border border-dashed border-originCerulean/40 bg-originMist/20 p-6 text-xs font-medium text-originDeep hover:bg-originMist/35"
                >
                  <Eye className="h-4 w-4" /> Click to View &amp; Compile Mapped A4 PDF
                </button>
              )}
            </div>
          )}
        </div>

        </>}
        {section === "answers" && <>
        {/* Paste Custom Question */}
        <div className="origin-card p-6">
          <h2 className="mb-1.5 flex items-center gap-1.5 text-sm font-semibold text-originInk">
            <Plus className="h-4 w-4 text-originCerulean" />
            Paste Custom Application Question
          </h2>
          <p className="mb-3 text-xs text-originSubtle">
            Workday, LinkedIn, or hidden form question? Paste it below to draft an answer from your Global KB.
          </p>
          <div className="flex gap-2">
            <input
              aria-label="Custom application question"
              maxLength={7400}
              value={customQuestion}
              onChange={(e) => setCustomQuestion(e.target.value)}
              placeholder="e.g., Describe a time an AI system failed in production..."
              className="flex-1 rounded-full border border-originSlate/25 bg-originCanvas px-4 py-2 text-sm text-originInk outline-none placeholder:text-originSlate focus:border-originDeep"
            />
            <button
              onClick={() => handleSend("", customQuestion.trim())}
              disabled={!customQuestion.trim() || streaming}
              className="origin-pill origin-btn-mono rounded-full bg-originDeep px-5 py-2 text-white hover:bg-originCerulean disabled:opacity-50"
            >
              Draft
            </button>
          </div>
        </div>

        {/* Pre-drafted Answers */}
        <div className="space-y-3">
          {answers.length === 0 && (
            <div className="origin-card p-5 text-xs text-originSlate">
              No custom application questions were found in this posting. Paste any portal question above to draft an answer from your Global KB.
            </div>
          )}
          {answers.map((ans) => (
            <div key={ans.id} className="origin-card space-y-3 p-6">
              <div className="flex items-start justify-between gap-2">
                <h3 className="text-sm font-semibold text-originInk">{ans.question}</h3>
                <button
                  onClick={() => copyText(ans.id, ans.final_answer || ans.draft_answer)}
                  className="shrink-0 rounded-full border border-originSlate/25 bg-originCanvas p-2 text-originSubtle hover:border-originDeep hover:text-originDeep"
                  title="Copy answer"
                >
                  {copiedId === ans.id ? (
                    <Check className="h-4 w-4 text-originSuccess" />
                  ) : (
                    <Copy className="h-4 w-4" />
                  )}
                </button>
              </div>
              <p className="whitespace-pre-wrap text-sm leading-relaxed text-originSubtle">{ans.final_answer || ans.draft_answer}</p>
              <div className="flex flex-wrap gap-2">
                <Button size="sm" onClick={() => setReview({answerId: ans.id, question: ans.question, text: ans.final_answer || ans.draft_answer})}>Edit answer</Button>
                <Button size="sm" disabled={streaming} onClick={() => handleSend("Refine my current answer using specific evidence from my resume and projects.", ans.question)}>Refine in chat</Button>
              </div>
            </div>
          ))}
        </div>
        </>}
      </div>

      {/* Right Pane: Cerulean-Header Streaming Chat */}
      <div
        className={`origin-card flex h-[calc(100dvh-230px)] min-h-[400px] flex-col overflow-hidden lg:sticky lg:top-24 lg:col-span-6 lg:h-[calc(100vh-140px)] ${
          mobilePane === "chat" ? "flex" : "hidden lg:flex"
        }`}
      >
        <div
          className="flex items-center gap-2.5 px-4 py-3.5 text-white sm:px-6 sm:py-4"
          style={{
            background: "linear-gradient(90deg, #045991 0%, #0c649c 100%)",
          }}
        >
          {streaming ? (
            <WaveBars
              animation={mapChatToolToWave(messages[messages.length - 1]?.tools)}
              bars={5}
              barWidth={3}
              gap={2}
              minHeight={5}
              maxHeight={15}
              size={22}
              color="#ffffff"
              label="Copilot Thinking"
            />
          ) : (
            <Sparkles className="h-4 w-4 text-originMist" />
          )}
          <span className="font-serif text-lg font-normal">Application copilot</span>
        </div>

        <div className="flex-1 space-y-4 overflow-y-auto p-4 sm:p-6">
          {messages.length === 0 && (
            <div className="rounded-xl border border-originMist bg-originMist/25 p-4 text-xs font-medium text-originDeep">
              <p className="mb-3">What would you like to prepare for {job.company}?</p>
              <div className="flex flex-wrap gap-2">
                <Button size="sm" onClick={() => handleSend("Which of my projects best supports my application for this role? Explain the match.")}>Find a relevant project</Button>
                <Button size="sm" onClick={() => handleSend("Which requirements do I meet, and where is my evidence weakest?")}>Assess my fit</Button>
              </div>
            </div>
          )}
          {messages.map((msg, index) => (
            <div
              key={msg.id}
              className={`flex flex-col ${
                msg.role === "user" ? "items-end" : "items-start"
              }`}
            >
              {msg.role === "assistant" && msg.tools && msg.tools.length > 0 && (
                <div className="mb-1.5 flex max-w-[92%] flex-wrap gap-1.5">
                  {msg.tools.map((t) => (
                    <span
                      key={t.tool}
                      title={t.detail}
                      className={`inline-flex max-w-full flex-wrap items-center gap-1.5 rounded-xl border px-2.5 py-1 text-xs ${
                        t.status === "done"
                          ? "border-teal-200 bg-teal-50 text-originSuccess"
                          : "border-originMist bg-originCanvas text-originDeep"
                      }`}
                    >
                      {t.status === "running" ? (
                        <Loader2 className="h-2.5 w-2.5 animate-spin" />
                      ) : t.status === "error" ? <AlertTriangle className="h-2.5 w-2.5" /> : (
                        <CheckCircle2 className="h-2.5 w-2.5" />
                      )}
                      <span>{t.detail}</span>
                      {t.sources?.map(source => (
                        <Link key={source.id} href={`/knowledge#entry-${encodeURIComponent(source.id)}`}
                          target="_blank" rel="noreferrer" className="underline">{source.title}</Link>
                      ))}

                    </span>
                  ))}
                </div>
              )}

              <div
                className={`max-w-[92%] rounded-2xl px-4 py-3 sm:max-w-[85%] ${
                  msg.role === "user"
                    ? "bg-originDeep text-white"
                    : "border border-originMist/60 bg-originCanvas text-originInk"
                }`}
              >
                {msg.content ? (
                  <MarkdownRenderer
                    content={msg.content}
                    inverted={msg.role === "user"}
                  />
                ) : streaming ? (
                  <span className="inline-flex items-center gap-2 text-xs text-originSlate">
                    <WaveBars
                      animation={mapChatToolToWave(msg.tools)}
                      bars={7}
                      barWidth={3}
                      gap={2}
                      minHeight={5}
                      maxHeight={15}
                      size={24}
                      color="#045991"
                      label="Thinking"
                    />
                    <span>Thinking...</span>
                  </span>
                ) : null}
              </div>
              {msg.role === "assistant" && msg.content && !msg.failed && !(streaming && index === messages.length - 1) &&
                <button className="mt-2 text-xs font-semibold text-originDeep underline"
                  onClick={() => reviewReply(msg, messages[index - 1])}>Use as application answer</button>}
            </div>
          ))}
          <div ref={chatEndRef} />
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            handleSend(input);
          }}
          className="flex items-center gap-2 border-t border-originMist/60 p-3 sm:p-4"
        >
          <input
            aria-label="Message the application copilot"
            maxLength={8000}
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder="Refine an answer or ask about this role..."
            className="min-w-0 flex-1 rounded-full border border-originSlate/25 bg-originCanvas px-4 py-2.5 text-sm text-originInk outline-none placeholder:text-originSlate focus:border-originDeep"
          />
          <button
            aria-label="Send message"
            type="submit"
            disabled={streaming || !input.trim()}
            className="origin-pill flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-originDeep text-white hover:bg-originCerulean disabled:opacity-50"
          >
            <Send className="h-4 w-4" />
          </button>
        </form>
      </div>
      </div>

      {review && <ReviewAnswerModal jobId={id} answers={answers} review={review} onClose={() => setReview(null)} onSaved={(answer) => {
        setAnswers(prev => prev.some(a => a.id === answer.id) ? prev.map(a => a.id === answer.id ? answer : a) : [...prev, answer]);
        setReview(null);
        setSection("answers");
        setMobilePane("workspace");
        setNotice("Answer saved to this application.");
      }} />}
      <PdfViewerModal target={popupTarget} onClose={() => setPopupTarget(null)} />
    </div>
  );
}
