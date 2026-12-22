# Beautiful UI integration direction

Reference: [Beautiful UI](https://www.beautifului.dev/) and its [MIT source](https://github.com/slev12397/beautiful-ui). Its primitives are copied into a project, rather than installed as one runtime package. The official registry components rely on a Tailwind 4 foundation; this frontend currently uses Tailwind 3. This pass adapts the Thinking and Loading State interactions in local components and CSS, driven by real Copilot events.

| Project moment | Primitive direction | Decision |
| --- | --- | --- |
| Copilot is routing, reading context, or calling tools | Thinking | Added an expandable activity trace connected to SSE node and tool status. It does not expose private model reasoning. |
| Approved job search is running | Loading State | Added a restrained pixel loader while the durable run is active. Completion and failure use the actual run status. |
| Missing input | Agent Ask | Show one focused question in chat. A reply can supply the missing detail, and the resume question links to the resume page. |
| Search plan and application edits need consent | Approval Card / Task Plan | The approval card uses the persisted proposal. The same search card keeps the reviewed filters visible and shows the run state through completion. A detailed step list would need durable per-step events. |
| Role fit needs evidence | Context Cards / Recommendation Card | Use real resume and knowledge evidence when the backend provides structured citations. Do not invent sources from a match score. |
| Tailored resume changes need review | Diff Table | Add only when the backend returns a structured before/after diff. |
| Application tracker and job list | Records Table / Filter Table | Consider after the agent moments; retain the current list and filter behavior for now. |

## Product voice

Job Copilot should feel like a quiet career instrument: exact progress, reviewable decisions, and visible uncertainty. Motion follows state changes, respects reduced motion, and never simulates progress with a timer. Applications continue to open on employer sites.

## Dependency note

The official `www.beautifului.dev` registry was visible in the browser but unreachable from this workspace's shell. The adapted component in `components/ui/AgentTrace.tsx` records the Beautiful UI source and can be replaced with a registry install after a deliberate Tailwind 4 migration. Avoid using the similarly named `beautiful-ui.dev` registry; it is a separate library.
