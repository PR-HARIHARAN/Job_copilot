# Graph and copilot redesign

## Review of the current code

The daily search graph needs planning, discovery, extraction, eligibility, analysis, and digest delivery because each step has a different failure mode. The manual job graph already skips eligibility so a user can inspect a role they chose. The GitHub graph needs fetching, synthesis, and embedding, but its imported claims still need a user review surface. Resume tailoring needs retrieval, editing, verification, rendering, and storage. Its existing bounded routes stop when verification or fit fails.

The job chat graph currently has two nodes. Retrieval assembles context, then generation streams and saves a reply. It has no route for questions about the whole workspace or a way to propose actions that the user can approve. The job page, knowledge page, resume page, and tracker each expose their own controls. This makes the copilot useful for one job but leaves the rest of the product disconnected.

## Plan and progress

- [x] Phase 1. Review every existing graph and define the routing boundary. Keep read operations automatic. Route writes to explicit proposals. Preserve the existing job chat entry point.
- [x] Phase 2. Added a scoped router, workspace retrieval, semantic KB retrieval, supported status and answer proposals, and an atomic approval function backed by Supabase.
- [x] Phase 3. Added a single Copilot page with job selection, conversation history, streaming responses, and proposal cards. Linked it from navigation and job workspaces.
- [x] Phase 4. Verified graph compilation, proposal scope, backend tests, TypeScript, and the production frontend build. Recorded remaining gaps below.

## Design rules

The model chooses among a fixed set of read and proposal actions. It never receives a database write tool. The backend validates every target by authenticated user ID. A proposal stores a canonical payload and expires, so the browser cannot alter it at approval time. Approval applies once and returns the resulting record. The UI shows the exact change before approval and refreshes the affected workspace after confirmation.

Persistent graph checkpoints and automatic resume across server restarts require a production checkpointer and thread storage. Pending approvals and completed chat turns use the existing Supabase database. A stream interrupted before its graph completes needs a fresh request.

## Deployment requirement

Run `supabase/migration_v5_copilot_proposals.sql` before deploying the updated backend. It creates the proposal and conversation tables and the atomic approval function.

## Remaining gaps

The new conversation reads all recent jobs, the selected job description and answers, master resume text, and relevant knowledge entries. It can propose status changes and saving an answer. Search, PDF tailoring, and knowledge editing still use their existing dedicated screens. The copilot directs users there when asked. A later phase can add those long running operations as resumable jobs after durable graph checkpointing and a job queue are in place.

The migration and external model calls have not been exercised against a live Supabase or Groq project. The build and tests use local fixtures. Browser interaction was verified for the existing job workspace in the prior development pass. The new global Copilot page passed production compilation and TypeScript checks, with live browser interactions pending deployment of the migration.
