# Meetings & Communication Module — Setup Guide

Real-time audio/video meetings inside ChurchOS, powered by **LiveKit** (SFU-based WebRTC, the same infrastructure behind many production video products).

## What's included

| Area | Detail |
|---|---|
| Dashboard | Happening now / Upcoming / My invitations / Past, quick-join by ID or link |
| Scheduling | Title, description, agenda, 9 meeting categories (department, ministry, leadership, church-wide, committee, one-on-one, prayer, Bible study, special), department/ministry scoping, participant picker from the membership database, waiting room, access code, recording permission, guest access, recurrence label |
| Conferencing | Real two-way audio/video (WebRTC via LiveKit SFU), mute/camera controls, screen share, participant list, raise hand, gallery/speaker views, active-speaker highlight, connection-quality indicator, host end-for-all |
| In-meeting chat | Instant via the LiveKit data channel + persisted to the DB (history survives the call); host announcements |
| Waiting room | Non-hosts land in "waiting" (no media token until admitted); host admits with one click |
| Invitations | In-app notifications (bell) + SMTP email delivery (uses the Integrations SMTP settings) |
| Attendance | Join/leave timestamps per participant, host attendance report |
| Recording | Start/stop markers with consent chat notice. ⚠️ **File storage requires LiveKit Egress** — until configured, recordings are honestly marked "No file (egress not configured)" |
| RBAC | Fully wired into the existing access-control module (matrix levels 0–4) + backend enforcement on every route |

## 1. Configure LiveKit Cloud (required for calls)

The module is provider-abstracted behind `src/server/services/meetings.ts` (`liveKitConfig()`). LiveKit Cloud is the recommended deployment: it runs the same open-source LiveKit server, is managed/reliable, and has a free tier. Without config, scheduling still works but joining returns an honest "not configured" message.

### LiveKit Cloud (recommended)
1. Create an account at [cloud.livekit.io](https://cloud.livekit.io) and create a project.
2. Copy the **WebSocket URL**, **API Key** and **API Secret** from Project Settings → Keys.
3. Add to `.env`:
   ```
   LIVEKIT_URL="wss://your-project.livekit.cloud"
   LIVEKIT_API_KEY="APIxxxxxxxxxxxx"
   LIVEKIT_API_SECRET="xxxxxxxxxxxxxxxxxxxxxxxx"
   ```
   `https://` URLs are accepted too and normalized to `wss://`.
4. Restart the dev server.

### Optional: local LiveKit server (offline development only)
Not recommended for normal use — a stopped local server surfaces as
`could not establish signal connection: Failed to fetch` in the meeting room.
1. Run the LiveKit server (Docker):
   ```
   docker run --rm -p 7880:7880 -p 7881:7881 -p 50000-50200:50000-50200/udp \
     -e LIVEKIT_KEYS="@root: devkey_secret_1234567890abcdef" \
     livekit/livekit-server --dev
   ```
2. Add to `.env`:
   ```
   LIVEKIT_URL="ws://localhost:7880"
   LIVEKIT_API_KEY="devkey"
   LIVEKIT_API_SECRET="devkey_secret_1234567890abcdef"
   ```
3. For production, always use a TLS cloud/LiveKit endpoint (`wss://`).

### Recording storage (optional)
Recordings need [LiveKit Egress](https://docs.livekit.io/home/server/egress.md) (room composite → MP4 to S3/local). Until configured, the UI states recordings have no downloadable file — nothing is faked.

## 2. Access control

New module key `meetings` in Administration → Roles & permissions:

| Level | Unlocks |
|---|---|
| OFF | Module hidden |
| READ (1) | View + join authorized meetings |
| CREATE (3) | + schedule meetings (subject to category rules below) |
| DELETE (4) | + meeting policies, church-wide meetings, system-wide activity |

Category rules (enforced in `services/meetings.ts`, not just the UI):
- **Church-wide** → meeting administrators only (`meetings.admin`, matrix DELETE rung).
- **Department / Ministry** → the group's leader (HOD), people-editors, or admins; the group must be selected.
- **Private / Committee / One-on-one / Prayer / Bible study / Special** → anyone with `meetings.create`.

Joining rules: church-wide = any active member; group = members of that group or invitees; private = invitees only (unauthorized users get a 404 — private meetings are not revealed to exist).

## 3. Invitations & notifications

- In-app: bell notifications (invite, reschedule, cancel, waiting-room admission).
- Email: sent through the existing SMTP integration (Administration → Integrations). If SMTP is off, invites are in-app only — nothing silently fails.
- Guests: meetings with **Guest access** enabled accept outside participants through a shareable link. The scheduler generates `https://<host>/join/<meetingId>` (shown with a copy/open action in the scheduler toast and the meeting detail dialog); the public guest page is church-branded (org name + logo) and asks for a name, plus the access code when one is set.
  - Public endpoints: `GET /meetings/:id/guest-info` (branded meeting card), `POST /meetings/:id/guest-token` (join), `GET /meetings/:id/guest-status/:participantId` (waiting-room admission polling).
  - Waiting-room meetings hold the guest on a live "waiting for the host" screen; the host admits from the meeting detail dialog (or in-room participant panel) and the guest joins automatically.
  - In-room chat for guests rides the LiveKit data channel only (no persisted history — guests have no session).

## 4. Architecture

```
src/server/services/meetings.ts      # provider abstraction + all business rules
src/server/api/routes/meetings.ts    # REST endpoints
src/components/app/meetings/meeting-room.tsx  # LiveKit room (full-screen overlay)
src/components/app/modules/meetings-module.tsx # dashboard/scheduler/detail
mini-services/chat-service/          # (future) meeting socket events reuse this pattern
```

Models: `Meeting`, `MeetingParticipant`, `MeetingChatMessage`, `MeetingRecording` — all org-scoped (`orgId` on every row and query). Meetings never expose another tenant's data.

Recording files (when Egress is configured) follow the existing `FileRecord` convention (`ownerType: "meeting"`).

## 5. Environment variables

| Variable | Required | Purpose |
|---|---|---|
| `LIVEKIT_URL` | yes (for calls) | WebSocket URL of the LiveKit server |
| `LIVEKIT_API_KEY` | yes | API key |
| `LIVEKIT_API_SECRET` | yes | API secret |
| `LIVEKIT_EGRESS_URL` | no | Egress service URL for recording files |
