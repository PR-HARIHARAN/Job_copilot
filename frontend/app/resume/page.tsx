"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import {
  Check,
  CheckCircle2,
  Download,
  ExternalLink,
  Eye,
  FileText,
  FolderGit2,
  Github,
  Lightbulb,
  Loader2,
  Play,
  Plus,
  Save,
  Sparkles,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import { Button } from "glisse";
import { supabase, type ResumeVersion } from "@/lib/supabase";
import {
  activateResumeVersion,
  deleteResumeVersion,
  getMasterResume,
  getResumeKbSuggestions,
  listResumes,
  prefillMasterResume,
  renderRendercvPreview,
  reviewTailoredResume,
  saveMasterResume,
  type KBProjectItem,
  type KBResumeAdvice,
  type RenderCVTheme,
  type StructuredEducation,
  type StructuredExperience,
  type StructuredProject,
  type StructuredResumeData,
  type StructuredSkillRow,
} from "@/lib/api";
import { PdfViewerModal, type PdfViewerTarget } from "@/components/PdfViewerModal";

const EMPTY_DATA: StructuredResumeData = {
  name: "",
  headline: "",
  location: "",
  email: "",
  phone: "",
  website: "",
  github_username: "",
  linkedin_username: "",
  extra_links: [],
  education: [
    {
      institution: "",
      area: "",
      degree: "",
      date: "",
      location: "",
      highlights: [],
    },
  ],
  experience: [],
  projects: [],
  achievements_and_opensource: [],
  skills: [
    { label: "Languages", details: "" },
    { label: "Frameworks & AI", details: "" },
  ],
};

const FORMAL_THEMES: Array<{ value: RenderCVTheme; label: string; desc: string }> = [
  {
    value: "engineeringresumes",
    label: "FAANG ATS (EngineeringResumes)",
    desc: "r/EngineeringResumes ATS single-column serif · monochrome",
  },
  {
    value: "engineeringclassic",
    label: "FAANG Classic Blue",
    desc: "Clean sans-serif Raleway · navy section lines & links",
  },
  {
    value: "classic",
    label: "Formal Executive (Classic)",
    desc: "RenderCV Source Sans 3 executive ATS hierarchy",
  },
  {
    value: "sb2nov",
    label: "Google / SWE Classic (sb2nov)",
    desc: "Sourabh Bajaj academic/FAANG Computer Modern style",
  },
  {
    value: "harvard",
    label: "Harvard Formal",
    desc: "Centered formal dividers · traditional academic serif",
  },
];

function extractGithubFromKb(item: KBProjectItem): string {
  if (item.github_url) return item.github_url;
  const m = (item.content || "").match(/https?:\/\/github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+/i);
  return m ? m[0].replace(/[.,);]+$/, "") : "";
}

function parseLinesToArray(raw: string): string[] {
  return raw
    .split(/\r?\n/)
    .map((line) => line.replace(/^\s*[•\-*]\s*/, "").trim())
    .filter(Boolean);
}

export default function ResumePage() {
  const [resumes, setResumes] = useState<ResumeVersion[]>([]);
  const [resumeName, setResumeName] = useState("Master Resume");
  const [theme, setTheme] = useState<RenderCVTheme>("engineeringresumes");
  const [formData, setFormData] = useState<StructuredResumeData>(EMPTY_DATA);

  const [kbProjects, setKbProjects] = useState<KBProjectItem[]>([]);
  const [kbAdvice, setKbAdvice] = useState<KBResumeAdvice | null>(null);
  const [showKbPanel, setShowKbPanel] = useState(true);

  const [previewPdfUrl, setPreviewPdfUrl] = useState<string | null>(null);
  const [previewPages, setPreviewPages] = useState<number>(1);
  const [compactPreview, setCompactPreview] = useState(false);
  const [popupTarget, setPopupTarget] = useState<PdfViewerTarget | null>(null);

  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [rendering, setRendering] = useState(false);
  const [loadingAdvice, setLoadingAdvice] = useState(false);
  const [prefilling, setPrefilling] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [resumeTab, setResumeTab] = useState<"original" | "tailored">("original");
  const [reviewingResume, setReviewingResume] = useState<ResumeVersion | null>(null);
  const [reviewViewTab, setReviewViewTab] = useState<"changes" | "original">("changes");
  const [reviewingBusy, setReviewingBusy] = useState(false);

  const pdfInputRef = useRef<HTMLInputElement>(null);

  const originalResumes = resumes.filter((r) => !r.job_match_id && !r.source_resume_id);
  const tailoredResumes = resumes.filter((r) => Boolean(r.job_match_id || r.source_resume_id));

  async function handleReviewDecision(resumeId: string, decision: "approve" | "reject") {
    setReviewingBusy(true);
    try {
      const res = await reviewTailoredResume(resumeId, decision);
      setResumes((prev) =>
        prev.map((r) => (r.id === resumeId ? { ...r, ...res.resume } : r))
      );
      if (reviewingResume?.id === resumeId) {
        setReviewingResume((prev) => (prev ? { ...prev, ...res.resume } : null));
      }
      notify(`Resume ${decision === "approve" ? "approved" : "rejected"}.`);
    } catch (err) {
      setErrorMsg((err as Error).message);
    } finally {
      setReviewingBusy(false);
    }
  }

  function notify(msg: string) {
    setErrorMsg(null);
    setStatusMsg(msg);
    setTimeout(() => setStatusMsg(null), 4500);
  }

  async function refreshPreview(
    targetData: StructuredResumeData = formData,
    targetTheme: RenderCVTheme = theme,
    useCompact = compactPreview
  ) {
    if (!targetData.name.trim()) return;
    setRendering(true);
    setErrorMsg(null);
    try {
      const { blob, pageCount } = await renderRendercvPreview({
        data: targetData,
        theme: targetTheme,
        compact: useCompact,
      });
      const nextUrl = URL.createObjectURL(blob);
      setPreviewPdfUrl((prev) => {
        if (prev && prev.startsWith("blob:")) URL.revokeObjectURL(prev);
        return nextUrl;
      });
      setPreviewPages(pageCount);
    } catch (err) {
      setErrorMsg((err as Error).message);
    } finally {
      setRendering(false);
    }
  }

  async function loadAll() {
    setLoading(true);
    try {
      const { data: userResp } = await supabase.auth.getUser();
      if (!userResp.user) return;

      const [masterRes, list] = await Promise.all([
        getMasterResume().catch(() => null),
        listResumes().catch(() => [] as ResumeVersion[]),
      ]);
      setResumes(list);

      if (masterRes) {
        setKbProjects(masterRes.kb_projects || []);
        if (masterRes.name) setResumeName(masterRes.name);
        if (masterRes.theme) setTheme(masterRes.theme);
        if (masterRes.data) {
          setFormData(masterRes.data);
          if (masterRes.pdf_url) {
            setPreviewPdfUrl(masterRes.pdf_url);
          } else {
            refreshPreview(masterRes.data, masterRes.theme || "engineeringresumes", false);
          }
        } else if (masterRes.extracted_text?.trim()) {
          // Existing user had only PDF text saved — one-time prefill into Master Form
          setPrefilling(true);
          try {
            const parsed = await prefillMasterResume();
            setFormData(parsed.data);
            await refreshPreview(parsed.data, masterRes.theme || "engineeringresumes", false);
            notify("Auto-populated Master Resume Form from your active PDF — review links & click Save Master Resume!");
          } catch {
            // ignore auto-prefill errors if Groq key missing
          } finally {
            setPrefilling(false);
          }
        }
      }
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadAll();
    return () => {
      setPreviewPdfUrl((prev) => {
        if (prev && prev.startsWith("blob:")) URL.revokeObjectURL(prev);
        return null;
      });
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function handleSaveMaster() {
    if (!formData.name.trim()) {
      setErrorMsg("Enter your Full Name in the Header section before saving.");
      return;
    }
    setBusy(true);
    setErrorMsg(null);
    try {
      const res = await saveMasterResume({
        name: resumeName || "Master Resume",
        theme,
        data: formData,
      });
      setPreviewPages(res.page_count);
      if (res.resume.pdf_url) {
        setPreviewPdfUrl((prev) => {
          if (prev && prev.startsWith("blob:")) URL.revokeObjectURL(prev);
          return res.resume.pdf_url || null;
        });
      }
      const list = await listResumes().catch(() => resumes);
      setResumes(list);
      notify(`Saved Master Resume (${res.page_count} A4 page · ${res.theme}) — locked for all job tailoring!`);
    } catch (err) {
      setErrorMsg((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function handlePdfPrefillUpload(file: File) {
    setPrefilling(true);
    setErrorMsg(null);
    try {
      const res = await prefillMasterResume(file);
      setFormData(res.data);
      setResumeName(file.name.replace(/\.[^/.]+$/, "") || "Master Resume");
      await refreshPreview(res.data, theme, compactPreview);
      notify(`Imported fields from ${file.name} into the Master Resume Form!`);
    } catch (err) {
      setErrorMsg((err as Error).message);
    } finally {
      setPrefilling(false);
      if (pdfInputRef.current) pdfInputRef.current.value = "";
    }
  }

  async function handleFetchKbAdvice() {
    setLoadingAdvice(true);
    setErrorMsg(null);
    setShowKbPanel(true);
    try {
      const advice = await getResumeKbSuggestions(formData);
      setKbAdvice(advice);
      notify("Loaded personalized suggestions from your Upstash Knowledge Base!");
    } catch (err) {
      setErrorMsg((err as Error).message);
    } finally {
      setLoadingAdvice(false);
    }
  }

  useEffect(() => {
    if (!loading && window.location.hash === "#kb-projects") {
      document.getElementById("kb-projects")?.scrollIntoView();
    }
  }, [loading]);

  function addRawKbProject(item: KBProjectItem) {
    const ghUrl = extractGithubFromKb(item);
    const stackMatch = item.content.match(/Tech Stack:\s*([^\n]+)/i);
    const descLine = item.content
      .split(/\r?\n/)
      .find((l) => l.trim() && !l.startsWith("Repository:") && !l.startsWith("Tech Stack:"));
    const newProj: StructuredProject = {
      name: item.title,
      github_url: ghUrl,
      live_url: "",
      tech_stack: stackMatch ? stackMatch[1].trim() : "",
      date: "",
      summary: "",
      highlights: descLine ? [descLine.replace(/^User Context:\s*|^README & Architecture:\s*/i, "").trim().slice(0, 220)] : [],
    };
    setFormData((prev) => ({
      ...prev,
      projects: [...prev.projects, newProj],
    }));
    notify(`Added "${item.title}" from Knowledge Base to Projects!`);
  }

  function addStructuredAdviceProject(proj: StructuredProject) {
    setFormData((prev) => ({
      ...prev,
      projects: [...prev.projects, proj],
    }));
    notify(`Added "${proj.name}" (with links & metrics) to Projects!`);
  }

  function addSuggestedSkill(skill: string) {
    setFormData((prev) => {
      if (prev.skills.length === 0) {
        return { ...prev, skills: [{ label: "Core Skills", details: skill }] };
      }
      const next = [...prev.skills];
      const existing = next[0].details.trim();
      const parts = existing.split(",").map((s) => s.trim().toLowerCase());
      if (!parts.includes(skill.toLowerCase())) {
        next[0] = {
          ...next[0],
          details: existing ? `${existing}, ${skill}` : skill,
        };
      }
      return { ...prev, skills: next };
    });
  }

  function handleLoadVersionIntoForm(r: ResumeVersion) {
    if (!r.latex_content?.trim().startsWith("{")) {
      setErrorMsg(`"${r.name}" is a legacy upload without structured Master JSON.`);
      return;
    }
    try {
      const parsed = JSON.parse(r.latex_content) as {
        format?: string;
        theme?: RenderCVTheme;
        data?: StructuredResumeData;
      };
      if (parsed.data) {
        const nextTheme = parsed.theme || "engineeringresumes";
        setFormData(parsed.data);
        setTheme(nextTheme);
        setResumeName(r.name);
        refreshPreview(parsed.data, nextTheme, false);
        notify(`Loaded "${r.name}" into the Form Builder!`);
      }
    } catch {
      setErrorMsg("Could not parse structured data for this version.");
    }
  }

  async function handleActivate(id: string) {
    setBusy(true);
    try {
      const updated = await activateResumeVersion(id);
      if (updated.latex_content?.trim().startsWith("{")) {
        handleLoadVersionIntoForm(updated);
      }
      const list = await listResumes();
      setResumes(list);
      notify(`Activated "${updated.name}" for AI agents.`);
    } catch (err) {
      setErrorMsg((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function handleDelete(id: string) {
    await deleteResumeVersion(id);
    setResumes((prev) => prev.filter((r) => r.id !== id));
  }

  function updateField<K extends keyof StructuredResumeData>(
    key: K,
    value: StructuredResumeData[K]
  ) {
    setFormData((prev) => ({ ...prev, [key]: value }));
  }

  function updateEducation(idx: number, patch: Partial<StructuredEducation>) {
    setFormData((prev) => ({
      ...prev,
      education: prev.education.map((ed, i) => (i === idx ? { ...ed, ...patch } : ed)),
    }));
  }

  function updateExperience(idx: number, patch: Partial<StructuredExperience>) {
    setFormData((prev) => ({
      ...prev,
      experience: prev.experience.map((ex, i) => (i === idx ? { ...ex, ...patch } : ex)),
    }));
  }

  function updateProject(idx: number, patch: Partial<StructuredProject>) {
    setFormData((prev) => ({
      ...prev,
      projects: prev.projects.map((pr, i) => (i === idx ? { ...pr, ...patch } : pr)),
    }));
  }

  function updateSkillRow(idx: number, patch: Partial<StructuredSkillRow>) {
    setFormData((prev) => ({
      ...prev,
      skills: prev.skills.map((sk, i) => (i === idx ? { ...sk, ...patch } : sk)),
    }));
  }

  return (
    <div className="space-y-6">
      {/* Reference-aligned Resumes Header & Original | Tailored Tabs */}
      <div className="space-y-4 border-b border-[#2b2835] pb-4">
        <div className="flex items-center justify-between gap-3">
          <h1 className="text-2xl font-bold tracking-tight text-[#f5f3fa] sm:text-3xl">
            Resumes
          </h1>
          <Link
            href="/copilot"
            aria-label="Back to Chat"
            className="inline-flex h-8 w-8 items-center justify-center rounded-full border border-[#363244] bg-[#211f2a] text-[#a9a6b5] hover:text-white"
          >
            <X className="h-4 w-4" />
          </Link>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="inline-flex rounded-full border border-[#363244] bg-[#1a1922] p-0.5 text-xs">
            <button
              type="button"
              onClick={() => {
                setResumeTab("original");
                setReviewingResume(null);
              }}
              className={`rounded-full px-4 py-1.5 font-semibold transition-colors ${
                resumeTab === "original"
                  ? "bg-[#2b2836] text-[#f5f3fa]"
                  : "text-[#8d8998] hover:text-[#d7d2dc]"
              }`}
            >
              Original ({originalResumes.length})
            </button>
            <button
              type="button"
              onClick={() => setResumeTab("tailored")}
              className={`rounded-full px-4 py-1.5 font-semibold transition-colors ${
                resumeTab === "tailored"
                  ? "bg-[#2b2836] text-[#f5f3fa]"
                  : "text-[#8d8998] hover:text-[#d7d2dc]"
              }`}
            >
              Tailored ({tailoredResumes.length})
            </button>
          </div>
        </div>
      </div>

      {resumeTab === "tailored" && (
        <div className="space-y-4">
          <div className="origin-card space-y-3 p-5">
            <div className="text-xs font-semibold text-[#a9a6b5]">Needs you</div>
            {tailoredResumes.length === 0 ? (
              <p className="py-6 text-center text-xs text-[#8d8998]">
                No tailored resumes yet. Open any job or ask Copilot to tailor your resume.
              </p>
            ) : (
              <div className="space-y-2.5">
                {tailoredResumes.map((r) => (
                  <div
                    key={r.id}
                    className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[#343040] bg-[#211f2a] p-3.5"
                  >
                    <div className="flex min-w-0 items-center gap-3">
                      <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[#322c44] text-sm font-extrabold text-[#c7f322]">
                        {(r.name || "T").charAt(0).toUpperCase()}
                      </div>
                      <div className="min-w-0">
                        <div className="truncate text-sm font-semibold text-[#f5f3fa]">
                          {r.name}
                        </div>
                        <div className="text-xs text-[#8d8998]">
                          Made {new Date(r.created_at).toLocaleDateString()} · From Master
                        </div>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      <span
                        className={`inline-flex items-center gap-1.5 text-xs font-medium ${
                          r.review_status === "approved"
                            ? "text-[#9fe6bc]"
                            : r.review_status === "rejected"
                              ? "text-[#ffb4be]"
                              : "text-[#a78bfa]"
                        }`}
                      >
                        <span className="h-1.5 w-1.5 rounded-full bg-current" />
                        {r.review_status === "approved"
                          ? "Approved"
                          : r.review_status === "rejected"
                            ? "Rejected"
                            : "Ready to review"}
                      </span>

                      {r.pdf_url && (
                        <a
                          href={r.pdf_url}
                          download={`${r.name}.pdf`}
                          className="inline-flex items-center gap-1 rounded-full border border-[#3a3647] bg-[#191820] px-3 py-1 text-xs font-medium text-[#d7d2dc] hover:text-white"
                        >
                          <Download className="h-3 w-3" /> PDF
                        </a>
                      )}
                      {r.pdf_url && (
                        <button
                          type="button"
                          onClick={() =>
                            setPopupTarget({
                              id: r.id,
                              title: r.name,
                              pdfUrl: r.pdf_url,
                              latexContent: r.latex_content,
                            })
                          }
                          className="inline-flex items-center gap-1 rounded-full border border-[#3a3647] bg-[#191820] px-3 py-1 text-xs font-medium text-[#d7d2dc] hover:text-white"
                        >
                          Preview
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => {
                          setReviewingResume(r);
                          setReviewViewTab("changes");
                        }}
                        className="rounded-full bg-[#c7f322] px-3.5 py-1 text-xs font-bold text-[#151515] hover:bg-[#dcff63]"
                      >
                        Review
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          {reviewingResume && (
            <div className="origin-card space-y-4 p-5">
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#2f2c3a] pb-3">
                <div>
                  <div className="text-xs text-[#8d8998]">Tailored resume</div>
                  <h2 className="text-base font-bold text-[#f5f3fa]">
                    {reviewingResume.name}
                  </h2>
                </div>
                <div className="flex items-center gap-2">
                  <div className="inline-flex rounded-full border border-[#363244] bg-[#1a1922] p-0.5 text-xs">
                    <button
                      type="button"
                      onClick={() => setReviewViewTab("changes")}
                      className={`rounded-full px-3 py-1 font-semibold ${
                        reviewViewTab === "changes"
                          ? "bg-[#2b2836] text-[#f5f3fa]"
                          : "text-[#8d8998]"
                      }`}
                    >
                      Changes
                    </button>
                    <button
                      type="button"
                      onClick={() => setReviewViewTab("original")}
                      className={`rounded-full px-3 py-1 font-semibold ${
                        reviewViewTab === "original"
                          ? "bg-[#2b2836] text-[#f5f3fa]"
                          : "text-[#8d8998]"
                      }`}
                    >
                      Original
                    </button>
                  </div>
                  <button
                    type="button"
                    onClick={() => setReviewingResume(null)}
                    aria-label="Close review"
                    className="inline-flex h-8 w-8 items-center justify-center rounded-full border border-[#363244] bg-[#211f2a] text-[#a9a6b5] hover:text-white"
                  >
                    <X className="h-4 w-4" />
                  </button>
                </div>
              </div>

              {reviewViewTab === "changes" ? (
                <div className="space-y-2.5">
                  {Array.isArray(reviewingResume.change_set) &&
                  reviewingResume.change_set.length > 0 ? (
                    reviewingResume.change_set.map((chg, idx) => (
                      <div
                        key={idx}
                        className="rounded-xl border border-[#343040] bg-[#211f2a] p-3 text-xs"
                      >
                        <div className="font-semibold text-[#c7f322]">
                          {chg.section || "Tailored edit"}
                        </div>
                        {chg.before && (
                          <div className="mt-1 text-[#8d8998] line-through">
                            {chg.before}
                          </div>
                        )}
                        <div className="mt-1 text-[#f5f3fa]">{chg.after}</div>
                      </div>
                    ))
                  ) : (
                    <p className="text-xs text-[#a9a6b5]">
                      Tailored from your Master Resume and Knowledge Base projects.
                    </p>
                  )}
                </div>
              ) : (
                <p className="text-xs text-[#a9a6b5]">
                  Your original Master Resume remains untouched. Switch to the Original tab to edit or inspect it.
                </p>
              )}

              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[#2f2c3a] pt-3">
                <span className="text-xs text-[#8d8998]">
                  Made from your original · 1 page
                </span>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={reviewingBusy}
                    onClick={() => handleReviewDecision(reviewingResume.id, "approve")}
                    className="rounded-full bg-[#c7f322] px-4 py-1.5 text-xs font-bold text-[#151515] hover:bg-[#dcff63] disabled:opacity-50"
                  >
                    Approve version
                  </button>
                  <button
                    type="button"
                    disabled={reviewingBusy}
                    onClick={() => handleReviewDecision(reviewingResume.id, "reject")}
                    className="rounded-full border border-[#5d2d37] bg-[#2a1a1f] px-4 py-1.5 text-xs font-semibold text-[#ffb4be] disabled:opacity-50"
                  >
                    Reject
                  </button>
                  {reviewingResume.pdf_url && (
                    <a
                      href={reviewingResume.pdf_url}
                      download={`${reviewingResume.name}.pdf`}
                      className="inline-flex items-center gap-1.5 rounded-full border border-[#3a3647] bg-[#211f2a] px-4 py-1.5 text-xs font-semibold text-[#f5f3fa]"
                    >
                      <Download className="h-3.5 w-3.5" />
                      Download PDF
                    </a>
                  )}
                </div>
              </div>
            </div>
          )}
        </div>
      )}

      {resumeTab === "original" && (
      <div className="space-y-6">
      {/* Reference 09: Clean "Your resume" group card */}
      <div className="origin-card space-y-3 p-5">
        <div className="flex items-center justify-between">
          <span className="text-xs font-semibold text-[#a1a1b2]">Your resume</span>
          <button
            type="button"
            onClick={() => pdfInputRef.current?.click()}
            disabled={prefilling}
            className="text-xs font-semibold text-[#f4f4f8] hover:text-[#c7f322] disabled:opacity-50"
          >
            {prefilling ? "Importing…" : "Replace"}
          </button>
        </div>
        {originalResumes.length > 0 ? (
          <div className="space-y-2">
            {originalResumes.slice(0, 2).map((orig) => (
              <div
                key={orig.id}
                className="flex items-center justify-between gap-3 rounded-xl border border-white/10 bg-[#121218] p-3.5"
              >
                <div className="flex min-w-0 items-center gap-3">
                  <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-white/10 bg-[#1b1b24] text-xs font-bold text-[#c7f322]">
                    {(orig.name || "R").charAt(0).toUpperCase()}
                  </div>
                  <div className="min-w-0">
                    <div className="truncate text-sm font-semibold text-[#f4f4f8]">
                      {orig.name}
                    </div>
                    <div className="text-xs text-[#8e8ea0]">
                      uploaded {new Date(orig.created_at).toLocaleDateString()}
                    </div>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() =>
                    setPopupTarget({
                      id: orig.id,
                      title: orig.name,
                      pdfUrl: orig.pdf_url,
                      latexContent: orig.latex_content,
                    })
                  }
                  className="rounded-full border border-white/10 bg-[#1b1b24] px-4 py-1.5 text-xs font-medium text-[#f4f4f8] hover:border-[#c7f322]/60"
                >
                  Open
                </button>
              </div>
            ))}
          </div>
        ) : (
          <p className="py-3 text-xs text-[#8e8ea0]">
            No master resume saved yet. Import a PDF or fill the builder below.
          </p>
        )}
      </div>

      {/* Builder Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-sm font-semibold text-[#a1a1b2]">
          Master Resume Editor
        </h2>

        <div className="flex flex-wrap items-center gap-2">
          <input
            ref={pdfInputRef}
            type="file"
            accept=".pdf"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) handlePdfPrefillUpload(f);
            }}
          />
          <button
            type="button"
            onClick={() => pdfInputRef.current?.click()}
            disabled={prefilling}
            className="origin-pill inline-flex items-center gap-1.5 rounded-full border border-originSlate/25 bg-white px-4 py-2 text-xs font-medium text-originInk hover:border-originDeep disabled:opacity-50"
          >
            {prefilling ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Upload className="h-3.5 w-3.5" />}
            {prefilling ? "Parsing PDF..." : "Import Existing PDF"}
          </button>

          <button
            type="button"
            onClick={handleFetchKbAdvice}
            disabled={loadingAdvice}
            className="origin-pill inline-flex items-center gap-1.5 rounded-full border border-originCerulean/35 bg-originMist/30 px-4 py-2 text-xs font-medium text-originDeep hover:bg-originMist/55 disabled:opacity-50"
          >
            {loadingAdvice ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5" />}
            KB Resume Suggestions
          </button>

          <button
            type="button"
            onClick={() => refreshPreview(formData, theme, compactPreview)}
            disabled={rendering}
            className="origin-pill inline-flex items-center gap-1.5 rounded-full border border-originSlate/25 bg-white px-4 py-2 text-xs font-medium text-originInk hover:border-originDeep disabled:opacity-50"
          >
            {rendering ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Play className="h-3.5 w-3.5 fill-current" />}
            {rendering ? "Rendering..." : "Preview PDF"}
          </button>

          <button
            type="button"
            onClick={handleSaveMaster}
            disabled={busy}
            className="origin-pill origin-btn-mono inline-flex items-center gap-1.5 rounded-full bg-originDeep px-5 py-2 text-white hover:bg-originCerulean disabled:opacity-50"
          >
            {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />}
            Save Master Resume
          </button>
        </div>
      </div>

      {statusMsg && (
        <div className="flex items-center gap-2 rounded-full border border-teal-200 bg-teal-50 px-5 py-3 text-xs font-medium text-originSuccess">
          <CheckCircle2 className="h-4 w-4 shrink-0" />
          <span>{statusMsg}</span>
        </div>
      )}
      {errorMsg && (
        <div className="whitespace-pre-wrap rounded-2xl border border-red-200 bg-red-50 px-5 py-3 text-xs font-medium text-originDanger">
          {errorMsg}
        </div>
      )}

      {/* Saved Resume Versions */}
      <div className="origin-card space-y-3 p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-semibold text-originInk">
            Saved Resume Versions (Master &amp; Job-Tailored PDFs)
          </h2>
          <input
            value={resumeName}
            onChange={(e) => setResumeName(e.target.value)}
            placeholder="Version name (e.g., Master Resume)"
            className="w-full rounded-full border border-originSlate/25 bg-originCanvas px-4 py-2 text-xs font-medium text-originInk outline-none focus:border-originDeep sm:w-auto sm:min-w-[220px]"
          />
        </div>

        {loading ? (
          <p className="text-xs text-originSlate">Loading saved resumes &amp; Knowledge Base...</p>
        ) : resumes.length === 0 ? (
          <p className="text-xs text-originSlate">
            No saved resumes yet. Fill the Master Resume Form below and click <strong>Save Master Resume</strong>.
          </p>
        ) : (
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {resumes.map((r) => {
              const hasJson = r.latex_content?.trim().startsWith("{");
              return (
                <div
                  key={r.id}
                  className={`flex flex-col justify-between gap-3 rounded-xl border p-4 ${
                    r.is_active
                      ? "border-originCerulean bg-originMist/25"
                      : "border-originMist/60 bg-originCanvas"
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <div className="text-sm font-semibold text-originInk">{r.name}</div>
                      <div className="text-[11px] text-originSubtle">
                        {r.job_match_id ? "Tailored Job Resume" : "Master Template"} ·{" "}
                        {r.extracted_text.length.toLocaleString()} chars
                      </div>
                    </div>
                    {r.is_active && (
                      <span className="rounded-full bg-teal-50 px-2.5 py-0.5 text-[10px] font-semibold text-originSuccess">
                        Active Master
                      </span>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5">
                    {!r.is_active && (
                      <Button
                        size="sm"
                        variant="filled"
                        icon={<Check />}
                        onClick={() => handleActivate(r.id)}
                        disabled={busy}
                      >
                        Set Active
                      </Button>
                    )}
                    {hasJson && (
                      <Button
                        size="sm"
                        icon={<FileText />}
                        onClick={() => handleLoadVersionIntoForm(r)}
                      >
                        Load Form
                      </Button>
                    )}
                    {(r.pdf_url || hasJson) && (
                      <Button
                        size="sm"
                        icon={<Eye />}
                        onClick={() =>
                          setPopupTarget({
                            id: r.id,
                            title: r.name,
                            pdfUrl: r.pdf_url,
                            latexContent: r.latex_content,
                          })
                        }
                      >
                        View
                      </Button>
                    )}
                    {r.pdf_url && (
                      <a href={r.pdf_url} target="_blank" rel="noreferrer" aria-label="Download PDF">
                        <Button size="sm" icon={<Download />} aria-label="Download PDF" />
                      </a>
                    )}
                    <div className="ml-auto">
                      <Button
                        size="sm"
                        destructive
                        icon={<Trash2 />}
                        onClick={() => handleDelete(r.id)}
                        aria-label="Delete resume version"
                      />
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Main Split Builder: Structured Form (Left) + Genuine Compiled RenderCV PDF (Right) */}
      <div className="grid items-start gap-6 lg:grid-cols-12">
        {/* LEFT COLUMN: Formal RenderCV Theme + KB Assistant + Master Form */}
        <div className="space-y-5 lg:col-span-7">
          {/* Formal Template Selector */}
          <div className="origin-card space-y-3 p-5">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold text-originInk">
                1. Choose Formal RenderCV Template
              </h2>
              <span className="rounded-full bg-originMist/45 px-2.5 py-0.5 font-mono text-[10px] text-originDeep">
                A4 · ATS Verified
              </span>
            </div>
            <div className="grid gap-2 sm:grid-cols-2">
              {FORMAL_THEMES.map((t) => {
                const selected = theme === t.value;
                return (
                  <button
                    key={t.value}
                    type="button"
                    onClick={() => {
                      setTheme(t.value);
                      refreshPreview(formData, t.value, compactPreview);
                    }}
                    className={`rounded-xl border p-3 text-left transition ${
                      selected
                        ? "border-originDeep bg-originMist/30 ring-1 ring-originDeep"
                        : "border-originMist bg-originCanvas hover:border-originCerulean"
                    }`}
                  >
                    <div className="text-xs font-semibold text-originInk">{t.label}</div>
                    <div className="mt-0.5 text-[11px] text-originSubtle">{t.desc}</div>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Knowledge Base Projects & AI Suggestions Helper */}
          <div id="kb-projects" className="origin-card scroll-mt-24 space-y-3 p-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="flex items-center gap-1.5 text-sm font-semibold text-originInk">
                <FolderGit2 className="h-4 w-4 text-originCerulean" />
                Knowledge Base Projects &amp; Builder Assistant
              </h2>
              <button
                type="button"
                onClick={() => setShowKbPanel((v) => !v)}
                className="text-xs font-medium text-originCerulean hover:underline"
              >
                {showKbPanel ? "Hide" : "Show"} ({kbProjects.length} KB project(s))
              </button>
            </div>

            {showKbPanel && (
              <div className="space-y-3">
                {kbProjects.length === 0 ? (
                  <p className="text-xs text-originSlate">
                    No Knowledge Base projects found yet. Connect GitHub in{" "}
                    <a href="/knowledge" className="font-medium text-originCerulean underline">
                      Knowledge Base
                    </a>{" "}
                    to auto-import projects with repo links.
                  </p>
                ) : (
                  <div className="grid gap-2 sm:grid-cols-2">
                    {kbProjects.map((item) => {
                      const ghUrl = extractGithubFromKb(item);
                      return (
                        <div
                          key={item.id}
                          className="origin-surface flex flex-col justify-between gap-2 p-3"
                        >
                          <div>
                            <div className="flex items-start justify-between gap-2">
                              <span className="text-xs font-semibold text-originInk">
                                {item.title}
                              </span>
                              {ghUrl && (
                                <a
                                  href={ghUrl}
                                  target="_blank"
                                  rel="noreferrer"
                                  title={ghUrl}
                                  className="inline-flex shrink-0 items-center gap-1 text-[10px] font-medium text-originCerulean hover:underline"
                                >
                                  <Github className="h-3 w-3" /> GitHub
                                </a>
                              )}
                            </div>
                            <p className="mt-1 line-clamp-2 text-[11px] text-originSubtle">
                              {item.content}
                            </p>
                          </div>
                          <button
                            type="button"
                            onClick={() => addRawKbProject(item)}
                            className="inline-flex items-center justify-center gap-1 rounded-full border border-originCerulean/30 bg-white px-3 py-1 text-[11px] font-medium text-originDeep hover:bg-originMist/40"
                          >
                            <Plus className="h-3 w-3" /> Add to Resume Projects
                          </button>
                        </div>
                      );
                    })}
                  </div>
                )}

                {kbAdvice && (
                  <div className="space-y-3 rounded-xl border border-originCerulean/25 bg-sky-50/60 p-4">
                    <div className="flex items-center gap-1.5 text-xs font-semibold text-originDeep">
                      <Lightbulb className="h-3.5 w-3.5 text-originCerulean" />
                      AI Suggestions from Your Knowledge Base
                    </div>

                    {kbAdvice.skills_to_add.length > 0 && (
                      <div className="space-y-1.5">
                        <div className="text-[11px] font-medium text-originSubtle">
                          Click to add KB-backed skills:
                        </div>
                        <div className="flex flex-wrap gap-1.5">
                          {kbAdvice.skills_to_add.map((sk) => (
                            <button
                              key={sk}
                              type="button"
                              onClick={() => addSuggestedSkill(sk)}
                              className="rounded-full border border-originCerulean/30 bg-white px-2.5 py-1 text-[11px] font-medium text-originDeep hover:bg-originDeep hover:text-white"
                            >
                              + {sk}
                            </button>
                          ))}
                        </div>
                      </div>
                    )}

                    {kbAdvice.bullet_improvements.length > 0 && (
                      <ul className="list-disc space-y-1 pl-4 text-xs text-originInk">
                        {kbAdvice.bullet_improvements.map((tip, i) => (
                          <li key={i}>{tip}</li>
                        ))}
                      </ul>
                    )}

                    {kbAdvice.recommended_projects.length > 0 && (
                      <div className="space-y-2">
                        <div className="text-[11px] font-medium text-originSubtle">
                          AI-Formatted KB Project Cards (click to insert with clickable link + metrics):
                        </div>
                        <div className="grid gap-2">
                          {kbAdvice.recommended_projects.map((pr, idx) => (
                            <div
                              key={idx}
                              className="flex items-center justify-between gap-2 rounded-lg border border-originMist bg-white px-3 py-2 text-xs"
                            >
                              <div className="min-w-0">
                                <div className="truncate font-semibold text-originInk">
                                  {pr.name}
                                  {pr.github_url && (
                                    <a
                                      href={pr.github_url}
                                      target="_blank"
                                      rel="noreferrer"
                                      className="ml-2 font-normal text-originCerulean hover:underline"
                                    >
                                      GitHub ↗
                                    </a>
                                  )}
                                </div>
                                <div className="truncate text-[11px] text-originSubtle">
                                  {pr.tech_stack}
                                </div>
                              </div>
                              <button
                                type="button"
                                onClick={() => addStructuredAdviceProject(pr)}
                                className="shrink-0 rounded-full bg-originDeep px-3 py-1 text-[11px] font-medium text-white hover:bg-originCerulean"
                              >
                                + Insert
                              </button>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Section 2: Header & Contact Info */}
          <div className="origin-card space-y-3 p-5">
            <h2 className="text-sm font-semibold text-originInk">2. Header &amp; Contact Links</h2>
            <div className="grid gap-3 sm:grid-cols-2">
              <input
                value={formData.name}
                onChange={(e) => updateField("name", e.target.value)}
                placeholder="Full Name *"
                className="rounded-full border border-originSlate/25 bg-originCanvas px-4 py-2 text-xs text-originInk outline-none focus:border-originDeep"
              />
              <input
                value={formData.headline}
                onChange={(e) => updateField("headline", e.target.value)}
                placeholder="Headline (e.g., AI/ML Engineer)"
                className="rounded-full border border-originSlate/25 bg-originCanvas px-4 py-2 text-xs text-originInk outline-none focus:border-originDeep"
              />
              <input
                value={formData.location}
                onChange={(e) => updateField("location", e.target.value)}
                placeholder="Location (e.g., Chennai, India)"
                className="rounded-full border border-originSlate/25 bg-originCanvas px-4 py-2 text-xs text-originInk outline-none focus:border-originDeep"
              />
              <input
                type="email"
                value={formData.email}
                onChange={(e) => updateField("email", e.target.value)}
                placeholder="Email"
                className="rounded-full border border-originSlate/25 bg-originCanvas px-4 py-2 text-xs text-originInk outline-none focus:border-originDeep"
              />
              <input
                value={formData.phone}
                onChange={(e) => updateField("phone", e.target.value)}
                placeholder="Phone (+91 9876543210)"
                className="rounded-full border border-originSlate/25 bg-originCanvas px-4 py-2 text-xs text-originInk outline-none focus:border-originDeep"
              />
              <input
                value={formData.website}
                onChange={(e) => updateField("website", e.target.value)}
                placeholder="Portfolio Website URL"
                className="rounded-full border border-originSlate/25 bg-originCanvas px-4 py-2 text-xs text-originInk outline-none focus:border-originDeep"
              />
              <input
                value={formData.github_username}
                onChange={(e) => updateField("github_username", e.target.value)}
                placeholder="GitHub Username (e.g., PR-HARIHARAN)"
                className="rounded-full border border-originSlate/25 bg-originCanvas px-4 py-2 text-xs text-originInk outline-none focus:border-originDeep"
              />
              <input
                value={formData.linkedin_username}
                onChange={(e) => updateField("linkedin_username", e.target.value)}
                placeholder="LinkedIn Username (e.g., pr-hariharan)"
                className="rounded-full border border-originSlate/25 bg-originCanvas px-4 py-2 text-xs text-originInk outline-none focus:border-originDeep"
              />
              <input
                value={formData.extra_links.join(", ")}
                onChange={(e) =>
                  updateField(
                    "extra_links",
                    e.target.value
                      .split(",")
                      .map((s) => s.trim())
                      .filter(Boolean)
                  )
                }
                placeholder="Extra Profile URLs comma-separated (e.g., https://leetcode.com/u/...)"
                className="rounded-full border border-originSlate/25 bg-originCanvas px-4 py-2 text-xs text-originInk outline-none focus:border-originDeep sm:col-span-2"
              />
            </div>
          </div>

          {/* Section 3: Education */}
          <div className="origin-card space-y-3 p-5">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold text-originInk">3. Education (Locked on Tailor)</h2>
              <button
                type="button"
                onClick={() =>
                  updateField("education", [
                    ...formData.education,
                    { institution: "", area: "", degree: "", date: "", location: "", highlights: [] },
                  ])
                }
                className="inline-flex items-center gap-1 rounded-full bg-originMist/45 px-3 py-1 text-xs font-medium text-originDeep hover:bg-originMist"
              >
                <Plus className="h-3 w-3" /> Add Education
              </button>
            </div>
            {formData.education.map((ed, idx) => (
              <div key={idx} className="origin-surface space-y-2.5 p-3.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-mono text-[10px] uppercase text-originSlate">
                    Education #{idx + 1}
                  </span>
                  <button
                    type="button"
                    onClick={() =>
                      updateField(
                        "education",
                        formData.education.filter((_, i) => i !== idx)
                      )
                    }
                    className="text-originDanger hover:opacity-80"
                    aria-label="Remove education"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
                <div className="grid gap-2 sm:grid-cols-2">
                  <input
                    value={ed.institution}
                    onChange={(e) => updateEducation(idx, { institution: e.target.value })}
                    placeholder="Institution / University"
                    className="rounded-lg border border-originMist bg-white px-3 py-1.5 text-xs text-originInk outline-none sm:col-span-2"
                  />
                  <input
                    value={ed.degree}
                    onChange={(e) => updateEducation(idx, { degree: e.target.value })}
                    placeholder="Degree (e.g., B.Tech)"
                    className="rounded-lg border border-originMist bg-white px-3 py-1.5 text-xs text-originInk outline-none"
                  />
                  <input
                    value={ed.area}
                    onChange={(e) => updateEducation(idx, { area: e.target.value })}
                    placeholder="Major / Area"
                    className="rounded-lg border border-originMist bg-white px-3 py-1.5 text-xs text-originInk outline-none"
                  />
                  <input
                    value={ed.date}
                    onChange={(e) => updateEducation(idx, { date: e.target.value })}
                    placeholder="Dates (e.g., Sep 2023 - May 2027)"
                    className="rounded-lg border border-originMist bg-white px-3 py-1.5 text-xs text-originInk outline-none"
                  />
                  <input
                    value={ed.location}
                    onChange={(e) => updateEducation(idx, { location: e.target.value })}
                    placeholder="Location"
                    className="rounded-lg border border-originMist bg-white px-3 py-1.5 text-xs text-originInk outline-none"
                  />
                </div>
                <textarea
                  rows={2}
                  value={ed.highlights.join("\n")}
                  onChange={(e) =>
                    updateEducation(idx, { highlights: parseLinesToArray(e.target.value) })
                  }
                  placeholder="Highlights (1 per line: CGPA: 8.3/10, Coursework: DSA, ML, OS)"
                  className="w-full rounded-lg border border-originMist bg-white px-3 py-1.5 text-xs text-originInk outline-none"
                />
              </div>
            ))}
          </div>

          {/* Section 4: Experience */}
          <div className="origin-card space-y-3 p-5">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold text-originInk">4. Experience (Locked on Tailor)</h2>
              <button
                type="button"
                onClick={() =>
                  updateField("experience", [
                    ...formData.experience,
                    { company: "", position: "", date: "", location: "", highlights: [] },
                  ])
                }
                className="inline-flex items-center gap-1 rounded-full bg-originMist/45 px-3 py-1 text-xs font-medium text-originDeep hover:bg-originMist"
              >
                <Plus className="h-3 w-3" /> Add Experience
              </button>
            </div>
            {formData.experience.map((ex, idx) => (
              <div key={idx} className="origin-surface space-y-2.5 p-3.5">
                <div className="flex items-center justify-between">
                  <span className="font-mono text-[10px] uppercase text-originSlate">
                    Experience #{idx + 1}
                  </span>
                  <button
                    type="button"
                    onClick={() =>
                      updateField(
                        "experience",
                        formData.experience.filter((_, i) => i !== idx)
                      )
                    }
                    className="text-originDanger hover:opacity-80"
                    aria-label="Remove experience"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
                <div className="grid gap-2 sm:grid-cols-2">
                  <input
                    value={ex.company}
                    onChange={(e) => updateExperience(idx, { company: e.target.value })}
                    placeholder="Company"
                    className="rounded-lg border border-originMist bg-white px-3 py-1.5 text-xs text-originInk outline-none"
                  />
                  <input
                    value={ex.position}
                    onChange={(e) => updateExperience(idx, { position: e.target.value })}
                    placeholder="Role / Position"
                    className="rounded-lg border border-originMist bg-white px-3 py-1.5 text-xs text-originInk outline-none"
                  />
                  <input
                    value={ex.date}
                    onChange={(e) => updateExperience(idx, { date: e.target.value })}
                    placeholder="Dates (e.g., Apr 2025 - Sep 2025)"
                    className="rounded-lg border border-originMist bg-white px-3 py-1.5 text-xs text-originInk outline-none"
                  />
                  <input
                    value={ex.location}
                    onChange={(e) => updateExperience(idx, { location: e.target.value })}
                    placeholder="Location (optional)"
                    className="rounded-lg border border-originMist bg-white px-3 py-1.5 text-xs text-originInk outline-none"
                  />
                </div>
                <textarea
                  rows={3}
                  value={ex.highlights.join("\n")}
                  onChange={(e) =>
                    updateExperience(idx, { highlights: parseLinesToArray(e.target.value) })
                  }
                  placeholder="Impact bullets (1 per line; **bold** supported)"
                  className="w-full rounded-lg border border-originMist bg-white px-3 py-1.5 text-xs text-originInk outline-none"
                />
              </div>
            ))}
          </div>

          {/* Section 5: Projects (with Clickable GitHub & Live Links!) */}
          <div className="origin-card space-y-3 p-5">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold text-originInk">
                5. Projects (GitHub Links + Clean Inline Stack)
              </h2>
              <button
                type="button"
                onClick={() =>
                  updateField("projects", [
                    ...formData.projects,
                    {
                      name: "",
                      github_url: "",
                      live_url: "",
                      tech_stack: "",
                      date: "",
                      summary: "",
                      highlights: [],
                    },
                  ])
                }
                className="inline-flex items-center gap-1 rounded-full bg-originMist/45 px-3 py-1 text-xs font-medium text-originDeep hover:bg-originMist"
              >
                <Plus className="h-3 w-3" /> Add Project
              </button>
            </div>
            {formData.projects.map((pr, idx) => (
              <div key={idx} className="origin-surface space-y-2.5 p-3.5">
                <div className="flex items-center justify-between">
                  <span className="font-mono text-[10px] uppercase text-originSlate">
                    Project #{idx + 1}
                  </span>
                  <button
                    type="button"
                    onClick={() =>
                      updateField(
                        "projects",
                        formData.projects.filter((_, i) => i !== idx)
                      )
                    }
                    className="text-originDanger hover:opacity-80"
                    aria-label="Remove project"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
                <div className="grid gap-2 sm:grid-cols-2">
                  <input
                    value={pr.name}
                    onChange={(e) => updateProject(idx, { name: e.target.value })}
                    placeholder="Project Title"
                    className="rounded-lg border border-originMist bg-white px-3 py-1.5 text-xs font-medium text-originInk outline-none sm:col-span-2"
                  />
                  <div className="flex items-center gap-1.5">
                    <input
                      value={pr.github_url}
                      onChange={(e) => updateProject(idx, { github_url: e.target.value })}
                      placeholder="GitHub URL (https://github.com/...)"
                      className="min-w-0 flex-1 rounded-lg border border-originMist bg-white px-3 py-1.5 text-xs text-originInk outline-none"
                    />
                    {pr.github_url.trim() && (
                      <a
                        href={
                          /^https?:\/\//i.test(pr.github_url)
                            ? pr.github_url
                            : `https://${pr.github_url}`
                        }
                        target="_blank"
                        rel="noreferrer"
                        title="Open GitHub Repository"
                        className="rounded-lg border border-originMist bg-white p-1.5 text-originCerulean hover:border-originDeep"
                      >
                        <ExternalLink className="h-3.5 w-3.5" />
                      </a>
                    )}
                  </div>
                  <div className="flex items-center gap-1.5">
                    <input
                      value={pr.live_url}
                      onChange={(e) => updateProject(idx, { live_url: e.target.value })}
                      placeholder="Live / Demo URL (optional)"
                      className="min-w-0 flex-1 rounded-lg border border-originMist bg-white px-3 py-1.5 text-xs text-originInk outline-none"
                    />
                    {pr.live_url.trim() && (
                      <a
                        href={
                          /^https?:\/\//i.test(pr.live_url)
                            ? pr.live_url
                            : `https://${pr.live_url}`
                        }
                        target="_blank"
                        rel="noreferrer"
                        title="Open Live Link"
                        className="rounded-lg border border-originMist bg-white p-1.5 text-originCerulean hover:border-originDeep"
                      >
                        <ExternalLink className="h-3.5 w-3.5" />
                      </a>
                    )}
                  </div>
                  <input
                    value={pr.tech_stack}
                    onChange={(e) => updateProject(idx, { tech_stack: e.target.value })}
                    placeholder="Tech Stack (e.g., Python, LangGraph, FastAPI)"
                    className="rounded-lg border border-originMist bg-white px-3 py-1.5 text-xs text-originInk outline-none"
                  />
                  <input
                    value={pr.date}
                    onChange={(e) => updateProject(idx, { date: e.target.value })}
                    placeholder="Date / Year (optional, e.g., 2025)"
                    className="rounded-lg border border-originMist bg-white px-3 py-1.5 text-xs text-originInk outline-none"
                  />
                </div>
                <textarea
                  rows={3}
                  value={pr.highlights.join("\n")}
                  onChange={(e) =>
                    updateProject(idx, { highlights: parseLinesToArray(e.target.value) })
                  }
                  placeholder="Impact bullets (1 per line; **bold** supported)"
                  className="w-full rounded-lg border border-originMist bg-white px-3 py-1.5 text-xs text-originInk outline-none"
                />
              </div>
            ))}
          </div>

          {/* Section 6: Technical Skills */}
          <div className="origin-card space-y-3 p-5">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold text-originInk">6. Technical Skills</h2>
              <button
                type="button"
                onClick={() =>
                  updateField("skills", [...formData.skills, { label: "", details: "" }])
                }
                className="inline-flex items-center gap-1 rounded-full bg-originMist/45 px-3 py-1 text-xs font-medium text-originDeep hover:bg-originMist"
              >
                <Plus className="h-3 w-3" /> Add Skill Row
              </button>
            </div>
            {formData.skills.map((sk, idx) => (
              <div key={idx} className="flex items-center gap-2">
                <input
                  value={sk.label}
                  onChange={(e) => updateSkillRow(idx, { label: e.target.value })}
                  placeholder="Category (e.g., Languages)"
                  className="w-40 rounded-lg border border-originMist bg-originCanvas px-3 py-1.5 text-xs font-semibold text-originInk outline-none"
                />
                <input
                  value={sk.details}
                  onChange={(e) => updateSkillRow(idx, { details: e.target.value })}
                  placeholder="Comma-separated skills..."
                  className="min-w-0 flex-1 rounded-lg border border-originMist bg-originCanvas px-3 py-1.5 text-xs text-originInk outline-none"
                />
                <button
                  type="button"
                  onClick={() =>
                    updateField(
                      "skills",
                      formData.skills.filter((_, i) => i !== idx)
                    )
                  }
                  className="text-originDanger hover:opacity-80"
                  aria-label="Remove skill category"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
            ))}
          </div>

          {/* Section 7: Achievements & Certifications */}
          <div className="origin-card space-y-3 p-5">
            <h2 className="text-sm font-semibold text-originInk">
              7. Achievements &amp; Certifications (Open Source contribution automatically placed first · Locked on Tailor)
            </h2>
            <textarea
              rows={4}
              value={formData.achievements_and_opensource.join("\n")}
              onChange={(e) =>
                updateField("achievements_and_opensource", parseLinesToArray(e.target.value))
              }
              placeholder="1 per line — add your Open Source contribution (automatically placed #1) plus achievements & certifications..."
              className="w-full rounded-xl border border-originMist bg-originCanvas p-3 text-xs text-originInk outline-none focus:border-originDeep"
            />
          </div>
        </div>

        {/* RIGHT COLUMN: Sticky Live Compiled RenderCV A4 PDF */}
        <div className="origin-card flex flex-col p-5 lg:sticky lg:top-24 lg:col-span-5">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <span className="origin-btn-mono text-originSlate">Live RenderCV A4 PDF</span>
              <span
                className={`rounded-full px-2.5 py-0.5 font-mono text-[10px] font-semibold ${
                  previewPages === 1
                    ? "bg-teal-50 text-originSuccess"
                    : "bg-amber-50 text-originWarn"
                }`}
              >
                {previewPages} {previewPages === 1 ? "Page (Fits A4)" : "Pages (Tighten!)"}
              </span>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  const next = !compactPreview;
                  setCompactPreview(next);
                  refreshPreview(formData, theme, next);
                }}
                className={`rounded-full border px-2.5 py-1 text-[11px] font-medium transition ${
                  compactPreview
                    ? "border-originDeep bg-originDeep text-white"
                    : "border-originMist bg-white text-originSubtle hover:text-originInk"
                }`}
              >
                Compact Margins
              </button>
              {previewPdfUrl && (
                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() =>
                      setPopupTarget({
                        id: "live-preview",
                        title: resumeName || "Master Resume Preview",
                        pdfUrl: previewPdfUrl,
                        latexContent: JSON.stringify(formData),
                      })
                    }
                    className="inline-flex items-center gap-1 rounded-full border border-originMist bg-white px-3 py-1 text-[11px] font-medium text-originInk hover:border-originDeep"
                  >
                    <Eye className="h-3 w-3" /> Full View
                  </button>
                  <a
                    href={previewPdfUrl}
                    download={`${resumeName || "Master_Resume"}.pdf`}
                    className="inline-flex items-center gap-1 rounded-full bg-originMist/45 px-3 py-1 text-[11px] font-medium text-originDeep hover:bg-originMist"
                  >
                    <Download className="h-3 w-3" /> Download PDF
                  </a>
                </div>
              )}
            </div>
          </div>

          {previewPdfUrl ? (
            <iframe
              src={previewPdfUrl}
              title="Formal RenderCV A4 PDF Preview"
              className="h-[460px] w-full rounded-xl border border-originMist bg-white sm:h-[640px] lg:h-[740px]"
            />
          ) : (
            <div className="flex h-[360px] flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-originMist bg-originCanvas/60 p-6 text-center text-xs text-originSlate sm:h-[640px] lg:h-[740px]">
              <FileText className="h-8 w-8 text-originCerulean/60" />
              <p>
                Fill in your Master Resume Form (or click <strong>Import Existing PDF</strong>) and click <strong>Preview PDF</strong> to inspect your RenderCV A4 output with clickable project links.
              </p>
            </div>
          )}
        </div>
      </div>
      </div>
      )}

      <PdfViewerModal
        target={popupTarget}
        compareOptions={resumes
          .filter((r) => r.pdf_url || r.latex_content?.trim().startsWith("{"))
          .map((r) => ({
            id: r.id,
            title: r.name,
            pdfUrl: r.pdf_url,
            latexContent: r.latex_content,
          }))}
        onClose={() => setPopupTarget(null)}
      />
    </div>
  );
}
