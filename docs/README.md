# Documentation index

Which document to trust for what. When documents disagree, the code wins for what exists; then
`CURRENT_STATE.md` for status, `PRACTICE_SESSION.md` for session behavior and `ARCHITECTURE.md`
for structure. Plans describe intent; the archive and the changelog describe history.

## Kept current

| Document | Authoritative for |
| --- | --- |
| [../AGENTS.md](../AGENTS.md) | How agents and contributors work here: commands, rules, boundaries. |
| [CURRENT_STATE.md](CURRENT_STATE.md) | What exists, what is partly built or broken, and how it was verified. |
| [PRACTICE_SESSION.md](PRACTICE_SESSION.md) | How the guitar-driven practice session behaves. |
| [ARCHITECTURE.md](ARCHITECTURE.md) | Layers, models, data flow, extension recipes, known debt. |
| [REPO_MAP.md](REPO_MAP.md) | Generated path/symbol index (`make map-update`; never hand-edit). |
| [BACKLOG.md](BACKLOG.md) | Open items from the `todo` triage (`T1`–`T22`) and the next-ten list. |
| [SUPPORTED_SETUPS.md](SUPPORTED_SETUPS.md) | Physical acceptance checks for browsers, interfaces and phones. |
| [CREATE_A_SCORE.md](CREATE_A_SCORE.md) | User guide: preparing a MusicXML score with your own agent. |
| [../ASSETS.md](../ASSETS.md), [../THIRD_PARTY_NOTICES.md](../THIRD_PARTY_NOTICES.md) | Provenance and licenses of distributed assets and dependencies. |

## Plans and design briefs

Plans record the owner's decisions and the reasoning behind them. "Owner decision" items are
requirements; the rest is intent. Check `CURRENT_STATE.md` before assuming anything in a plan is
missing or done.

| Document | Status |
| --- | --- |
| [SESSION_CONTENT_PLAN.md](SESSION_CONTENT_PLAN.md) | Session content, pacing and curriculum brief; implemented 2026-12-05 (see the changelog). Kept for its decisions and reasoning. |
| [LIVING_POOL_PLAN.md](LIVING_POOL_PLAN.md) | Living-pool rendering plan; the pool exists in `src/pool/`. |
| [SOL_IMPLEMENTATION.md](SOL_IMPLEMENTATION.md) | Ledger of the slices delivered against the archived SOL review (2026-11-18). |
| [tutor/README.md](tutor/README.md) | The 2026-11-17 plan set for the dynamic tutor; plans, not status, and much has been built since. |

## History

| Document | What it is |
| --- | --- |
| `HANDOFF.md` | The current handoff between agent sessions, if one is open. None is; the last is [archived](archive/HANDOFF-2026-12-06.md). |
| [CHANGELOG.md](CHANGELOG.md) | Dated delivery notes, newest first. |
| [archive/SOL_OPINION.md](archive/SOL_OPINION.md) | The 2026-11-18 product review and roadmap. |
| [archive/PLAN.md](archive/PLAN.md) | The original Autumn Leaves tutor roadmap (superseded). |
| [archive/todo.md](archive/todo.md) | The owner's original wish list; triaged in `BACKLOG.md`. |

## Where new writing goes

- **Delivered work:** a dated entry at the top of `CHANGELOG.md`, and a status change in
  `CURRENT_STATE.md` if a feature's status changed.
- **A new design brief:** `docs/<TOPIC>_PLAN.md`, listed under Plans above. Move it to `archive/`
  when it is superseded.
- **A handoff between agent sessions:** `docs/HANDOFF.md`, one tracked file that each handoff
  replaces. When the work ships, fold what matters into the changelog and current state and delete
  the handoff's content.
- **A wish or idea:** `BACKLOG.md`.
