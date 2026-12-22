# Beautiful UI integration direction

Reference: [Beautiful UI](https://www.beautifului.dev/) and its [MIT source](https://github.com/slev12397/beautiful-ui). Its primitives are copied into a project, rather than installed as one runtime package. The official registry components rely on a Tailwind 4 foundation; this frontend currently uses Tailwind 3. This pass adapts the Thinking and Loading State interactions in local components and CSS, driven by real Copilot events.

| Project moment | Primitive direction | Decision |
| --- | --- | --- |
| Copilot is routing, reading context, or calling tools | Thinking | Added an expandable activity trace connected to SSE node and tool status. It does not expose private model reasoning. |
| Approved job search is running | Loading State | Added a restrained pixel loader while the durable run is active. Completion and failure use the actual run status. |
| Search plan and application edits need consent | Approval Card / Task Plan | Keep the existing backend proposal checkpoint. Restyle its review card in a later pass without adopting the gallery's scripted demo questions. |
| Role fit needs evidence | Context Cards / Recommendation Card | Use real resume and knowledge evidence when the backend provides structured citations. Do not invent sources from a match score. |
| Tailored resume changes need review | Diff Table | Add only when the backend returns a structured before/after diff. |
| Application tracker and job list | Records Table / Filter Table | Consider after the agent moments; retain the current list and filter behavior for now. |

## Product voice

Job Copilot should feel like a quiet career instrument: exact progress, reviewable decisions, and visible uncertainty. Motion follows state changes, respects reduced motion, and never simulates progress with a timer. Applications continue to open on employer sites.

## Dependency note

The official `www.beautifului.dev` registry was visible in the browser but unreachable from this workspace's shell. The adapted component in `components/ui/AgentTrace.tsx` records the Beautiful UI source and can be replaced with a registry install after a deliberate Tailwind 4 migration. Avoid using the similarly named `beautiful-ui.dev` registry; it is a separate library.
