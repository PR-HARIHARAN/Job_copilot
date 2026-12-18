# Production hardening and efficiency plan

> Product and agent redesign: see [masterplan.md](masterplan.md). The visual references below were captured and are stored locally under `references/`. That folder is ignored by Git because screenshots may contain personal details. The images will not appear in a fresh clone.

## workflow reference appendix

The captures below ground the workflow decisions in [masterplan.md](masterplan.md). They show a historical application and read-only product states. They do not demonstrate a fresh agent run or submission.

### 1. Master chat and follow-up

The master conversation embeds a job, resume choice, application review, outcome, and later role-specific assistance. A persistent composer anchors the page.

![master chat with job and resume choice](references/01-master-chat.jpg)

![chat follow-up with tailored resume card](references/02-chat-followup.jpg)

### 2. Job detail

The job opens as a panel with status, pay, work type, product assessment, requirements, and skills.

![job detail panel](references/03-job-detail.jpg)

![job requirements lower in the panel](references/04-job-detail-lower.jpg)

### 3. Tracker and Picks

The tracker offers board and list views. Picks is an inbox for recommendations; this account had no Picks at capture time.

![tracker board](references/05-tracker-board.jpg)

![tracker list](references/06-tracker-list.jpg)

![empty Picks inbox](references/07-picks.jpg)

### 4. Resume library and review

Original and tailored resumes are separate. Tailored versions show a review state, with a change view and compiled PDF preview.

![tailored resume collection](references/08-resumes-tailored.jpg)

![original resume collection](references/09-resumes-original.jpg)

![compiled tailored PDF preview](references/10-tailored-preview.jpg)

![tailored resume change panel](references/11-resume-changes.jpg)

### 5. Search profile and chat actions

Search preferences cover work, location, pay, and company constraints. The chat action menu starts Find jobs, Review a resume, and Tailor to a job.

![work and location preferences](references/12-search-work.jpg)

![pay and company preferences](references/13-search-pay-company.jpg)

![chat action menu](references/14-chat-actions.jpg)

---

## Deployment baseline

This project is deployed with the **FastAPI backend on Render** and the **Next.js frontend on Vercel**, as reported by the project owner. The repository contains the corresponding deployment instructions and GitHub Actions cron. This audit did not authenticate to either provider or verify the current production revision, environment variables, database migrations, or live health. Treat those as the first deployment checkpoint, not as assumed facts.

This plan is for changes to the existing system. Keep the current application available while changes are staged, tested, and deployed in small batches. All boxes below are open until their acceptance evidence is recorded.

## What the code currently does

- Authenticated browser calls reach FastAPI directly with Supabase bearer tokens. FastAPI uses a service-role Supabase client and manually scopes most queries by `user_id`.
- LangGraph powers daily discovery, manual job import, GitHub knowledge import, resume tailoring, job chat, and the workspace Copilot. Long jobs run in the web process or its thread pools; chat uses SSE.
- User supplied provider credentials are encrypted in `user_api_keys`, while GitHub tokens are stored in `user_profiles.github_token` as plain text.
- The daily GitHub Actions cron calls Render, which returns `202` after attaching an in-process background task. There is no durable job record or cross-process lock for this batch.

## Checkpoint 0 — Verify production and capture a baseline (P0)

- [ ] Record the deployed Render service URL, Vercel project and domains, commit SHA on each, current migrations, and allowed origins. Do not copy secrets into this file.
- [ ] Confirm `/health`, authentication, one read-only user flow, one SSE flow, and scheduled digest status against production using a test account.
- [ ] Capture p50/p95 response time, cold-start time, error rate, daily job duration, LLM/tool calls and token spend per workflow, database query count, and Render memory/CPU. Set initial budgets from observed values before optimizing.
- [ ] Establish a staging Supabase project and Render/Vercel previews with sanitized data; take a database backup and document rollback for every migration.

**Gate:** A baseline report links each deployed revision to its environment and records reproducible measurements. No production mutation is part of this checkpoint.

## Checkpoint 1 — Close high impact security gaps (P0)

**Status:** Code, tests, and migration SQL implemented; live Supabase migration execution (`migration_v7_security_hardening.sql`) and Render env verification (`API_KEY_ENCRYPTION_SECRET`, `ENVIRONMENT=production`, `ALLOWED_ORIGINS`) pending deployment.

1. **[Implemented & unit-tested] GitHub OAuth.** Replaced `state=user_id` with single-use cryptographic `state` persisted in `github_oauth_states` (with bounded fallback if table is unmigrated) and consumed on callback; enforced exact `redirect_uri` allowlist; defaulted scope to `read:user` with opt-in `include_private`; verified replay, mismatch, and redirect rejection in `test_github_oauth_state_single_use_and_redirect_validation`.
2. **[Implemented & unit-tested] Outbound URL controls.** Added `backend/app/services/url_guard.py` enforcing HTTPS, forbidding embedded credentials, allowlisting Upstash and S3 provider domains, rejecting private/loopback/link-local/metadata IPs, verifying DNS resolution, and checking redirects hop-by-hop across `vector_store.py`, `object_storage.py`, `user_keys.py`, and manual JD extraction in `daily_pipeline.py` (`test_url_guard_blocks_ssrf_and_unsafe_redirects`).
3. **[Code & SQL ready; live migration pending] Secrets.** Encrypted GitHub tokens into `user_api_keys.github_token_enc` (`user_keys.py`), added `backend/scripts/migrate_github_tokens.py` + `supabase/migration_v7_security_hardening.sql` to migrate and drop plaintext `user_profiles.github_token`, removed the static dev encryption fallback so `API_KEY_ENCRYPTION_SECRET` is mandatory when `is_production` is true, added `MultiFernet` rotation via `API_KEY_ENCRYPTION_PREVIOUS_SECRET`, and restricted `authenticated`/`anon` column grants on `user_api_keys` alongside `user_api_key_metadata` (`test_production_encryption_secret_required_and_rotation_works`, `test_github_credentials_encrypted_in_user_api_keys`).
4. **[Code & SQL triggers ready; live 2-user Supabase check pending] Tenant boundaries.** Enforced strict `{user_id}/` prefix and path traversal checks in `object_storage._assert_user_owned_key` (`test_storage_key_isolation_blocks_traversal_and_cross_tenant`) and added `public.enforce_job_match_owner()` triggers in `migration_v7_security_hardening.sql` and `schema.sql` across child tables referencing `job_matches(id)`.
5. **[Implemented & build-verified] API exposure.** Removed the `https://.*\.vercel\.app` regex in `backend/app/main.py` in favor of exact `FRONTEND_URL` + `ALLOWED_ORIGINS` origins (`test_cors_exact_allowlist_rejects_arbitrary_subdomains`), removed direct browser-to-Groq fallbacks in `frontend/lib/api.ts`, and added security headers + tested CSP in `frontend/next.config.ts`.
6. **[Implemented & unit-tested] Abuse and data leakage.** Added per-user and per-IP sliding-window rate limiting (`backend/app/services/rate_limit.py`), streaming `5 MB` upload caps, strict Pydantic `Literal`/length bounds (`backend/app/main.py`), constant-time `CRON_SECRET` comparison, and sanitized client/SSE error messages (`test_rate_limiting_and_schema_validation`).

**Gate:** Local unit tests (`cd backend && uv run pytest -v`: 36 passed), `npx tsc --noEmit`, and `npm run build` pass after edits. Complete the Checkpoint 1 gate on live environments after deploying and running `migration_v7_security_hardening.sql` + a two-user RLS smoke check on staging/production.

## Checkpoint 2 — Make long work reliable on Render (P0)

**Status:** Code, tests, and migration SQL (`supabase/migration_v8_durable_runs.sql`) implemented; live Supabase migration execution and live Render worker kill/restart smoke test pending deployment.

- [ ] **[Code & tests ready; live SQL/Render check pending]** Replace FastAPI `BackgroundTasks` and process-local thread pools in `backend/app/main.py` with durable run records and a worker/queue appropriate to Render (`workflow_runs`, `run_manager.py`, `worker.py`, FastAPI lifespan `DurableWorker` supporting `WORKER_MODE=embedded|external`). Cron, manual discovery, manual job import, GitHub import, and resume tailoring all carry run ID, lease, heartbeat, bounded retries (`max_attempts=3`), deadline, cooperative cancellation state, and idempotency keys (`test_worker_crash_reclaim_single_execution_and_retry_exhaustion`).
- [ ] **[Code & tests ready; live SQL check pending]** Prevent duplicate daily and manual runs per user with a database partial unique active-run constraint (`workflow_runs_active_unique_idx`) and idempotency index (`workflow_runs_idempotency_idx`). `/api/cron/daily-digest` enqueues per-user `daily_pipeline` runs and reports per-user enqueue errors plus status inspection via `/api/cron/runs` (`test_durable_run_dedup_and_idempotency_prevents_duplicate_discovery`, `test_cron_enqueues_durably_records_per_user_errors_and_serves_runs`).
- [ ] **[Code & tests ready; live disconnect check pending]** Persist SSE events in `workflow_run_events` (`append_workflow_run_event` bounded at `200` events/run) and stream via monotonic cursor (`Last-Event-ID` / `after_id`) with bounded `50`-event read batches and `/api/runs/{id}/stream` + `/cancel` endpoints (`test_sse_reconnects_via_last_event_id_and_cancel_stops_worker`). Updated `frontend/lib/api.ts`, `settings/page.tsx`, and `jobs/[id]/page.tsx` to resume streams automatically across transient drops and reloads.
- [ ] **[Code & tests ready; live verification pending]** Make external writes idempotent across jobs (`(user_id, url)` recovery), answers (deterministic `uuid5` + normalized duplicate guard), GitHub vectors (`uuid5` repo IDs), digest sends (`digest_logs` `(user_id, idempotency_key)` sent guard), and tailored/master resume artifacts (`(user_id, run_id)` reuse + Storage compensating delete on DB failure) (`test_idempotent_job_answers_email_vector_and_resume_cleanup`).

**Gate:** Local checks pass (`cd backend && uv run pytest -v`: 41 passed; `npm run build` + `npx tsc --noEmit`: passed). Close the Checkpoint 2 gate on Render/Supabase after applying `migration_v8_durable_runs.sql` by stopping a live Render instance/worker mid-run and verifying recovery, no duplicate emails/jobs, and frontend timeline recovery.

## Checkpoint 3 — Correct API and database drift (P1)

**Status:** Code, ordered migration manifest (`supabase/migrations/manifest.json`), `migration_v9_indexes_schema_versions.sql`, pagination/selective reads, and orphan reconciliation implemented and unit-tested; live staging Postgres replay (`verify_migrations.py --apply`) and `EXPLAIN ANALYZE` run pending staging `DATABASE_URL`.

- [x] Remove the duplicate resume extraction and version routes in `backend/app/main.py` and assert each `(method, path)` occurs once in the FastAPI route table (`test_fastapi_route_uniqueness`).
- [ ] **[Manifest & verifier ready; live staging replay pending]** Convert `schema.sql` plus `v2`–`v9` scripts into an ordered, idempotent migration sequence (`supabase/migrations/manifest.json`), guarded policies on `v2`/`v5`/`v6`, `public.schema_migrations` version table (`migration_v9_indexes_schema_versions.sql`), and `backend/scripts/verify_migrations.py` (`test_ordered_migration_manifest_and_repeatable_guards`).
- [ ] **[Pagination, selective columns & indexes ready; live EXPLAIN ANALYZE pending]** Added `limit`/`offset` pagination and selective columns on `GET /api/jobs` (omits `jd_markdown` unless `include_jd=true`), `GET /api/jobs/{job_id}` (paginated `chat_messages`), `GET /api/resumes`, and `GET /api/copilot/conversations` (`test_paginated_selective_reads_for_jobs_resumes_and_conversations`), plus composite `user_id` filter/sort indexes in `migration_v9_indexes_schema_versions.sql` and `schema.sql`.
- [ ] **[Reconciliation job & endpoints ready; live sweep pending]** Audited Storage/DB/Upstash deletion paths and added bounded orphan reconciliation (`backend/app/services/maintenance.py`, `list_user_resume_objects` in `object_storage.py`, `backend/scripts/reconcile_orphans.py`, `POST /api/cron/reconcile`, and `POST /api/maintenance/reconcile`) (`test_orphan_reconciliation_sweeps_unreferenced_storage_and_stale_vectors`).

**Gate:** Local checks pass (`cd backend && uv run python scripts/verify_migrations.py`; `cd backend && uv run pytest -v`: 45 passed). Run `verify_migrations.py --apply`, `EXPLAIN (ANALYZE, BUFFERS)` on staging data, and cross-tenant DB verification to close the Checkpoint 3 staging gate.

## Checkpoint 4 — Reduce graph latency and spend (P1)

**Status:** Telemetry, deterministic Copilot routing, content-hash embedding cache, shared TPM throttling + jittered backoff, timeouts, and untrusted-data prompt boundaries implemented and unit-tested; staging before/after latency & cost comparison against Checkpoint 0 pending live staging benchmark.

- [ ] **[Telemetry ready; staging measurement pending]** Added `backend/app/services/telemetry.py` (`NodeTimer`, `extract_token_usage`, `log_node_metric`) across `copilot.py`, `job_chat.py`, and `daily_pipeline.py` logging `graph`, `node`, `user_id`, `run_id`, `duration_ms`, `retries`, `tokens_in`, `tokens_out`, and `outcome` without logging resumes, keys, JDs, or prompts (`test_prompt_injection_boundaries_and_telemetry_safety`).
- [ ] **[Deterministic routing ready; staging comparison pending]** Added `_should_use_deterministic_route` in `copilot.py` to bypass the router LLM (`openai/gpt-oss-20b`) on clear single-job deep-link Q&A turns, reserving the fast model for ambiguous/write intents and the user's strong model for final synthesis (`test_copilot_deterministic_routing_skips_llm_on_focused_qa`).
- [ ] **[Context caps & embedding cache ready; live benchmark pending]** Tightened `copilot.py` candidate/context caps (`limit(30)`, `jobs[:8]` summaries, single resolved `jd_markdown`, `context[:7500]`) and added content-hash + TTL embedding cache with `invalidate_embedding_cache()` in `embeddings.py` wired to KB create/update/delete in `main.py` (`test_embedding_content_hash_cache_and_invalidation`).
- [ ] **[Shared throttle & timeouts ready]** Replaced fixed `time.sleep(12)` in `daily_pipeline.py` with shared rolling TPM throttling (`acquire_groq_tpm_slot`) and exponential backoff with jitter (`invoke_with_jitter_backoff`) in `backend/app/services/llm_throttle.py` (`test_shared_tpm_throttle_and_jitter_backoff`), and set explicit `timeout` and `max_retries` ceilings on Groq and Voyage AI clients.
- [ ] **[Prompt boundaries & injection tests ready]** Wrapped untrusted JDs, READMEs, and retrieved KB text in `<untrusted_*>` delimiters with explicit ignore-directives system rules in `copilot.py`, `job_chat.py`, `daily_pipeline.py`, and `github_kb_agent.py` (`test_prompt_injection_boundaries_and_telemetry_safety`).
- [x] Documented graph separation: `job_chat.py` and `copilot.py` share `embeddings.py` cached retrieval, `vector_store.py`, `telemetry.py`, and `<untrusted_*>` prompt boundaries while keeping `job_chat.py` focused on low-latency per-job custom question drafting and `copilot.py` on multi-job workspace + proposal workflows.

**Gate:** Local checks pass (`cd backend && uv run pytest -v`: 49 passed). Compare staging p95 latency and token spend before/after against Checkpoint 0 baseline to close the live staging gate.

## Checkpoint 5 — Frontend reliability and production UX (P1)

- [ ] Make auth/session changes, expired tokens, SSE disconnects, retries, and duplicate sends visible and recoverable. Preserve draft input and run history across refreshes.
- [ ] Show durable run state, node/tool progress, final outcome, and actionable errors for discovery, tailoring, and Copilot. Keep user approval tied to exact proposed payloads.
- [ ] Add loading and empty states, keyboard and screen-reader checks, mobile viewport checks, and contrast checks for the chat canvas and navigation. Avoid re-rendering the full transcript for each streamed token.
- [ ] Add structured client error reporting without sending resumes, chats, or credentials to analytics.

**Gate:** Browser tests cover login, new/reopened chat, interrupted stream, approval/decline, manual job import, and mobile navigation against staging.

## Checkpoint 6 — Release and operate (P1)

- [ ] Add CI gates for backend unit/integration tests, frontend build/typecheck, migration replay, dependency scanning, secret scanning, and route uniqueness. Pin Python dependency versions with a lockfile; review Node lockfile updates.
- [ ] Deploy schema changes first, then a backward-compatible Render release, then Vercel. Use feature flags for new workers and Copilot changes; watch error, latency, cost, queue depth, and digest delivery metrics after each step.
- [ ] Test rollback of Render/Vercel revisions and worker leases. Document incident response, credential rotation, backup/restore, and data retention/deletion.

**Gate:** A release checklist records migration version, commit SHAs, smoke tests, metric comparison, and rollback result. Mark a checkpoint complete only when its gate has evidence.

## Audit limitations

This is a static repository audit. The live Vercel URL seen in prior screenshots was not reachable through the available web tool, and the Render URL was not available in the repository. Provider settings, production secrets, actual database policies, and runtime performance still need Checkpoint 0 verification. Findings above identify code paths and risks; they do not claim a production exploit was performed.
