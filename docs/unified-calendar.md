# Unified calendar

A read-only **Calendar** module in the Overview group shows services/events,
meetings and serving assignments in one month grid or 14-day agenda.

## Access

- `calendar` is a new module-matrix row. It deliberately grants **no flat
  permissions** — its level is inherited from the highest of Events, Meetings
  and Volunteers when a role has no explicit row (existing matrices are
  backfilled in `moduleAccessForRoles`). Turning Calendar on can never widen
  what someone may *write*.
- Each source is gated again server-side by its own module permission, so the
  agenda cannot reveal records a viewer couldn't open elsewhere.

## Views

- **Month** — Sunday-first grid with up to three coloured entries per day,
  source filter chips (Service/event, Meeting, Serving), and a *My calendar*
  toggle for items the viewer hosts, is invited to, or is assigned to.
- **Agenda** — a 14-day list grouped by day with times, subtitles and a "Mine"
  badge.
- Clicking an entry navigates to its source module. Today / previous / next
  controls move the window; the window is capped at 92 days server-side.

## Visibility rules

- Events: active/scheduled events in the date range.
- Meetings: the same filter as the Meetings dashboard — church-wide, hosted by
  the viewer, a participant, or in one of their groups. No private meeting
  leaks into the calendar.
- Serving: coordinators (`schedule.view`) see the whole rota; everyone else
  sees only their own assignments.
- The payload contains only id/title/time/subtitle/module — no attendee,
  donor, care or financial data.

The existing subscribable `.ics` feed (`/calendar/feed.ics?token=…`) is
unchanged and remains available under Administration → Integrations.
