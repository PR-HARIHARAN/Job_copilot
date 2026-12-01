"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Mail, Chrome, Lock, ArrowRight } from "lucide-react";
import { supabase } from "@/lib/supabase";

export default function LoginPage() {
  const router = useRouter();
  const [mode, setMode] = useState<"signin" | "signup" | "magic">("signin");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [sent, setSent] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handlePasswordAuth(e: React.FormEvent) {
    e.preventDefault();
    setLoading(true);
    setError(null);

    if (mode === "signin") {
      const { data, error: err } = await supabase.auth.signInWithPassword({
        email,
        password,
      });
      setLoading(false);
      if (err) {
        setError(err.message);
        return;
      }
      if (data.user) {
        const { data: profile } = await supabase
          .from("user_profiles")
          .select("onboarding_completed")
          .eq("user_id", data.user.id)
          .single();
        router.push(profile?.onboarding_completed ? "/" : "/onboarding");
      }
    } else {
      const { data, error: err } = await supabase.auth.signUp({
        email,
        password,
        options: { emailRedirectTo: `${window.location.origin}/onboarding` },
      });
      setLoading(false);
      if (err) {
        setError(err.message);
        return;
      }
      if (data.session) {
        router.push("/onboarding");
      } else {
        setSent(true);
      }
    }
  }

  async function handleMagicLink(e: React.FormEvent) {
    e.preventDefault();
    setLoading(true);
    setError(null);
    const { error: err } = await supabase.auth.signInWithOtp({
      email,
      options: { emailRedirectTo: `${window.location.origin}/onboarding` },
    });
    setLoading(false);
    if (err) setError(err.message);
    else setSent(true);
  }

  async function handleGoogleLogin() {
    setError(null);
    const { error: err } = await supabase.auth.signInWithOAuth({
      provider: "google",
      options: { redirectTo: `${window.location.origin}/onboarding` },
    });
    if (err) setError(err.message);
  }

  return (
    <div
      className="relative flex min-h-screen items-center justify-center p-4"
      style={{
        background:
          "linear-gradient(180deg, #045991 0%, #0c649c 48%, #84b4cc 100%)",
      }}
    >
      <div className="origin-card relative z-10 w-full max-w-md p-8 shadow-2xl">
        <div className="mb-6 flex items-center gap-3">
          <div className="flex h-11 w-11 items-center justify-center rounded-full bg-originDeep font-serif text-lg font-medium text-white">
            O
          </div>
          <div>
            <h1 className="font-serif text-2xl font-normal tracking-tight text-originInk">
              Job Copilot
            </h1>
            <p className="text-xs text-originSubtle">
              Proactive AI Career &amp; Application Studio
            </p>
          </div>
        </div>

        {/* Mode Tabs */}
        <div className="mb-5 grid grid-cols-3 gap-1 rounded-full border border-originMist bg-originCanvas p-1">
          <button
            type="button"
            onClick={() => {
              setMode("signin");
              setSent(false);
              setError(null);
            }}
            className={`rounded-full py-2 text-xs font-medium transition ${
              mode === "signin"
                ? "bg-originDeep text-white shadow-sm"
                : "text-originSubtle hover:text-originInk"
            }`}
          >
            Sign In
          </button>
          <button
            type="button"
            onClick={() => {
              setMode("signup");
              setSent(false);
              setError(null);
            }}
            className={`rounded-full py-2 text-xs font-medium transition ${
              mode === "signup"
                ? "bg-originDeep text-white shadow-sm"
                : "text-originSubtle hover:text-originInk"
            }`}
          >
            Sign Up
          </button>
          <button
            type="button"
            onClick={() => {
              setMode("magic");
              setSent(false);
              setError(null);
            }}
            className={`rounded-full py-2 text-xs font-medium transition ${
              mode === "magic"
                ? "bg-originDeep text-white shadow-sm"
                : "text-originSubtle hover:text-originInk"
            }`}
          >
            Magic Link
          </button>
        </div>

        {sent ? (
          <div className="rounded-2xl border border-teal-200 bg-teal-50 p-5 text-center text-sm">
            <p className="font-semibold text-originSuccess">Check your inbox</p>
            <p className="mt-1 text-xs text-originSubtle">
              We sent a confirmation link to{" "}
              <span className="font-semibold text-originInk">{email}</span>.
            </p>
          </div>
        ) : mode === "magic" ? (
          <form onSubmit={handleMagicLink} className="space-y-3">
            <input
              type="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="you@example.com"
              className="w-full rounded-full border border-originSlate/30 bg-originCanvas px-5 py-3 text-sm text-originInk outline-none placeholder:text-originSlate focus:border-originDeep"
            />
            {error && <p className="px-2 text-xs font-medium text-originDanger">{error}</p>}
            <button
              type="submit"
              disabled={loading}
              className="origin-pill origin-btn-mono flex w-full items-center justify-center gap-2 rounded-full bg-originDeep px-5 py-3 text-white hover:bg-originCerulean disabled:opacity-50"
            >
              <Mail className="h-4 w-4" />
              {loading ? "Sending..." : "Send Magic Link"}
            </button>
          </form>
        ) : (
          <form onSubmit={handlePasswordAuth} className="space-y-3">
            <input
              type="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="Email address"
              className="w-full rounded-full border border-originSlate/30 bg-originCanvas px-5 py-3 text-sm text-originInk outline-none placeholder:text-originSlate focus:border-originDeep"
            />
            <div className="relative">
              <Lock className="pointer-events-none absolute left-4 top-3.5 h-4 w-4 text-originSlate" />
              <input
                type="password"
                required
                minLength={6}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Password (min 6 characters)"
                className="w-full rounded-full border border-originSlate/30 bg-originCanvas py-3 pl-11 pr-5 text-sm text-originInk outline-none placeholder:text-originSlate focus:border-originDeep"
              />
            </div>
            {error && <p className="px-2 text-xs font-medium text-originDanger">{error}</p>}
            <button
              type="submit"
              disabled={loading}
              className="origin-pill origin-btn-mono flex w-full items-center justify-center gap-2 rounded-full bg-originDeep px-5 py-3 text-white hover:bg-originCerulean disabled:opacity-50"
            >
              {loading
                ? "Please wait..."
                : mode === "signin"
                ? "Sign In"
                : "Create Account"}
              <ArrowRight className="h-4 w-4" />
            </button>
          </form>
        )}

        <div className="my-5 flex items-center gap-3 text-xs text-originSlate">
          <div className="h-px flex-1 bg-originMist" />
          <span>or</span>
          <div className="h-px flex-1 bg-originMist" />
        </div>

        <button
          onClick={handleGoogleLogin}
          className="origin-pill flex w-full items-center justify-center gap-2 rounded-full border border-originSlate/30 bg-white px-5 py-3 text-sm font-medium text-originInk hover:border-originDeep"
        >
          <Chrome className="h-4 w-4 text-originCerulean" />
          Continue with Google
        </button>
      </div>
    </div>
  );
}
