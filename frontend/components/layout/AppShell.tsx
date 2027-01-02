"use client";

import { useEffect, useState } from "react";
import { usePathname, useRouter } from "next/navigation";
import { supabase } from "@/lib/supabase";
import { Sidebar } from "./Sidebar";
import { installGlobalErrorHandlers } from "@/lib/telemetry";
import { setupGitHubCallback } from "@/lib/githubConnection";

const publicRoutes = ["/login", "/landing", "/auth/callback", "/auth/reset-password", "/onboarding"];

export function AppShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const [ready, setReady] = useState(false);
  const [signedIn, setSignedIn] = useState(false);

  useEffect(() => { installGlobalErrorHandlers(); }, []);

  useEffect(() => {
    let live = true;
    let returningFromGitHub = false;
    const check = async () => {
      const { data: { session } } = await supabase.auth.getSession();
      if (!live || returningFromGitHub) return;
      if (session && pathname === "/knowledge") {
        const callback = setupGitHubCallback(session.user.id);
        if (callback) {
          returningFromGitHub = true;
          await callback;
          return;
        }
      }
      setSignedIn(Boolean(session));
      if (!session && !publicRoutes.includes(pathname) && pathname !== "/") {
        router.replace("/login");
      } else if (session && !publicRoutes.includes(pathname)) {
        const { data, error } = await supabase.from("user_profiles").select("onboarding_completed").eq("user_id", session.user.id).maybeSingle();
        if (live && !error && !data?.onboarding_completed) router.replace("/onboarding");
      }
      if (live) setReady(true);
    };
    void check();
    let authCheck: ReturnType<typeof setTimeout> | undefined;
    const { data: listener } = supabase.auth.onAuthStateChange(() => {
      clearTimeout(authCheck);
      authCheck = setTimeout(() => void check(), 0);
    });
    return () => { live = false; clearTimeout(authCheck); listener.subscription.unsubscribe(); };
  }, [pathname, router]);

  const bare = publicRoutes.includes(pathname) || (pathname === "/" && !signedIn);
  if (!ready && !bare && pathname !== "/") return <div className="workspace-loading"><span className="workspace-spinner" />Opening workspace</div>;
  if (bare) return <main className="public-root">{children}</main>;

  return <div className="workspace-root">
    <Sidebar />
    <main key={pathname} className="workspace-stage">
      <div className="workspace-surface">{children}</div>
    </main>
  </div>;
}
