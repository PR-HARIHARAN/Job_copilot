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

Run `supabase/migration_v5_copilot_proposals.sql` before deploying the updated backend. It creates the proposal and message tables and the atomic approval function.

## Chat interface follow-up

- [x] Phase 5. Replaced the empty Copilot panel with a focused conversation layout, a New chat control, recent chats, a mobile history drawer, and a bottom composer. Kept the Origin palette, serif headings, and existing controls.
- [x] Phase 6. Added user-scoped conversation records and message history. Backfilled prior messages into an earlier conversation. New replies save node and tool activity so a reopened chat retains the run trace.
- [x] Phase 7. Streamed explicit start and completion events for each Copilot graph node alongside model routing, workspace, and knowledge tool events. The UI displays each event as it arrives inside the corresponding reply.
- [x] Phase 8. Verified the production Next.js build, Copilot proposal test, and Git whitespace check.

Run `supabase/migration_v6_copilot_conversations.sql` after v5 before deploying this follow-up. Live Supabase and Groq interaction still requires a configured environment.

The full backend test suite returned 24 passes and one PDF rendering failure because Typst could not resolve `packages.typst.org` to download Font Awesome. The failure is outside the Copilot changes.

## Remaining gaps

The conversation reads recent jobs, resolves a referenced application from the user's words and chat history, then loads its job description and answers when relevant. It can propose status changes and saving an answer. Search, PDF tailoring, and knowledge editing still use their existing dedicated screens. The copilot directs users there when asked. A later phase can add those long running operations as resumable jobs after durable graph checkpointing and a job queue are in place.

The migration and external model calls have not been exercised against a live Supabase or Groq project. The build and tests use local fixtures. Browser interaction was verified for the existing job workspace in the prior development pass. The new global Copilot page passed production compilation and TypeScript checks, with live browser interactions pending deployment of the migration.

## Agent-led chat refinement

The application picker in the chat header puts routing work on the user. The framed, full-height card also makes the conversation feel like a dashboard widget. The next iteration makes the conversation the primary page and lets the agent resolve application references from the user's message, recent chat, and their jobs. A deep link from a job remains a context hint.

- [x] Phase 9. Load a bounded set of owned job candidates and recent conversation before routing. Have the fast routing model return an owned job ID and confidence. Validate the ID on the server; ask a clarifying question before proposing a write when the target is unclear. Route write proposals directly after target resolution without unnecessary resume and knowledge retrieval.
- [x] Phase 10. Remove the application dropdown. Show the agent's resolved application as contextual information within the conversation, with a link to its workspace. Keep New chat and recent history.
- [x] Phase 11. Replace the inset dashboard card with a page-level chat canvas, quieter sidebar, wider message rhythm, and a floating composer. Preserve the Origin cerulean palette, serif headings, and solid readable messages.
- [x] Phase 12. Verify target resolution and ambiguous-write guardrails with focused tests, production frontend build, and structural responsive classes. Live browser interaction remains for a configured deployment.
