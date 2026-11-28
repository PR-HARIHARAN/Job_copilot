"use client";

import { useEffect, useState } from "react";
import { usePathname, useRouter } from "next/navigation";
import { supabase } from "@/lib/supabase";
import { Sidebar } from "./Sidebar";
import { CommandBar } from "./CommandBar";

const PUBLIC_PATHS = ["/login", "/landing"];

export function AppShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const [checked, setChecked] = useState(false);
  const [hasSession, setHasSession] = useState(false);
  const [commandOpen, setCommandOpen] = useState(false);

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
      setChecked(true);
    }
    checkAuth();

    const { data: listener } = supabase.auth.onAuthStateChange((_event, session) => {
      const loggedIn = Boolean(session);
      setHasSession(loggedIn);
      if (!loggedIn && !PUBLIC_PATHS.includes(pathname) && pathname !== "/") {
        router.replace("/login");
      }
    });

    return () => {
      mounted = false;
      listener.subscription.unsubscribe();
    };
  }, [pathname, router]);

  if (!checked && !PUBLIC_PATHS.includes(pathname) && pathname !== "/") {
    return (
      <div className="flex min-h-screen items-center justify-center">
        <div className="h-7 w-7 animate-spin rounded-full border-4 border-slushBlue border-t-transparent" />
      </div>
    );
  }

  if (isBarePage) {
    return <main className="min-h-screen">{children}</main>;
  }

  return (
    <div className="min-h-screen pb-12">
      <Sidebar onOpenCommand={() => setCommandOpen(true)} />
      <CommandBar open={commandOpen} setOpen={setCommandOpen} />
      <main className="mx-auto max-w-[1440px] px-4 sm:px-6">{children}</main>
    </div>
  );
}
