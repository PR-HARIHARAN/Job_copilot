"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Check, ArrowRight, KeyRound } from "lucide-react";
import { supabase } from "@/lib/supabase";
import { apiFetch, saveUserKeys } from "@/lib/api";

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
  const [groqKey, setGroqKey] = useState("");
  const [tavilyKey, setTavilyKey] = useState("");
  const [voyageKey, setVoyageKey] = useState("");
  const [apifyToken, setApifyToken] = useState("");
  const [upstashUrl, setUpstashUrl] = useState("");
  const [upstashToken, setUpstashToken] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    supabase.auth.getUser().then(async ({ data }) => {
      if (!data.user) return;
      const { data: profile } = await supabase
        .from("user_profiles")
        .select("onboarding_completed")
        .eq("user_id", data.user.id)
        .maybeSingle();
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

      if (
        groqKey.trim() ||
        tavilyKey.trim() ||
        voyageKey.trim() ||
        apifyToken.trim() ||
        upstashUrl.trim() ||
        upstashToken.trim()
      ) {
        await saveUserKeys({
          groq_api_key: groqKey.trim() || undefined,
          tavily_api_key: tavilyKey.trim() || undefined,
          voyage_api_key: voyageKey.trim() || undefined,
          apify_api_token: apifyToken.trim() || undefined,
          upstash_vector_rest_url: upstashUrl.trim() || undefined,
          upstash_vector_rest_token: upstashToken.trim() || undefined,
        }).catch(() => {});
      }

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
    <div
      className="flex min-h-screen items-center justify-center p-4"
      style={{
        background:
          "linear-gradient(180deg, #045991 0%, #0c649c 48%, #84b4cc 100%)",
      }}
    >
      <div className="origin-card w-full max-w-2xl p-8 shadow-2xl">
        <div className="mb-6 flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-full bg-originDeep font-serif text-base font-medium text-white">
              O
            </div>
            <div>
              <h1 className="font-serif text-2xl font-normal tracking-tight text-originInk">
                Welcome to Job Copilot
              </h1>
              <p className="origin-btn-mono text-originSlate">Step {step} of 4</p>
            </div>
          </div>
          <div className="flex gap-2">
            {[1, 2, 3, 4].map((s) => (
              <div
                key={s}
                className={`h-2 w-10 rounded-full transition ${
                  s <= step ? "bg-originDeep" : "bg-originMist"
                }`}
              />
            ))}
          </div>
        </div>

        {step === 1 && (
          <div className="space-y-4">
            <h2 className="font-serif text-2xl font-normal text-originInk">
              Target Roles &amp; Preferences
            </h2>
            <div>
              <label className="mb-1.5 block text-xs font-medium text-originSubtle">
                Target Roles (comma-separated)
              </label>
              <input
                value={rolesInput}
                onChange={(e) => setRolesInput(e.target.value)}
                className="w-full rounded-full border border-originSlate/30 bg-originCanvas px-4 py-2.5 text-sm text-originInk outline-none focus:border-originDeep"
              />
            </div>
            <div className="grid grid-cols-2 gap-4">
              <div>
                <label className="mb-1.5 block text-xs font-medium text-originSubtle">
                  Years of Experience
                </label>
                <input
                  type="number"
                  min={0}
                  value={yearsExp}
                  onChange={(e) => setYearsExp(Number(e.target.value))}
                  className="w-full rounded-full border border-originSlate/30 bg-originCanvas px-4 py-2.5 text-sm text-originInk outline-none focus:border-originDeep"
                />
              </div>
              <div>
                <label className="mb-1.5 block text-xs font-medium text-originSubtle">
                  Minimum Compensation
                </label>
                <input
                  value={minComp}
                  onChange={(e) => setMinComp(e.target.value)}
                  placeholder="$120k+ or $50/hr"
                  className="w-full rounded-full border border-originSlate/30 bg-originCanvas px-4 py-2.5 text-sm text-originInk outline-none focus:border-originDeep"
                />
              </div>
            </div>
            <div className="flex justify-end pt-2">
              <button
                onClick={() => setStep(2)}
                className="origin-pill origin-btn-mono flex items-center gap-2 rounded-full bg-originDeep px-6 py-2.5 text-white hover:bg-originCerulean"
              >
                Next <ArrowRight className="h-4 w-4" />
              </button>
            </div>
          </div>
        )}

        {step === 2 && (
          <div className="space-y-4">
            <h2 className="font-serif text-2xl font-normal text-originInk">
              Paste Master Resume
            </h2>
            <p className="text-xs text-originSubtle">
              Supports plain text or raw <code className="font-mono text-originDeep">.tex</code> LaTeX source.
            </p>
            <textarea
              rows={9}
              value={resumeText}
              onChange={(e) => setResumeText(e.target.value)}
              placeholder="Paste your resume content here..."
              className="w-full rounded-2xl border border-originSlate/30 bg-originCanvas p-4 text-sm text-originInk outline-none placeholder:text-originSlate focus:border-originDeep"
            />
            <div className="flex justify-between pt-2">
              <button
                onClick={() => setStep(1)}
                className="rounded-full px-5 py-2.5 text-sm font-medium text-originSubtle hover:bg-originCanvas hover:text-originInk"
              >
                Back
              </button>
              <button
                onClick={() => setStep(3)}
                className="origin-pill origin-btn-mono flex items-center gap-2 rounded-full bg-originDeep px-6 py-2.5 text-white hover:bg-originCerulean"
              >
                Next <ArrowRight className="h-4 w-4" />
              </button>
            </div>
          </div>
        )}

        {step === 3 && (
          <div className="space-y-4">
            <h2 className="font-serif text-2xl font-normal text-originInk">
              Seed Your Global Knowledge Base
            </h2>
            <p className="text-xs text-originSubtle">
              Add 2 starter stories (a flagship project and a time an AI/system failed) for RAG answer drafting.
            </p>
            <div className="origin-surface space-y-2 p-4">
              <input
                value={story1Title}
                onChange={(e) => setStory1Title(e.target.value)}
                placeholder="Story 1 Title (e.g., Scaled RAG Pipeline to 10k docs)"
                className="w-full bg-transparent text-sm font-medium text-originInk outline-none placeholder:text-originSlate"
              />
              <textarea
                rows={2}
                value={story1Content}
                onChange={(e) => setStory1Content(e.target.value)}
                placeholder="Metrics, architecture, and impact..."
                className="w-full bg-transparent text-xs text-originSubtle outline-none placeholder:text-originSlate"
              />
            </div>
            <div className="origin-surface space-y-2 p-4">
              <input
                value={story2Title}
                onChange={(e) => setStory2Title(e.target.value)}
                placeholder="Story 2 Title (e.g., When my AI hallucinated in prod)"
                className="w-full bg-transparent text-sm font-medium text-originInk outline-none placeholder:text-originSlate"
              />
              <textarea
                rows={2}
                value={story2Content}
                onChange={(e) => setStory2Content(e.target.value)}
                placeholder="What failed, how you diagnosed it, and the guardrail you added..."
                className="w-full bg-transparent text-xs text-originSubtle outline-none placeholder:text-originSlate"
              />
            </div>
            <div className="flex justify-between pt-2">
              <button
                onClick={() => setStep(2)}
                className="rounded-full px-5 py-2.5 text-sm font-medium text-originSubtle hover:bg-originCanvas hover:text-originInk"
              >
                Back
              </button>
              <button
                onClick={() => setStep(4)}
                className="origin-pill origin-btn-mono flex items-center gap-2 rounded-full bg-originDeep px-6 py-2.5 text-white hover:bg-originCerulean"
              >
                Next <ArrowRight className="h-4 w-4" />
              </button>
            </div>
          </div>
        )}

        {step === 4 && (
          <div className="space-y-4">
            <h2 className="flex items-center gap-2 font-serif text-2xl font-normal text-originInk">
              <KeyRound className="h-5 w-5 text-originCerulean" />
              Connect Your Free API Keys
            </h2>
            <p className="text-xs text-originSubtle">
              Stored encrypted in your personal vault. You can also update these anytime in Settings.
            </p>
            <div className="grid gap-3 sm:grid-cols-2">
              <input
                type="password"
                value={groqKey}
                onChange={(e) => setGroqKey(e.target.value)}
                placeholder="Groq API Key (gsk_...)"
                className="w-full rounded-full border border-originSlate/30 bg-originCanvas px-4 py-2.5 text-xs text-originInk outline-none focus:border-originDeep"
              />
              <input
                type="password"
                value={tavilyKey}
                onChange={(e) => setTavilyKey(e.target.value)}
                placeholder="Tavily API Key (tvly-...)"
                className="w-full rounded-full border border-originSlate/30 bg-originCanvas px-4 py-2.5 text-xs text-originInk outline-none focus:border-originDeep"
              />
              <input
                type="password"
                value={voyageKey}
                onChange={(e) => setVoyageKey(e.target.value)}
                placeholder="Voyage AI Key (pa-...)"
                className="w-full rounded-full border border-originSlate/30 bg-originCanvas px-4 py-2.5 text-xs text-originInk outline-none focus:border-originDeep"
              />
              <input
                type="password"
                value={apifyToken}
                onChange={(e) => setApifyToken(e.target.value)}
                placeholder="Apify Token (optional)"
                className="w-full rounded-full border border-originSlate/30 bg-originCanvas px-4 py-2.5 text-xs text-originInk outline-none focus:border-originDeep"
              />
              <input
                type="url"
                value={upstashUrl}
                onChange={(e) => setUpstashUrl(e.target.value)}
                placeholder="Upstash Vector REST URL (512-dim Cosine)"
                className="w-full rounded-full border border-originSlate/30 bg-originCanvas px-4 py-2.5 text-xs text-originInk outline-none focus:border-originDeep"
              />
              <input
                type="password"
                value={upstashToken}
                onChange={(e) => setUpstashToken(e.target.value)}
                placeholder="Upstash Vector REST Token"
                className="w-full rounded-full border border-originSlate/30 bg-originCanvas px-4 py-2.5 text-xs text-originInk outline-none focus:border-originDeep"
              />
            </div>
            <div className="flex justify-between pt-2">
              <button
                onClick={() => setStep(3)}
                className="rounded-full px-5 py-2.5 text-sm font-medium text-originSubtle hover:bg-originCanvas hover:text-originInk"
              >
                Back
              </button>
              <button
                onClick={handleFinish}
                disabled={saving}
                className="origin-pill origin-btn-mono flex items-center gap-2 rounded-full bg-originSuccess px-6 py-2.5 text-white disabled:opacity-50"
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
