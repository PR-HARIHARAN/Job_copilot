"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Check, ArrowRight, Sparkles } from "lucide-react";
import { supabase } from "@/lib/supabase";
import { apiFetch } from "@/lib/api";

export default function OnboardingPage() {
  const router = useRouter();
  const [step, setStep] = useState(1);
  const [rolesInput, setRolesInput] = useState("AI Engineer, Full Stack Engineer");
  const [yearsExp, setYearsExp] = useState(2);
  const [minComp, setMinComp] = useState("$120k+");
  const [resumeText, setResumeText] = useState("");
  const [story1Title, setStory1Title] = useState("");
  const [story1Content, setStory1Content] = useState("");
  const [story2Title, setStory2Title] = useState("");
  const [story2Content, setStory2Content] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    supabase.auth.getUser().then(async ({ data }) => {
      if (!data.user) return;
      const { data: profile } = await supabase
        .from("user_profiles")
        .select("onboarding_completed")
        .eq("user_id", data.user.id)
        .single();
      if (profile?.onboarding_completed) {
        router.replace("/");
      }
    });
  }, [router]);

  async function handleFinish() {
    setSaving(true);
    try {
      const { data: userResp } = await supabase.auth.getUser();
      const user = userResp.user;
      if (!user) throw new Error("Not authenticated");

      const targetRoles = rolesInput
        .split(",")
        .map((r) => r.trim())
        .filter(Boolean);

      await supabase.from("user_profiles").upsert({
        user_id: user.id,
        email: user.email || "",
        target_roles: targetRoles,
        years_experience: Number(yearsExp) || 0,
        min_compensation: minComp,
        resume_text: resumeText,
        onboarding_completed: true,
        updated_at: new Date().toISOString(),
      });

      if (story1Title.trim() && story1Content.trim()) {
        await apiFetch("/api/kb", {
          method: "POST",
          body: JSON.stringify({
            title: story1Title,
            category: "project",
            content: story1Content,
          }),
        });
      }
      if (story2Title.trim() && story2Content.trim()) {
        await apiFetch("/api/kb", {
          method: "POST",
          body: JSON.stringify({
            title: story2Title,
            category: "failure",
            content: story2Content,
          }),
        });
      }

      router.push("/");
    } catch (err) {
      console.error(err);
      setSaving(false);
    }
  }

  return (
    <div className="flex min-h-screen items-center justify-center bg-gradient-to-br from-slushBlueTint via-white to-slushVioletTint p-4">
      <div className="slush-card w-full max-w-2xl p-8">
        <div className="mb-6 flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-full bg-slushBlue text-white">
              <Sparkles className="h-4 w-4" />
            </div>
            <div>
              <h1 className="text-xl font-bold tracking-tight">
                Welcome to Job Copilot
              </h1>
              <p className="text-xs font-medium text-slushStone">Step {step} of 3</p>
            </div>
          </div>
          <div className="flex gap-2">
            {[1, 2, 3].map((s) => (
              <div
                key={s}
                className={`h-2.5 w-10 rounded-full transition ${
                  s <= step ? "bg-slushBlue" : "bg-black/10"
                }`}
              />
            ))}
          </div>
        </div>

        {step === 1 && (
          <div className="space-y-4">
            <h2 className="text-lg font-bold">Target Roles & Preferences</h2>
            <div>
              <label className="mb-1.5 block text-xs font-semibold text-slushStone">
                Target Roles (comma-separated)
              </label>
              <input
                value={rolesInput}
                onChange={(e) => setRolesInput(e.target.value)}
                className="w-full rounded-full border border-black/15 px-4 py-2.5 text-sm outline-none focus:border-slushBlue"
              />
            </div>
            <div className="grid grid-cols-2 gap-4">
              <div>
                <label className="mb-1.5 block text-xs font-semibold text-slushStone">
                  Years of Experience
                </label>
                <input
                  type="number"
                  min={0}
                  value={yearsExp}
                  onChange={(e) => setYearsExp(Number(e.target.value))}
                  className="w-full rounded-full border border-black/15 px-4 py-2.5 text-sm outline-none focus:border-slushBlue"
                />
              </div>
              <div>
                <label className="mb-1.5 block text-xs font-semibold text-slushStone">
                  Minimum Compensation
                </label>
                <input
                  value={minComp}
                  onChange={(e) => setMinComp(e.target.value)}
                  placeholder="$120k+ or $50/hr"
                  className="w-full rounded-full border border-black/15 px-4 py-2.5 text-sm outline-none focus:border-slushBlue"
                />
              </div>
            </div>
            <div className="flex justify-end pt-2">
              <button
                onClick={() => setStep(2)}
                className="slush-pill flex items-center gap-2 rounded-full bg-black px-6 py-2.5 text-sm font-semibold text-white hover:bg-slushBlue"
              >
                Next <ArrowRight className="h-4 w-4" />
              </button>
            </div>
          </div>
        )}

        {step === 2 && (
          <div className="space-y-4">
            <h2 className="text-lg font-bold">Paste Master Resume</h2>
            <p className="text-xs text-slushStone">
              Supports plain text or raw <code>.tex</code> LaTeX source.
            </p>
            <textarea
              rows={9}
              value={resumeText}
              onChange={(e) => setResumeText(e.target.value)}
              placeholder="Paste your resume content here..."
              className="w-full rounded-[22px] border border-black/15 p-4 text-sm outline-none focus:border-slushBlue"
            />
            <div className="flex justify-between pt-2">
              <button
                onClick={() => setStep(1)}
                className="rounded-full px-5 py-2.5 text-sm font-semibold text-slushStone hover:bg-black/5"
              >
                Back
              </button>
              <button
                onClick={() => setStep(3)}
                className="slush-pill flex items-center gap-2 rounded-full bg-black px-6 py-2.5 text-sm font-semibold text-white hover:bg-slushBlue"
              >
                Next <ArrowRight className="h-4 w-4" />
              </button>
            </div>
          </div>
        )}

        {step === 3 && (
          <div className="space-y-4">
            <h2 className="text-lg font-bold">Seed Your Global Knowledge Base</h2>
            <p className="text-xs text-slushStone">
              Add 2 starter stories (a flagship project and a time an AI/system failed) for RAG answer drafting.
            </p>
            <div className="space-y-2 rounded-[22px] bg-slushBlueTint/40 p-4">
              <input
                value={story1Title}
                onChange={(e) => setStory1Title(e.target.value)}
                placeholder="Story 1 Title (e.g., Scaled RAG Pipeline to 10k docs)"
                className="w-full bg-transparent text-sm font-semibold outline-none"
              />
              <textarea
                rows={2}
                value={story1Content}
                onChange={(e) => setStory1Content(e.target.value)}
                placeholder="Metrics, architecture, and impact..."
                className="w-full bg-transparent text-xs outline-none"
              />
            </div>
            <div className="space-y-2 rounded-[22px] bg-slushVioletTint p-4">
              <input
                value={story2Title}
                onChange={(e) => setStory2Title(e.target.value)}
                placeholder="Story 2 Title (e.g., When my AI hallucinated in prod)"
                className="w-full bg-transparent text-sm font-semibold outline-none"
              />
              <textarea
                rows={2}
                value={story2Content}
                onChange={(e) => setStory2Content(e.target.value)}
                placeholder="What failed, how you diagnosed it, and the guardrail you added..."
                className="w-full bg-transparent text-xs outline-none"
              />
            </div>
            <div className="flex justify-between pt-2">
              <button
                onClick={() => setStep(2)}
                className="rounded-full px-5 py-2.5 text-sm font-semibold text-slushStone hover:bg-black/5"
              >
                Back
              </button>
              <button
                onClick={handleFinish}
                disabled={saving}
                className="slush-pill flex items-center gap-2 rounded-full bg-slushBlue px-6 py-2.5 text-sm font-semibold text-white disabled:opacity-50"
              >
                <Check className="h-4 w-4" />
                {saving ? "Saving..." : "Complete Setup"}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
