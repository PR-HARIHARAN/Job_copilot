"use client";

import { useEffect, useRef, useState } from "react";
import { Save, Upload, FileText, Loader2, CheckCircle2 } from "lucide-react";
import { supabase, type JobMatch } from "@/lib/supabase";
import { uploadResumeFile } from "@/lib/api";

export default function ResumePage() {
  const [resumeText, setResumeText] = useState("");
  const [missingCounts, setMissingCounts] = useState<[string, number][]>([]);
  const [saving, setSaving] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [savedMsg, setSavedMsg] = useState(false);
  const [uploadStatus, setUploadStatus] = useState<string | null>(null);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    async function load() {
      const { data: userResp } = await supabase.auth.getUser();
      if (!userResp.user) return;

      const { data: profile } = await supabase
        .from("user_profiles")
        .select("resume_text")
        .eq("user_id", userResp.user.id)
        .single();
      if (profile) setResumeText(profile.resume_text || "");

      const { data: jobs } = await supabase
        .from("job_matches")
        .select("missing_keywords");

      const freq = new Map<string, number>();
      ((jobs as Pick<JobMatch, "missing_keywords">[]) || []).forEach((j) => {
        (j.missing_keywords || []).forEach((kw) => {
          const key = kw.trim();
          if (key) freq.set(key, (freq.get(key) || 0) + 1);
        });
      });

      setMissingCounts(
        Array.from(freq.entries())
          .sort((a, b) => b[1] - a[1])
          .slice(0, 10)
      );
    }
    load();
  }, []);

  async function persistResume(textToSave: string) {
    const { data: userResp } = await supabase.auth.getUser();
    if (!userResp.user) return;
    await supabase
      .from("user_profiles")
      .update({
        resume_text: textToSave,
        updated_at: new Date().toISOString(),
      })
      .eq("user_id", userResp.user.id);
    setSavedMsg(true);
    setTimeout(() => setSavedMsg(false), 2500);
  }

  async function handleSave() {
    setSaving(true);
    try {
      await persistResume(resumeText);
    } finally {
      setSaving(false);
    }
  }

  async function handleFileUpload(file: File) {
    setUploading(true);
    setUploadError(null);
    setUploadStatus(null);
    try {
      const res = await uploadResumeFile(file);
      setResumeText(res.text);
      await persistResume(res.text);
      setUploadStatus(
        `Extracted ${res.characters.toLocaleString()} characters from ${res.filename} and saved to your profile.`
      );
    } catch (err) {
      setUploadError((err as Error).message);
    } finally {
      setUploading(false);
      if (fileInputRef.current) fileInputRef.current.value = "";
    }
  }

  const maxFreq = missingCounts[0]?.[1] || 1;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-4xl font-bold tracking-[-0.03em] text-black">
            Master Resume
          </h1>
          <p className="mt-1 text-sm text-slushStone">
            Upload a <code>.pdf</code>, <code>.docx</code>, <code>.tex</code>, or <code>.txt</code> resume to extract &amp; store, or edit directly below.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <input
            ref={fileInputRef}
            type="file"
            accept=".pdf,.docx,.tex,.txt,.md"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) handleFileUpload(f);
            }}
          />
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            disabled={uploading}
            className="slush-pill flex items-center gap-1.5 rounded-full bg-slushBlue px-5 py-2.5 text-xs font-semibold text-white hover:bg-slushBlueDeep disabled:opacity-50"
          >
            {uploading ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <Upload className="h-4 w-4" />
            )}
            {uploading ? "Extracting..." : "Upload Resume"}
          </button>
          <button
            onClick={handleSave}
            disabled={saving}
            className="slush-pill flex items-center gap-1.5 rounded-full bg-black px-5 py-2.5 text-xs font-semibold text-white hover:bg-slushBlue disabled:opacity-50"
          >
            <Save className="h-4 w-4" />
            {savedMsg ? "Saved!" : saving ? "Saving..." : "Save Resume"}
          </button>
        </div>
      </div>

      {/* Upload Dropzone Banner */}
      <div
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => {
          e.preventDefault();
          const f = e.dataTransfer.files?.[0];
          if (f) handleFileUpload(f);
        }}
        onClick={() => fileInputRef.current?.click()}
        className="slush-card flex cursor-pointer flex-col items-center justify-center gap-2 border-2 border-dashed border-slushBlue/40 bg-slushBlueTint/30 p-6 text-center transition hover:border-slushBlue hover:bg-slushBlueTint/50"
      >
        <div className="flex h-10 w-10 items-center justify-center rounded-full bg-white text-slushBlue shadow-sm">
          <FileText className="h-5 w-5" />
        </div>
        <p className="text-sm font-bold text-black">
          Drop your resume here or click to browse
        </p>
        <p className="text-xs text-slushStone">
          Supports PDF, DOCX, LaTeX (.tex), TXT, and Markdown (max 5 MB)
        </p>
      </div>

      {uploadStatus && (
        <div className="flex items-center gap-2 rounded-full bg-slushGreenTint px-5 py-3 text-xs font-bold text-black">
          <CheckCircle2 className="h-4 w-4 shrink-0" />
          <span>{uploadStatus}</span>
        </div>
      )}

      {uploadError && (
        <div className="rounded-full bg-slushOrange/15 px-5 py-3 text-xs font-bold text-slushOrange">
          {uploadError}
        </div>
      )}

      <div className="grid gap-6 lg:grid-cols-12">
        <div className="slush-card p-6 lg:col-span-8">
          <textarea
            rows={22}
            value={resumeText}
            onChange={(e) => setResumeText(e.target.value)}
            placeholder="Paste or upload your master resume (.pdf, .docx, .tex, or plain text)..."
            className="w-full rounded-[22px] border border-black/10 bg-slushBlueTint/20 p-4 font-mono text-xs leading-relaxed outline-none focus:border-slushBlue"
          />
        </div>

        <div className="slush-card space-y-4 p-6 lg:col-span-4">
          <div>
            <h2 className="text-lg font-bold tracking-tight">
              Most-Missed ATS Keywords
            </h2>
            <p className="text-xs text-slushStone">
              Frequency across your scraped job descriptions.
            </p>
          </div>
          <div className="space-y-3">
            {missingCounts.map(([kw, count]) => (
              <div key={kw} className="space-y-1.5">
                <div className="flex justify-between text-xs font-semibold">
                  <span>{kw}</span>
                  <span className="tabular-nums rounded-full bg-slushYellowTint px-2 py-0.5">
                    {count}
                  </span>
                </div>
                <div className="h-2.5 w-full overflow-hidden rounded-full bg-black/5">
                  <div
                    className="h-full rounded-full bg-slushOrange"
                    style={{ width: `${Math.round((count / maxFreq) * 100)}%` }}
                  />
                </div>
              </div>
            ))}
            {missingCounts.length === 0 && (
              <p className="text-xs text-slushStone">
                No missing keyword data yet.
              </p>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
