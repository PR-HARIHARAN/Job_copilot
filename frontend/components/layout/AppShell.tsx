"use client";

import { useEffect, useState } from "react";
import { usePathname, useRouter } from "next/navigation";
import { supabase } from "@/lib/supabase";
import { Sidebar } from "./Sidebar";
import { CommandBar } from "./CommandBar";
import { installGlobalErrorHandlers } from "@/lib/telemetry";

const PUBLIC_PATHS = ["/login", "/landing", "/auth/callback", "/auth/reset-password"];

export function AppShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const [checked, setChecked] = useState(false);
  const [hasSession, setHasSession] = useState(false);
  const [commandOpen, setCommandOpen] = useState(false);

  useEffect(() => {
    installGlobalErrorHandlers();
  }, []);

  const isBarePage =
    PUBLIC_PATHS.includes(pathname) ||
    pathname === "/onboarding" ||
    (pathname === "/" && !hasSession);

  useEffect(() => {
    let mounted = true;
    async function checkAuth() {
      const { data } = await supabase.auth.getSession();
      if (!mounted) return;

      const loggedIn = Boolean(data.session);
      setHasSession(loggedIn);

      if (!loggedIn && !PUBLIC_PATHS.includes(pathname) && pathname !== "/") {
        router.replace("/login");
        return;
      }

      if (
        loggedIn &&
        data.session?.user &&
        !PUBLIC_PATHS.includes(pathname) &&
        pathname !== "/onboarding"
      ) {
        const { data: profile, error: profileErr } = await supabase
          .from("user_profiles")
          .select("onboarding_completed")
          .eq("user_id", data.session.user.id)
          .maybeSingle();

        if (!mounted) return;
        if (!profileErr && profile?.onboarding_completed !== true) {
          router.replace("/onboarding");
          return;
        }
      }

      setChecked(true);
    }
    checkAuth();

    const { data: listener } = supabase.auth.onAuthStateChange(async (_event, session) => {
      const loggedIn = Boolean(session);
      setHasSession(loggedIn);
      if (!loggedIn && !PUBLIC_PATHS.includes(pathname) && pathname !== "/") {
        router.replace("/login");
        return;
      }
      if (
        loggedIn &&
        session?.user &&
        !PUBLIC_PATHS.includes(pathname) &&
        pathname !== "/onboarding"
      ) {
        const { data: profile, error: profileErr } = await supabase
          .from("user_profiles")
          .select("onboarding_completed")
          .eq("user_id", session.user.id)
          .maybeSingle();
        if (!profileErr && profile?.onboarding_completed !== true) {
          router.replace("/onboarding");
        }
      }
    });

    return () => {
      mounted = false;
      listener.subscription.unsubscribe();
    };
  }, [pathname, router]);

  if (!checked && !PUBLIC_PATHS.includes(pathname) && pathname !== "/") {
    return (
      <div className="flex min-h-screen items-center justify-center bg-originCanvas">
        <div className="h-7 w-7 animate-spin rounded-full border-4 border-originCerulean border-t-transparent" />
      </div>
    );
  }

  if (isBarePage) {
    return (
      <div className="relative min-h-dvh overflow-x-hidden">
        <div data-glisse-backdrop="" aria-hidden="true" className="origin-ambient-backdrop" />
        <main className="relative z-10 min-h-dvh">{children}</main>
      </div>
    );
  }

  const isCopilot = pathname === "/copilot";

  if (isCopilot) {
    return (
      <div className="relative h-dvh w-full overflow-hidden">
        <div data-glisse-backdrop="" aria-hidden="true" className="origin-ambient-backdrop" />
        <CommandBar open={commandOpen} setOpen={setCommandOpen} />
        <main className="relative z-10 h-dvh w-full overflow-hidden">
          {children}
        </main>
      </div>
    );
  }

  return (
    <div className="relative min-h-dvh overflow-x-hidden pb-[max(6.5rem,calc(env(safe-area-inset-bottom)+5.25rem))] lg:pb-14">
      <div data-glisse-backdrop="" aria-hidden="true" className="origin-ambient-backdrop" />
      <div className="relative z-10">
        <Sidebar onOpenCommand={() => setCommandOpen(true)} />
        <CommandBar open={commandOpen} setOpen={setCommandOpen} />
        <main className="origin-enter mx-auto max-w-[1200px] px-3.5 sm:px-6">
          {children}
        </main>
      </div>
    </div>
  );
}
