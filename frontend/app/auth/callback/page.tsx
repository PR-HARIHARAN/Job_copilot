"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Loader2 } from "lucide-react";
import { supabase } from "@/lib/supabase";
import { connectGitHubAndListRepos } from "@/lib/api";

function getSafeNextPath(raw: string | null): string | null {
  if (!raw) return null;
  // Prevent open-redirect: allow only relative paths starting with single '/'
  if (!raw.startsWith("/") || raw.startsWith("//")) return null;
  return raw;
}

export default function AuthCallbackPage() {
  const router = useRouter();
  const [statusText, setStatusText] = useState("Completing sign in...");

  useEffect(() => {
    let active = true;

    async function completeAuth() {
      const params = new URLSearchParams(window.location.search);
      const errDesc =
        params.get("error_description") || params.get("error");
      if (errDesc) {
        router.replace(`/login?error=${encodeURIComponent(errDesc)}`);
        return;
      }

      const code = params.get("code");
      const nextPath = getSafeNextPath(params.get("next"));

      // Exchange PKCE code if present and not yet consumed by detectSessionInUrl
      let { data: sessionResp } = await supabase.auth.getSession();
      if (!sessionResp.session && code) {
        const { data: exchanged, error: exErr } =
          await supabase.auth.exchangeCodeForSession(code);
        if (exErr) {
          if (active) {
            router.replace(
              `/login?error=${encodeURIComponent(exErr.message)}`
            );
          }
          return;
        }
        sessionResp = { session: exchanged.session };
      }

      const session = sessionResp.session;
      if (!session?.user) {
        if (active) {
          router.replace("/login?error=Authentication+session+not+found");
        }
        return;
      }

      // If signed in via GitHub OAuth, sync GitHub token in background for Knowledge Base
      if (session.provider_token) {
        setStatusText("Syncing GitHub connection...");
        connectGitHubAndListRepos({
          github_token: session.provider_token,
        }).catch(() => {});
      }

      if (!active) return;
      setStatusText("Loading your workspace...");

      if (nextPath) {
        router.replace(nextPath);
        return;
      }

      const { data: profile } = await supabase
        .from("user_profiles")
        .select("onboarding_completed")
        .eq("user_id", session.user.id)
        .maybeSingle();

      if (!active) return;
      router.replace(profile?.onboarding_completed ? "/copilot" : "/onboarding");
    }

    completeAuth();
    return () => {
      active = false;
    };
  }, [router]);

  return <div className="auth-callback-page" role="status" aria-live="polite">
    <div className="auth-callback-mark"><Loader2 size={20} className="spin" /></div>
    <span className="sidebar-wordmark">JobCopilot<span>.</span></span>
    <p>{statusText}</p>
  </div>;
}
