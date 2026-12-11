"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { Lock, ArrowRight, CheckCircle2 } from "lucide-react";
import { supabase } from "@/lib/supabase";

export default function ResetPasswordPage() {
  const router = useRouter();
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [loading, setLoading] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleUpdatePassword(e: React.FormEvent) {
    e.preventDefault();
    setError(null);

    if (password.length < 8) {
      setError("Password must be at least 8 characters.");
      return;
    }
    if (password !== confirmPassword) {
      setError("Passwords do not match.");
      return;
    }

    setLoading(true);
    const { error: err } = await supabase.auth.updateUser({ password });
    setLoading(false);

    if (err) {
      setError(err.message);
      return;
    }
    setDone(true);
    setTimeout(() => router.replace("/"), 1200);
  }

  return (
    <div
      className="flex min-h-dvh items-center justify-center p-4"
      style={{
        background:
          "linear-gradient(180deg, #045991 0%, #0c649c 48%, #84b4cc 100%)",
      }}
    >
      <div className="origin-card w-full max-w-md p-6 shadow-2xl sm:p-8">
        <div className="mb-6">
          <h1 className="font-serif text-2xl font-normal text-originInk">
            Set New Password
          </h1>
          <p className="mt-1 text-xs text-originSubtle">
            Choose a strong password for your Job Copilot account.
          </p>
        </div>

        {done ? (
          <div className="rounded-2xl border border-teal-200 bg-teal-50 p-5 text-center text-sm">
            <CheckCircle2 className="mx-auto mb-2 h-6 w-6 text-originSuccess" />
            <p className="font-semibold text-originSuccess">Password updated</p>
            <p className="mt-1 text-xs text-originSubtle">
              Redirecting to your workspace...
            </p>
          </div>
        ) : (
          <form onSubmit={handleUpdatePassword} className="space-y-3">
            <div className="relative">
              <Lock className="pointer-events-none absolute left-4 top-3.5 h-4 w-4 text-originSlate" />
              <input
                type="password"
                required
                minLength={8}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="New password (min 8 characters)"
                className="w-full rounded-full border border-originSlate/30 bg-originCanvas py-3 pl-11 pr-5 text-sm text-originInk outline-none placeholder:text-originSlate focus:border-originDeep"
              />
            </div>
            <div className="relative">
              <Lock className="pointer-events-none absolute left-4 top-3.5 h-4 w-4 text-originSlate" />
              <input
                type="password"
                required
                minLength={8}
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                placeholder="Confirm new password"
                className="w-full rounded-full border border-originSlate/30 bg-originCanvas py-3 pl-11 pr-5 text-sm text-originInk outline-none placeholder:text-originSlate focus:border-originDeep"
              />
            </div>
            {error && (
              <p className="px-2 text-xs font-medium text-originDanger">{error}</p>
            )}
            <button
              type="submit"
              disabled={loading}
              className="origin-pill origin-btn-mono flex w-full items-center justify-center gap-2 rounded-full bg-originDeep px-5 py-3 text-white hover:bg-originCerulean disabled:opacity-50"
            >
              {loading ? "Updating..." : "Update Password"}
              <ArrowRight className="h-4 w-4" />
            </button>
            <div className="pt-2 text-center">
              <Link
                href="/login"
                className="text-xs font-medium text-originSubtle hover:text-originDeep"
              >
                Back to Sign In
              </Link>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
