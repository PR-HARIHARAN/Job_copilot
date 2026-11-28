UI Design Specification: High-Priority Role Alert & Career Copilot

1. Executive Summary & Design Critique

What’s Currently Hurting the UI

The current layout communicates urgency, but it suffers from Alert Fatigue and Semantic Color Conflicts:

Red/Orange Overload: The hero banner, card accent borders, company badges, match scores, ATS keyword pills, and primary CTA all use red or orange. When everything screams "danger," the eye has nowhere to rest and the interface feels stressful rather than empowering.

Broken Color Semantics:

78% MATCH is a strong positive signal, yet it is styled in warning orange.

Unpaid is styled in bright emerald green (which users instinctively associate with paid/positive compensation).

Dense Prose & Weak Scannability: The AI summary is a 5-line wall of text written in the third person ("Hariharan's extensive experience..."), making it harder to scan quickly than structured bullet highlights or second-person copy ("Your experience...").

Noisy Micro-Elements: The ! prefix inside every red keyword pill, all-caps primary buttons, and pipe-separated (|) metadata strings create visual clutter.

The Redesign Direction: "Calm Precision"

Shift the aesthetic from Alarmist Alert to Executive Career Intelligence (inspired by Linear, Vercel, Raycast, and Resend):

Dark, refined surfaces with subtle hairline borders (1px solid) instead of thick red sidebars.

Strict semantic color discipline: Reserve vibrant accent colors strictly for meaning (Emerald for strong match, Amber for ATS gaps, Indigo/White for primary actions).

High-signal typography: Clear hierarchy using clean sans-serif paired with monospace (JetBrains Mono / Geist Mono) for data points, percentages, and technical skills.

2. Key Design Ideas & UX Upgrades

Replace the Giant Red Banner with a Sleek Digest Header

Swap the blinding red-orange gradient box for a subtle dark gradient card with a pulsing live status dot (● 2 New Verified Roles) and a concise timestamp/batch summary.

Semantic Match Score Indicator

Color-code match scores dynamically:

80%–100%: Emerald (#10B981)

65%–79%: Cyan/Blue (#38BDF8) or Soft Emerald

<65%: Amber (#F59E0B)

Pair the percentage with a crisp circular progress ring (Web) or a refined tinted pill (Email).

Structured Metadata Pills (No More Pipes |)

Replace Location: Remote | Comp: Unpaid... | Posted: Not listed with subtle icon-led metadata items ([Globe] Remote, [Dollar/Info] Unpaid · CPT/OPT, [Clock] Recently posted).

Use neutral muted gray for "Unpaid" or "Not listed" so they don't falsely draw positive green attention.

Scannable "Why You Match" Brief

Switch to second-person voice ("Your RAG pipeline and FastAPI projects...") and bold the 2–3 key overlapping skills so the user grasps fit in under 3 seconds.

Actionable ATS Gap Section

Style missing ATS keywords as amber/neutral-tinted interactive chips with a subtle + icon (implying "Add to resume via Copilot") instead of scary red ! error tags.

Group or cap visible tags at 5–6 with a clean +2 more indicator if needed.

High-Contrast, Trustworthy CTA Hierarchy

Primary CTA: High-contrast Pure White button with dark text (#FFFFFF bg, #09090B text) OR Electric Indigo (#6366F1) — clean sentence case: Open Copilot & Draft Answers →.

Secondary CTA: Subtle ghost/outline button (Direct Apply ↗) with an external link icon.

3. Design System Tokens

Color Palette (Dark Mode)

Role

Token Name

Hex Value

Usage

Canvas Background

--bg-canvas

#09090B

Main page / email body background

Card Surface

--bg-surface

#111114

Primary job card container

Elevated Surface

--bg-elevated

#18181B

Metadata pills, secondary buttons, code/skill chips

Border Subtle

--border-subtle

#27272A

Card borders, dividers

Border Hover/Focus

--border-strong

#3F3F46

Interactive hover states

Text Primary

--text-primary

#FAFAFA

Job titles, primary headings

Text Secondary

--text-secondary

#A1A1AA

AI fit summary, metadata labels

Text Muted

--text-muted

#71717A

Timestamps, secondary metadata ("Not listed")

Brand / Primary CTA

--accent-primary

#FFFFFF (Text: #09090B)

High-contrast primary action button

Brand Highlight

--accent-brand

#6366F1

Subtle hero glow, active AI Copilot accents

Match Positive

--status-success

#10B981 (Bg: rgba(16,185,129,0.12))

High match score, "Verified Open" dot

ATS Gap / Warning

--status-warning

#F59E0B (Bg: rgba(245,158,11,0.10))

Missing ATS keyword chips & warning label

Urgency Indicator

--status-urgent

#F43F5E

Small pulsing status dot only (never full backgrounds)

Typography

Primary Font: Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif

Monospace Font: JetBrains Mono, Geist Mono, ui-monospace, monospace (for match percentages, skill chips, and badges)

Element

Font

Size

Weight

Line Height

Letter Spacing

Hero Title

Inter

24px (1.5rem)

700

1.25

-0.025em

Card Job Title

Inter

20px (1.25rem)

600

1.3

-0.02em

Section Eyebrow

Inter

11px (0.6875rem)

600

1.4

+0.08em (Uppercase)

Body / AI Summary

Inter

14px (0.875rem)

400

1.6

0em

Metadata Text

Inter

13px (0.8125rem)

500

1.4

0em

Skill Chips / Scores

Mono

12px (0.75rem)

500

1.2

0em

Button Label

Inter

14px (0.875rem)

600

1.0

-0.01em

Spacing, Radius & Borders

Container Max Width: 640px (optimal for both email digests and focused web feeds)

Card Padding: 24px (Desktop) / 20px (Mobile)

Card Gap: 16px vertical spacing between job cards

Section Spacing (Inside Card): 16px between Header → Meta → Summary → ATS Box → Actions

Border Radius:

Cards & Hero: 16px (rounded-2xl)

Inner ATS Callout Box: 12px (rounded-xl)

Buttons: 10px (rounded-lg) — modern SaaS look, less "bubble-like" than full pills

Badges & Skill Chips: 6px (rounded-md) or 9999px (rounded-full) for status pills

4. Layout Blueprint (ASCII Wireframe)

+-------------------------------------------------------------------+
|  ● HIGH-PRIORITY DIGEST · NOV 28                     [2 NEW ROLES]|
|                                                                   |
|  2 High-Priority Roles Found Today                                |
|  Verified open postings matched to your resume. Apply early.      |
+-------------------------------------------------------------------+

+-------------------------------------------------------------------+
|  [P] PM ACCELERATOR · ● Verified Open             [ 78% MATCH ]   |
|                                                                   |
|  AI Engineer Intern                                               |
|                                                                   |
|  [🌐 Remote]   [💼 Unpaid · CPT/OPT]   [🕒 Posted: Not listed]    |
|                                                                   |
|  ---------------------------------------------------------------  |
|                                                                   |
|  AI FIT SUMMARY                                                   |
|  Strong alignment with your RAG pipelines, LLM chatbots, and      |
|  FastAPI backend work. Your Next.js background gives you a solid  |
|  foundation for their React frontend requirements.                |
|                                                                   |
|  +-------------------------------------------------------------+  |
|  | ⚠ MISSING ATS KEYWORDS · ADD BEFORE APPLYING                |  |
|  |                                                             |  |
|  | [+ React.js] [+ fetch] [+ axios] [+ Async API calls]        |  |
|  | [+ TensorFlow] [+ PyTorch]                                  |  |
|  +-------------------------------------------------------------+  |
|                                                                   |
|  [ ✨ Open Copilot & Draft Answers  → ]   [ Direct Apply ↗ ]      |
+-------------------------------------------------------------------+


5. Component Specifications

A. Hero Digest Header

Background: Subtle radial top-glow (radial-gradient(circle at top left, rgba(99, 102, 241, 0.15), transparent 60%)) over #111114 with a 1px solid #27272A border.

Top Eyebrow: Small 6px rose-red pulsing dot (#F43F5E) + HIGH-PRIORITY ALERT · ACTION RECOMMENDED in #A1A1AA.

Headline: 2 High-Priority Roles Found Today in #FAFAFA.

Subtext: Verified open postings matched to your resume. Apply early before cohorts close. in #A1A1AA.

B. Job Opportunity Card

Container: #111114 background, 1px solid #27272A border, 16px radius.

Hover State (Web): Subtle border brighten to #3F3F46 and slight elevation shadow. No heavy left red bar.

Header Row (Flex, justify-between, items-center):

Left: Company monogram avatar (24x24px rounded square, #18181B bg, 1px solid #27272A) + Company Name (PM ACCELERATOR, #E4E4E7, 12px, font-semibold) + subtle dot + Verified Open (#10B981, 12px).

Right: Match Badge (78% MATCH) in monospace 12px, #10B981 text, rgba(16, 185, 129, 0.12) background, 1px solid rgba(16, 185, 129, 0.25) border.

C. Metadata Row

Horizontal flex wrap with gap-2 (8px).

Each item is a clean, subtle pill (#18181B bg, 1px solid #27272A, px-2.5 py-1, rounded-md, 12px text in #D4D4D8).

Icons in #71717A (14px Lucide icons: Globe, Briefcase, Clock).

Keep Unpaid (CPT/OPT available) in neutral text (optionally tinting only CPT/OPT softly in #38BDF8 if sponsorship is a key user filter).

D. ATS Keyword Gap Box

Nested container inside the card to visually separate "actionable gaps" from the job description.

Background: rgba(245, 158, 11, 0.04) with 1px solid rgba(245, 158, 11, 0.18) border, 12px radius, 14px padding.

Header: 11px uppercase #F59E0B (MISSING ATS KEYWORDS — FIX BEFORE APPLYING).

Chips: Monospace 12px, #FDE68A text, rgba(245, 158, 11, 0.10) background, 1px solid rgba(245, 158, 11, 0.22) border, 6px radius. Prefix with + instead of ! to encourage action rather than trigger anxiety.

E. Action Footer

Primary Button (Open Copilot & Draft Answers →):

Background: #FAFAFA (Hover: #E4E4E7)

Text: #09090B, 14px, font-semibold

Padding: 10px 18px, rounded-lg

Optional subtle sparkle icon (✨ / Lucide Sparkles) on the left.

Secondary Button (Direct Apply ↗):

Background: transparent (Hover: #18181B)

Border: 1px solid #27272A (Hover: #3F3F46)

Text: #E4E4E7, 14px, font-medium

Padding: 10px 16px, rounded-lg

6. Email vs. Web Implementation Notes

Feature

Web Application (React / Tailwind)

HTML Email Digest (Resend / MJML)

Layout

CSS Flexbox & Grid

Nested <table> with max-width: 600px

Background Glow

CSS radial-gradient

Solid #111114 with subtle top border accent (2px solid #6366F1)

Icons

lucide-react SVGs (14px)

Inline PNGs or minimal Unicode/ASCII fallbacks

Skill Chips

Interactive buttons (click to add to Copilot prompt)

Styled <span> inline-blocks with border-radius: 6px

Fonts

@fontsource/inter & jetbrains-mono

Web-safe stack (Inter, -apple-system, Segoe UI, sans-serif)

7. Accessibility & Micro-Copy Checklist

Contrast Ratio: All body text (#A1A1AA on #111114) exceeds 7.1:1 (WCAG AAA). Primary CTA (#09090B on #FAFAFA) is 19.5:1.

Voice & Tone: Always use second-person ("Your experience...") instead of third-person ("Hariharan's experience...") to make the Copilot feel personal and immediate.

Mobile Touch Targets: Ensure both CTA buttons stack full-width (width: 100%) below 480px viewport width with a minimum height of 44px.