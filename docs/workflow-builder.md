# Workflow builder

Workflows → **Automation builder** sits alongside the five fixed templates.
It lets `workflows.manage` staff create custom automations without a schema
migration.

## Pieces

- **Triggers:** a person is added, a person reaches a stage, a birthday is
  coming up, or no attendance for N weeks.
- **Conditions:** optional stage and group narrowing on top of the trigger.
- **Steps (up to 12):** send email, send SMS, create a follow-up task, add a
  tag, or notify staff. Message bodies support `{{firstName}}` and `{{church}}`.
- **Delays:** each step can be deferred by minutes; due steps are executed by
  the next tick (queued in the org's `workflow:pending` setting).
- **Schedules:** manual only, hourly, or daily. Scheduled definitions run on
  the tick; a per-day dedupe key prevents double-firing for the same person.
- **Versions:** every save keeps the previous definition (last 8), with a
  Restore control in the list.

## Safety

- Email and SMS steps still check the person's per-channel consent, and the
  whole run is suppressed for deceased people and `do_not_contact` people
  (same rules as the built-in templates).
- Every write is audited; dry runs create no records and send nothing.
- Definitions, runs, dedupe keys and pending actions are all org-scoped by
  `ServerSetting` key.

## Scheduling the tick

- In-app: **Run due automations** (tenant-scoped, `workflows.manage`).
- Server: set `CRON_SECRET` in `.env` and call
  `GET /api/cron/workflows-tick` with `Authorization: Bearer <CRON_SECRET>`
  from Vercel Cron or any external scheduler. The endpoint fails closed when
  the secret is not configured.
