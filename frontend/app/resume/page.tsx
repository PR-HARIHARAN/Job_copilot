"use client";

import { useEffect, useState } from "react";
import { Save } from "lucide-react";
import { supabase, type JobMatch } from "@/lib/supabase";

export default function ResumePage() {
  const [resumeText, setResumeText] = useState("");
  const [missingCounts, setMissingCounts] = useState<[string, number][]>([]);
  const [saving, setSaving] = useState(false);
  const [savedMsg, setSavedMsg] = useState(false);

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

  async function handleSave() {
    setSaving(true);
    const { data: userResp } = await supabase.auth.getUser();
    if (userResp.user) {
      await supabase
        .from("user_profiles")
        .update({
          resume_text: resumeText,
          updated_at: new Date().toISOString(),
        })
        .eq("user_id", userResp.user.id);
      setSavedMsg(true);
      setTimeout(() => setSavedMsg(false), 2000);
    }
    setSaving(false);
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
            Supports plain text or raw <code>.tex</code> LaTeX source for ATS matching.
          </p>
        </div>
        <button
          onClick={handleSave}
          disabled={saving}
          className="slush-pill flex items-center gap-1.5 rounded-full bg-black px-5 py-2.5 text-xs font-semibold text-white hover:bg-slushBlue disabled:opacity-50"
        >
          <Save className="h-4 w-4" />
          {savedMsg ? "Saved!" : saving ? "Saving..." : "Save Resume"}
        </button>
      </div>

      <div className="grid gap-6 lg:grid-cols-12">
        <div className="slush-card p-6 lg:col-span-8">
          <textarea
            rows={22}
            value={resumeText}
            onChange={(e) => setResumeText(e.target.value)}
            placeholder="Paste your master resume (.tex or plain text)..."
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
