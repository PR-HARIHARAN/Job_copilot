# Design QA — dark workspace rebuild

## Evidence

- Browser checked: landing, sign-in (including registration and password recovery), all three onboarding steps, Copilot, picks, tracker, knowledge, resume, settings tabs, and job detail at mobile and desktop widths. Protected screens used a temporary local preview path, removed after QA.
- Production build: `npm run build` passed after the final edits, including all 14 application routes.

## Findings

- **P1 — Signed-in flow unverified.** The local browser has no Job Copilot session or configured backend. Live streaming, picks, resume upload, tracker updates, and the application packet path still require an authenticated browser pass.
- **P2 — Public screens.** Sign-in, registration, password recovery, and onboarding were visually checked. Callback, error, and missing-route states now use the same dark palette. Onboarding transitions animate between steps, with reduced motion respected.
- **P2 — Job loading state.** A failed job load now presents a composed empty state with a clear path back to picks.

## Required fidelity surfaces

- **Typography:** compact system sans, smaller navigation and chat text; visually checked in the chat preview.
- **Spacing:** 220px sidebar, centered 560px conversation, compact 60px header, persistent composer; visually checked.
- **Colors:** dark charcoal canvas and low-contrast panels; visually checked.
- **Images:** no decorative product imagery is needed for these workspace screens. Job marks are typographic initials until company logos are available.
- **Copy:** concise navigation, action labels, and application review language; checked in the preview and source.

## Remaining gate

Visual and build checks passed. An authenticated session with configured Supabase and backend services is still required to verify live data and application submission states.
