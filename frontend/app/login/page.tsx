"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import {
  Lock,
  Mail,
  ArrowRight,
  Github,
  Eye,
  EyeOff,
  User,
  RotateCcw,
} from "lucide-react";
import { SegmentedControl } from "glisse";
import { supabase } from "@/lib/supabase";

type AuthMode = "signin" | "signup" | "forgot";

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
  const [oauthLoading, setOauthLoading] = useState(false);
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

  async function handleGithubLogin() {
    setError(null);
    setOauthLoading(true);
    const { error: err } = await supabase.auth.signInWithOAuth({
      provider: "github",
      options: {
        redirectTo: `${window.location.origin}/auth/callback`,
        scopes: "read:user repo",
      },
    });
    if (err) {
      setOauthLoading(false);
      setError(err.message);
    }
  }

  return (
    <div
      className="relative flex min-h-dvh items-center justify-center px-4 py-8"
      style={{
        background:
          "linear-gradient(180deg, #045991 0%, #0c649c 48%, #84b4cc 100%)",
      }}
    >
      <div className="relative z-10 w-full max-w-md rounded-3xl border border-white/80 bg-[#edf5fb] p-6 shadow-2xl sm:p-8">
        <div className="mb-6 flex items-center gap-3">
          <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-originDeep font-serif text-lg font-medium text-white">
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

        {/* Mode Tabs (Glisse Spring SegmentedControl) */}
        <div className="mb-5 flex justify-center">
          <SegmentedControl
            aria-label="Authentication mode"
            className="max-w-full [--lg-tab-width:clamp(112px,36vw,138px)]"
            value={mode === "forgot" ? "signin" : mode}
            onValueChange={(val) => switchMode(val as AuthMode)}
            items={[
              { value: "signin", label: "Sign In" },
              { value: "signup", label: "Register" },
            ]}
          />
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
        ) : mode === "forgot" ? (
          <form onSubmit={handleForgotPassword} className="space-y-3">
            <p className="px-1 text-xs text-originSubtle">
              Enter your account email and we will send a password reset link.
            </p>
            <div className="relative">
              <Mail className="pointer-events-none absolute left-4 top-3.5 h-4 w-4 text-originSlate" />
              <input
                id="forgot-email"
                name="email"
                type="email"
                required
                autoComplete="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="you@example.com"
                className="min-h-[46px] w-full rounded-full border border-originSlate/30 bg-originCanvas py-3 pl-11 pr-5 text-sm text-originInk outline-none placeholder:text-originSlate focus:border-originDeep"
              />
            </div>
            {error && <p className="px-2 text-xs font-medium text-originDanger">{error}</p>}
            <button
              type="submit"
              disabled={loading}
              className="origin-pill origin-btn-mono flex min-h-[46px] w-full items-center justify-center gap-2 rounded-full bg-originDeep px-5 py-3 text-white hover:bg-originCerulean disabled:opacity-50"
            >
              {loading ? "Sending..." : "Send Reset Link"}
              <ArrowRight className="h-4 w-4" />
            </button>
            <div className="text-center">
              <button
                type="button"
                onClick={() => switchMode("signin")}
                className="inline-flex min-h-[40px] items-center px-3 text-xs font-medium text-originSubtle hover:text-originDeep"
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
                  id="auth-full-name"
                  name="fullName"
                  type="text"
                  required
                  autoComplete="name"
                  value={fullName}
                  onChange={(e) => setFullName(e.target.value)}
                  placeholder="Full name"
                  className="min-h-[46px] w-full rounded-full border border-originSlate/30 bg-originCanvas py-3 pl-11 pr-5 text-sm text-originInk outline-none placeholder:text-originSlate focus:border-originDeep"
                />
              </div>
            )}

            <div className="relative">
              <Mail className="pointer-events-none absolute left-4 top-3.5 h-4 w-4 text-originSlate" />
              <input
                id="auth-email"
                name="email"
                type="email"
                required
                autoComplete="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="Email address"
                className="min-h-[46px] w-full rounded-full border border-originSlate/30 bg-originCanvas py-3 pl-11 pr-5 text-sm text-originInk outline-none placeholder:text-originSlate focus:border-originDeep"
              />
            </div>

            <div className="relative">
              <Lock className="pointer-events-none absolute left-4 top-3.5 h-4 w-4 text-originSlate" />
              <input
                id="auth-password"
                name="password"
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
                className="min-h-[46px] w-full rounded-full border border-originSlate/30 bg-originCanvas py-3 pl-11 pr-12 text-sm text-originInk outline-none placeholder:text-originSlate focus:border-originDeep"
              />
              <button
                type="button"
                onClick={() => setShowPassword((prev) => !prev)}
                className="absolute right-1.5 top-1 flex h-9 w-9 items-center justify-center rounded-full text-originSlate hover:bg-white/70 hover:text-originInk"
                aria-label={showPassword ? "Hide password" : "Show password"}
              >
                {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
              </button>
            </div>

            {mode === "signup" && (
              <div className="relative">
                <Lock className="pointer-events-none absolute left-4 top-3.5 h-4 w-4 text-originSlate" />
                <input
                  id="auth-confirm-password"
                  name="confirmPassword"
                  type={showPassword ? "text" : "password"}
                  required
                  minLength={8}
                  autoComplete="new-password"
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  placeholder="Confirm password"
                  className="min-h-[46px] w-full rounded-full border border-originSlate/30 bg-originCanvas py-3 pl-11 pr-5 text-sm text-originInk outline-none placeholder:text-originSlate focus:border-originDeep"
                />
              </div>
            )}

            {mode === "signin" && (
              <div className="flex justify-end px-1">
                <button
                  type="button"
                  onClick={() => switchMode("forgot")}
                  className="inline-flex min-h-[36px] items-center px-2 text-xs font-medium text-originSubtle hover:text-originDeep"
                >
                  Forgot password?
                </button>
              </div>
            )}

            {error && <p className="px-2 text-xs font-medium text-originDanger">{error}</p>}

            <button
              type="submit"
              disabled={loading}
              className="origin-pill origin-btn-mono flex min-h-[46px] w-full items-center justify-center gap-2 rounded-full bg-originDeep px-5 py-3 text-white hover:bg-originCerulean disabled:opacity-50"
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

        <button
          type="button"
          onClick={handleGithubLogin}
          disabled={oauthLoading}
          className="origin-pill flex min-h-[46px] w-full items-center justify-center gap-2.5 rounded-full border border-originSlate/30 bg-white px-5 py-3 text-sm font-medium text-originInk hover:border-originDeep hover:bg-originCanvas disabled:opacity-50"
        >
          <Github className="h-4 w-4 shrink-0 text-originInk" />
          {oauthLoading ? "Redirecting to GitHub..." : "Continue with GitHub"}
        </button>
        <p className="mt-2.5 text-center text-[11px] leading-relaxed text-originSlate">
          After registration or GitHub sign-in, a quick guided setup walks you through your target roles &amp; personal BYOK keys.
        </p>
      </div>
    </div>
  );
}
