import { randomBytes, randomUUID } from "crypto";
import { db } from "@/server/db";
import { can, moduleLevel, type SessionUser } from "@/server/permissions";
import { ApiError, badRequest, forbidden, notFound, safeEqual } from "@/server/http";
import { audit } from "@/server/audit";
import { pushNotifications } from "@/server/services/notifications";
import { deliverEmail, emailActive } from "@/server/services/integrations";
import { resolveOrgLogoUrl } from "@/server/services/documents";
import { j } from "@/server/audit";

/**
 * Meetings service (backend only) — LiveKit-powered audio/video conferencing.
 *
 * Provider abstraction: the ONLY file touching LiveKit. Credentials come from
 * env (LIVEKIT_URL / LIVEKIT_API_KEY / LIVEKIT_API_SECRET — LiveKit Cloud or a
 * self-hosted server). When unconfigured, every join attempt returns an honest
 * 503 with setup instructions — never a simulated meeting.
 *
 * Access model:
 *  - church_wide  → any active member with meetings.view
 *  - group        → members of that department/ministry group, invitees, host
 *  - private      → invitees + host only (meetings.admin cannot peer in)
 *  - Host = creator. Hosts always see and control their meetings.
 *  - Waiting room (optional): non-hosts land in "waiting" until admitted —
 *    no LiveKit token is issued before admission.
 */

export const MEETING_CATEGORIES = [
  "department", "ministry", "leadership", "church_wide", "committee",
  "one_on_one", "prayer", "bible_study", "special",
] as const;
export type MeetingCategory = (typeof MEETING_CATEGORIES)[number];

const LIVEKIT_ROOM_PREFIX = "chms-mtg-";

export interface LiveKitConfig {
  url: string;
  apiKey: string;
  apiSecret: string;
}

export function liveKitConfig(): LiveKitConfig | null {
  let url = process.env.LIVEKIT_URL?.trim();
  const apiKey = process.env.LIVEKIT_API_KEY?.trim();
  const apiSecret = process.env.LIVEKIT_API_SECRET?.trim();
  if (!url || !apiKey || !apiSecret) return null;
  // Accept the URL exactly as LiveKit Cloud shows it, plus common https/http
  // paste variants (the browser SDK needs a ws:// or wss:// URL).
  if (url.startsWith("https://")) url = `wss://${url.slice("https://".length)}`;
  else if (url.startsWith("http://")) url = `ws://${url.slice("http://".length)}`;
  else if (!/^wss?:\/\//i.test(url)) url = `wss://${url}`;
  return { url, apiKey, apiSecret };
}

export function providerHealth(): { configured: boolean; url?: string } {
  const cfg = liveKitConfig();
  return cfg ? { configured: true, url: cfg.url } : { configured: false };
}

function requireLiveKit(): LiveKitConfig {
  const cfg = liveKitConfig();
  if (!cfg) {
    throw new ApiError(
      503,
      "provider_unconfigured",
      "Video conferencing is not configured yet. Set LIVEKIT_URL, LIVEKIT_API_KEY and LIVEKIT_API_SECRET in the environment (LiveKit Cloud or a self-hosted server) — see docs/meetings-module.md.",
    );
  }
  return cfg;
}

export type MeetingAccessType = "private" | "group" | "church_wide";

function accessTypeForCategory(category: MeetingCategory): MeetingAccessType {
  if (category === "church_wide") return "church_wide";
  if (category === "department" || category === "ministry") return "group";
  return "private";
}

export interface MeetingRow {
  id: string;
  title: string;
  description: string | null;
  agenda: string | null;
  category: string;
  accessType: string;
  groupId: string | null;
  groupName: string | null;
  scheduledAt: string;
  durationMins: number;
  status: string;
  waitingRoom: boolean;
  recordingEnabled: boolean;
  guestAccess: boolean;
  /** Public path external guests use to join (null unless guest access is on). */
  guestJoinPath: string | null;
  recurrence: string | null;
  hostName: string | null;
  isHost: boolean;
  myStatus: string | null;
  participantCount: number;
}

function serializeMeeting(
  m: {
    id: string; title: string; description: string | null; agenda: string | null;
    category: string; accessType: string; groupId: string | null; scheduledAt: Date;
    durationMins: number; status: string; waitingRoom: boolean; recordingEnabled: boolean;
    guestAccess: boolean; recurrence: string | null; createdByName: string | null;
    createdByMembershipId: string | null;
    participants: { role: string; status: string; userId: string | null }[];
  },
  user: SessionUser,
  groupName: string | null,
): MeetingRow {
  const mine = m.participants.find((p) => p.userId === user.userId);
  return {
    id: m.id,
    title: m.title,
    description: m.description,
    agenda: m.agenda,
    category: m.category,
    accessType: m.accessType,
    groupId: m.groupId,
    groupName,
    scheduledAt: m.scheduledAt.toISOString(),
    durationMins: m.durationMins,
    status: m.status,
    waitingRoom: m.waitingRoom,
    recordingEnabled: m.recordingEnabled,
    guestAccess: m.guestAccess,
    guestJoinPath: m.guestAccess ? `/join/${m.id}` : null,
    recurrence: m.recurrence,
    hostName: m.createdByName,
    isHost: m.createdByMembershipId === user.membershipId,
    myStatus: mine?.status ?? null,
    participantCount: m.participants.filter((p) => ["joined", "admitted"].includes(p.status)).length,
  };
}

export interface CreateMeetingInput {
  title: string;
  description?: string;
  agenda?: string;
  category: MeetingCategory;
  groupId?: string | null;
  scheduledAt: string;
  durationMins?: number;
  waitingRoom?: boolean;
  password?: string | null;
  recordingEnabled?: boolean;
  guestAccess?: boolean;
  recurrence?: string | null;
  participantPersonIds?: string[];
  participantEmails?: string[];
}

async function groupNameOf(orgId: string, groupId: string | null): Promise<string | null> {
  if (!groupId) return null;
  const g = await db.group.findFirst({ where: { id: groupId, orgId, deletedAt: null }, select: { name: true } });
  return g?.name ?? null;
}

/** Batch group-name resolution for list rows (groupId is a loose scalar ref). */
async function groupNamesFor(orgId: string, groupIds: (string | null)[]): Promise<Map<string, string>> {
  const ids = [...new Set(groupIds.filter((v): v is string => !!v))];
  if (!ids.length) return new Map();
  const groups = await db.group.findMany({ where: { orgId, id: { in: ids } }, select: { id: true, name: true } });
  return new Map(groups.map((g) => [g.id, g.name]));
}

async function isGroupLeaderOrMember(user: SessionUser, groupId: string): Promise<"leader" | "member" | null> {
  if (!user.personId) return null;
  const membership = await db.groupMember.findFirst({
    where: { groupId, personId: user.personId, status: "active" },
    select: { role: true },
  });
  if (!membership) return null;
  return membership.role === "leader" ? "leader" : "member";
}

/** Resolve display names for participants whose denormalized `name` is missing. */
async function participantNameMap(
  orgId: string,
  participants: { personId: string | null }[],
): Promise<Map<string, string>> {
  const ids = [...new Set(participants.map((p) => p.personId).filter((id): id is string => !!id))];
  if (!ids.length) return new Map();
  const people = await db.person.findMany({
    where: { orgId, id: { in: ids } },
    select: { id: true, firstName: true, lastName: true },
  });
  return new Map(people.map((p) => [p.id, `${p.firstName} ${p.lastName}`.trim()]));
}

/** A meeting shouldn't stay "live" forever if the host never pressed End. */
const MEETING_GRACE_MS = 60 * 60_000; // 60 minutes after the scheduled end

function scheduledEnd(m: { scheduledAt: Date; durationMins: number }): Date {
  return new Date(m.scheduledAt.getTime() + m.durationMins * 60_000);
}

/**
 * Auto-complete meetings whose scheduled window (plus grace) has passed.
 * Called on every list so stale "Happening now" rows heal themselves.
 */
export async function sweepStaleMeetings(orgId: string): Promise<number> {
  const now = Date.now();
  const candidates = await db.meeting.findMany({
    where: { orgId, status: { in: ["scheduled", "ongoing"] } },
    select: { id: true, scheduledAt: true, durationMins: true },
  });
  const stale = candidates.filter((m) => scheduledEnd(m).getTime() + MEETING_GRACE_MS < now);
  if (!stale.length) return 0;

  for (const m of stale) {
    await db.meeting.update({
      where: { id: m.id },
      data: { status: "completed", endedAt: scheduledEnd(m) },
    });
  }
  const ids = stale.map((m) => m.id);
  await db.meetingParticipant.updateMany({
    where: { meetingId: { in: ids }, status: { in: ["joined", "admitted", "waiting"] } },
    data: { status: "left", leftAt: new Date() },
  });
  await db.meetingRecording.updateMany({
    where: { meetingId: { in: ids }, status: "recording" },
    data: { status: "unavailable", endedAt: new Date() },
  });
  return stale.length;
}

/** Can the user create meetings of this category for this group? */
function assertCanCreate(user: SessionUser, category: MeetingCategory, groupId: string | null, groupRole: "leader" | "member" | null) {
  if (!can(user, "meetings.create")) {
    throw forbidden("Your role does not include meeting scheduling (needs the Meetings module at CREATE level).");
  }
  if (category === "church_wide" && !can(user, "meetings.admin")) {
    throw forbidden("Church-wide meetings can only be created by meeting administrators.");
  }
  if ((category === "department" || category === "ministry") && !groupId) {
    throw badRequest("Department and ministry meetings must be linked to a department/ministry group.");
  }
  if (groupId && (category === "department" || category === "ministry")) {
    // HODs (group leaders) + meeting admins may create for their group.
    if (groupRole !== "leader" && !can(user, "meetings.admin") && !can(user, "people.edit")) {
      throw forbidden("Only the department/ministry leader (HOD) or an administrator can schedule meetings for this group.");
    }
  }
}

export async function createMeeting(user: SessionUser, input: CreateMeetingInput, meta: { ip?: string; userAgent?: string }) {
  if (moduleLevel(user, "meetings") < 1) throw forbidden("The Meetings module is not enabled for your role.");
  const title = input.title?.trim();
  if (!title) throw badRequest("Meeting title is required.");
  const category = (MEETING_CATEGORIES as readonly string[]).includes(input.category)
    ? (input.category as MeetingCategory)
    : "special";
  const accessType = accessTypeForCategory(category);
  const scheduledAt = new Date(input.scheduledAt);
  if (Number.isNaN(scheduledAt.getTime())) throw badRequest("A valid start date/time is required.");
  const durationMins = Math.max(5, Math.min(600, Math.floor(Number(input.durationMins ?? 30)) || 30));
  const groupId = input.groupId?.trim() || null;

  const groupRole = groupId ? await isGroupLeaderOrMember(user, groupId) : null;
  assertCanCreate(user, category, groupId, groupRole);
  if (groupId) {
    const g = await db.group.findFirst({ where: { id: groupId, orgId: user.orgId, deletedAt: null }, select: { id: true } });
    if (!g) throw notFound("Department/ministry group not found.");
  }

  const meeting = await db.meeting.create({
    data: {
      orgId: user.orgId,
      createdByMembershipId: user.membershipId,
      title,
      description: input.description?.trim() || null,
      agenda: input.agenda?.trim() || null,
      category,
      accessType,
      groupId,
      scheduledAt,
      durationMins,
      waitingRoom: input.waitingRoom === true,
      password: input.password?.trim() || null,
      recordingEnabled: input.recordingEnabled === true,
      guestAccess: input.guestAccess === true,
      recurrence: input.recurrence && ["none", "daily", "weekly", "monthly"].includes(input.recurrence) ? input.recurrence : null,
      createdByName: user.name,
    },
  });

  // host participant
  await db.meetingParticipant.create({
    data: { orgId: user.orgId, meetingId: meeting.id, personId: user.personId, userId: user.userId, name: user.name, role: "host", status: "invited" },
  });

  // invited members — resolve userIds through memberships (person → user)
  const personIds = (input.participantPersonIds ?? []).filter((id) => id && id !== user.personId);
  let invitedUsers = 0;
  let emailed = 0;
  if (personIds.length) {
    const persons = await db.person.findMany({
      where: { id: { in: personIds }, orgId: user.orgId, deletedAt: null },
      select: { id: true, firstName: true, lastName: true, email: true, memberships: { select: { userId: true } } },
    });
    for (const p of persons) {
      await db.meetingParticipant.create({
        data: { orgId: user.orgId, meetingId: meeting.id, personId: p.id, userId: p.memberships[0]?.userId ?? null, name: `${p.firstName} ${p.lastName}`.trim(), role: "participant", status: "invited" },
      });
      invitedUsers++;
    }
    // notifications + email invites (SMTP integration is the delivery path)
    const userIds = persons.flatMap((p) => p.memberships.map((m) => m.userId));
    if (userIds.length) {
      await pushNotifications({
        orgId: user.orgId,
        userIds,
        module: "meetings",
        type: "meeting_invite",
        title: `Meeting invite: ${title}`,
        body: `${user.name} invited you to "${title}" on ${scheduledAt.toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short" })}.`,
        entityType: "meeting",
        entityId: meeting.id,
        linkModule: "meetings",
      });
    }
    if (await emailActive(user.orgId)) {
      for (const p of persons) {
        if (!p.email) continue;
        const res = await deliverEmail(
          user.orgId,
          p.email,
          `Meeting invite: ${title}`,
          `You are invited to "${title}"\nWhen: ${scheduledAt.toLocaleString("en-US", { dateStyle: "full", timeStyle: "short" })} (${durationMins} mins)\nInvited by: ${user.name}\nOpen ChurchOS → Meetings to join.`,
        );
        if (res.ok) emailed++;
      }
    }
  }
  // guest emails (explicit external invitations)
  const guestEmails = (input.participantEmails ?? []).filter((e) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e));
  if (guestEmails.length) {
    for (const email of guestEmails) {
      await db.meetingParticipant.create({
        data: { orgId: user.orgId, meetingId: meeting.id, email, name: email.split("@")[0], role: "participant", status: "invited" },
      });
      if (await emailActive(user.orgId)) {
        const res = await deliverEmail(user.orgId, email, `Meeting invite: ${title}`, `You are invited to "${title}" (guest access) on ${scheduledAt.toLocaleString("en-US")}.`);
        if (res.ok) emailed++;
      }
    }
  }

  await audit({
    orgId: user.orgId,
    actor: user,
    action: "meetings.created",
    entityType: "meeting",
    entityId: meeting.id,
    after: { title, category, accessType, groupId, scheduledAt: meeting.scheduledAt, invited: invitedUsers + guestEmails.length, emailed },
    ip: meta.ip,
    userAgent: meta.userAgent,
  });

  return {
    id: meeting.id,
    title: meeting.title,
    scheduledAt: meeting.scheduledAt,
    accessType,
    invited: invitedUsers + guestEmails.length,
    emailed,
    joinPath: `/meetings/${meeting.id}`,
  };
}

/** Visibility: host always; church_wide → everyone; group → member/invitee; private → invitee. */
async function loadVisibleMeeting(user: SessionUser, meetingId: string) {
  const meeting = await db.meeting.findFirst({
    where: { id: meetingId, orgId: user.orgId, status: { not: "cancelled" } },
    include: { participants: true },
  });
  if (!meeting) throw notFound("Meeting not found.");
  const isHost = meeting.createdByMembershipId === user.membershipId;
  const mine = meeting.participants.find((p) => p.userId === user.userId);
  if (isHost || mine || can(user, "meetings.admin")) return { meeting, isHost, mine: mine ?? null };
  if (meeting.accessType === "church_wide") return { meeting, isHost, mine: mine ?? null };
  if (meeting.accessType === "group" && meeting.groupId) {
    if (user.personId) {
      const gm = await db.groupMember.findFirst({
        where: { groupId: meeting.groupId, personId: user.personId, status: "active" },
        select: { id: true },
      });
      if (gm) return { meeting, isHost, mine: mine ?? null };
    }
  }
  // private / non-member → 404 (do not reveal private meetings exist)
  throw notFound("Meeting not found.");
}

export async function listMeetings(user: SessionUser) {
  // Self-heal meetings the host never ended (keeps "Happening now" honest).
  await sweepStaleMeetings(user.orgId);
  const now = new Date();
  const liveCutoff = new Date(now.getTime() + 15 * 60_000);
  const meetings = await db.meeting.findMany({
    where: {
      orgId: user.orgId,
      status: { in: ["scheduled", "ongoing"] },
      OR: [
        { accessType: "church_wide" },
        { createdByMembershipId: user.membershipId },
        { participants: { some: { userId: user.userId } } },
      ],
    },
    include: { participants: true },
    orderBy: { scheduledAt: "asc" },
    take: 200,
  });
  // group membership filter (Prisma can't express "my group membership" cleanly here)
  const myGroupIds = user.personId
    ? (await db.groupMember.findMany({ where: { personId: user.personId, status: "active" }, select: { groupId: true } })).map((g) => g.groupId)
    : [];
  const visible = meetings.filter((m) =>
    m.accessType === "church_wide" ||
    m.createdByMembershipId === user.membershipId ||
    m.participants.some((p) => p.userId === user.userId) ||
    (m.groupId && myGroupIds.includes(m.groupId)),
  );
  const groupNames = await groupNamesFor(user.orgId, visible.map((m) => m.groupId));
  const rows = visible.map((m) => serializeMeeting(m, user, groupNames.get(m.groupId ?? "") ?? null));

  const upcoming = rows.filter((m) => m.status === "scheduled" && new Date(m.scheduledAt) > liveCutoff);
  const live = rows.filter((m) => {
    if (m.status === "ongoing") return true;
    if (m.status !== "scheduled") return false;
    const start = new Date(m.scheduledAt).getTime();
    const end = start + m.durationMins * 60_000;
    return start <= liveCutoff.getTime() && end > now.getTime();
  });
  const mine = rows.filter((m) => m.isHost);
  const invited = rows.filter((m) => !m.isHost && m.myStatus === "invited");

  const past = await db.meeting.findMany({
    where: {
      orgId: user.orgId,
      status: { in: ["completed", "cancelled"] },
      OR: [
        { accessType: "church_wide" },
        { createdByMembershipId: user.membershipId },
        { participants: { some: { userId: user.userId } } },
      ],
    },
    include: { participants: true },
    orderBy: { scheduledAt: "desc" },
    take: 50,
  });
  const pastVisible = past.filter((m) =>
    m.accessType === "church_wide" ||
    m.createdByMembershipId === user.membershipId ||
    m.participants.some((p) => p.userId === user.userId) ||
    (m.groupId && myGroupIds.includes(m.groupId)),
  );

  return {
    live,
    upcoming,
    mine,
    invited,
    past: pastVisible.map((m) => serializeMeeting(m, user, groupNames.get(m.groupId ?? "") ?? null)),
    provider: providerHealth(),
  };
}

export async function getMeetingDetail(user: SessionUser, meetingId: string) {
  const { meeting, isHost } = await loadVisibleMeeting(user, meetingId);
  const groupName = await groupNameOf(user.orgId, meeting.groupId);
  const messages = await db.meetingChatMessage.findMany({
    where: { meetingId: meeting.id },
    orderBy: { createdAt: "asc" },
    take: 300,
  });
  const recordings = await db.meetingRecording.findMany({ where: { meetingId: meeting.id }, orderBy: { startedAt: "desc" } });
  const nameMap = await participantNameMap(user.orgId, meeting.participants);
  const participants = meeting.participants
    .filter((p) => p.status !== "declined" || isHost)
    .map((p) => ({
      id: p.id,
      name: p.name ?? (p.personId ? nameMap.get(p.personId) ?? null : null) ?? p.email ?? null,
      role: p.role,
      status: p.status,
      joinedAt: p.joinedAt?.toISOString() ?? null,
      leftAt: p.leftAt?.toISOString() ?? null,
      isMe: p.userId === user.userId,
    }));
  return {
    meeting: serializeMeeting({ ...meeting, participants: meeting.participants }, user, groupName),
    isHost,
    participants,
    messages: messages.map((m) => ({ id: m.id, senderName: m.senderName, kind: m.kind, body: m.body, createdAt: m.createdAt.toISOString(), mine: m.senderUserId === user.userId })),
    recordings: recordings.map((r) => ({ id: r.id, startedAt: r.startedAt.toISOString(), endedAt: r.endedAt?.toISOString() ?? null, status: r.status, fileUrl: r.fileUrl })),
    provider: providerHealth(),
  };
}

export async function updateMeeting(user: SessionUser, meetingId: string, input: Partial<CreateMeetingInput>, meta: { ip?: string; userAgent?: string }) {
  const { meeting, isHost } = await loadVisibleMeeting(user, meetingId);
  if (!isHost && !can(user, "meetings.admin")) throw forbidden("Only the host or an administrator can edit this meeting.");

  const data: Record<string, unknown> = {};
  if (input.title !== undefined) {
    const t = input.title.trim();
    if (!t) throw badRequest("Title cannot be empty.");
    data.title = t;
  }
  if (input.description !== undefined) data.description = input.description?.trim() || null;
  if (input.agenda !== undefined) data.agenda = input.agenda?.trim() || null;
  if (input.scheduledAt !== undefined) {
    const when = new Date(input.scheduledAt);
    if (Number.isNaN(when.getTime())) throw badRequest("A valid date/time is required.");
    data.scheduledAt = when;
  }
  if (input.durationMins !== undefined) data.durationMins = Math.max(5, Math.min(600, Math.floor(Number(input.durationMins)) || 30));
  if (input.waitingRoom !== undefined) data.waitingRoom = input.waitingRoom === true;
  // Guest access: enable-only via PATCH (turning it on opens the public
  // /join/<id> link for external invitees; disabling is a host-level action
  // covered by cancel/create — keeps the mid-meeting invite flow simple).
  if (input.guestAccess === true) data.guestAccess = true;
  if (input.password !== undefined) data.password = input.password?.trim() || null;
  if (input.recordingEnabled !== undefined) data.recordingEnabled = input.recordingEnabled === true;

  if (Object.keys(data).length === 0) throw badRequest("Nothing to update.");
  // Status guard: normally only scheduled meetings are editable, but while a
  // meeting is live we allow the single guestAccess flag so the host can open
  // the public /join/<id> link for mid-meeting external invites.
  const guestOnly = meeting.status === "ongoing" && Object.keys(data).length === 1 && data.guestAccess === true;
  if (meeting.status !== "scheduled" && !guestOnly) {
    throw badRequest("Only scheduled meetings can be edited. Cancel and create a new one instead.");
  }
  const updated = await db.meeting.update({ where: { id: meetingId }, data });

  // notify participants about the change (reschedule/update) — skipped for the
  // live guest-access toggle (no visible change for existing participants).
  const userIds = guestOnly ? [] : meeting.participants.filter((p) => p.userId && p.userId !== user.userId).map((p) => p.userId!);
  if (userIds.length) {
    await pushNotifications({
      orgId: user.orgId,
      userIds,
      module: "meetings",
      type: "meeting_updated",
      title: `Meeting updated: ${updated.title}`,
      body: input.scheduledAt !== undefined
        ? `Rescheduled to ${updated.scheduledAt.toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short" })}.`
        : `${user.name} updated the meeting details.`,
      entityType: "meeting",
      entityId: meeting.id,
      linkModule: "meetings",
    });
  }

  await audit({
    orgId: user.orgId,
    actor: user,
    action: "meetings.updated",
    entityType: "meeting",
    entityId: meetingId,
    before: { title: meeting.title, scheduledAt: meeting.scheduledAt },
    after: data,
    ip: meta.ip,
    userAgent: meta.userAgent,
  });
  return { ok: true };
}

export async function cancelMeeting(user: SessionUser, meetingId: string, meta: { ip?: string; userAgent?: string }) {
  const { meeting, isHost } = await loadVisibleMeeting(user, meetingId);
  if (!isHost && !can(user, "meetings.admin")) throw forbidden("Only the host or an administrator can cancel this meeting.");
  if (meeting.status !== "scheduled") throw badRequest("Only scheduled meetings can be cancelled.");
  await db.meeting.update({ where: { id: meetingId }, data: { status: "cancelled" } });
  const userIds = meeting.participants.filter((p) => p.userId && p.userId !== user.userId).map((p) => p.userId!);
  if (userIds.length) {
    await pushNotifications({
      orgId: user.orgId,
      userIds,
      module: "meetings",
      type: "meeting_cancelled",
      title: `Meeting cancelled: ${meeting.title}`,
      body: `${user.name} cancelled "${meeting.title}" scheduled for ${meeting.scheduledAt.toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short" })}.`,
      entityType: "meeting",
      entityId: meetingId,
      linkModule: "meetings",
    });
  }
  await audit({
    orgId: user.orgId,
    actor: user,
    action: "meetings.cancelled",
    entityType: "meeting",
    entityId: meetingId,
    ip: meta.ip,
    userAgent: meta.userAgent,
  });
  return { ok: true };
}

/** Join: authorization → waiting room → participant row. Token comes from the token endpoint. */
/** Permanently remove a meeting (host or meeting admin). Joins are rejected first. */
export async function deleteMeeting(user: SessionUser, meetingId: string, meta: { ip?: string; userAgent?: string }) {
  // loadVisibleMeeting hides cancelled meetings from joins, but a cancelled
  // meeting is exactly what a host most often wants to delete - so look it up
  // directly and never reveal it to anyone but the host or an admin.
  const meeting = await db.meeting.findFirst({
    where: { id: meetingId, orgId: user.orgId },
    include: { participants: true },
  });
  const isHost = meeting?.createdByMembershipId === user.membershipId;
  if (!meeting || (!isHost && !can(user, "meetings.admin"))) throw notFound("Meeting not found.");
  if (meeting.status === "ongoing") throw badRequest("End the meeting before deleting it.");
  // Participants, chat and recordings cascade with the meeting row.
  await db.meeting.delete({ where: { id: meetingId } });
  await audit({
    orgId: user.orgId,
    actor: user,
    action: "meetings.deleted",
    entityType: "meeting",
    entityId: meetingId,
    before: { title: meeting.title, scheduledAt: meeting.scheduledAt, status: meeting.status },
    ip: meta.ip,
    userAgent: meta.userAgent,
  });
  return { ok: true };
}

export async function joinMeeting(user: SessionUser, meetingId: string, input: { password?: string }, meta: { ip?: string; userAgent?: string }) {
  const { meeting, isHost, mine } = await loadVisibleMeeting(user, meetingId);
  if (meeting.status === "completed") throw badRequest("This meeting has already ended.");
  if (meeting.status === "cancelled") throw badRequest("This meeting was cancelled.");
  if (meeting.password && input.password?.trim() !== (meeting.password ?? "")) {
    throw badRequest("Incorrect meeting access code.");
  }
  if (mine && ["joined", "admitted"].includes(mine.status)) {
    return { ok: true, status: mine.status, waitingRoom: false };
  }

  if (isHost) {
    await db.meetingParticipant.updateMany({
      where: { id: mine?.id ?? "" },
      data: { status: "joined", joinedAt: mine?.joinedAt ?? new Date() },
    });
    if (meeting.status === "scheduled") {
      await db.meeting.update({ where: { id: meetingId }, data: { status: "ongoing" } });
    }
    return { ok: true, status: "joined", waitingRoom: false };
  }

  if (meeting.waitingRoom) {
    if (mine) {
      await db.meetingParticipant.update({
        where: { id: mine.id },
        data: { status: mine.status === "admitted" ? "admitted" : "waiting" },
      });
      if (mine.status === "admitted") return { ok: true, status: "admitted", waitingRoom: true };
      return { ok: true, status: "waiting", waitingRoom: true };
    }
    await db.meetingParticipant.create({
      data: { orgId: user.orgId, meetingId, personId: user.personId, userId: user.userId, role: "participant", status: "waiting" },
    });
    // notify the host
    const host = await db.meetingParticipant.findFirst({ where: { meetingId, role: "host" }, select: { userId: true } });
    if (host?.userId) {
      await pushNotifications({
        orgId: user.orgId,
        userIds: [host.userId],
        module: "meetings",
        type: "meeting_waiting",
        title: `${user.name} is waiting to join`,
        body: `"${meeting.title}" — admit them from the host controls.`,
        entityType: "meeting",
        entityId: meetingId,
        linkModule: "meetings",
      });
    }
    return { ok: true, status: "waiting", waitingRoom: true };
  }

  // no waiting room → straight in
  if (mine) {
    await db.meetingParticipant.update({ where: { id: mine.id }, data: { status: "joined", joinedAt: new Date() } });
  } else {
    await db.meetingParticipant.create({
      data: { orgId: user.orgId, meetingId, personId: user.personId, userId: user.userId, role: "participant", status: "joined", joinedAt: new Date() },
    });
  }
  if (meeting.status === "scheduled") {
    await db.meeting.update({ where: { id: meetingId }, data: { status: "ongoing" } });
  }
  return { ok: true, status: "joined", waitingRoom: false };
}

/** Issue the LiveKit join token (admission + meeting window enforced). */
export async function issueJoinToken(user: SessionUser, meetingId: string) {
  const cfg = requireLiveKit();
  const { meeting, isHost, mine } = await loadVisibleMeeting(user, meetingId);
  if (meeting.status === "completed" || meeting.status === "cancelled") throw badRequest("This meeting is not running.");
  const status = mine?.status ?? (isHost ? "host" : null);
  if (!isHost && status !== "joined" && status !== "admitted") {
    throw forbidden(meeting.waitingRoom ? "You are in the waiting room — the host must admit you first." : "Join the meeting first.");
  }
  const identity = user.userId;
  const sdk = await import("livekit-server-sdk");
  const sdkNs = sdk as unknown as { AccessToken?: unknown; default?: { AccessToken: unknown } };
  const AccessTokenCtor = (sdkNs.AccessToken ?? sdkNs.default?.AccessToken) as new (
    apiKey: string,
    apiSecret: string,
    opts: { identity: string; name?: string; ttl?: number; metadata?: string },
  ) => { addGrant: (grant: Record<string, unknown>) => void; toJwt: () => string | Promise<string> };
  const at = new AccessTokenCtor(cfg.apiKey, cfg.apiSecret, {
    identity,
    name: user.name,
    ttl: (meeting.durationMins + 60) * 60,
  });
  at.addGrant({
    room: `${LIVEKIT_ROOM_PREFIX}${meeting.id}`,
    roomJoin: true,
    canPublish: true,
    canSubscribe: true,
    canPublishData: true,
    roomAdmin: isHost,
  });
  // toJwt can surface as a promise through CJS/ESM interop — normalize it.
  const jwt = await Promise.resolve(at.toJwt()) as unknown as string;
  if (typeof jwt !== "string" || jwt.split(".").length !== 3) {
    throw new ApiError(503, "provider_broken", "LiveKit SDK returned an invalid token — check the server bundle configuration.");
  }
  return {
    token: jwt,
    url: cfg.url,
    roomName: `${LIVEKIT_ROOM_PREFIX}${meeting.id}`,
    identity,
    isHost,
    providerUrl: cfg.url,
  };
}

/** Build a guest LiveKit JWT for a meeting (no session required). */
async function guestTokenFor(cfg: LiveKitConfig, meeting: { id: string; durationMins: number }, identity: string, name: string) {
  const sdk = await import("livekit-server-sdk");
  const sdkNs = sdk as unknown as { AccessToken?: unknown; default?: { AccessToken: unknown } };
  const AccessTokenCtor = (sdkNs.AccessToken ?? sdkNs.default?.AccessToken) as new (
    apiKey: string,
    apiSecret: string,
    opts: { identity: string; name?: string; ttl?: number },
  ) => { addGrant: (grant: Record<string, unknown>) => void; toJwt: () => string | Promise<string> };
  const at = new AccessTokenCtor(cfg.apiKey, cfg.apiSecret, { identity, name, ttl: (meeting.durationMins + 60) * 60 });
  at.addGrant({ room: `${LIVEKIT_ROOM_PREFIX}${meeting.id}`, roomJoin: true, canPublish: true, canSubscribe: true, canPublishData: true });
  const guestJwt = await Promise.resolve(at.toJwt()) as unknown as string;
  if (typeof guestJwt !== "string" || guestJwt.split(".").length !== 3) {
    throw new ApiError(503, "provider_broken", "LiveKit SDK returned an invalid token.");
  }
  return guestJwt;
}

/** Public meeting summary for the guest landing page — only when guest access is on. */
export async function guestMeetingInfo(meetingId: string) {
  const meeting = await db.meeting.findFirst({ where: { id: meetingId } });
  if (!meeting || !meeting.guestAccess || meeting.status === "cancelled") throw notFound("Meeting not found.");
  const org = await db.organization.findUnique({ where: { id: meeting.orgId }, select: { name: true, settings: true } });
  const logoUrl = org ? await resolveOrgLogoUrl(meeting.orgId, org.settings) : null;
  return {
    id: meeting.id,
    title: meeting.title,
    scheduledAt: meeting.scheduledAt.toISOString(),
    durationMins: meeting.durationMins,
    status: meeting.status,
    waitingRoom: meeting.waitingRoom,
    hasPassword: !!meeting.password,
    orgName: org?.name ?? "Church",
    orgLogoUrl: logoUrl,
    providerConfigured: !!liveKitConfig(),
  };
}

/**
 * Guest join (meetings with guestAccess): no session — meeting link + access code.
 * When a waiting room is enabled the guest gets a participant row but NO media
 * token until the host admits them (see guestJoinStatus).
 */
export async function guestJoinToken(meetingId: string, input: { name?: string; password?: string }) {
  const meeting = await db.meeting.findFirst({ where: { id: meetingId } });
  if (!meeting || meeting.status === "cancelled" || meeting.status === "completed") throw notFound("Meeting not found.");
  if (!meeting.guestAccess) throw forbidden("This meeting does not allow guests.");
  if (meeting.password && !safeEqual(input.password?.trim(), meeting.password ?? "")) throw badRequest("Incorrect meeting access code.");
  const cfg = requireLiveKit();
  const name = input.name?.trim().slice(0, 60) || "Guest";
  const roomName = `${LIVEKIT_ROOM_PREFIX}${meeting.id}`;

  if (meeting.waitingRoom) {
    const participant = await db.meetingParticipant.create({
      data: { orgId: meeting.orgId, meetingId: meeting.id, name, role: "participant", status: "waiting" },
    });
    // Notify the host that someone is in the waiting room.
    const host = await db.meetingParticipant.findFirst({ where: { meetingId: meeting.id, role: "host" }, select: { userId: true } });
    if (host?.userId) {
      await pushNotifications({
        orgId: meeting.orgId,
        userIds: [host.userId],
        module: "meetings",
        type: "meeting_waiting",
        title: `${name} is waiting to join`,
        body: `"${meeting.title}" — admit them from the host controls.`,
        entityType: "meeting",
        entityId: meeting.id,
        linkModule: "meetings",
      });
    }
    return { waiting: true, participantId: participant.id, roomName, url: cfg.url, title: meeting.title };
  }

  const identity = `guest-${randomUUID().slice(0, 8)}`;
  const token = await guestTokenFor(cfg, meeting, identity, name);
  await db.meetingParticipant.create({
    data: { orgId: meeting.orgId, meetingId: meeting.id, name, role: "participant", status: "joined", joinedAt: new Date() },
  });
  return { waiting: false, token, url: cfg.url, roomName, identity, isHost: false };
}

/** Poll a waiting guest's admission; issues the media token once the host admits. */
export async function guestJoinStatus(meetingId: string, participantId: string) {
  const meeting = await db.meeting.findFirst({ where: { id: meetingId } });
  if (!meeting || !meeting.guestAccess || meeting.status === "cancelled") throw notFound("Meeting not found.");
  const participant = await db.meetingParticipant.findFirst({ where: { id: participantId, meetingId } });
  if (!participant) throw notFound("Guest participant not found.");
  if (participant.status !== "admitted" && participant.status !== "joined") {
    return { admitted: false, status: participant.status };
  }
  const cfg = requireLiveKit();
  if (participant.status === "admitted") {
    await db.meetingParticipant.update({ where: { id: participant.id }, data: { status: "joined", joinedAt: new Date() } });
  }
  const identity = `guest-${participant.id.slice(-8)}`;
  const token = await guestTokenFor(cfg, meeting, identity, participant.name || "Guest");
  return {
    admitted: true,
    status: "joined",
    token,
    url: cfg.url,
    roomName: `${LIVEKIT_ROOM_PREFIX}${meeting.id}`,
    identity,
    isHost: false,
  };
}

export async function admitParticipant(user: SessionUser, meetingId: string, participantId: string) {
  const { isHost } = await loadVisibleMeeting(user, meetingId);
  if (!isHost && !can(user, "meetings.admin")) throw forbidden("Only the host can admit participants.");
  const p = await db.meetingParticipant.findFirst({ where: { id: participantId, meetingId, orgId: user.orgId } });
  if (!p) throw notFound("Participant not found.");
  await db.meetingParticipant.update({ where: { id: participantId }, data: { status: "admitted" } });
  if (p.userId) {
    await pushNotifications({
      orgId: user.orgId,
      userIds: [p.userId],
      module: "meetings",
      type: "meeting_admitted",
      title: "You have been admitted",
      body: "The host admitted you — join the meeting now.",
      entityType: "meeting",
      entityId: meetingId,
      linkModule: "meetings",
    });
  }
  return { ok: true };
}

export async function declineInvite(user: SessionUser, meetingId: string) {
  const { mine } = await loadVisibleMeeting(user, meetingId);
  if (!mine) throw notFound("You are not invited to this meeting.");
  await db.meetingParticipant.update({ where: { id: mine.id }, data: { status: "declined" } });
  return { ok: true };
}

export async function endMeeting(user: SessionUser, meetingId: string, meta: { ip?: string; userAgent?: string }) {
  const { isHost } = await loadVisibleMeeting(user, meetingId);
  if (!isHost && !can(user, "meetings.admin")) throw forbidden("Only the host can end this meeting.");
  await db.meeting.update({ where: { id: meetingId }, data: { status: "completed", endedAt: new Date() } });
  await db.meetingParticipant.updateMany({
    where: { meetingId, status: { in: ["joined", "admitted"] } },
    data: { status: "left", leftAt: new Date() },
  });
  await db.meetingRecording.updateMany({ where: { meetingId, status: "recording" }, data: { status: "unavailable", endedAt: new Date() } });
  await audit({
    orgId: user.orgId,
    actor: user,
    action: "meetings.ended",
    entityType: "meeting",
    entityId: meetingId,
    ip: meta.ip,
    userAgent: meta.userAgent,
  });
  return { ok: true };
}

export async function postChatMessage(user: SessionUser, meetingId: string, body: string, kind: "chat" | "announcement") {
  const { meeting, isHost, mine } = await loadVisibleMeeting(user, meetingId);
  const admitted = isHost || mine?.status === "joined" || mine?.status === "admitted";
  if (!admitted) throw forbidden("Only participants in the meeting can use its chat.");
  const text = body.trim().slice(0, 2000);
  if (!text) throw badRequest("Message cannot be empty.");
  if (kind === "announcement" && !isHost) throw forbidden("Only the host can post announcements.");
  const msg = await db.meetingChatMessage.create({
    data: { orgId: user.orgId, meetingId, senderUserId: user.userId, senderName: user.name, kind: isHost && kind === "announcement" ? "announcement" : "chat", body: text },
  });
  return { id: msg.id, senderName: msg.senderName, kind: msg.kind, body: msg.body, createdAt: msg.createdAt.toISOString(), mine: true };
}

export async function getChatMessages(user: SessionUser, meetingId: string) {
  const { mine, isHost } = await loadVisibleMeeting(user, meetingId);
  const admitted = isHost || mine?.status === "joined" || mine?.status === "admitted" || mine?.status === "waiting";
  if (!admitted) throw forbidden("Chat is available to meeting participants only.");
  const msgs = await db.meetingChatMessage.findMany({ where: { meetingId }, orderBy: { createdAt: "asc" }, take: 300 });
  return msgs.map((m) => ({ id: m.id, senderName: m.senderName, kind: m.kind, body: m.body, createdAt: m.createdAt.toISOString(), mine: m.senderUserId === user.userId }));
}

export async function attendanceReport(user: SessionUser, meetingId: string) {
  const { meeting, isHost } = await loadVisibleMeeting(user, meetingId);
  if (!isHost && !can(user, "meetings.admin") && !can(user, "meetings.view")) throw forbidden("Attendance is for hosts and administrators.");
  const participants = await db.meetingParticipant.findMany({
    where: { meetingId, status: { in: ["joined", "left", "admitted"] } },
    orderBy: { joinedAt: "asc" },
  });
  const nameMap = await participantNameMap(user.orgId, participants);
  const duration = Math.round(
    ((meeting.endedAt ?? new Date()).getTime() - meeting.scheduledAt.getTime()) / 60000,
  );
  return {
    meeting: { title: meeting.title, scheduledAt: meeting.scheduledAt, durationMins: duration, status: meeting.status },
    attendees: participants.map((p) => ({
      name: p.name ?? (p.personId ? nameMap.get(p.personId) ?? null : null) ?? p.email ?? "Member",
      role: p.role,
      status: p.status,
      joinedAt: p.joinedAt?.toISOString() ?? null,
      leftAt: p.leftAt?.toISOString() ?? null,
    })),
  };
}

export async function startRecording(user: SessionUser, meetingId: string) {
  const { meeting, isHost } = await loadVisibleMeeting(user, meetingId);
  if (!isHost) throw forbidden("Only the host can control recording.");
  if (!meeting.recordingEnabled) throw badRequest("Recording was not enabled for this meeting. Edit the meeting to allow it first.");
  const live = await db.meetingRecording.findFirst({ where: { meetingId, status: "recording" } });
  if (live) throw badRequest("A recording is already running.");
  const rec = await db.meetingRecording.create({
    data: { orgId: user.orgId, meetingId, startedAt: new Date(), status: "unavailable" },
  });
  await db.meetingChatMessage.create({
    data: { orgId: user.orgId, meetingId, senderName: "System", kind: "system", body: "Recording started — all participants are notified." },
  });
  return { id: rec.id, status: rec.status, note: "Recording marker saved. File storage requires LiveKit Egress (see docs/meetings-module.md) — until configured the recording has no downloadable file." };
}

export async function stopRecording(user: SessionUser, meetingId: string) {
  const { isHost } = await loadVisibleMeeting(user, meetingId);
  if (!isHost) throw forbidden("Only the host can control recording.");
  const rec = await db.meetingRecording.findFirst({ where: { meetingId, status: "recording" } });
  if (!rec) throw badRequest("No recording is running.");
  await db.meetingRecording.update({ where: { id: rec.id }, data: { endedAt: new Date(), status: "unavailable" } });
  await db.meetingChatMessage.create({
    data: { orgId: user.orgId, meetingId, senderName: "System", kind: "system", body: "Recording stopped." },
  });
  return { ok: true };
}

export async function removeParticipant(user: SessionUser, meetingId: string, participantId: string) {
  const { isHost } = await loadVisibleMeeting(user, meetingId);
  if (!isHost && !can(user, "meetings.admin")) throw forbidden("Only the host can remove participants.");
  const p = await db.meetingParticipant.findFirst({ where: { id: participantId, meetingId, orgId: user.orgId } });
  if (!p) throw notFound("Participant not found.");
  if (p.role === "host") throw badRequest("The host cannot be removed.");
  await db.meetingParticipant.update({ where: { id: participantId }, data: { status: "left", leftAt: new Date() } });
  return { ok: true };
}

/** Guest-name helper for the anonymous guest join page (rate-limited by route). */
export function guestIdentity(): string {
  return `guest-${randomBytes(4).toString("hex")}`;
}
