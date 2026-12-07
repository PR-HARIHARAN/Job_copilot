"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import {
  Mail,
  Chrome,
  Lock,
  ArrowRight,
  Github,
  Eye,
  EyeOff,
  User,
  RotateCcw,
} from "lucide-react";
import { supabase } from "@/lib/supabase";

type AuthMode = "signin" | "signup" | "magic" | "forgot";

export default function LoginPage() {
  const router = useRouter();
  const [mode, setMode] = useState<AuthMode>("signin");
  const [fullName, setFullName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);

  const [sentMessage, setSentMessage] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [oauthLoading, setOauthLoading] = useState<"github" | "google" | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const urlError = params.get("error");
    if (urlError) {
      setError(urlError);
    }

    supabase.auth.getSession().then(async ({ data }) => {
      if (!data.session?.user) return;
      const { data: profile } = await supabase
        .from("user_profiles")
        .select("onboarding_completed")
        .eq("user_id", data.session.user.id)
        .maybeSingle();
      router.replace(profile?.onboarding_completed ? "/" : "/onboarding");
    });
  }, [router]);

  function switchMode(next: AuthMode) {
    setMode(next);
    setSentMessage(null);
    setError(null);
  }

  async function handlePasswordAuth(e: React.FormEvent) {
    e.preventDefault();
    setError(null);

    if (mode === "signup") {
      if (password.length < 8) {
        setError("Password must be at least 8 characters.");
        return;
      }
      if (password !== confirmPassword) {
        setError("Passwords do not match.");
        return;
      }
    }

    setLoading(true);
    try {
      if (mode === "signin") {
        const { data, error: err } = await supabase.auth.signInWithPassword({
          email: email.trim(),
          password,
        });
        if (err) {
          setError(err.message);
          return;
        }
        if (data.user) {
          const { data: profile } = await supabase
            .from("user_profiles")
            .select("onboarding_completed")
            .eq("user_id", data.user.id)
            .maybeSingle();
          router.replace(profile?.onboarding_completed ? "/" : "/onboarding");
        }
      } else {
        const { data, error: err } = await supabase.auth.signUp({
          email: email.trim(),
          password,
          options: {
            data: { full_name: fullName.trim() || undefined },
            emailRedirectTo: `${window.location.origin}/auth/callback`,
          },
        });
        if (err) {
          setError(err.message);
          return;
        }
        if (data.session) {
          router.replace("/onboarding");
        } else {
          setSentMessage(
            "We sent a confirmation link to verify your email and activate your account."
          );
        }
      }
    } finally {
      setLoading(false);
    }
  }

  async function handleResendConfirmation() {
    if (!email.trim()) return;
    setLoading(true);
    setError(null);
    const { error: err } = await supabase.auth.resend({
      type: "signup",
      email: email.trim(),
      options: { emailRedirectTo: `${window.location.origin}/auth/callback` },
    });
    setLoading(false);
    if (err) setError(err.message);
    else setSentMessage("Confirmation link resent. Please check your inbox and spam folder.");
  }

  async function handleMagicLink(e: React.FormEvent) {
    e.preventDefault();
    setLoading(true);
    setError(null);
    const { error: err } = await supabase.auth.signInWithOtp({
      email: email.trim(),
      options: { emailRedirectTo: `${window.location.origin}/auth/callback` },
    });
    setLoading(false);
    if (err) setError(err.message);
    else setSentMessage("We sent a one-click sign-in link to your inbox.");
  }

  async function handleForgotPassword(e: React.FormEvent) {
    e.preventDefault();
    setLoading(true);
    setError(null);
    const { error: err } = await supabase.auth.resetPasswordForEmail(email.trim(), {
      redirectTo: `${window.location.origin}/auth/reset-password`,
    });
    setLoading(false);
    if (err) setError(err.message);
    else setSentMessage("Password reset instructions have been sent to your email.");
  }

  async function handleOAuthLogin(provider: "github" | "google") {
    setError(null);
    setOauthLoading(provider);
    const { error: err } = await supabase.auth.signInWithOAuth({
      provider,
      options: {
        redirectTo: `${window.location.origin}/auth/callback`,
        ...(provider === "github" ? { scopes: "read:user repo" } : {}),
      },
    });
    if (err) {
      setOauthLoading(null);
      setError(err.message);
    }
  }

  return (
    <div
      className="relative flex min-h-screen items-center justify-center p-4"
      style={{
        background:
          "linear-gradient(180deg, #045991 0%, #0c649c 48%, #84b4cc 100%)",
      }}
    >
      <div className="origin-card relative z-10 w-full max-w-md p-6 shadow-2xl sm:p-8">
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
            onClick={() => switchMode("signin")}
            className={`rounded-full py-2 text-xs font-medium transition ${
              mode === "signin" || mode === "forgot"
                ? "bg-originDeep text-white shadow-sm"
                : "text-originSubtle hover:text-originInk"
            }`}
          >
            Sign In
          </button>
          <button
            type="button"
            onClick={() => switchMode("signup")}
            className={`rounded-full py-2 text-xs font-medium transition ${
              mode === "signup"
                ? "bg-originDeep text-white shadow-sm"
                : "text-originSubtle hover:text-originInk"
            }`}
          >
            Register
          </button>
          <button
            type="button"
            onClick={() => switchMode("magic")}
            className={`rounded-full py-2 text-xs font-medium transition ${
              mode === "magic"
                ? "bg-originDeep text-white shadow-sm"
                : "text-originSubtle hover:text-originInk"
            }`}
          >
            Magic Link
          </button>
        </div>

        {sentMessage ? (
          <div className="space-y-3 rounded-2xl border border-teal-200 bg-teal-50 p-5 text-center text-sm">
            <p className="font-semibold text-originSuccess">Check your inbox</p>
            <p className="text-xs text-originSubtle">
              {sentMessage}{" "}
              <span className="font-semibold text-originInk">{email}</span>
            </p>
            {mode === "signup" && (
              <button
                type="button"
                onClick={handleResendConfirmation}
                disabled={loading}
                className="origin-pill inline-flex items-center gap-1.5 rounded-full border border-teal-300 bg-white px-4 py-1.5 text-xs font-medium text-originSuccess hover:bg-teal-100 disabled:opacity-50"
              >
                <RotateCcw className="h-3 w-3" />
                {loading ? "Resending..." : "Resend confirmation"}
              </button>
            )}
            <div>
              <button
                type="button"
                onClick={() => switchMode("signin")}
                className="text-xs font-medium text-originDeep hover:underline"
              >
                Back to Sign In
              </button>
            </div>
          </div>
        ) : mode === "magic" ? (
          <form onSubmit={handleMagicLink} className="space-y-3">
            <input
              type="email"
              required
              autoComplete="email"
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
        ) : mode === "forgot" ? (
          <form onSubmit={handleForgotPassword} className="space-y-3">
            <p className="px-1 text-xs text-originSubtle">
              Enter your account email and we will send a password reset link.
            </p>
            <input
              type="email"
              required
              autoComplete="email"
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
              {loading ? "Sending..." : "Send Reset Link"}
              <ArrowRight className="h-4 w-4" />
            </button>
            <div className="text-center">
              <button
                type="button"
                onClick={() => switchMode("signin")}
                className="text-xs font-medium text-originSubtle hover:text-originDeep"
              >
                Back to Sign In
              </button>
            </div>
          </form>
        ) : (
          <form onSubmit={handlePasswordAuth} className="space-y-3">
            {mode === "signup" && (
              <div className="relative">
                <User className="pointer-events-none absolute left-4 top-3.5 h-4 w-4 text-originSlate" />
                <input
                  type="text"
                  required
                  autoComplete="name"
                  value={fullName}
                  onChange={(e) => setFullName(e.target.value)}
                  placeholder="Full name"
                  className="w-full rounded-full border border-originSlate/30 bg-originCanvas py-3 pl-11 pr-5 text-sm text-originInk outline-none placeholder:text-originSlate focus:border-originDeep"
                />
              </div>
            )}

            <input
              type="email"
              required
              autoComplete="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="Email address"
              className="w-full rounded-full border border-originSlate/30 bg-originCanvas px-5 py-3 text-sm text-originInk outline-none placeholder:text-originSlate focus:border-originDeep"
            />

            <div className="relative">
              <Lock className="pointer-events-none absolute left-4 top-3.5 h-4 w-4 text-originSlate" />
              <input
                type={showPassword ? "text" : "password"}
                required
                minLength={mode === "signup" ? 8 : 6}
                autoComplete={mode === "signin" ? "current-password" : "new-password"}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder={
                  mode === "signup"
                    ? "Password (min 8 characters)"
                    : "Password"
                }
                className="w-full rounded-full border border-originSlate/30 bg-originCanvas py-3 pl-11 pr-11 text-sm text-originInk outline-none placeholder:text-originSlate focus:border-originDeep"
              />
              <button
                type="button"
                onClick={() => setShowPassword((prev) => !prev)}
                className="absolute right-4 top-3 text-originSlate hover:text-originInk"
                aria-label={showPassword ? "Hide password" : "Show password"}
              >
                {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
              </button>
            </div>

            {mode === "signup" && (
              <div className="relative">
                <Lock className="pointer-events-none absolute left-4 top-3.5 h-4 w-4 text-originSlate" />
                <input
                  type={showPassword ? "text" : "password"}
                  required
                  minLength={8}
                  autoComplete="new-password"
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  placeholder="Confirm password"
                  className="w-full rounded-full border border-originSlate/30 bg-originCanvas py-3 pl-11 pr-5 text-sm text-originInk outline-none placeholder:text-originSlate focus:border-originDeep"
                />
              </div>
            )}

            {mode === "signin" && (
              <div className="flex justify-end px-1">
                <button
                  type="button"
                  onClick={() => switchMode("forgot")}
                  className="text-xs font-medium text-originSubtle hover:text-originDeep"
                >
                  Forgot password?
                </button>
              </div>
            )}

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
          <span>or continue with</span>
          <div className="h-px flex-1 bg-originMist" />
        </div>

        <div className="grid grid-cols-2 gap-2.5">
          <button
            type="button"
            onClick={() => handleOAuthLogin("github")}
            disabled={oauthLoading !== null}
            className="origin-pill flex items-center justify-center gap-2 rounded-full border border-originSlate/30 bg-white px-4 py-2.5 text-sm font-medium text-originInk hover:border-originDeep disabled:opacity-50"
          >
            <Github className="h-4 w-4 text-originInk" />
            {oauthLoading === "github" ? "..." : "GitHub"}
          </button>

          <button
            type="button"
            onClick={() => handleOAuthLogin("google")}
            disabled={oauthLoading !== null}
            className="origin-pill flex items-center justify-center gap-2 rounded-full border border-originSlate/30 bg-white px-4 py-2.5 text-sm font-medium text-originInk hover:border-originDeep disabled:opacity-50"
          >
            <Chrome className="h-4 w-4 text-originCerulean" />
            {oauthLoading === "google" ? "..." : "Google"}
          </button>
        </div>
      </div>
    </div>
  );
}
