"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Sparkles, Mail, Chrome, Lock, ArrowRight } from "lucide-react";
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
    <div className="relative flex min-h-screen items-center justify-center overflow-hidden bg-gradient-to-br from-slushBlueTint via-white to-slushVioletTint p-4">
      <div className="pointer-events-none absolute -left-24 -top-24 h-96 w-96 rounded-full bg-slushBlueSky/30 blur-3xl" />
      <div className="pointer-events-none absolute -bottom-24 -right-24 h-96 w-96 rounded-full bg-slushBlue/20 blur-3xl" />

      <div className="slush-card relative z-10 w-full max-w-md p-8">
        <div className="mb-6 flex items-center gap-3">
          <div className="flex h-12 w-12 items-center justify-center rounded-full bg-slushBlue text-white shadow-md">
            <Sparkles className="h-5 w-5" />
          </div>
          <div>
            <h1 className="text-2xl font-bold tracking-tight text-black">
              Job Copilot
            </h1>
            <p className="text-xs font-medium text-slushStone">
              AI Daily Job Matcher & Application Copilot
            </p>
          </div>
        </div>

        {/* Mode Tabs */}
        <div className="mb-5 grid grid-cols-3 gap-1 rounded-full bg-slushBlueTint/50 p-1">
          <button
            type="button"
            onClick={() => {
              setMode("signin");
              setSent(false);
              setError(null);
            }}
            className={`rounded-full py-2 text-xs font-bold transition ${
              mode === "signin" ? "bg-black text-white" : "text-slushStone hover:text-black"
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
            className={`rounded-full py-2 text-xs font-bold transition ${
              mode === "signup" ? "bg-black text-white" : "text-slushStone hover:text-black"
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
            className={`rounded-full py-2 text-xs font-bold transition ${
              mode === "magic" ? "bg-black text-white" : "text-slushStone hover:text-black"
            }`}
          >
            Magic Link
          </button>
        </div>

        {sent ? (
          <div className="rounded-[22px] bg-slushGreenTint/50 p-5 text-center text-sm">
            <p className="font-bold text-black">Check your inbox</p>
            <p className="mt-1 text-xs text-black/75">
              We sent a confirmation link to{" "}
              <span className="font-semibold">{email}</span>.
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
              className="w-full rounded-full border border-black/15 bg-slushBlueTint/30 px-5 py-3 text-sm font-medium outline-none focus:border-slushBlue"
            />
            {error && <p className="px-2 text-xs font-semibold text-slushOrange">{error}</p>}
            <button
              type="submit"
              disabled={loading}
              className="slush-pill flex w-full items-center justify-center gap-2 rounded-full bg-black px-5 py-3 text-sm font-semibold text-white hover:bg-slushBlue disabled:opacity-50"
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
              className="w-full rounded-full border border-black/15 bg-slushBlueTint/30 px-5 py-3 text-sm font-medium outline-none focus:border-slushBlue"
            />
            <div className="relative">
              <Lock className="pointer-events-none absolute left-4 top-3.5 h-4 w-4 text-slushStone" />
              <input
                type="password"
                required
                minLength={6}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Password (min 6 characters)"
                className="w-full rounded-full border border-black/15 bg-slushBlueTint/30 py-3 pl-11 pr-5 text-sm font-medium outline-none focus:border-slushBlue"
              />
            </div>
            {error && <p className="px-2 text-xs font-semibold text-slushOrange">{error}</p>}
            <button
              type="submit"
              disabled={loading}
              className="slush-pill flex w-full items-center justify-center gap-2 rounded-full bg-black px-5 py-3 text-sm font-semibold text-white hover:bg-slushBlue disabled:opacity-50"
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

        <div className="my-5 flex items-center gap-3 text-xs font-semibold text-slushStone">
          <div className="h-px flex-1 bg-black/10" />
          <span>or</span>
          <div className="h-px flex-1 bg-black/10" />
        </div>

        <button
          onClick={handleGoogleLogin}
          className="slush-pill flex w-full items-center justify-center gap-2 rounded-full border border-black/15 bg-white px-5 py-3 text-sm font-semibold text-black hover:bg-slushBlueTint"
        >
          <Chrome className="h-4 w-4 text-slushBlue" />
          Continue with Google
        </button>
      </div>
    </div>
  );
}
