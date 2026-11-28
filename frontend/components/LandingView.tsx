"use client";

import Link from "next/link";
import {
  ArrowUpRight,
  Brain,
  CheckCircle2,
  Mail,
  Radar,
  ShieldCheck,
  Sparkles,
  Zap,
} from "lucide-react";

export function LandingView() {
  return (
    <div className="min-h-screen pb-16">
      {/* Sticky Slush Public Nav */}
      <header className="sticky top-3 z-30 mx-auto mb-6 max-w-[1440px] px-4 sm:px-6">
        <div className="slush-nav flex items-center justify-between rounded-full px-4 py-2.5">
          <Link href="/landing" className="flex items-center gap-2.5 pl-1">
            <div className="flex h-9 w-9 items-center justify-center rounded-full bg-slushBlue text-white">
              <Sparkles className="h-4 w-4" />
            </div>
            <span className="text-base font-bold tracking-tight text-black">
              Job Copilot
            </span>
          </Link>

          <nav className="hidden items-center gap-2 md:flex">
            <a
              href="#how-it-works"
              className="slush-pill rounded-full px-4 py-2 text-sm font-semibold text-black/80 hover:bg-slushBlueTint"
            >
              How It Works
            </a>
            <a
              href="#features"
              className="slush-pill rounded-full px-4 py-2 text-sm font-semibold text-black/80 hover:bg-slushBlueTint"
            >
              Features
            </a>
          </nav>

          <div className="flex items-center gap-2">
            <Link
              href="/login"
              className="slush-pill rounded-full border border-black/15 bg-white px-4 py-2 text-xs font-bold text-black hover:bg-slushBlueTint"
            >
              Sign In
            </Link>
            <Link
              href="/login"
              className="slush-pill inline-flex items-center gap-1 rounded-full bg-black px-5 py-2 text-xs font-bold text-white hover:bg-slushBlue"
            >
              Get Started <ArrowUpRight className="h-3.5 w-3.5" />
            </Link>
          </div>
        </div>
      </header>

      <div className="mx-auto max-w-[1440px] space-y-10 px-4 sm:px-6">
        {/* Marquee Hero */}
        <section className="slush-hero relative overflow-hidden p-8 text-white sm:p-14">
          <div className="pointer-events-none absolute -right-20 -top-20 h-80 w-80 rounded-full bg-slushBlueSky/40 blur-3xl" />
          <div className="pointer-events-none absolute bottom-0 right-1/3 h-56 w-56 rounded-full bg-white/15 blur-2xl" />

          <div className="relative z-10 max-w-3xl space-y-6">
            <span className="inline-flex items-center gap-2 rounded-full bg-white/20 px-4 py-1.5 text-xs font-bold uppercase tracking-wider backdrop-blur-sm">
              <Zap className="h-3.5 w-3.5 fill-current text-slushYellow" />
              Powered by LangGraph · Groq · Voyage AI · Tavily
            </span>
            <h1 className="text-4xl font-extrabold leading-[0.98] tracking-[-0.03em] sm:text-6xl">
              Your AI Job Hunter. Running Every Morning.
            </h1>
            <p className="max-w-2xl text-base text-white/90 sm:text-lg">
              Automatically discover Greenhouse, Lever, and Ashby roles, verify company authenticity &amp; experience match, detect missing ATS keywords, and draft tailored answers from your personal Knowledge Base.
            </p>
            <div className="flex flex-wrap gap-3 pt-2">
              <Link
                href="/login"
                className="slush-pill inline-flex items-center gap-2 rounded-full bg-black px-7 py-3.5 text-sm font-bold text-white"
              >
                Start Free Today <ArrowUpRight className="h-4 w-4" />
              </Link>
              <a
                href="#how-it-works"
                className="slush-pill inline-flex items-center gap-2 rounded-full bg-white px-7 py-3.5 text-sm font-bold text-black"
              >
                See How It Works
              </a>
            </div>
          </div>
        </section>

        {/* How It Works */}
        <section id="how-it-works" className="space-y-5">
          <div className="flex flex-wrap items-end justify-between gap-4">
            <h2 className="text-3xl font-extrabold tracking-[-0.03em] text-black sm:text-4xl">
              From Scraping to Tailored Answers in 3 Steps
            </h2>
            <span className="rounded-full bg-slushYellow px-4 py-1.5 text-xs font-bold text-black">
              \$0/mo Free-Tier Stack
            </span>
          </div>

          <div className="grid gap-5 md:grid-cols-3">
            <div className="slush-card space-y-3 p-7">
              <div className="inline-flex h-11 w-11 items-center justify-center rounded-full bg-slushBlueTint text-slushBlueDeep">
                <Radar className="h-5 w-5" />
              </div>
              <h3 className="text-xl font-bold tracking-tight">
                1. Discover &amp; Verify
              </h3>
              <p className="text-sm leading-relaxed text-slushStone">
                Tavily searches Greenhouse, Lever, and Ashby daily. Our filter agent verifies the company is real and checks posting year &amp; experience match.
              </p>
            </div>

            <div className="slush-card space-y-3 p-7">
              <div className="inline-flex h-11 w-11 items-center justify-center rounded-full bg-slushVioletTint text-slushPurple">
                <Brain className="h-5 w-5" />
              </div>
              <h3 className="text-xl font-bold tracking-tight">
                2. RAG Answer Drafting
              </h3>
              <p className="text-sm leading-relaxed text-slushStone">
                Voyage AI retrieves your best project &amp; failure stories from Supabase pgvector so Groq drafts metric-backed answers to custom application questions.
              </p>
            </div>

            <div className="slush-card space-y-3 p-7">
              <div className="inline-flex h-11 w-11 items-center justify-center rounded-full bg-slushGreenTint text-black">
                <Mail className="h-5 w-5" />
              </div>
              <h3 className="text-xl font-bold tracking-tight">
                3. Digest &amp; Copilot
              </h3>
              <p className="text-sm leading-relaxed text-slushStone">
                Wake up to a clean Resend HTML digest. Click any role to open the split-screen LangGraph Copilot with missing ATS keyword pills.
              </p>
            </div>
          </div>
        </section>

        {/* Feature Highlights */}
        <section id="features" className="grid gap-5 md:grid-cols-2">
          <div className="slush-card flex items-start gap-4 p-7">
            <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-slushBlue text-white">
              <ShieldCheck className="h-5 w-5" />
            </div>
            <div>
              <h3 className="text-lg font-bold">Live Agent Verification Stream</h3>
              <p className="mt-1 text-sm text-slushStone">
                Watch the agent think in real time—verifying company authenticity, checking cohort/posting year, and explaining every keep/reject decision.
              </p>
            </div>
          </div>

          <div className="slush-card flex items-start gap-4 p-7">
            <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-slushGreen text-black">
              <CheckCircle2 className="h-5 w-5" />
            </div>
            <div>
              <h3 className="text-lg font-bold">Full Application Funnel</h3>
              <p className="mt-1 text-sm text-slushStone">
                Track every role from Scraped to Applied, Shortlisted, and Interview—while spotting your most-missed ATS keywords across all JDs.
              </p>
            </div>
          </div>
        </section>

        {/* Bottom CTA */}
        <section className="rounded-[30px] bg-black p-8 text-white sm:p-12">
          <div className="flex flex-col items-start justify-between gap-6 md:flex-row md:items-center">
            <div className="space-y-2">
              <h2 className="text-3xl font-extrabold tracking-tight">
                Ready to automate your daily job search?
              </h2>
              <p className="text-sm text-white/75">
                Set up your target roles, master resume, and 2 starter stories in under 2 minutes.
              </p>
            </div>
            <Link
              href="/login"
              className="slush-pill inline-flex shrink-0 items-center gap-2 rounded-full bg-slushBlue px-7 py-3.5 text-sm font-bold text-white hover:bg-slushBlueBright"
            >
              Launch Job Copilot <ArrowUpRight className="h-4 w-4" />
            </Link>
          </div>
        </section>
      </div>
    </div>
  );
}
