<div align="center">

# Job Copilot — AI Daily Job Matcher & Application Copilot

**An autonomous, multi-agent AI career studio that finds real open jobs for you every day, checks if you actually qualify, tailors a strict 1-page A4 LaTeX resume, imports your GitHub projects, and drafts grounded answers to application questions.**

[![Next.js](https://img.shields.io/badge/Next.js-15-045991?style=for-the-badge&logo=nextdotjs)](https://nextjs.org/)
[![FastAPI](https://img.shields.io/badge/FastAPI-Python%203.12-0c649c?style=for-the-badge&logo=fastapi&logoColor=white)](https://fastapi.tiangolo.com/)
[![LangGraph](https://img.shields.io/badge/LangGraph-5%20AI%20Agents-0f766e?style=for-the-badge)](https://langchain-ai.github.io/langgraph/)
[![Supabase](https://img.shields.io/badge/Supabase-pgvector%20%2B%20Auth-3ECF8E?style=for-the-badge&logo=supabase&logoColor=white)](https://supabase.com/)
[![Groq](https://img.shields.io/badge/Groq-LLM%20Inference-F55036?style=for-the-badge)](https://groq.com/)

</div>

---

## What Does This Project Really Do? (Plain-English Guide)

Applying for jobs or internships usually means spending hours every day doing repetitive work:
- Searching Greenhouse, Lever, Ashby, LinkedIn posts, and X.com for new openings.
- Opening 20 tabs only to find half of them are expired, require 5+ years of experience, or are spam.
- Trying to figure out which keywords your resume is missing—and squeezing edits onto 1 page without breaking your PDF formatting.
- Writing tailored answers to *"Why do you want to work here?"* or *"Tell us about a technical failure"* over and over again.

**Job Copilot does all of that automatically for you:**

1. **You upload your resume once** (PDF, plain text, or `.tex` LaTeX) and optionally connect your **GitHub account** so the app learns your real projects, READMEs, and stories.
2. **Every day (or whenever you click "Run Scraper Now"),** AI agents search across job boards (Greenhouse, Lever, Ashby, YC, Wellfound) as well as hiring/referral posts on **LinkedIn** and **X.com**.
3. **It filters out noise:** It checks whether each company is legitimate, whether the role is still open, and whether the experience level matches yours—and removes duplicate roles.
4. **It scores & compares each job against your profile:** You get a **0–100% Match Score**, a list of **missing ATS keywords**, and **pre-drafted answers** only for real questions found on that application form (never made-up questions).
5. **It emails you a daily digest** with direct links to open any job in your **Copilot Workspace**, where you can:
   - Chat with an AI copilot that knows your resume, the job description, and your GitHub/Knowledge Base projects.
   - Select which skills to add or remove and have an AI agent **edit, fact-check, and compile a strict 1-page A4 PDF resume** tailored to that specific job.
   - Paste any link you found yourself (application form and/or job description) to run the exact same matching pipeline on demand.

All of this runs on a **\$0/month free-tier stack** (Vercel + Render + Supabase + Groq + Tavily + Apify + Voyage AI + Resend + GitHub Actions).

---

## System Architecture & Multi-Agent LangGraph Workflows

Job Copilot is powered by **5 specialized LangGraph agents** orchestrated by a FastAPI backend:

```mermaid
flowchart LR
    Trigger["Daily GitHub Cron / Manual Run"] --> Plan["Agent 1: Daily Pipeline\nNode 0: Plan Queries"]
    Plan --> Discover["Node 1: Parallel Discovery\n(Tavily + Apify LinkedIn + X.com)"]
    Discover --> Extract["Node 2: Extract JDs & Forms"]
    Extract --> Verify["Node 3: Verify Company, Open Status & Exp"]
    Verify --> Analyze["Node 4: Voyage KB RAG + Groq 120B Match"]
    Analyze --> Email["Node 5: Resend HTML Digest"]
    Analyze --> DB[("Supabase PostgreSQL + pgvector + Storage")]

    Manual["User-Submitted Links"] --> MGraph["Agent 2: Manual Job Graph"] --> Verify
    GH["GitHub OAuth Repos + User Notes"] --> GHGraph["Agent 5: GitHub KB Graph"] --> DB
    Workspace["/jobs/[id] Copilot UI"] --> ChatGraph["Agent 4: Job Chat + Summariser"] <--> DB
    Workspace --> TailorGraph["Agent 3: A4 LaTeX Tailor DAG"] <--> DB
```

### 1. Daily Opportunity Discovery Agent (`backend/app/graphs/daily_pipeline.py`)
- **`draft_search_plan`**: Reads your Master Resume, target roles, locations, years of experience, and minimum compensation to draft a resume-aware research prompt, 3–4 ATS search queries, and short 3–5 word keyword queries for social posts.
- **`discover_jobs`**: Runs **3 discovery channels in parallel** (`ThreadPoolExecutor(max_workers=3)`):
  - **Tavily Search** targeting `boards.greenhouse.io`, `jobs.lever.co`, `ashbyhq.com`, `ycombinator.com/companies`, and `wellfound.com`.
  - **Apify LinkedIn Post Search** (`harvestapi/linkedin-post-search`, cookie-less, with comments scraped to catch *"link in comments"* posts).
  - **Apify X.com Search** (`kaitoeasyapi/twitter-x-data-tweet-scraper-pay-per-result-cheapest`, cookie-less).
- **`extract_jds`**: Pulls clean Markdown job descriptions via `tavily.extract` and merges LinkedIn/X.com post text + extracted portal links.
- **`filter_jobs`**: Uses Groq `openai/gpt-oss-20b` (structured output) to verify company legitimacy (`YC Startup`, `Funded Startup`, `Established Tech`), open status, posting year, and experience match, while deduplicating by `(company, title)`.
- **`analyze_and_draft`**:
  - Queries **Voyage AI (`voyage-3-lite`) + Supabase `pgvector`** (`match_kb_chunks`) for your top 3 relevant stories/projects.
  - Calls Groq `openai/gpt-oss-120b` (with token clamping under Groq's 8,000 TPM limit and smart 12s rate-limit pacing) to compute `match_score`, `missing_keywords`, `summary`, and grounded `application_answers`.
  - Runs `_filter_grounded_questions` to drop trivial form fields (`Name`, `Email`, `LinkedIn URL`, `Resume upload`, demographics) and discard any question not actually grounded in the JD/form text.
- **`send_digest_email_node`**: Sends an Origin-styled HTML digest via **Resend** with deep links (`/jobs/{id}`) and logs the run in `digest_logs`.

### 2. Manual Opportunity Link Agent (`manual_job_graph` in `backend/app/graphs/daily_pipeline.py`)
- Triggered from **Discover (`/scraped`) → Add Opportunity Link**.
- Accepts an **Application Form link**, a **Job Description link**, or **both** (plus an optional pasted-text fallback for login-walled portals).
- **`extract_manual_job`** runs `tavily.extract(..., extract_depth="advanced")` with a direct `httpx` HTML-to-text fallback, merges JD + form questions, then runs **`filter_jobs` → `analyze_and_draft`** so user-found jobs get the exact same match score, ATS gaps, and Copilot workspace.

### 3. Grounded 1-Page A4 LaTeX Resume Tailor Agent (`backend/app/graphs/resume_tailor.py`)
- Self-correcting 5-node DAG triggered from `/jobs/[id]`:
  1. **`retrieve_grounding_context_node`**: Loads all saved resumes, base `.tex` template, and your Global Knowledge Base.
  2. **`edit_latex_resume_node`**: Incorporates only the **user-selected skills to add** and removes **user-selected low-weight skills**, preserving existing sections without spilling onto page 2.
  3. **`groundedness_verifier_node`**: Verifies all edits against your saved resumes & KB so no fake companies, degrees, or metrics are introduced (loops back to `edit` on failure, up to 3 revisions).
  4. **`compile_and_check_a4_node`**: Compiles `.tex` via `pdflatex` and checks PDF page count (`pypdf`), tightening wording automatically if > 1 page.
  5. **`store_and_map_resume_node`**: Uploads the verified 1-page A4 PDF & `.tex` to Supabase Storage (`resumes` bucket) and maps it to that specific `job_match_id`.

### 4. Interactive RAG Job Copilot Chat + Context Summariser (`backend/app/graphs/job_chat.py`)
- **`retrieve_context`**: Loads the job JD, your tailored/master resume, draft answers, chat history, and top 3 Voyage AI `pgvector` KB matches.
- **`summarize_context`**: Monitors estimated prompt tokens; when context exceeds the safe budget (`MAX_PROMPT_TOKENS = 4500`), uses `openai/gpt-oss-20b` to summarize older chat turns (keeping the last 4 verbatim) and distill long JDs so `openai/gpt-oss-120b` never hits Groq's 8,000 TPM `413` limit.
- **`prepare_messages` + Streaming Generation**: Streams **live tool-call status pills** (`load_job_context`, `load_resumes`, `load_application_answers`, `search_knowledge_base`, `summarize_context`, `prepare_prompt`, `groq_generate`) alongside token-by-token **Markdown** output.

### 5. GitHub Project → Knowledge Base Agent (`backend/app/graphs/github_kb_agent.py`)
- Connects via **Direct GitHub OAuth** (`read:user repo` scope, working independently of Supabase's Manual Linking setting) or Supabase OAuth.
- **`fetch_readmes`**: Concurrently (`ThreadPoolExecutor(max_workers=4)`) fetches each selected repository's `README.md` and language stack.
- **`synthesize_project_context`**: Combines **both** the GitHub `README.md` and the **user's own project description/notes** via Groq without fabricating metrics.
- **`embed_and_store_kb`**: Embeds each project via Voyage AI (`voyage-3-lite`, 512 dims) and stores it in `knowledge_base_items` (`category = 'project'`).

---

## Frontend Pages & Capabilities

Designed with the **Origin (`useorigin-com`)** cerulean-sky & editorial serif design system ([frontend/design.md](frontend/design.md)) and optimized for desktop & mobile viewports:

| Route | Purpose & Key Features |
|---|---|
| `/` & `/landing` | **Public Landing** (when signed out) with cerulean-sky Marquee Hero; **Dashboard** (when signed in) with 2×2 KPIs (`Scraped Today`, `Applied`, `Shortlisted`, `Avg Match`), Conversion Funnel, and Top 3 Matches. |
| `/login` | Email/Password Sign In & Sign Up, Magic Link, and Google OAuth via Supabase Auth. |
| `/onboarding` | 3-step first-run wizard: Target Roles & Compensation → Master Resume → Starter Knowledge Base stories. |
| `/scraped` | **Discover Opportunities**: Filter by search, status, ATS/social source, and match %; Reject/Delete roles; **Found an Opportunity Yourself?** manual link & fallback text analyzer with live SSE progress. |
| `/jobs/[id]` | **Job Copilot Workspace**: Split-screen on desktop, `Job & A4 Builder` / `Copilot Chat` switcher on mobile. Includes JD summary, clickable missing ATS keywords, selectable skills to add/remove + live A4 PDF builder, grounded draft answers, *Paste Custom Question*, and Markdown streaming chat with live tool pills. |
| `/applications` | **Kanban Application Tracker**: Manage `New`, `Saved`, `Applied`, `Shortlisted`, `Interview`, and `Rejected` columns, edit notes, and delete job sessions (cascading to mapped resumes). |
| `/knowledge` | **Global Knowledge Base**: **Import Projects from GitHub** via OAuth + per-repo user description, manual CRUD for `project` / `story` / `skill` / `failure` entries, and Voyage AI embedding sync. |
| `/resume` | **Resume Studio**: 3 modes — (1) Upload PDF to Supabase Storage + embedded viewer + extracted text, (2) Paste Plain Text, (3) **Overleaf-style Split-Screen LaTeX Studio** with `pdflatex` compilation, AI Tailor LaTeX, isolated A4 print, and side-by-side **Compare PDF** modal. |
| `/settings` | Multi-role & multi-location chips, compensation/UTC email hour settings, manual channel toggles (`Tavily`, `LinkedIn`, `X.com`), **Live Agent Thinking Stream**, and Digest Run History. |
| `⌘K` Command Bar | Global keyboard shortcut (`Ctrl+K` / `Cmd+K`) to jump between any workspace. |

---

## Production Performance & Reliability Engineering

- **Non-Blocking Auth + 60s JWT Cache ([backend/app/db.py](backend/app/db.py)):** `get_current_user_id` offloads `supabase.auth.get_user` via `asyncio.to_thread` and caches verified tokens for 60s (SHA-256 keyed, bounded to 512 entries).
- **Render-Safe SSE Streaming ([backend/app/main.py](backend/app/main.py)):** Shared `_sse_response` helper emits `": ping\n\n"` keep-alive comments every 12s, sets `Cache-Control: no-cache` and `X-Accel-Buffering: no`, and handles `asyncio.CancelledError` cleanly.
- **Bounded Concurrency & Client Reuse:** Dedicated `ThreadPoolExecutor(max_workers=6)` for LangGraph SSE tasks, `BackgroundTasks` (`202 Accepted`) with `max_workers=2` for `/api/cron/daily-digest`, `@lru_cache` on Supabase & `ApifyWrapper`, and `GET`/`HEAD` support on `/health` for external keep-alive monitors.

---

## Tech Stack (\$0/month Free Tier)

| Layer | Technology |
|---|---|
| **Frontend** | Next.js 15 (App Router), React 19, TypeScript, Tailwind CSS, `react-markdown`, `remark-gfm`, Lucide Icons |
| **Backend** | Python 3.12, `uv`, FastAPI, LangGraph, Pydantic v2, `pdflatex` (TeX Live in Docker) |
| **Database, Auth & Storage** | Supabase (PostgreSQL + `pgvector` HNSW + RLS + Auth + Storage `resumes` bucket) |
| **LLMs** | Groq API (`openai/gpt-oss-20b` & `openai/gpt-oss-120b`) |
| **Search & Social Scraping** | Tavily (`search` + `extract`) & Apify (`harvestapi/linkedin-post-search`, X.com scraper) |
| **Embeddings** | Voyage AI (`voyage-3-lite`, 512 dimensions) |
| **Email & Scheduling** | Resend + GitHub Actions (`.github/workflows/daily-cron.yml`) |

---

## Monorepo Structure

```text
├── .github/workflows/
│   ├── daily-cron.yml              # Daily scheduled POST /api/cron/daily-digest
│   └── release-deploy.yml          # Release automation
├── backend/
│   ├── app/
│   │   ├── graphs/
│   │   │   ├── daily_pipeline.py   # daily_pipeline_graph & manual_job_graph
│   │   │   ├── github_kb_agent.py  # github_kb_graph (README + user notes -> KB)
│   │   │   ├── job_chat.py         # job_chat_graph (RAG + summarize_context + stream)
│   │   │   └── resume_tailor.py    # resume_tailor_graph (grounded 1-page A4 LaTeX)
│   │   ├── services/
│   │   │   ├── apify_search.py     # Cookie-less Apify LinkedIn & X.com wrappers
│   │   │   ├── emailer.py          # Origin-styled Resend HTML digest
│   │   │   └── embeddings.py       # Voyage AI (voyage-3-lite) helper
│   │   ├── config.py               # Pydantic settings
│   │   ├── db.py                   # Cached Supabase client & async JWT TTL cache
│   │   └── main.py                 # FastAPI REST & SSE endpoints + BackgroundTasks cron
│   ├── tests/test_app.py           # Pytest suite
│   ├── Dockerfile                  # Python 3.12 + TeX Live (pdflatex) for Render
│   └── requirements.txt
├── frontend/
│   ├── app/                        # Next.js 15 App Router pages
│   ├── components/                 # Sidebar, CommandBar, LandingView, LatexPreview, MarkdownRenderer, PdfViewerModal
│   ├── lib/                        # Supabase client & typed SSE/API helpers
│   ├── design.md                   # Origin (useorigin-com) design tokens
│   └── tailwind.config.ts
├── supabase/
│   ├── schema.sql                  # Base schema, pgvector HNSW index, RLS, match_kb_chunks RPC
│   ├── migration_v2_resumes_locations.sql
│   └── migration_v3_job_resumes.sql
└── start-dev.ps1                   # One-command local launcher (Backend + Frontend)
```

---

## Local Quickstart

### 1. Database Setup (Supabase)
1. Create a free project on [Supabase](https://supabase.com).
2. In the **SQL Editor**, run [supabase/schema.sql](supabase/schema.sql), [supabase/migration_v2_resumes_locations.sql](supabase/migration_v2_resumes_locations.sql), and [supabase/migration_v3_job_resumes.sql](supabase/migration_v3_job_resumes.sql).
3. In **Authentication → Providers**, enable **Email** (and optionally **Google**).

### 2. Backend Setup
```bash
cd backend
uv venv .venv
# Windows: .venv\Scripts\activate  |  macOS/Linux: source .venv/bin/activate
uv pip install -r requirements.txt
cp .env.example .env
```
Fill in `backend/.env`:
- `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`
- `GROQ_API_KEY`
- `TAVILY_API_KEY`
- `APIFY_API_TOKEN` *(optional, for LinkedIn & X.com post search)*
- `VOYAGE_API_KEY`
- `RESEND_API_KEY`, `FROM_EMAIL`
- `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET` *(for direct GitHub OAuth project import)*
- `FRONTEND_URL=http://localhost:3000`, `CRON_SECRET`

Run the backend:
```bash
uvicorn app.main:app --reload --port 8000
```

Run backend tests:
```bash
pytest -v
```

### 3. Frontend Setup
```bash
cd frontend
npm install
cp .env.example .env.local
# Set NEXT_PUBLIC_SUPABASE_URL, NEXT_PUBLIC_SUPABASE_ANON_KEY, NEXT_PUBLIC_BACKEND_URL=http://localhost:8000
npm run dev
```

Or on Windows, launch both backend and frontend together from the repo root:
```powershell
.\start-dev.ps1
```

Open `http://localhost:3000`.

---

## Production Deployment

1. **Backend (Render):** Deploy `backend/` using `backend/Dockerfile` (includes `pdflatex` for A4 resume compilation) with all `backend/.env` variables.
2. **Frontend (Vercel):** Deploy `frontend/` with `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, and `NEXT_PUBLIC_BACKEND_URL` pointing to your Render URL.
3. **Sync OAuth & Redirect URLs:**
   - Set `FRONTEND_URL` on Render to your Vercel URL.
   - Add your Vercel `/onboarding` URL to Supabase **Authentication → URL Configuration → Redirect URLs**.
   - Set your production GitHub OAuth App's **Authorization callback URL** to `https://<your-app>.vercel.app/knowledge`.
4. **Daily Cron & Keep-Alive:**
   - Add `BACKEND_URL` and `CRON_SECRET` to **GitHub Repository Settings → Secrets → Actions** for `.github/workflows/daily-cron.yml`.
   - *(Optional)* Point a free monitor (UptimeRobot or cron-job.org) at `GET https://<your-render-app>.onrender.com/health` every 10–14 minutes to prevent Render free-tier spin-down.
