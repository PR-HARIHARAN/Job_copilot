<div align="center">

# JobCopilot — AI Job Search & Application Workspace

**Find jobs that fit, see why they match, and prepare an application with a copilot that knows your resume and projects.**

[![Next.js](https://img.shields.io/badge/Next.js-15-222226?style=for-the-badge&logo=nextdotjs)](https://nextjs.org/)
[![FastAPI](https://img.shields.io/badge/FastAPI-Python%203.12-253348?style=for-the-badge&logo=fastapi&logoColor=white)](https://fastapi.tiangolo.com/)
[![LangGraph](https://img.shields.io/badge/LangGraph-Copilot%20%26%20Discovery-30293E?style=for-the-badge)](https://langchain-ai.github.io/langgraph/)
[![Supabase](https://img.shields.io/badge/Supabase-Postgres%20%2B%20Auth-21392F?style=for-the-badge&logo=supabase&logoColor=white)](https://supabase.com/)
[![Groq](https://img.shields.io/badge/Groq-Inference-3B3022?style=for-the-badge)](https://groq.com/)

</div>

---

## See JobCopilot in action

[Visit the live site](https://job-copilot-theta-seven.vercel.app/landing) · [Star on GitHub](https://github.com/PR-HARIHARAN/Job_copilot)

![Screen recording of the JobCopilot job search workflow](docs/media/jobcopilot-search-walkthrough.gif)

## What Does This Project Do?

1. **Set up your profile.** Save target roles, preferred locations, experience, and minimum pay. Upload a master resume and optionally import GitHub projects or add stories to your Knowledge library.
2. **Ask Copilot for help.** Start a job search, review your resume, check your tasks, or paste a job link. Copilot can ask for missing information and shows the search preferences for approval before it starts discovery.
3. **Review the matches.** The workflow searches configured sources, checks eligibility and duplicates, and scores suitable roles against your profile. Copilot shows live search stages and links to the saved matches, with source cards for LinkedIn, X, job boards, and careers sites.
4. **Prepare your application.** Open a job workspace to review the role, see resume gaps, tailor a one-page A4 resume, and draft answers. Submit through the original posting and track the application in JobCopilot.
5. **Get a digest.** When emailing is configured, the scheduled job can send a dark-mode digest with match summaries and links back to Copilot.

---

## System Architecture & LangGraph Workflows

```mermaid
flowchart LR
    User["Job seeker"] --> Chat["Copilot chat"]
    Chat --> Route["LangGraph + Groq routing"]
    Route --> Reply["Reply or ask for missing information"]
    Route --> Review["Review search preferences"]
    Review -->|Approved| Run["Durable discovery run"]
    Cron["GitHub Actions schedule"] --> Run
    Run --> Sources["Tavily and optional Apify channels"]
    Sources --> Checks["Extract, verify, deduplicate, and score"]
    Checks --> Jobs[("Supabase job matches")]
    Checks --> Digest["Resend or Gmail SMTP digest"]
    Jobs --> Cards["Copilot result cards and Jobs list"]
    Cards --> Workspace["Job workspace and resume tailoring"]
    GitHub["Selected GitHub repositories"] --> KB["Knowledge library"]
    KB --> Route
    KB --> Checks
    KB --> Workspace
```

### 1. Interactive Copilot

The [Copilot graph](backend/app/graphs/copilot.py) uses a [Pydantic shared state](backend/app/graphs/copilot_state.py) and Groq tool routing for conversation, job search, resume help, and workspace actions. It can ask for information or pause for approval. Messages are persisted, and the chat loads recent history first with older pages available on demand.

### 2. Scheduled Discovery and Manual Imports

The [daily pipeline](backend/app/graphs/daily_pipeline.py) plans queries from the user's profile, searches Tavily and optionally Apify's LinkedIn and X channels, extracts job descriptions, and filters or scores the results. The pipeline uses the Tavily key saved for that user. Copilot reports whether Tavily was skipped, failed, or returned potential postings.

The same module implements manual opportunity analysis. **Add job** accepts a link or pasted description. Search runs retain their saved results and activity, and new matches can preserve a social post link alongside its destination application URL.

### 3. Job-Specific Resume Tailoring

The [resume graph](backend/app/graphs/resume_tailor.py) uses the master resume and relevant knowledge to revise a resume for a particular role. It verifies the revised content and checks the one-page A4 layout using RenderCV and Typst.

### 4. GitHub and the Knowledge Library

The [GitHub import graph](backend/app/graphs/github_kb_agent.py) summarizes selected repository READMEs and can incorporate notes supplied during import. The Knowledge library also accepts manually added projects, stories, skills, and lessons. The UI shows the connected profile and links back to GitHub repositories.

---

## Frontend Pages & Capabilities

| Route | Purpose |
| --- | --- |
| `/`, `/landing` | Public landing page. Signed-in users opening `/` are directed to Copilot. |
| `/login` | Email/password sign-in, account creation, password reset, and GitHub sign-in through Supabase Auth. |
| `/onboarding` | Nine-step setup for job preferences, provider connections, resume upload, GitHub imports, and starter stories. |
| `/copilot` | Streaming chat, conversation history, clarification and approval cards, search activity, and source-linked job results. |
| `/scraped` | Jobs list with search, saved/new filters, manual import, and bulk deletion. |
| `/jobs/[id]` | Job details, fit information, resume tailoring, application answers, and a link to the original posting. |
| `/applications` | Board and list views for tracking application stages. |
| `/knowledge` | Project and story library, repository cards, GitHub imports, and embedding sync. |
| `/resume` | Master resume and tailored resume workspace. |
| `/settings` | Job search preferences and provider configuration. |

## Performance & Reliability

- Discovery runs use a [durable worker](backend/app/services/run_manager.py). The chat can reopen a run and fetch its saved activity and matches.
- The [Beautiful UI–based activity and loading components](frontend/beautiful-ui-integration.md) use real graph or provider events where available.
- Conversation history opens with the latest 20 messages. Recent histories can be reused in memory when switching chats.
- The [migration manifest](supabase/migrations/manifest.json) tracks schema changes. Migration `0013` adds the optional original discovery source URL.

---

## Tech Stack

| Layer | Technology |
| --- | --- |
| Frontend | Next.js 15, React 19, TypeScript, Tailwind CSS, Lucide |
| Backend | Python 3.12, FastAPI, LangGraph, Pydantic |
| Auth and persistence | Supabase Auth and PostgreSQL with row-level security |
| Inference and embeddings | Groq and Voyage AI |
| Discovery | Tavily Search and Extract, plus optional Apify LinkedIn and X sources |
| Knowledge and files | Upstash Vector and S3-compatible storage when configured |
| Resume rendering | RenderCV and Typst |
| Email and scheduling | Resend or Gmail SMTP, with GitHub Actions for scheduled runs |

## Monorepo Structure

```text
.github/workflows/          CI, release deployment, and daily digest scheduling
backend/
  app/graphs/               Copilot, job discovery, resume tailoring, and GitHub import
  app/services/             Durable runs, provider integrations, and email rendering
  scripts/                  Migration verification and operational scripts
  tests/                    Backend tests
frontend/
  app/                      Next.js routes and theme styles
  components/               Shared layout, GitHub previews, and job source cards
  lib/                      Supabase client and typed API helpers
supabase/                   Base schema and ordered migrations
start-dev.ps1               Windows local launcher
```

---

## Local Quickstart

### 1. Database and Auth

Create a Supabase project and apply every SQL file in the [migration manifest](supabase/migrations/manifest.json) in order. The [operations runbook](backend/RUNBOOK.md) includes the migration command. Enable email authentication and optionally GitHub, and allow the local redirect URLs `http://localhost:3000/auth/callback` and `http://localhost:3000/auth/reset-password`.

### 2. Backend

Use Python 3.12. From `backend/`, copy [.env.example](backend/.env.example) to `.env` and set `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `FRONTEND_URL`, and `API_KEY_ENCRYPTION_SECRET` for saved provider credentials. Set `CRON_SECRET` if you plan to trigger scheduled discovery. Keep server credentials in the backend environment.

PDF imports need selectable text. For a scanned or flattened resume, export a searchable PDF from the original document or paste the resume text in JobCopilot.

```sh
uv venv .venv
uv pip install -r requirements.txt
uv run uvicorn app.main:app --reload --port 8000
```

### 3. Frontend

Use Node.js 22. From `frontend/`, copy [.env.example](frontend/.env.example) to `.env.local`. Set `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY` (or `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`), and `NEXT_PUBLIC_BACKEND_URL=http://localhost:8000`.

```sh
npm ci
npm run dev
```

On Windows, after installing both sets of dependencies, you can also run `.start-dev.ps1` from the repository root. Open [JobCopilot locally](http://localhost:3000), sign in, and save your provider credentials during onboarding or in settings.

### 4. Checks

From `backend/`, run `python scripts/verify_migrations.py` and `python -m pytest` in the installed environment. The PDF test needs access to the Typst package registry when its dependencies are uncached. From `frontend/`, run `npx tsc --noEmit` and `npm run build`.

---

## Production Deployment

1. Apply the Supabase migrations and verify the schema version using the [operations runbook](backend/RUNBOOK.md).
2. Deploy the FastAPI backend from `backend/` and the Next.js frontend from `frontend/`. Set the production `FRONTEND_URL`, `ALLOWED_ORIGINS`, Supabase credentials, and a stable encryption secret on the backend. Point the frontend at that backend.
3. Configure the production authentication redirects and the callback for any enabled GitHub OAuth integration.
4. To enable scheduled discovery, configure `BACKEND_URL` and `CRON_SECRET` for the [daily workflow](.github/workflows/daily-cron.yml). Delivery also requires an email provider configured for the recipient's JobCopilot account.
