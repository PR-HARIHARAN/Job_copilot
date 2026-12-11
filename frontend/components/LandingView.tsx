"use client";

import Link from "next/link";
import { ArrowRight, CheckCircle2, FileText, Radar, Sparkles } from "lucide-react";
import { Glass } from "glisse";
import { WaveBars } from "@/components/ui/wave-bars";

const PLATFORM_LOGOS = [
  "Greenhouse",
  "Lever",
  "Ashby",
  "LinkedIn Posts",
  "X.com",
  "YC Jobs",
  "Wellfound",
];

export function LandingView() {
  return (
    <div className="min-h-screen bg-originCanvas pb-20 text-originInk">
      {/* Sticky Origin Liquid Glass Nav */}
      <header className="sticky top-3 z-30 mx-auto mb-6 max-w-[1200px] px-4 sm:px-6">
        <Glass
          style={{ borderRadius: 9999 }}
          className="flex items-center justify-between px-5 py-2"
        >
          <Link href="/landing" className="flex items-center gap-2 pl-1">
            <span className="flex h-7 w-7 items-center justify-center rounded-full bg-originDeep font-serif text-xs font-medium text-white">
              O
            </span>
            <span className="font-serif text-lg font-normal tracking-tight text-originInk sm:text-xl">
              Job Copilot
            </span>
          </Link>

          <nav className="hidden items-center gap-6 md:flex">
            <a
              href="#how-it-works"
              className="text-sm font-medium text-originSubtle transition hover:text-originDeep"
            >
              Capabilities
            </a>
            <a
              href="#sources"
              className="text-sm font-medium text-originSubtle transition hover:text-originDeep"
            >
              Channels
            </a>
            <Link
              href="/login"
              className="text-sm font-medium text-originSubtle transition hover:text-originDeep"
            >
              Log In
            </Link>
          </nav>

          <Link
            href="/login"
            className="origin-pill origin-btn-mono inline-flex min-h-[44px] items-center gap-1.5 rounded-full bg-originDeep px-4 py-2 text-white hover:bg-originCerulean sm:px-5"
          >
            Get Started <ArrowRight className="h-3.5 w-3.5" />
          </Link>
        </Glass>
      </header>

      <div className="mx-auto max-w-[1200px] space-y-10 px-3.5 sm:space-y-12 sm:px-6">
        {/* Marquee Hero: Cerulean Sky + Centered Serif Stack + Emerging Mockup */}
        <section
          data-glisse-backdrop=""
          className="origin-sky-hero origin-enter overflow-hidden px-5 pt-10 text-center text-white sm:px-12 sm:pt-16"
        >
          <div className="mx-auto max-w-3xl space-y-5 sm:space-y-6">
            <Glass
              variant="clear"
              style={{ borderRadius: 9999 }}
              className="origin-btn-mono inline-flex items-center gap-2.5 px-4 py-1.5 text-[11px] text-white"
            >
              <WaveBars
                animation="think"
                bars={5}
                barWidth={3}
                gap={2}
                minHeight={5}
                maxHeight={14}
                size={22}
                color="#ffffff"
                label="AI Agents Active"
              />
              Proactive AI Copilot · BYOK
            </Glass>

            <h1 className="font-serif text-3xl font-light leading-[1.08] tracking-tight text-white sm:text-6xl md:text-7xl">
              Meet your proactive AI Career Copilot.
            </h1>

            <p className="mx-auto max-w-xl text-sm leading-relaxed text-white/85 sm:text-lg">
              Discover verified roles across ATS boards, LinkedIn posts, and X.com. Tailor strict 1-page A4 RenderCV PDFs grounded in your Knowledge Base.
            </p>

            <div className="pt-2">
              <Link
                href="/login"
                className="origin-pill origin-btn-mono inline-flex items-center gap-2 rounded-full bg-white px-7 py-3.5 text-originDeep shadow-lg hover:bg-originMist"
              >
                Get Started <ArrowRight className="h-3.5 w-3.5" />
              </Link>
            </div>
          </div>

          {/* Partial App Mockup emerging from bottom edge */}
          <div className="mx-auto mt-12 max-w-3xl rounded-t-3xl border border-b-0 border-white/40 bg-white/95 p-6 pb-8 text-left text-originInk shadow-2xl">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-originMist/60 pb-4">
              <div>
                <span className="origin-btn-mono text-originCerulean">
                  Daily Digest · Verified Match
                </span>
                <h2 className="mt-1 font-serif text-2xl font-normal text-originInk">
                  Software Engineer Intern — Weekday Works
                </h2>
              </div>
              <span className="rounded-full bg-originDeep px-4 py-1 font-mono text-xs font-medium text-white tabular-nums">
                94% FIT
              </span>
            </div>

            <div className="mt-5 grid gap-4 sm:grid-cols-3">
              <div className="origin-surface p-3.5">
                <div className="origin-btn-mono text-originSlate">ATS Check</div>
                <div className="mt-1 flex items-center gap-1.5 text-sm font-medium text-originSuccess">
                  <CheckCircle2 className="h-4 w-4" /> Company Verified
                </div>
              </div>
              <div className="origin-surface p-3.5">
                <div className="origin-btn-mono text-originSlate">RenderCV Tailor</div>
                <div className="mt-1 flex items-center gap-1.5 text-sm font-medium text-originDeep">
                  <FileText className="h-4 w-4" /> 1-Page A4 Fit
                </div>
              </div>
              <div className="origin-surface p-3.5">
                <div className="origin-btn-mono text-originSlate">Knowledge RAG</div>
                <div className="mt-1 text-sm font-medium text-originInk">
                  3 Grounded Stories
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* Channels Strip */}
        <section
          id="sources"
          className="origin-card flex flex-wrap items-center justify-between gap-4 px-6 py-4"
        >
          <span className="origin-btn-mono text-originSlate">
            Multi-Channel Discovery
          </span>
          <div className="flex flex-wrap items-center gap-2.5">
            {PLATFORM_LOGOS.map((name) => (
              <span
                key={name}
                className="rounded-full border border-originMist bg-originCanvas px-3.5 py-1 text-xs font-medium text-originSubtle"
              >
                {name}
              </span>
            ))}
          </div>
        </section>

        {/* Editorial Feature Trio */}
        <section id="how-it-works" className="grid gap-6 md:grid-cols-3">
          <div className="origin-card space-y-3 p-7">
            <div className="origin-btn-mono flex items-center gap-2 text-originCerulean">
              <Radar className="h-4 w-4" /> 01 · Discovery
            </div>
            <h3 className="font-serif text-3xl font-light leading-tight text-originInk">
              Multi-channel verification
            </h3>
            <p className="text-sm leading-relaxed text-originSubtle">
              Combines Tavily ATS search with cookie-less Apify LinkedIn &amp; X.com scrapers, filtering out expired listings and duplicate roles.
            </p>
          </div>

          <div className="origin-card space-y-3 p-7">
            <div className="origin-btn-mono flex items-center gap-2 text-originCerulean">
              <FileText className="h-4 w-4" /> 02 · A4 Tailor DAG
            </div>
            <h3 className="font-serif text-3xl font-light leading-tight text-originInk">
              Grounded RenderCV PDFs
            </h3>
            <p className="text-sm leading-relaxed text-originSubtle">
              Select skills to add or low-weight keywords to remove, verify groundedness against your Knowledge Base, and enforce strict 1-page A4 fit.
            </p>
          </div>

          <div className="origin-card space-y-3 p-7">
            <div className="origin-btn-mono flex items-center gap-2 text-originCerulean">
              <Sparkles className="h-4 w-4" /> 03 · RAG Copilot
            </div>
            <h3 className="font-serif text-3xl font-light leading-tight text-originInk">
              Answers &amp; daily digest
            </h3>
            <p className="text-sm leading-relaxed text-originSubtle">
              Voyage AI + Upstash Vector retrieves your real project stories to draft tailored DM/portal answers and send daily Gmail or Resend digests.
            </p>
          </div>
        </section>
      </div>
    </div>
  );
}
