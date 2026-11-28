<div align="center">

# Job Copilot — AI Daily Job Matcher & Application Copilot

**An autonomous, multi-tenant AI job-hunting platform that reads your resume, drafts a tailored search strategy, verifies real open roles, drafts RAG-powered answers, and delivers a Calm Precision daily digest.**

[![Next.js](https://img.shields.io/badge/Next.js-15-000000?style=for-the-badge&logo=nextdotjs)](https://nextjs.org/)
[![FastAPI](https://img.shields.io/badge/FastAPI-Python%203.12-009688?style=for-the-badge&logo=fastapi&logoColor=white)](https://fastapi.tiangolo.com/)
[![LangGraph](https://img.shields.io/badge/LangGraph-Multi--Agent-0b83ef?style=for-the-badge)](https://langchain-ai.github.io/langgraph/)
[![Supabase](https://img.shields.io/badge/Supabase-pgvector%20%2B%20Auth-3ECF8E?style=for-the-badge&logo=supabase&logoColor=white)](https://supabase.com/)
[![Groq](https://img.shields.io/badge/Groq-LLM%20Inference-F55036?style=for-the-badge)](https://groq.com/)

</div>

---

## Why Job Copilot?

Job hunting is repetitive: checking Greenhouse, Lever, Ashby, and startup boards, filtering out expired or senior-only postings, spotting missing ATS keywords, and rewriting the same *"Why this company?"* or *"Describe a system failure"* answers.

**Job Copilot** automates the entire loop on a **\$0/month free-tier stack**:
1. **Reads your Master Resume** and dynamically drafts a tailored opportunity research prompt & search queries.
2. **Discovers & Extracts** live postings via **Tavily Search & Extract**.
3. **Verifies Company Quality & Fit** via **Groq (`openai/gpt-oss-20b`)**—filtering out expired listings, pay-to-play mills, and experience mismatches while ranking by startup/recency priority.
4. **Runs RAG over your Global Knowledge Base** (**Voyage AI `voyage-3-lite`** + **Supabase `pgvector`**) and drafts tailored answers with **Groq (`openai/gpt-oss-120b`)**.
5. **Streams Agent Thinking Live** in the UI via Server-Sent Events (SSE) and delivers a **Calm Precision** HTML email digest via **Resend**.

---

## Architecture

```mermaid
flowchart LR
    Cron["GitHub Actions Cron / Manual UI Trigger"] --> API["FastAPI Backend"]
    API --> Plan["Node 0: Draft Resume-Aware Search Plan"]
    Plan --> Discover["Node 1: Tavily Web Search"]
    Discover --> Extract["Node 2: Tavily JD Extract"]
    Extract --> Verify["Node 3: Verify Company, Year & Exp Match"]
    Verify --> RAG["Node 4: Voyage AI + pgvector KB Lookup"]
    RAG --> Draft["Groq 120B: ATS Gaps & Draft Answers"]
    Draft --> DB[("Supabase PostgreSQL + pgvector")]
    Draft --> Email["Node 5: Resend HTML Digest"]
    Email --> Workspace["Next.js /jobs/[id] Copilot Chat"]
    Workspace <--> DB
```

---

## Key Features

- **Resume-Driven Search Planning:** Extracts your degree, graduation year, skills, and projects from your Master Resume to craft targeted web queries before searching.
- **Strict Company & Experience Verification:** Checks whether a company is legitimate (`YC Startup`, `Funded Startup`, `Established Tech`), whether applications are currently open, and whether required experience matches your background.
- **Live Agent Thinking Stream (`/settings`):** Watch every pipeline step (`plan` -> `discover` -> `extract` -> `filter` -> `analyze` -> `email`) stream in real time with verification badges and reasoning.
- **Interactive Job Copilot (`/jobs/[id]`):** Split-screen workspace with JD summary, clickable missing ATS keyword pills, editable pre-drafted answers, a *"Paste Custom Question"* fallback (for Workday/LinkedIn), and persistent streaming LangGraph chat.
- **Global Knowledge Base (`/knowledge`):** Store projects, metrics, and *"when my AI failed"* stories with automatic **Voyage AI (`voyage-3-lite`, 512-dim)** vector embeddings.
- **Application Funnel & ATS Insights (`/`, `/scraped`, `/applications`, `/resume`):** Track roles from `New` -> `Applied` -> `Shortlisted` -> `Interview`, reject or delete retrieved companies, and inspect your most-missed ATS keywords across all scraped JDs.
- **Slush UI & Calm Precision Email:** High-energy Slush-inspired web interface paired with a dark, executive HTML digest email.

---

## Tech Stack (\$0/mo Free Tier)

| Layer | Technology | Purpose |
|---|---|---|
| **Frontend** | Next.js 15, React 19, TypeScript, Tailwind CSS | Slush UI, Landing Page, Copilot Workspace, Tracker |
| **Backend** | Python 3.12, FastAPI, LangGraph | Multi-step pipeline, SSE streaming, REST API |
| **Database & Auth** | Supabase (PostgreSQL + `pgvector` + RLS + Auth) | Multi-tenant storage, HNSW vector search, Email/Password & OAuth |
| **LLM Inference** | Groq (`openai/gpt-oss-20b` & `openai/gpt-oss-120b`) | Fast verification/filtering, structured ATS analysis, streaming chat |
| **Web Search** | Tavily (`search` + `extract`) | Discovering & extracting Markdown JDs from ATS & startup pages |
| **Embeddings** | Voyage AI (`voyage-3-lite`, 512 dims) | Semantic retrieval over Global Knowledge Base |
| **Email & Cron** | Resend + GitHub Actions | Daily HTML digest emails + scheduled `13:00 UTC` trigger |

---

## Monorepo Structure

```text
├── backend/
│   ├── app/
│   │   ├── graphs/
│   │   │   ├── daily_pipeline.py   # 6-node LangGraph: Plan -> Discover -> Extract -> Verify -> RAG Draft -> Email
│   │   │   └── job_chat.py         # LangGraph RAG conversational copilot
│   │   ├── services/
│   │   │   ├── embeddings.py       # Voyage AI voyage-3-lite helper
│   │   │   └── emailer.py          # Calm Precision Resend HTML digest
│   │   ├── config.py               # Pydantic settings
│   │   ├── db.py                   # Supabase client & JWT verification
│   │   └── main.py                 # FastAPI routes & SSE endpoints
│   ├── tests/test_app.py           # Pytest suite
│   ├── Dockerfile
│   └── requirements.txt
├── frontend/
│   ├── app/
│   │   ├── page.tsx                # Dashboard (logged in) / Landing Page (logged out)
│   │   ├── landing/page.tsx        # Public Landing Page
│   │   ├── login/page.tsx          # Email/Password, Magic Link & Google OAuth
│   │   ├── onboarding/page.tsx     # 3-step setup wizard
│   │   ├── scraped/page.tsx        # Scraped roles feed + Reject/Delete controls
│   │   ├── jobs/[id]/page.tsx      # Split-screen Job Copilot + streaming chat
│   │   ├── applications/page.tsx   # Kanban Application Tracker
│   │   ├── knowledge/page.tsx      # Global Knowledge Base CRUD + embeddings
│   │   ├── resume/page.tsx         # Master Resume (.tex/text) + ATS gap chart
│   │   └── settings/page.tsx       # Preferences, Live Scraper Stream & Digest Logs
│   └── lib/                        # Supabase client & typed SSE/API helpers
├── supabase/schema.sql             # Tables, pgvector HNSW index, RLS, match_kb_chunks RPC
└── .github/workflows/daily-cron.yml
```

---

## Local Quickstart

### 1. Database Setup (Supabase)
1. Create a free project on [Supabase](https://supabase.com).
2. Open the **SQL Editor** and execute `supabase/schema.sql`.
3. In **Authentication -> Providers**, enable **Email** (and optionally **Google OAuth**).

### 2. Backend Setup
```bash
cd backend
uv venv .venv
# Windows: .venv\Scripts\activate  |  macOS/Linux: source .venv/bin/activate
uv pip install -r requirements.txt
cp .env.example .env
# Fill in SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, GROQ_API_KEY, TAVILY_API_KEY, VOYAGE_API_KEY, RESEND_API_KEY, CRON_SECRET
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
# Fill in NEXT_PUBLIC_SUPABASE_URL, NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY, NEXT_PUBLIC_BACKEND_URL=http://localhost:8000
npm run dev
```

Open `http://localhost:3000`.

---

## Production Deployment

1. **Backend (Render):** Deploy `backend/` as a Web Service (`pip install -r requirements.txt` -> `uvicorn app.main:app --host 0.0.0.0 --port $PORT`) with all `backend/.env` variables.
2. **Frontend (Vercel):** Deploy `frontend/` with `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`, and `NEXT_PUBLIC_BACKEND_URL` pointing to Render.
3. **Sync URLs:** Set `FRONTEND_URL` on Render to your Vercel URL, and add `https://<your-app>.vercel.app/onboarding` to Supabase **Authentication -> URL Configuration -> Redirect URLs**.
4. **Daily Cron (GitHub Actions):** Add `BACKEND_URL` and `CRON_SECRET` to **Repository Settings -> Secrets -> Actions** to enable `.github/workflows/daily-cron.yml`.
