# DealMemory Roadmap — "PostHog, but easier"

DealMemory already ships the hard backend pieces most analytics tools make you assemble:
event ingestion, idempotent storage, journey reconstruction, blocker diagnosis,
predictive conversion scoring, auto-discovered funnels, behavioral clustering, and an AI copilot.

What it lacks to feel like *PostHog, but easier* is a **self-serve analysis surface** over raw
events, and a smaller, clearer mental model. This roadmap closes that gap in phases.

## Positioning

| | PostHog | DealMemory |
| :--- | :--- | :--- |
| Setup | SDK + project, multiple config surfaces | `npm install dealmemory` + one key in `.env` + `npx dealmemory init` |
| Core screens | Trends, Funnels, Sessions, Replays, Feature Flags, Experiments… | **Overview, Trends, Funnels, Journeys, Events, Settings** |
| Mental model | Product analyst builds charts | Pre-built insights + one-click "what should I do?" |
| Privacy | Configurable | Credentials redacted at edge + server by default |

Our wedge: **the insight is pre-computed**. A PostHog user builds a funnel; a DealMemory user
opens Funnels and sees the discovered funnel plus the AI's recommended next step.

## Phase 1 — Self-serve insights (this pass)

The minimum to be a credible analytics tool.

- **`lib/insights.ts`** — event catalog, time-series trends, ordered multi-step funnels. DB-backed, no new deps.
- **`/api/v1/insights/{catalog,trends,funnel}`** — session-scoped JSON endpoints.
- **`/insights`** — Trends explorer: pick an event, pick a window, see the daily bar chart + total.
- **`/funnels`** — Funnel explorer: pick ordered steps from the catalog, see step counts and conversion %.

## Phase 2 — Depth and retention

- **Retention** grid (week-over-week cohort return).
- **Breakdowns** — split any trend by a property, page URL, or event name.
- **Person profiles** — one user's full timeline, traits, and predicted next action on one screen.
- **Saved insights** — name and pin a trend/funnel to the Overview.

## Phase 3 — Publish and scale

- **Dashboards** — drag saved insights onto a board.
- **Alerts** — "email me when `checkout_failed` spikes".
- **SDK power features** — group analytics (`group()`), feature-flag read API, session replay opt-in.
- **Multi-language SDKs** — parity for Python, plus community clients.

## Non-goals

- Heavyweight dashboards before self-serve Basics exist.
- Reinventing session replay / warehouse / CDP. Integrate, don't rebuild.
- Adding configuration surfaces. Every feature must keep the "one key, one command" promise.

## Principles

1. **One key, one command.** No feature may add a required setup step.
2. **Insight before query.** Pre-compute and pre-explain; let power users query, don't force it.
3. **Privacy by default.** Never capture form values, credentials, or free text.
4. **Delete before you add.** Keep the surface small (see the 2026-12-01 cleanup).
