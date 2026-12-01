# Task 13 — Six-feature growth build (PWA/push, data health, .ics, cascade+credits, offline kiosk, backup)

Agent: six-features · Date: session 13 · Verified by `scripts/verify-new-features.ts` — **43/43 assertions pass**.

## What shipped

### 1. PWA manifest + Web Push
- `public/manifest.webmanifest` (standalone, portrait, maskable icons) + `public/sw.js` (push handler → `showNotification`, notificationclick focuses/navigates).
- Icons generated from `public/logo.svg` by `scripts/generate-pwa-icons.ts` (sharp; librsvg-safe: `<style>` classes inlined, nested `<svg>` root unwrapped): pwa-192/512, maskable-192/512, apple-touch-icon.
- `src/app/layout.tsx`: `manifest`, `appleWebApp`, icons + `viewport` export (themeColor `#1c1917`, viewportFit cover).
- Backend `src/server/services/push.ts`: VAPID keys lazily generated once → `ServerSetting`; `saveSubscription`/`deleteSubscription` (own devices only); `pushToUsers` best-effort with 404/410 endpoint pruning; `sendTestPush`.
- `notifications.ts pushNotifications()` now also fires `pushToUsers` fire-and-forget — every bell event (chat, volunteers, care) becomes an OS banner.
- Frontend: `src/components/app/pwa/push.ts` (subscribe/unsubscribe/state lib), `install-button.tsx` (`beforeinstallprompt` capture; renders nothing when unavailable) in the shell header; portal Preferences gained **Device notifications** switch.
- Routes (`routes/push.ts`): `GET push/public-key`, `POST/DELETE push/subscriptions`, `POST push/test` (all session-auth).

### 2. Data health report
- `src/server/services/data-health.ts`: org-wide duplicate sweep (exact email case-insensitive, phone via phoneE164-else-digits, full-name collisions + transposed first/last), missing-contact counts (no email/phone/both, unparseable phone), **birthdays this week** (month/day window incl. Dec→Jan wrap; `birthdateYearKnown=false` → age null), **anniversaries this week** with spouse names via PersonRelationship type spouse. Alive filter matches resolveAudience.
- Route `GET reports/data-health` (reports.view).
- `src/components/app/reports/data-health-tab.tsx` (modeled on BoardReportsTab): 4 StatCards, duplicate-group cards, missing-contact panel, birthday/anniversary tables with **Copy numbers** (WhatsApp-feed ready) + CSV export. Wired as the "Data health" tab in reports-module.

### 3. Calendar sync (.ics)
- `src/server/services/calendar.ts`: hand-rolled RFC 5545 (no new dep) — VCALENDAR/VEVENT, UTC `YYYYMMDDTHHMMSSZ` timestamps, text escaping (`\ ; ,` newline), 75-octet UTF-8-safe line folding, CRLF, STATUS CONFIRMED/CANCELLED, DTEND fallback +90min. Feed token on `Organization.settings.calendarFeedToken` (lazy-generate; regenerate revokes). Window −60d/+400d, ≤1000 events.
- Routes (`routes/calendar.ts`): `GET calendar/feed.ics` (**isPublic** + `?token=`), `GET calendar/event/:id` (`.ics` suffix part of the id segment — router `:param` matching is whole-segment), `GET calendar/feed-info`, `POST calendar/feed/regenerate` (events.manage, audited).
- Events module UI: "Calendar feed" PageHeader button → dialog (copyable URL + regenerate AlertDialog); "Add to calendar (.ics)" beside Download Excel in the detail dialog.

### 4. Comms cascade + SMS credits + delivery reports
- `src/server/services/sms-credits.ts`: append-only `SmsCreditLedger` (balanceAfter stamped per row, $transaction-serialized); `smsSegments` (GSM-7 160/153, UCS-2 70/67, ext chars ×2); `grantCredits` (audited), `creditsOverview`, `spendCredits`, `assertCanManageCredits` (comms.sms.send), `ensureSeedCredits` (500-credit welcome grant, idempotent).
- `comms.ts` cascade: `resolveCascadeAudience` — union audience, per-person ordered candidates (preferredChannel first, then WhatsApp→SMS→Email; WhatsApp needs opted-in WhatsAppContact, SMS/Email need opted-in CommunicationPreference; DNC filtered). `createMessage` accepts channel **cascade** (perm: ≥1 channel send perm), pre-stamps planned first channel per recipient, returns `byFirstChannel` + `creditsEstimate`. `sendCascadeMessage`: per-recipient walk — WhatsApp via `activeAccountFor`+`sendOutbound` free-text **only inside the 24h window** (recorded skip otherwise, message row written to WhatsAppMessage with metaJson cascade pointer); SMS credit-gated (`insufficient_credits` skip when balance < segments; spend on attempt); Email last. Every skip recorded in `MessageRecipient.attempts` JSON — never silent. `byChannel` breakdown via messageStats groupBy.
- `MessageRecipient` += `channel` (used), `attempts` (trail). DTO/type updates in types.ts (`MessageRecipientDTO`, `SmsCreditsDTO`, extended `MessageDTO`).
- UI: Messages tab gained the **credits strip** (balance, low-warning, Top-up dialog, audited); channel radio gained **Smart cascade** (violet, perm-gated) with explainer; preview rail shows per-channel mix + SMS credits estimate (replacing the hardcoded $0.01); message rows show `via WhatsApp 3/3 · SMS 35/35` breakdown; recipient rows show the channel badge + expandable attempts timeline (friendly skip labels). Portal Preferences gained **Reach me first on** select (`POST portal/me/preferred-channel`, audited).

### 5. Offline-tolerant check-in kiosk
- Schema: `AttendanceRecord.clientRef` + `@@unique([orgId, clientRef])`.
- `checkin.ts`: `kioskCheckin` accepts `clientRefs:{childId:ref}` — replay by clientRef returns the ORIGINAL record (same pickup code + checkedInAt) before any other logic; new check-ins stamp clientRef. `kioskCheckout` accepts `clientRef` — replay returns original `{ok, child:{name, checkedOutAt}}` (was 404); successful checkout stamps it.
- `src/lib/offline-queue.ts` (frontend): localStorage `chms:kiosk-queue-v1`, `crypto.randomUUID()` refs, `enqueueOffline`, `isNetworkError` (TypeError only — 4xx NEVER queued), `flushQueue` (in-order; network error stops and keeps the rest; 4xx drops that item with the error surfaced), subscribe for React.
- KioskView: online/offline **events only** (documents-module precedent), amber/red banner with "N queued · Sync now", auto-flush on `online` + 10s retry interval; check-in flow shows a "Queued offline" slip (codes are server-issued, host confirms); checkout queues with the code re-validated server-side at sync.

### 6. Tenant export/backup
- Schema: `BackupRecord` (orgId, kind manual|weekly, format json|xlsx, sizeBytes, path, tableCounts, createdBy).
- `src/server/services/backup.ts`: ~37 org-scoped tables (incl. auditLog); `householdMember`/`personTag` scoped via parent (no orgId column); **users fetched through memberships only, passwordHash stripped at the select**. JSON snapshot (versioned envelope) + XLSX via exceljs (Summary sheet + one sheet/table, 20k row cap). Files under `backup/<orgId>/` (gitignored); DB stores forward-slash relative paths; downloads re-verify against traversal + org scope. `ensureWeeklyBackups` — lazy (no cron), ACTIVE orgs missing a weekly backup in 7d, batch of 3, wired into `partnerOverview()` + both overview endpoints; failures never break the console.
- Routes: admin `GET/POST admin/backups`, `GET admin/backups/:id/download` (admin.manage for run/download); partner `GET partner/backups/overview`, `GET/POST partner/tenants/:id/backups`, `GET …/:backupId/download` (partner principal + CSRF).
- UI: admin-module new **Data & backup** tab (`src/components/app/admin/backup-tab.tsx` — Export JSON/Excel, history table with download, sensitive-data notice); partner console new **Backups** tab (`partner-backups.tsx` — tenants × latest backup, age badge red ≥7d, Snapshot/Excel run-now, download; `partner-root.tsx` TABS entry).

## Schema changes (one `db:push`, applied)
`ServerSetting`, `PushSubscription`, `SmsCreditLedger`, `BackupRecord` (new); `AttendanceRecord.clientRef` + unique; `MessageRecipient.channel` + `attempts`; `Message.channel` comment → email|sms|cascade. **`bun run db:generate` was run** (Windows note: the dev server locks `query_engine-windows.dll.node` — stop the server before regenerating, EPERM otherwise).

## New dependency
`web-push` + `@types/web-push` (server-side only).

## Verification (all against live dev server)
`bun scripts/verify-new-features.ts` → **43/43**: ics content-type + VEVENTs + no double-Z timestamps + token revocation; data-health shape; manifest/sw/push-key/subscription lifecycle; cascade send on real data (38 recipients → `{"email":3,"sms":35}`, 35 credits spent, ledger balance exact, attempts trail); kiosk clientRef replay (identical pickup code + timestamp) + idempotent checkout replay; JSON (2.9 MB) + XLSX snapshots, download round-trip, partner overview/run-now/download, partner session rejected on church endpoints.

## Quality gates
- `bunx tsc --noEmit` → **0 errors in every file touched this session** (project-wide pre-existing errors remain in untouched files: scripts/, examples/, mini-services/, assets.ts, people-import.ts, stripe-provider.ts, partner-licenses.tsx, etc. — the build runs with typescript.ignoreBuildErrors).
- `bun run lint` → **0 errors, 6 warnings** — all warnings pre-existing (react-hook-form watch / React Compiler notes in documents/, crm/, scripts/); the one new-file error (empty interface) was fixed to a type alias.

## Notes for next agents
- Router `:param` segments match WHOLE segments — a pattern like `:id.ics` does not work; put the suffix in the segment and strip it (`routes/calendar.ts`).
- `web-push` types export `RequestOptions` (not `Options`); `sendNotification` rejects on 404/410 with `statusCode` — prune on those only.
- Offline queue contract: 4xx responses are NEVER offline — queue only `TypeError` from fetch.
- Partner API calls need `x-requested-by: churchos-api` + Origin header (CSRF) even for scripts.
- SMS credits are org-scoped and append-only; there is no negative balance — spend is pre-checked per attempt and recorded as a skip when short.
