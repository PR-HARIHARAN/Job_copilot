# Masterplan: AI Daily Job Matcher & Application Copilot

## 1. Project Overview
A multi-tenant (SaaS-ready, personal-first) AI job-hunting platform that:
1. Runs a daily scheduled **LangGraph** pipeline to discover jobs matching a user's target roles, experience, and compensation preferences via **Tavily Search & Extract**.
2. Compares each Job Description (JD) against the user's master resume and **Global Knowledge Base** (RAG via Supabase `pgvector` + **Voyage AI** embeddings).
3. Identifies missing ATS keywords and drafts tailored answers to public custom application questions (Greenhouse, Lever, Ashby) using **Groq API**.
4. Sends a daily HTML digest email via **Resend** with deep links (`/jobs/[id]`).
5. Provides an **Apple Liquid Glass** web app where clicking a deep link opens a persistent **LangGraph Chat** pre-loaded with the JD, missing keywords, draft answers, and Global Knowledge Base, alongside a full Application Tracker (Scraped, Applied, Shortlisted, Interview).

---

## 2. Finalized Tech Stack ($0/mo MVP -> SaaS Ready)
- **Frontend:** Next.js 15 (App Router, TypeScript, Tailwind CSS) -> Deploy on **Vercel** (Free).
- **Backend:** uv + Python 3.12 + FastAPI + **LangGraph** -> Deploy on **Render** (Free Web Service; 100-min HTTP timeout).
- **Database, Auth & Vector Store:** **Supabase** (PostgreSQL + `pgvector` + Auth + Row-Level Security).
- **LLM Inference:** **Groq API** (`openai/gpt-oss-20b` for fast filtering; `openai/gpt-oss-120b` for keyword analysis, answer drafting, and streaming chat).
- **Web Search & Scraping:** **Tavily API** (`search` + `extract`, 1,000 free credits/mo).
- **Embeddings:** **Voyage AI API** (`voyage-3-lite`, 512 dimensions, 200M free tokens).
- **Email Delivery:** **Resend** (3,000 free emails/mo).
- **Scheduler:** **GitHub Actions** daily cron hitting `POST /api/cron/daily-digest` with `CRON_SECRET`.

---

## 3. Monorepo Structure
```text
/
├── frontend/                           # Next.js 15 App Router (Vercel)
│   ├── app/
│   │   ├── layout.tsx                  # Floating Liquid Glass sidebar + ⌘K utility bar
│   │   ├── globals.css                 # Liquid Glass CSS tokens & typography
│   │   ├── login/page.tsx              # Login & Sign Up (Supabase Auth)
│   │   ├── onboarding/page.tsx         # 3-step first-run setup for new users
│   │   ├── page.tsx                    # Dashboard (KPIs, Funnel, Top Matches)
│   │   ├── scraped/page.tsx            # Companies Scraped feed + filters
│   │   ├── jobs/[id]/page.tsx          # Email Deep-Link Copilot Workspace + Chat
│   │   ├── applications/page.tsx       # Application Tracker (Kanban / List)
│   │   ├── knowledge/page.tsx          # Global Knowledge Base CRUD + embedding status
│   │   ├── resume/page.tsx             # Master Resume (.tex/text) + missing keyword insights
│   │   └── settings/page.tsx           # Preferences, manual scrape trigger, digest logs
│   ├── components/
│   │   ├── layout/Sidebar.tsx          # Floating Liquid Glass navigation rail
│   │   ├── layout/CommandBar.tsx       # Floating Liquid Glass ⌘K search pill
│   │   └── ui/                         # Solid content cards, status pills, chat bubbles
│   └── lib/supabase.ts
├── backend/                            # FastAPI + LangGraph (Render)
│   ├── app/
│   │   ├── main.py                     # Routes: /api/cron/daily-digest, /api/chat, /api/kb, /api/jobs
│   │   ├── config.py                   # Pydantic settings
│   │   ├── db.py                       # Supabase service client
│   │   ├── graphs/
│   │   │   ├── daily_pipeline.py       # LangGraph: Discover -> Extract -> Filter -> Analyze -> Email
│   │   │   └── job_chat.py             # LangGraph: RAG-enabled conversational refinement agent
│   │   └── services/
│   │       ├── embeddings.py           # Voyage AI (voyage-3-lite) embedding helper
│   │       └── emailer.py              # Resend HTML email sender
│   ├── requirements.txt
│   └── Dockerfile
├── supabase/
│   └── schema.sql                      # Tables, pgvector HNSW index, RLS, match_kb_chunks RPC
├── .github/workflows/
│   └── daily-cron.yml                  # Daily GitHub Actions cron trigger
└── masterplan.md
```

---

## 4. Database Schema (`supabase/schema.sql`)
Enable `pgvector` (`create extension if not exists vector;`). Every table MUST include `user_id uuid references auth.users(id)` and Row-Level Security (RLS) policies restricting access to `auth.uid() = user_id`.

1. **`user_profiles`**:
   - `user_id` (PK), `email` (text), `target_roles` (text[]), `years_experience` (int), `min_compensation` (text), `resume_text` (text — supports plain text or raw `.tex` for future LaTeX editor), `email_hour_utc` (int), `onboarding_completed` (boolean default false), `updated_at`.
2. **`knowledge_base_items`**:
   - `id` (uuid PK), `user_id`, `title` (text), `category` (text: `project` | `story` | `skill` | `failure`), `content` (text), `embedding` (`vector(512)`), `created_at`.
   - Add HNSW index on `embedding` (`vector_cosine_ops`) and RPC function `match_kb_chunks(query_embedding vector(512), match_user_id uuid, match_count int)`.
3. **`job_matches`**:
   - `id` (uuid PK), `user_id`, `url` (text, unique per `user_id`), `source_ats` (text: `greenhouse` | `lever` | `ashby` | `other`), `company` (text), `title` (text), `compensation` (text), `jd_markdown` (text), `match_score` (int), `missing_keywords` (text[]), `summary` (text), `status` (text default `'new'`: `new` | `saved` | `applied` | `shortlisted` | `interview` | `rejected`), `applied_at` (timestamptz), `notes` (text), `created_at`.
4. **`application_answers`**:
   - `id` (uuid PK), `job_match_id` (FK -> `job_matches.id` on delete cascade), `user_id`, `question` (text), `draft_answer` (text), `final_answer` (text), `updated_at`.
5. **`chat_messages`**:
   - `id` (uuid PK), `job_match_id` (FK -> `job_matches.id` on delete cascade), `user_id`, `role` (`user` | `assistant`), `content` (text), `created_at`.
6. **`digest_logs`**:
   - `id` (uuid PK), `user_id`, `jobs_found` (int), `email_status` (text), `sent_at` (timestamptz).

---

## 5. LangGraph Architecture

### Graph A: Daily Job Pipeline (`backend/app/graphs/daily_pipeline.py`)
State (`TypedDict`): `user_profile`, `search_urls`, `extracted_jobs`, `filtered_jobs`, `analyzed_jobs`.
- **Node 1 (`discover_jobs`):** Run targeted Tavily Search queries:
  `("{role}") ("{experience}" OR "{min_compensation}") (site:boards.greenhouse.io OR site:jobs.lever.co OR site:jobs.ashbyhq.com)`
  Deduplicate against existing `job_matches.url` for this `user_id`.
- **Node 2 (`extract_jds`):** Call `tavily.extract(urls[:5])` to pull clean Markdown JDs and public application questions.
- **Node 3 (`filter_jobs`):** Use Groq `openai/gpt-oss-20b` with Pydantic Structured Output to reject mismatched roles, experience, or compensation.
- **Node 4 (`analyze_and_draft`):** Loop through surviving jobs with a **`12s` sleep** between calls (respects Groq's 8,000 TPM free limit):
  1. Embed JD via Voyage AI (`voyage-3-lite`) and call `match_kb_chunks` in Supabase for top 3 relevant Global KB stories.
  2. Call Groq `openai/gpt-oss-120b` (Structured Output; place Resume + KB at start of system prompt for Prompt Caching) returning: `match_score`, `missing_keywords[]`, `summary`, `extracted_questions[]`, `draft_answers[]`.
  3. Insert into `job_matches` and `application_answers`.
- **Node 5 (`send_digest_email`):** Send HTML digest via Resend listing matched roles, missing keywords, and deep links (`{FRONTEND_URL}/jobs/{job_match_id}`). Log run in `digest_logs`.

### Graph B: Interactive Job Chat (`backend/app/graphs/job_chat.py`)
- **Node 1 (`retrieve_context`):** Load `job_match` (JD + missing keywords), `user_profile.resume_text`, `application_answers`, and top 3 semantic matches from `knowledge_base_items` for the user's latest prompt.
- **Node 2 (`generate_response`):** Stream response from Groq `openai/gpt-oss-120b`. Supports refining existing draft answers AND generating tailored answers for manually pasted custom questions (Workday/LinkedIn fallback). Persist turns to `chat_messages`.

---

## 6. Apple Liquid Glass UI Design System

### Core Rules
1. **Control Layer vs. Content Layer:** Apply Liquid Glass *only* to floating navigation sidebars, top utility/search bars, modals, and floating action pills. Keep job cards, KPI tiles, tables, and chat messages on solid, high-contrast surfaces (>= 4.5:1 text contrast).
2. **No Glass-on-Glass:** Never nest translucent surfaces. Buttons inside glass bars use solid fills.
3. **Concentric Radii:** `innerRadius = outerRadius - padding` (e.g., `rounded-3xl` container with `p-3` holds `rounded-xl` children).
4. **Typography & Numbers:** `-apple-system, BlinkMacSystemFont, "SF Pro Display", "Inter", sans-serif`; `tracking-tight` on headings; `tabular-nums` on all KPI counters.
5. **Color Restraint:** Neutral light/dark canvases; Apple Blue (`#007AFF`) for primary actions, Emerald (`#34C759`) for Shortlisted/High Match, Amber (`#FF9500`) for Applied/Medium Match.

### CSS Tokens (`frontend/app/globals.css`)
```css
.liquid-glass {
  background: rgba(255, 255, 255, 0.65);
  backdrop-filter: blur(24px) saturate(180%);
  -webkit-backdrop-filter: blur(24px) saturate(180%);
  border: 1px solid rgba(255, 255, 255, 0.45);
  box-shadow: 0 8px 32px rgba(0, 0, 0, 0.08), inset 0 1px 0 rgba(255, 255, 255, 0.6);
}
.dark .liquid-glass {
  background: rgba(28, 28, 30, 0.65);
  border: 1px solid rgba(255, 255, 255, 0.14);
  box-shadow: 0 8px 32px rgba(0, 0, 0, 0.35), inset 0 1px 0 rgba(255, 255, 255, 0.12);
}
@media (prefers-reduced-transparency: reduce) {
  .liquid-glass { background: #f5f5f7; backdrop-filter: none; }
  .dark .liquid-glass { background: #1c1c1e; backdrop-filter: none; }
}
.content-surface {
  background: #ffffff;
  border: 1px solid rgba(0, 0, 0, 0.06);
}
.dark .content-surface {
  background: #1c1c1e;
  border: 1px solid rgba(255, 255, 255, 0.08);
}
```

---

## 7. Frontend Sitemap (9 Pages + Navigation Shell)
- **Navigation Shell:** Floating Liquid Glass left sidebar (`240px`, `rounded-3xl`, detached `12px` from viewport) + floating Liquid Glass top `⌘K` command/search pill.
1. **`/login` (Login & Sign Up):** Centered Liquid Glass card over subtle mesh gradient; Supabase Auth (Google OAuth + Magic Link).
2. **`/onboarding` (First-Run Setup):** 3-step modal for new users (Role/Experience/Stipend -> Paste Resume -> Add 2 starter KB stories).
3. **`/` (Dashboard):** Top KPI row (`tabular-nums`): **Companies Scraped Today**, **Total Applied**, **Shortlisted**, **Avg. Match Score**. Conversion funnel (`Scraped -> Applied -> Shortlisted -> Interview`) + Today's Top 3 Matches.
4. **`/scraped` (Companies Scraped):** Filterable feed of all Tavily-discovered roles (filter by ATS source, match %, compensation, date). One-click **Open Copilot** and **Mark Applied**.
5. **`/jobs/[id]` (Job Copilot Workspace — Email Deep-Link Target):** Split-screen. **Left:** JD summary, clickable missing ATS keyword pills, pre-drafted custom question answers, and a *"Paste custom question"* input (Workday/LinkedIn fallback). **Right:** Persistent LangGraph streaming chat backed by Global KB.
6. **`/applications` (Application Tracker):** Kanban/List view to update statuses (`New -> Saved -> Applied -> Shortlisted -> Interview -> Rejected`) and log notes. Drives Dashboard KPIs.
7. **`/knowledge` (Global Knowledge Base):** CRUD cards for projects, metrics, and *"when my AI failed"* stories with Voyage AI embedding sync status.
8. **`/resume` (Master Resume & Future LaTeX Studio):** Edit master resume (text or raw `.tex`) + frequency chart of most-missed keywords across scraped jobs. *(Phase 4 adds split-screen live LaTeX PDF compilation).*
9. **`/settings` (Preferences & Digest Logs):** Target roles, experience, min stipend, daily email time, **"Run Scraper Now"** button, and table of `digest_logs`.

---

## 8. Environment Variables
**Backend (`backend/.env`):**
- `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`
- `GROQ_API_KEY`
- `TAVILY_API_KEY`
- `VOYAGE_API_KEY`
- `RESEND_API_KEY`, `FROM_EMAIL`
- `FRONTEND_URL`, `CRON_SECRET`

**Frontend (`frontend/.env.local`):**
- `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`
- `NEXT_PUBLIC_BACKEND_URL`

---

## 9. Build Order for Coding Agent
1. Create `supabase/schema.sql` (tables, `pgvector` HNSW index, RLS, `match_kb_chunks` RPC).
2. Scaffold `backend/` FastAPI app, Voyage AI embedding helper, and `/api/kb` + `/api/jobs` endpoints.
3. Implement `backend/app/graphs/daily_pipeline.py` (LangGraph) + Resend emailer + `POST /api/cron/daily-digest`.
4. Implement `backend/app/graphs/job_chat.py` (LangGraph) + streaming `POST /api/chat`.
5. Scaffold `frontend/` Next.js 15 app with Apple Liquid Glass CSS tokens, floating Sidebar, and Supabase Auth (`/login`, `/onboarding`).
6. Build `/`, `/scraped`, `/applications`, `/jobs/[id]`, `/knowledge`, `/resume`, and `/settings`.
7. Add `.github/workflows/daily-cron.yml` to POST to `${BACKEND_URL}/api/cron/daily-digest` with `CRON_SECRET` daily.

---

## 10. Deployment Checklist
1. **Supabase:** Create free project -> run `supabase/schema.sql` in SQL Editor -> copy API keys.
2. **Render (Backend):** New Web Service -> Root Directory: `backend` -> Build: `pip install -r requirements.txt` -> Start: `uvicorn app.main:app --host 0.0.0.0 --port $PORT` -> Free tier -> add Backend env vars.
3. **Vercel (Frontend):** Import repo -> Root Directory: `frontend` -> add Frontend env vars (`NEXT_PUBLIC_BACKEND_URL` = Render URL) -> Deploy -> copy Vercel URL back into Render's `FRONTEND_URL`.
4. **GitHub Actions:** Add `BACKEND_URL` and `CRON_SECRET` to Repository Secrets -> enable workflow.