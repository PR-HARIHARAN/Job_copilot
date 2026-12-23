# JobCopilot

JobCopilot is a dark, chat-first workspace for finding jobs, reviewing fit, tailoring resumes, and tracking applications. It prepares materials for you to review and links to the original posting for submission.

## What you can do

- **Chat with Copilot** to ask career questions, review your resume or tasks, import a job link, and prepare a search. A reviewed search shows its preferences before you approve it. When the run starts, the activity timeline reflects graph and provider events. Saved matches appear with source cards.
- **Review jobs and manage applications.** The Jobs list supports filtering, saving, and bulk deletion. The tracker offers board and list views. Each role has a workspace for its description, fit summary, resume tailoring, and application answers.
- **Build a knowledge library.** Add projects, skills, and stories, or import selected GitHub repositories. The Knowledge page shows the connected profile and repository previews. Copilot uses relevant evidence when drafting answers.
- **Set up your own providers.** Onboarding collects search preferences and integrations. The digest can send matched roles through Resend or Gmail SMTP using your configured account.

| Page | Route |
| --- | --- |
| Copilot chat | `/copilot` |
| Jobs and role workspace | `/scraped`, `/jobs/[id]` |
| Application tracker | `/applications` |
| Resume Studio | `/resume` |
| Knowledge library | `/knowledge` |
| Search preferences | `/settings` |
| Sign in and onboarding | `/login`, `/onboarding` |

## How it works

The interactive [Copilot graph](backend/app/graphs/copilot.py) uses a shared [Pydantic state](backend/app/graphs/copilot_state.py) and a Groq tool call to route conversations. It asks for missing information and uses approval cards for reviewed actions. The [discovery pipeline](backend/app/graphs/daily_pipeline.py) runs separately through the durable worker. It searches with Tavily and optionally Apify, verifies and scores postings, stores matches, and sends a digest when requested. Approved searches and their activity are persisted so the chat can reconnect to a run.

The frontend uses Next.js, React, TypeScript, and Tailwind CSS. The backend uses FastAPI and LangGraph. Supabase provides authentication and tenant-scoped data. Voyage AI provides embeddings, with Upstash Vector available for knowledge retrieval and S3-compatible storage available for generated resume files. Conversation history loads in pages.

## Run locally

Use Python 3.12, Node.js 22, and a Supabase project. Copy the [backend environment example](backend/.env.example) to `backend/.env` and the [frontend environment example](frontend/.env.example) to `frontend/.env.local`. Set the Supabase URL and service-role key on the backend, and the URL and public key on the frontend. Keep the service-role key and credential encryption secret server-side. Configure the Supabase auth redirect for `http://localhost:3000/auth/callback`.

Apply the SQL files listed in the [migration manifest](supabase/migrations/manifest.json) in order. The [operations runbook](backend/RUNBOOK.md) covers the database connection and migration command. Migration `0013` records the original source link when a social post points to a separate application page.

From `backend/`, activate a Python virtual environment and run:

```sh
python -m pip install -r requirements.txt
python -m uvicorn app.main:app --reload --port 8000
```

In a second terminal, from `frontend/`, run:

```sh
npm ci
npm run dev
```

Open [JobCopilot locally](http://localhost:3000). Sign in and use onboarding or settings to save your provider keys. Discovery reads the Tavily key saved for the signed-in user. Optional integrations include Apify for LinkedIn and X discovery, GitHub for project imports, and an email provider for digests.

## Checks

From `backend/`, run `python scripts/verify_migrations.py` and `python -m pytest`. PDF rendering tests need access to the Typst package registry when dependencies are uncached. From `frontend/`, run `npx tsc --noEmit` and `npm run build`.
