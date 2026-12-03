"use client";

import { useEffect, useRef, useState } from "react";
import {
  Save,
  Upload,
  FileText,
  Loader2,
  CheckCircle2,
  Code2,
  Printer,
  Sparkles,
  Trash2,
  Download,
  Check,
  Play,
  Eye,
} from "lucide-react";
import { supabase, type JobMatch, type ResumeVersion } from "@/lib/supabase";
import {
  activateResumeVersion,
  compileLatexToPdf,
  createResumeVersion,
  deleteResumeVersion,
  listResumes,
  tailorLatexResume,
} from "@/lib/api";
import { LatexPreview } from "@/components/LatexPreview";
import { PdfViewerModal, type PdfViewerTarget } from "@/components/PdfViewerModal";

const STARTER_LATEX = `\\documentclass[a4paper,10pt]{article}
\\usepackage[T1]{fontenc}
\\usepackage[utf8]{inputenc}
\\usepackage{geometry}
\\geometry{a4paper,left=0.5in,right=0.5in,top=0.35in,bottom=0.3in}
\\usepackage{hyperref}
\\pagestyle{empty}

\\begin{document}

\\begin{center}
{\\Huge \\textbf{Your Name}} \\\\
your.email@example.com $|$ github.com/yourhandle $|$ Bangalore, India
\\end{center}

\\section*{Education}
\\textbf{B.Tech in Computer Science} \\hfill \\textit{2023 -- 2027}

\\section*{Technical Skills}
Python, FastAPI, Next.js, TypeScript, SQL, LangGraph, PostgreSQL

\\section*{Projects}
\\textbf{AI Daily Job Matcher}
\\begin{itemize}
  \\item Built a multi-agent LangGraph pipeline with Groq and Voyage AI pgvector RAG.
  \\item Deployed FastAPI backend on Render and Next.js frontend on Vercel.
\\end{itemize}

\\end{document}`;

export default function ResumePage() {
  const [activeTab, setActiveTab] = useState<"pdf" | "text" | "latex">("pdf");
  const [resumes, setResumes] = useState<ResumeVersion[]>([]);
  const [jobs, setJobs] = useState<JobMatch[]>([]);

  const [resumeName, setResumeName] = useState("Master Resume");
  const [resumeText, setResumeText] = useState("");
  const [latexCode, setLatexCode] = useState(STARTER_LATEX);
  const [selectedJobId, setSelectedJobId] = useState("");

  const [compiledPdfBlob, setCompiledPdfBlob] = useState<Blob | null>(null);
  const [compiledPdfUrl, setCompiledPdfUrl] = useState<string | null>(null);
  const [storagePdfUrl, setStoragePdfUrl] = useState<string | null>(null);
  const [previewMode, setPreviewMode] = useState<"pdf" | "instant">("instant");
  const [popupTarget, setPopupTarget] = useState<PdfViewerTarget | null>(null);

  const [busy, setBusy] = useState(false);
  const [compiling, setCompiling] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const pdfInputRef = useRef<HTMLInputElement>(null);
  const texInputRef = useRef<HTMLInputElement>(null);
  const instantPreviewRef = useRef<HTMLDivElement>(null);

  async function loadAll() {
    const { data: userResp } = await supabase.auth.getUser();
    if (!userResp.user) return;

    const { data: profile } = await supabase
      .from("user_profiles")
      .select("resume_text")
      .eq("user_id", userResp.user.id)
      .single();
    if (profile?.resume_text) setResumeText(profile.resume_text);

    try {
      const list = await listResumes();
      setResumes(list);
      const active = list.find((r) => r.is_active) || list[0];
      if (active?.latex_content) setLatexCode(active.latex_content);
      if (active?.pdf_url) {
        setStoragePdfUrl(active.pdf_url);
      }
    } catch {
      // ignore if resumes table migration hasn't run yet
    }

    const { data: jobRows } = await supabase
      .from("job_matches")
      .select("*")
      .order("created_at", { ascending: false })
      .limit(20);

    const typedJobs = (jobRows as JobMatch[]) || [];
    setJobs(typedJobs);
    if (typedJobs[0]) setSelectedJobId(typedJobs[0].id);
  }

  useEffect(() => {
    loadAll();
  }, []);

  useEffect(() => {
    return () => {
      if (compiledPdfUrl) URL.revokeObjectURL(compiledPdfUrl);
    };
  }, [compiledPdfUrl]);

  function notify(msg: string) {
    setErrorMsg(null);
    setStatusMsg(msg);
    setTimeout(() => setStatusMsg(null), 4000);
  }

  async function handlePdfUpload(file: File) {
    setBusy(true);
    setErrorMsg(null);
    try {
      const saved = await createResumeVersion({
        name: file.name.replace(/\.[^/.]+$/, "") || resumeName,
        pdf_file: file,
        set_active: true,
      });
      setResumeText(saved.extracted_text);
      if (saved.pdf_url) setStoragePdfUrl(saved.pdf_url);
      await loadAll();
      notify(`Uploaded ${file.name} to Supabase Storage & extracted text for agents.`);
    } catch (err) {
      setErrorMsg((err as Error).message);
    } finally {
      setBusy(false);
      if (pdfInputRef.current) pdfInputRef.current.value = "";
    }
  }

  async function handleSavePlainText() {
    if (!resumeText.trim()) return;
    setBusy(true);
    setErrorMsg(null);
    try {
      await createResumeVersion({
        name: resumeName || "Plain Text Resume",
        extracted_text: resumeText,
        set_active: true,
      });
      await loadAll();
      notify("Saved plain-text resume and set active for AI agents.");
    } catch (err) {
      setErrorMsg((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function handleTexFileUpload(file: File) {
    const content = await file.text();
    setLatexCode(content);
    setResumeName(file.name.replace(/\.[^/.]+$/, "") || "LaTeX Resume");
    setActiveTab("latex");
    notify(`Loaded ${file.name} into the Overleaf LaTeX Editor.`);
  }

  async function handleCompileOverleafPdf(): Promise<Blob | null> {
    if (!latexCode.trim()) return null;
    setCompiling(true);
    setErrorMsg(null);
    try {
      const blob = await compileLatexToPdf(latexCode);
      if (compiledPdfUrl) URL.revokeObjectURL(compiledPdfUrl);
      const url = URL.createObjectURL(blob);
      setCompiledPdfBlob(blob);
      setCompiledPdfUrl(url);
      setPreviewMode("pdf");
      notify("Compiled real A4 PDF via pdflatex!");
      return blob;
    } catch (err) {
      setErrorMsg((err as Error).message);
      return null;
    } finally {
      setCompiling(false);
    }
  }

  async function handleSaveLatexAndPdf() {
    if (!latexCode.trim()) return;
    setBusy(true);
    setErrorMsg(null);
    try {
      let pdfBlob = compiledPdfBlob;
      if (!pdfBlob) {
        pdfBlob = await handleCompileOverleafPdf();
      }
      const pdfFile = pdfBlob
        ? new File([pdfBlob], `${resumeName || "resume"}.pdf`, { type: "application/pdf" })
        : undefined;

      const saved = await createResumeVersion({
        name: resumeName || "LaTeX Resume",
        latex_content: latexCode,
        pdf_file: pdfFile,
        set_active: true,
      });
      setResumeText(saved.extracted_text);
      if (saved.pdf_url) setStoragePdfUrl(saved.pdf_url);
      await loadAll();
      notify("Saved LaTeX + A4 PDF to Supabase Storage and extracted clean text for AI agents.");
    } catch (err) {
      setErrorMsg((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function handleTailorLatex() {
    if (!selectedJobId || !latexCode.trim()) return;
    setBusy(true);
    setErrorMsg(null);
    try {
      const res = await tailorLatexResume({
        latex_content: latexCode,
        job_match_id: selectedJobId,
      });
      setLatexCode(res.tailored_latex);
      setCompiledPdfBlob(null);
      const job = jobs.find((j) => j.id === selectedJobId);
      if (job) setResumeName(`${job.company} — Tailored`);
      notify("Tailored LaTeX with missing ATS keywords! Click Recompile PDF to inspect A4 output.");
    } catch (err) {
      setErrorMsg((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function handleActivate(id: string) {
    setBusy(true);
    try {
      const updated = await activateResumeVersion(id);
      setResumeText(updated.extracted_text);
      if (updated.latex_content) setLatexCode(updated.latex_content);
      if (updated.pdf_url) setStoragePdfUrl(updated.pdf_url);
      await loadAll();
      notify(`Activated "${updated.name}" — plain text synced to AI agents.`);
    } catch (err) {
      setErrorMsg((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function handleDelete(id: string) {
    await deleteResumeVersion(id);
    await loadAll();
  }

  function handleIsolatedA4Print() {
    const target = instantPreviewRef.current?.querySelector(".print-resume-sheet");
    if (!target) return;

    const iframe = document.createElement("iframe");
    iframe.style.position = "fixed";
    iframe.style.right = "0";
    iframe.style.bottom = "0";
    iframe.style.width = "0";
    iframe.style.height = "0";
    iframe.style.border = "0";
    document.body.appendChild(iframe);

    const doc = iframe.contentWindow?.document;
    if (!doc) return;

    const styles = Array.from(document.querySelectorAll('style, link[rel="stylesheet"]'))
      .map((el) => el.outerHTML)
      .join("\n");

    doc.open();
    doc.write(`
      <!DOCTYPE html>
      <html>
        <head>
          <title>${resumeName || "Resume"}</title>
          ${styles}
          <style>
            @page { size: A4 portrait; margin: 0; }
            html, body { margin: 0; padding: 0; background: #fff; }
            .a4-print-root {
              width: 210mm;
              min-height: 297mm;
              padding: 0.32in 0.5in 0.25in 0.5in;
              box-sizing: border-box;
              background: #fff;
              color: #000;
            }
          </style>
        </head>
        <body>
          <div class="a4-print-root">${target.innerHTML}</div>
        </body>
      </html>
    `);
    doc.close();

    iframe.contentWindow?.focus();
    setTimeout(() => {
      iframe.contentWindow?.print();
      setTimeout(() => document.body.removeChild(iframe), 1000);
    }, 350);
  }

  const activeViewerPdf = compiledPdfUrl || storagePdfUrl;

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="font-serif text-4xl font-light tracking-tight text-originInk">
            Resume Studio
          </h1>
          <p className="mt-1 text-sm text-originSubtle">
            Overleaf-style LaTeX compiler, PDF viewer, and Supabase Storage multi-resume manager.
          </p>
        </div>

        <div className="flex max-w-full overflow-x-auto rounded-full border border-originMist bg-white p-1 shadow-sm">
          <button
            onClick={() => setActiveTab("pdf")}
            className={`shrink-0 rounded-full px-3.5 py-1.5 text-xs font-medium transition sm:px-4 ${
              activeTab === "pdf" ? "bg-originDeep text-white" : "text-originSubtle hover:text-originInk"
            }`}
          >
            1. Upload &amp; View PDF
          </button>
          <button
            onClick={() => setActiveTab("text")}
            className={`shrink-0 rounded-full px-3.5 py-1.5 text-xs font-medium transition sm:px-4 ${
              activeTab === "text" ? "bg-originDeep text-white" : "text-originSubtle hover:text-originInk"
            }`}
          >
            2. Paste Text
          </button>
          <button
            onClick={() => setActiveTab("latex")}
            className={`flex shrink-0 items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-medium transition sm:px-4 ${
              activeTab === "latex" ? "bg-originCerulean text-white" : "text-originSubtle hover:text-originInk"
            }`}
          >
            <Code2 className="h-3.5 w-3.5" /> 3. Overleaf LaTeX Studio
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

      {/* Multi-Resume Switcher */}
      <div className="origin-card space-y-3 p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-semibold text-originInk">
            Saved Resumes (Supabase Storage · Choose Active for Agent)
          </h2>
          <input
            value={resumeName}
            onChange={(e) => setResumeName(e.target.value)}
            placeholder="Version name (e.g., Master Resume)"
            className="rounded-full border border-originSlate/25 bg-originCanvas px-4 py-1.5 text-xs font-medium text-originInk outline-none focus:border-originDeep"
          />
        </div>

        {resumes.length === 0 ? (
          <p className="text-xs text-originSlate">
            No saved resume versions yet. Upload a PDF, paste text, or save a LaTeX version below.
          </p>
        ) : (
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {resumes.map((r) => (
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
                      {r.extracted_text.length.toLocaleString()} chars extracted
                      {r.latex_content ? " · LaTeX" : ""}
                      {r.pdf_storage_path ? " · PDF" : ""}
                    </div>
                  </div>
                  {r.is_active && (
                    <span className="rounded-full bg-teal-50 px-2.5 py-0.5 text-[10px] font-semibold text-originSuccess">
                      Active
                    </span>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-1.5">
                  {!r.is_active && (
                    <button
                      onClick={() => handleActivate(r.id)}
                      disabled={busy}
                      className="inline-flex items-center gap-1 rounded-full bg-originDeep px-3 py-1.5 text-[11px] font-semibold text-white hover:bg-originCerulean"
                    >
                      <Check className="h-3 w-3" /> Use for Agent
                    </button>
                  )}
                  {(r.pdf_url || r.latex_content) && (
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
                      className="inline-flex items-center gap-1 rounded-full bg-originMist/45 px-3 py-1.5 text-[11px] font-medium text-originDeep hover:bg-originDeep hover:text-white"
                    >
                      <Eye className="h-3 w-3" /> View PDF
                    </button>
                  )}
                  {r.pdf_url && (
                    <a
                      href={r.pdf_url}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1 rounded-full border border-originSlate/25 bg-white px-3 py-1.5 text-[11px] font-medium text-originSubtle hover:text-originInk"
                    >
                      <Download className="h-3 w-3" />
                    </a>
                  )}
                  <button
                    onClick={() => handleDelete(r.id)}
                    className="ml-auto rounded-full p-1.5 text-originSlate hover:bg-red-50 hover:text-originDanger"
                    title="Delete resume version"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* TAB 1: Upload PDF + Embedded PDF Viewer */}
      {activeTab === "pdf" && (
        <div className="grid gap-6 lg:grid-cols-12">
          <div className="space-y-4 lg:col-span-5">
            <input
              ref={pdfInputRef}
              type="file"
              accept=".pdf"
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) handlePdfUpload(f);
              }}
            />
            <div
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => {
                e.preventDefault();
                const f = e.dataTransfer.files?.[0];
                if (f) handlePdfUpload(f);
              }}
              onClick={() => pdfInputRef.current?.click()}
              className="origin-card flex cursor-pointer flex-col items-center justify-center gap-3 border-2 border-dashed border-originCerulean/40 bg-originMist/20 p-8 text-center transition hover:border-originDeep"
            >
              <div className="flex h-12 w-12 items-center justify-center rounded-full bg-originMist/50 text-originDeep">
                {busy ? <Loader2 className="h-6 w-6 animate-spin" /> : <Upload className="h-6 w-6" />}
              </div>
              <p className="text-sm font-semibold text-originInk">
                {busy ? "Uploading to Supabase Storage..." : "Drop PDF resume here or click to upload"}
              </p>
              <p className="text-xs text-originSubtle">
                Uploads PDF to Supabase Storage &amp; extracts text for agents.
              </p>
            </div>

            <div className="origin-card space-y-2 p-5">
              <div className="origin-btn-mono text-originSlate">
                Extracted Plain Text (Sent to AI Agents)
              </div>
              <textarea
                rows={18}
                value={resumeText}
                onChange={(e) => setResumeText(e.target.value)}
                className="w-full rounded-xl border border-originSlate/20 bg-originCanvas p-4 font-mono text-xs leading-relaxed text-originInk outline-none"
              />
            </div>
          </div>

          <div className="origin-card flex flex-col p-5 lg:col-span-7">
            <div className="mb-3 flex items-center justify-between">
              <span className="origin-btn-mono text-originSlate">
                Embedded PDF Viewer (Supabase Storage)
              </span>
              {storagePdfUrl && (
                <a
                  href={storagePdfUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 rounded-full bg-originMist/45 px-3 py-1 text-xs font-medium text-originDeep"
                >
                  <Download className="h-3.5 w-3.5" /> Open Full PDF
                </a>
              )}
            </div>
            {storagePdfUrl ? (
              <iframe
                src={storagePdfUrl}
                title="Uploaded Resume PDF Viewer"
                className="h-[440px] w-full rounded-xl border border-originMist bg-white sm:h-[740px]"
              />
            ) : (
              <div className="flex h-[320px] items-center justify-center rounded-xl border border-dashed border-originMist text-xs text-originSlate sm:h-[740px]">
                Upload a PDF on the left to view it here.
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB 2: Paste Plain Text */}
      {activeTab === "text" && (
        <div className="origin-card space-y-4 p-6">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="font-serif text-2xl font-normal text-originInk">
                Paste Plain Text From Your Resume
              </h2>
              <p className="text-xs text-originSubtle">
                Copy text directly from your PDF and save it as your active agent context.
              </p>
            </div>
            <button
              onClick={handleSavePlainText}
              disabled={busy || !resumeText.trim()}
              className="origin-pill origin-btn-mono flex items-center gap-1.5 rounded-full bg-originDeep px-5 py-2 text-white hover:bg-originCerulean disabled:opacity-50"
            >
              <Save className="h-4 w-4" />
              Save &amp; Set Active for Agent
            </button>
          </div>
          <textarea
            rows={20}
            value={resumeText}
            onChange={(e) => setResumeText(e.target.value)}
            placeholder="Paste plain text copied from your PDF resume..."
            className="w-full rounded-xl border border-originSlate/25 bg-originCanvas p-4 font-mono text-xs leading-relaxed text-originInk outline-none focus:border-originDeep"
          />
        </div>
      )}

      {/* TAB 3: Overleaf-Style Split-Screen LaTeX Studio */}
      {activeTab === "latex" && (
        <div className="space-y-4">
          <div className="origin-card flex flex-wrap items-center justify-between gap-3 p-4">
            <div className="flex flex-wrap items-center gap-2">
              <input
                ref={texInputRef}
                type="file"
                accept=".tex,.txt"
                className="hidden"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) handleTexFileUpload(f);
                }}
              />
              <button
                type="button"
                onClick={() => texInputRef.current?.click()}
                className="origin-pill inline-flex items-center gap-1.5 rounded-full border border-originSlate/25 bg-originCanvas px-4 py-2 text-xs font-medium text-originInk hover:border-originDeep"
              >
                <FileText className="h-3.5 w-3.5" /> Upload .tex
              </button>

              {jobs.length > 0 && (
                <div className="flex items-center gap-1.5">
                  <select
                    value={selectedJobId}
                    onChange={(e) => setSelectedJobId(e.target.value)}
                    className="max-w-[200px] rounded-full border border-originSlate/25 bg-originCanvas px-3 py-2 text-xs font-medium text-originInk outline-none"
                  >
                    {jobs.map((j) => (
                      <option key={j.id} value={j.id}>
                        {j.company} — {j.title}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    onClick={handleTailorLatex}
                    disabled={busy}
                    className="origin-pill inline-flex items-center gap-1.5 rounded-full border border-originCerulean/40 bg-originMist/30 px-4 py-2 text-xs font-medium text-originDeep hover:bg-originMist/60 disabled:opacity-50"
                  >
                    <Sparkles className="h-3.5 w-3.5" /> Tailor LaTeX
                  </button>
                </div>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={handleCompileOverleafPdf}
                disabled={compiling}
                className="origin-pill origin-btn-mono inline-flex items-center gap-1.5 rounded-full bg-originSuccess px-5 py-2 text-white disabled:opacity-50"
              >
                {compiling ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Play className="h-3.5 w-3.5 fill-current" />}
                {compiling ? "Compiling A4 PDF..." : "Recompile PDF"}
              </button>

              <button
                type="button"
                onClick={handleIsolatedA4Print}
                className="origin-pill inline-flex items-center gap-1.5 rounded-full border border-originSlate/25 bg-originCanvas px-4 py-2 text-xs font-medium text-originInk hover:border-originDeep"
              >
                <Printer className="h-3.5 w-3.5" /> Print A4
              </button>

              <button
                type="button"
                onClick={handleSaveLatexAndPdf}
                disabled={busy || compiling}
                className="origin-pill origin-btn-mono inline-flex items-center gap-1.5 rounded-full bg-originDeep px-5 py-2 text-white hover:bg-originCerulean disabled:opacity-50"
              >
                <Save className="h-3.5 w-3.5" /> Save PDF &amp; Extract Text
              </button>
            </div>
          </div>

          <div className="grid items-start gap-6 lg:grid-cols-12">
            {/* Left: Overleaf Code Editor */}
            <div className="origin-card flex flex-col p-5 lg:col-span-6">
              <div className="mb-3 flex items-center justify-between text-xs font-medium text-originSubtle">
                <span>main.tex (never sent raw to daily/chat agents)</span>
                <span className="rounded-full bg-originMist/45 px-2.5 py-0.5 font-mono text-[10px] text-originDeep">
                  pdflatex · A4
                </span>
              </div>
              <textarea
                value={latexCode}
                onChange={(e) => setLatexCode(e.target.value)}
                spellCheck={false}
                className="min-h-[420px] w-full flex-1 resize-y rounded-xl border border-originSlate/25 bg-originCanvas p-4 font-mono text-xs leading-relaxed text-originInk outline-none focus:border-originDeep sm:min-h-[760px]"
              />
            </div>

            {/* Right: Compiled PDF Viewer OR Instant Preview */}
            <div className="origin-card flex flex-col p-5 lg:col-span-6">
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                <div className="flex rounded-full border border-originMist bg-originCanvas p-1">
                  <button
                    type="button"
                    onClick={() => setPreviewMode("pdf")}
                    className={`rounded-full px-3 py-1 text-[11px] font-medium ${
                      previewMode === "pdf" ? "bg-originDeep text-white" : "text-originSubtle"
                    }`}
                  >
                    Compiled PDF Viewer
                  </button>
                  <button
                    type="button"
                    onClick={() => setPreviewMode("instant")}
                    className={`rounded-full px-3 py-1 text-[11px] font-medium ${
                      previewMode === "instant" ? "bg-originDeep text-white" : "text-originSubtle"
                    }`}
                  >
                    Instant HTML Preview
                  </button>
                </div>

                {activeViewerPdf && (
                  <a
                    href={activeViewerPdf}
                    download={`${resumeName || "resume"}.pdf`}
                    className="inline-flex items-center gap-1 rounded-full bg-originMist/45 px-3 py-1 text-[11px] font-medium text-originDeep"
                  >
                    <Download className="h-3 w-3" /> Download PDF
                  </a>
                )}
              </div>

              {previewMode === "pdf" && activeViewerPdf ? (
                <iframe
                  src={activeViewerPdf}
                  title="Compiled A4 PDF Viewer"
                  className="h-[440px] w-full rounded-xl border border-originMist bg-white sm:h-[760px]"
                />
              ) : (
                <div ref={instantPreviewRef} className="max-h-[760px] overflow-y-auto">
                  {previewMode === "pdf" && !activeViewerPdf && (
                    <div className="mb-3 rounded-full border border-amber-200 bg-amber-50 px-4 py-2 text-center text-xs font-medium text-originWarn">
                      Click <strong>Recompile PDF</strong> above to render the genuine pdflatex A4 PDF here.
                    </div>
                  )}
                  <LatexPreview latex={latexCode} />
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      <PdfViewerModal
        target={popupTarget}
        compareOptions={resumes
          .filter((r) => r.pdf_url || r.latex_content)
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
