# Design QA — dark workspace rebuild

## Evidence

- Reference: `references/01-master-chat.jpg`, `references/05-tracker-board.jpg`, `references/07-picks.jpg`, `references/08-resumes-tailored.jpg`, `references/12-search-work.jpg`.
- Local chat capture: `references/15-rebuilt-chat-preview.png` (temporary development preview data; the preview bypass was removed after capture).
- Browser checked: landing, sign-in, chat layout, and Actions menu at the in-app browser viewport.
- Production build: `npm run build` passed before the final small fixes; rerun required after the final edits.

## Findings

- **P1 — Signed-in flow unverified.** The local browser has no Job Copilot session. The chat screenshot uses temporary development data, so live streaming, picks, resume upload, tracker updates, and the application packet path still require an authenticated browser pass.
- **P2 — Layout comparison.** The new dark chat follows the reference's fixed sidebar, slim header, centered prose column, restrained job card, right-aligned user bubble, and bottom composer. The dark adaptation uses charcoal layers and reduced shadow. It is closer in density and rhythm than the prior Night Shift treatment.
- **P2 — Public screens.** The original light sign-in screen had poor contrast under dark tokens. Sign-in and landing were rebuilt and visually checked in the browser.
- **P3 — Content and icon details.** The product uses its own name, copy, and icon set. The screenshots are visual guidance rather than source assets.

## Required fidelity surfaces

- **Typography:** compact system sans, smaller navigation and chat text; visually checked in the chat preview.
- **Spacing:** 220px sidebar, centered 560px conversation, compact 60px header, persistent composer; visually checked.
- **Colors:** dark charcoal canvas and low-contrast panels; visually checked.
- **Images:** no decorative product imagery is needed for these workspace screens. Job marks are typographic initials until company logos are available.
- **Copy:** concise navigation, action labels, and application review language; checked in the preview and source.

## Remaining gate

Final result: **blocked** until an authenticated browser session is available for the end-to-end workflow pass. The reference and local chat layout were compared; live data and application submission states were not.
