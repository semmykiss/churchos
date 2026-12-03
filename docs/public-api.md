# Public API & webhooks

Administration → **Developers** manages keys and webhook subscriptions. No
database migration is needed — keys, subscriptions and delivery logs are
org-scoped `ServerSetting` rows.

## REST API

Base URL: `/api/public/v1`. Authenticate with
`Authorization: Bearer chms_live_…`. There is no browser session on these
routes; the key determines the tenant and its allowed scopes.

| Endpoint | Scope | Notes |
|---|---|---|
| `GET /people` | `people:read` | Active people; `limit` (≤100) and `offset` |
| `GET /groups` | `groups:read` | Non-confidential, non-deleted groups |
| `GET /events` | `events:read` | Upcoming, non-cancelled events |
| `GET /documents` | `documents:read` | Published, public-access, clean scans |
| `GET /giving/donations` | `giving:read` | Non-failed, non-reversed gifts |

Keys are displayed once at creation and stored only as SHA-256 hashes; last
used time is stamped on each call, and revoking invalidates the token
immediately. Every key create/revoke is audited.

## Webhooks

Subscribe an HTTPS endpoint to `person.created`, `donation.created` or
`event.registration.created`. Each POST carries:

- `x-churchos-event`: the event name
- `x-churchos-signature`: `sha256=<HMAC-SHA256(raw body, signing secret)>`
- JSON body: `{ id, type, createdAt, data }`

The signing secret is shown once at creation. Deliveries are logged with
attempt counts and errors; failures are retried (up to 5 attempts) by the
`GET /api/cron/workflows-tick` seam, which also processes due workflows.
Use a constant-time comparison when verifying the signature.
