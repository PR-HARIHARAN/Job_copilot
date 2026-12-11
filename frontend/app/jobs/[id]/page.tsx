"use client";

import { useEffect, useRef, useState } from "react";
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
} from "lucide-react";
import {
  apiFetch,
  fetchJobResumeSuggestions,
  streamJobChat,
  streamTailorResume,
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
import { SegmentedControl } from "glisse";
import { WaveBars, type WaveBarsAnimation } from "@/components/ui/wave-bars";

type UiChatMessage = ChatMessage & { tools?: ChatToolEvent[] };

function mapChatToolToWave(tools?: ChatToolEvent[]): WaveBarsAnimation {
  const running = tools?.find((t) => t.status === "running")?.tool;
  if (running === "search_knowledge_base") return "search";
  if (running === "summarize_context") return "reason";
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
  const router = useRouter();
  const [job, setJob] = useState<JobMatch | null>(null);
  const [answers, setAnswers] = useState<ApplicationAnswer[]>([]);
  const [messages, setMessages] = useState<UiChatMessage[]>([]);
  const [mappedResume, setMappedResume] = useState<ResumeVersion | null>(null);
  const [mobilePane, setMobilePane] = useState<"workspace" | "chat">("workspace");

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
        setSuggestions(cached);
      } else if (cached && !Array.isArray(cached) && cached.suggestions?.length) {
        setSuggestions(cached.suggestions);
        setLowWeightSkills(cached.low_weight_skills || []);
      } else {
        setLoadingSuggestions(true);
        fetchJobResumeSuggestions(id)
          .then((data) => {
            setSuggestions(data.suggestions);
            setLowWeightSkills(data.low_weight_skills);
          })
          .catch(() => {})
          .finally(() => setLoadingSuggestions(false));
      }
    });
  }, [id]);

  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: "smooth" });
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
            ? { ...m, content: `Error: ${(err as Error).message}` }
            : m
        )
      );
    } finally {
      setStreaming(false);
    }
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

  async function saveAnswer(answerId: string, text: string) {
    await apiFetch(`/api/answers/${answerId}`, {
      method: "PATCH",
      body: JSON.stringify({ final_answer: text }),
    });
  }

  function copyText(key: string, text: string) {
    navigator.clipboard.writeText(text);
    setCopiedId(key);
    setTimeout(() => setCopiedId(null), 1500);
  }

  if (!job) {
    return (
      <div className="origin-card p-10 text-center text-sm text-originSubtle">
        Loading Job Copilot workspace...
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
          <div className="origin-card p-4 sm:p-6">
          <div className="mb-3 flex items-center justify-between">
            <span className="origin-btn-mono rounded-full border border-originMist bg-originCanvas px-3 py-1 text-originSlate">
              {job.company} · {job.source_ats}
            </span>
            <span className="tabular-nums rounded-full bg-teal-50 px-3 py-1 font-mono text-xs font-medium text-originSuccess">
              {job.match_score}% Match
            </span>
          </div>
          <h1 className="font-serif text-2xl font-normal leading-tight tracking-tight text-originInk sm:text-3xl">
            {job.title}
          </h1>
          <p className="mt-1 text-xs font-medium text-originSlate">
            Compensation: {job.compensation || "Not listed"}
          </p>
          <p className="mt-3 text-sm leading-relaxed text-originSubtle">{job.summary}</p>
          <div className="mt-5 flex flex-wrap items-center gap-2">
            <a
              href={job.url}
              target="_blank"
              rel="noreferrer"
              className="origin-pill origin-btn-mono inline-flex items-center gap-1.5 rounded-full bg-originDeep px-5 py-2 text-white hover:bg-originCerulean"
            >
              Apply on {job.source_ats} <ExternalLink className="h-3.5 w-3.5" />
            </a>
            <button
              onClick={handleRejectAndDeleteSession}
              disabled={deleting}
              className="origin-pill origin-btn-mono inline-flex items-center gap-1.5 rounded-full border border-red-200 bg-red-50 px-4 py-2 text-originDanger hover:bg-originDanger hover:text-white disabled:opacity-50"
            >
              <Trash2 className="h-3.5 w-3.5" />
              {deleting ? "Deleting..." : "Reject & Delete Session"}
            </button>
          </div>
        </div>

        {/* Missing ATS Keyword Pills */}
        <div className="origin-card p-6">
          <h2 className="mb-3 text-sm font-semibold text-originInk">
            Missing ATS Keywords (click to weave into answer)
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

        {/* Resume Suggestions & RenderCV FAANG ATS A4 Resume Builder */}
        <div className="origin-card space-y-4 p-6">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="flex items-center gap-1.5 text-sm font-semibold text-originInk">
                <FileText className="h-4 w-4 text-originCerulean" />
                FAANG ATS Resume Builder (RenderCV + KB Projects)
              </h2>
              <p className="text-xs text-originSubtle">
                Locks your Master Resume &amp; swaps JD-matched KB Projects (with links) &amp; Skills · 1-page A4 PDF.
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
                {tailoring ? "Building FAANG PDF..." : "Build Tailored A4 PDF"}
              </button>
            </div>
          </div>

          {loadingSuggestions ? (
            <p className="text-xs text-originSubtle">Analyzing grounded resume improvements...</p>
          ) : suggestions.length > 0 ? (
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
                  Tailored Resume Mapped: {mappedResume.name}
                </span>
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
              value={customQuestion}
              onChange={(e) => setCustomQuestion(e.target.value)}
              placeholder="e.g., Describe a time an AI system failed in production..."
              className="flex-1 rounded-full border border-originSlate/25 bg-originCanvas px-4 py-2 text-sm text-originInk outline-none placeholder:text-originSlate focus:border-originDeep"
            />
            <button
              onClick={() => handleSend("", customQuestion)}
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
              <textarea
                rows={4}
                value={ans.final_answer}
                onChange={(e) => {
                  const val = e.target.value;
                  setAnswers((prev) =>
                    prev.map((a) =>
                      a.id === ans.id ? { ...a, final_answer: val } : a
                    )
                  );
                }}
                onBlur={(e) => saveAnswer(ans.id, e.target.value)}
                className="w-full rounded-xl border border-originSlate/20 bg-originCanvas p-3.5 text-xs leading-relaxed text-originInk outline-none focus:border-originDeep"
              />
            </div>
          ))}
        </div>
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
          <span className="font-serif text-lg font-normal">LangGraph Job Copilot</span>
          <span className="origin-btn-mono ml-auto rounded-full border border-white/25 bg-white/15 px-3 py-0.5 text-[10px] text-white sm:text-xs">
            RAG · Global KB
          </span>
        </div>

        <div className="flex-1 space-y-4 overflow-y-auto p-4 sm:p-6">
          {messages.length === 0 && (
            <div className="rounded-xl border border-originMist bg-originMist/25 p-4 text-xs font-medium text-originDeep">
              Ask me to refine any draft answer, tailor a cover note, or click a missing keyword pill on the left.
            </div>
          )}
          {messages.map((msg) => (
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
                      className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 font-mono text-[10px] ${
                        t.status === "done"
                          ? "border-teal-200 bg-teal-50 text-originSuccess"
                          : "border-originMist bg-originCanvas text-originDeep"
                      }`}
                    >
                      {t.status === "running" ? (
                        <Loader2 className="h-2.5 w-2.5 animate-spin" />
                      ) : (
                        <CheckCircle2 className="h-2.5 w-2.5" />
                      )}
                      <span>{t.tool}</span>
                      {t.detail && (
                        <span className="hidden opacity-75 sm:inline">· {t.detail}</span>
                      )}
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
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder="Refine an answer or ask about this role..."
            className="min-w-0 flex-1 rounded-full border border-originSlate/25 bg-originCanvas px-4 py-2.5 text-sm text-originInk outline-none placeholder:text-originSlate focus:border-originDeep"
          />
          <button
            type="submit"
            disabled={streaming || !input.trim()}
            className="origin-pill flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-originDeep text-white hover:bg-originCerulean disabled:opacity-50"
          >
            <Send className="h-4 w-4" />
          </button>
        </form>
      </div>
      </div>

      <PdfViewerModal target={popupTarget} onClose={() => setPopupTarget(null)} />
    </div>
  );
}
