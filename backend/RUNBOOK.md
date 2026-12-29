# Operations Runbook

## 1. Deployment Order
1. **Database Backup:** Take a Supabase snapshot/backup before applying any migration.
2. **Schema Migrations (Backward-Compatible First):**
   ```bash
   cd backend
   python scripts/verify_migrations.py
   DATABASE_URL="<staging-or-prod-dsn>" python scripts/verify_migrations.py --apply
   ```
   Verify `public.schema_migrations` matches `supabase/migrations/manifest.json`.
3. **Backend (Render):** Deploy the new Render revision with `ENVIRONMENT=production`, `API_KEY_ENCRYPTION_SECRET`, `FRONTEND_URL`, and exact `ALLOWED_ORIGINS`. Confirm `GET /health` returns `200 OK`.
4. **Frontend (Vercel):** Deploy the matching Vercel revision and smoke-test login, SSE chat streaming, job import, and proposal approval.

## 2. Rollback Procedure
- **Vercel:** Roll back to the previous deployment in Vercel Dashboard → Deployments → Promote to Production.
- **Render:** Roll back to the previous image/commit in Render Dashboard → Events → Rollback.
- **Worker leases** are reclaimed automatically by the next available worker after `leased_until` expires. Leave the run row intact. Inspect progress with this read-only query.
  ```sql
  SELECT id, status, attempt_count, max_attempts, lease_owner, leased_until, deadline_at,
         result ? '_search_checkpoint' AS has_checkpoint
  FROM public.workflow_runs
  WHERE workflow_type = 'daily_pipeline' AND status IN ('queued', 'running')
  ORDER BY created_at DESC LIMIT 20;
  ```
- Scheduled and approved searches store one compressed, encrypted checkpoint in `workflow_runs.result`. The worker replaces it with the final result on success. The app hides checkpoints from run responses. Keep the encryption key or its previous version available until active runs finish.
- A replacement worker resumes the next stage, reuses completed verification decisions and skips saved analyses. Work in flight before a checkpoint commits can repeat. Digest logging and a per-run Resend idempotency key reduce duplicate sends. SMTP cannot guarantee deduplication after delivery but before logging.
- Recovery needs a running worker, remaining attempts and time before the original deadline. Look for a `recovery` event in the run history. Rolling back to an older worker without checkpoint support restarts the pipeline.
- **Migrations:** Migrations `0001`–`0009` are additive/guarded. Prefer forward fixes; only restore from backup if data corruption is confirmed.

## 3. Credential Rotation (`API_KEY_ENCRYPTION_SECRET`)
1. Copy the current `API_KEY_ENCRYPTION_SECRET` into `API_KEY_ENCRYPTION_PREVIOUS_SECRET` on Render.
2. Set a newly generated Fernet key in `API_KEY_ENCRYPTION_SECRET`.
3. Redeploy Render (`MultiFernet` decrypts with the previous key and encrypts all new writes with the new key).
4. In a trusted backend environment, run `python scripts/rotate_user_api_keys.py` to check the stored values. Run it again with `--apply` to migrate values encrypted with the previous secret. If local development previously used the Supabase service-role key as a fallback, include `--legacy-service-role` explicitly on both runs.
5. Run the read-only check again. Remove `API_KEY_ENCRYPTION_PREVIOUS_SECRET` after it reports zero unreadable fields and zero fields needing rotation.

## 4. Incident Response & Monitoring
- Check Render logs for `client_error` / `node_metric` JSON entries (structured telemetry omits resumes, chats, JDs, and API keys).
- Check `GET /api/cron/runs` with `CRON_SECRET` to inspect queued/failed daily discovery runs.
- The daily GitHub Action targets 04:00 UTC (09:30 IST). Check the run creation time separately from the duration of the Render wake step. For a read-only check, set `BACKEND_URL` to the HTTPS service URL and run `python scripts/daily_digest.py health` from `backend/`. The workflow waits up to ten minutes for `/health` to return HTTP 200 with `{"status":"ok"}`. If it times out, inspect Render Events and Logs for startup failures.
- The trigger makes up to three attempts on transient failures or partial queue errors. A successful trigger confirms queue acceptance only. After recovery, use **Daily Job Digest Pipeline → Run workflow** on `main` to retry for the current UTC day. Existing non-cancelled cron runs for that day are reused, including failed runs. Check individual results before retrying across a UTC date change.
- Run orphan reconciliation manually if Storage/vector drift is suspected:
  ```bash
  cd backend && python scripts/reconcile_orphans.py
  ```

## 5. Data Retention & Deletion
- Deleting a job session (`DELETE /api/jobs/{id}`) cascades to `application_answers` and `chat_messages`, removes mapped tailored resumes, and triggers Storage cleanup.
- Account deletion removes `user_profiles`, `user_api_keys`, `knowledge_base_items`, `job_matches`, `resumes`, and `workflow_runs` via `ON DELETE CASCADE` on `auth.users(id)`.
