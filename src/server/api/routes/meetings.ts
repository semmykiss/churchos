import { route } from "@/server/api/router";
import { badRequest } from "@/server/http";
import { optNum, optStr } from "@/server/api/body";
import {
  listMeetings,
  getMeetingDetail,
  createMeeting,
  updateMeeting,
  cancelMeeting,
  deleteMeeting,
  joinMeeting,
  issueJoinToken,
  guestJoinToken,
  guestMeetingInfo,
  guestJoinStatus,
  admitParticipant,
  declineInvite,
  endMeeting,
  postChatMessage,
  getChatMessages,
  attendanceReport,
  startRecording,
  stopRecording,
  removeParticipant,
  providerHealth,
} from "@/server/services/meetings";

/**
 * Meetings module routes (backend only). Every handler re-validates access
 * inside the service: host rules, group scoping, waiting room, invitation
 * status â€” nothing here trusts the client.
 */

function meta(ctx: { ip: string | null; userAgent: string | null }) {
  return { ip: ctx.ip ?? undefined, userAgent: ctx.userAgent ?? undefined };
}

export function registerMeetingRoutes() {
  route({
    method: "GET",
    pattern: "meetings/provider-status",
    permission: "",
    handler: async () => providerHealth(),
  });

  route({
    method: "GET",
    pattern: "meetings",
    permission: "",
    handler: async ({ user }) => listMeetings(user!),
  });

  route({
    method: "GET",
    pattern: "meetings/:id",
    permission: "",
    handler: async ({ user, params }) => getMeetingDetail(user!, params.id),
  });

  route({
    method: "POST",
    pattern: "meetings",
    permission: "",
    handler: async ({ user, body, ip, userAgent }) => {
      const category = optStr(body?.category) ?? "special";
      const participants = Array.isArray(body?.participantPersonIds)
        ? (body!.participantPersonIds as unknown[]).filter((v): v is string => typeof v === "string")
        : [];
      const guestEmails = Array.isArray(body?.participantEmails)
        ? (body!.participantEmails as unknown[]).filter((v): v is string => typeof v === "string")
        : [];
      return createMeeting(
        user!,
        {
          title: optStr(body?.title) ?? "",
          description: optStr(body?.description),
          agenda: optStr(body?.agenda),
          category: category as Parameters<typeof createMeeting>[1]["category"],
          groupId: optStr(body?.groupId),
          scheduledAt: optStr(body?.scheduledAt) ?? "",
          durationMins: optNum(body?.durationMins) ?? 30,
          waitingRoom: body?.waitingRoom === true,
          password: optStr(body?.password),
          recordingEnabled: body?.recordingEnabled === true,
          guestAccess: body?.guestAccess === true,
          recurrence: optStr(body?.recurrence),
          participantPersonIds: participants,
          participantEmails: guestEmails,
        },
        meta({ ip, userAgent }),
      );
    },
  });

  route({
    method: "PATCH",
    pattern: "meetings/:id",
    permission: "",
    handler: async ({ user, params, body, ip, userAgent }) =>
      updateMeeting(
        user!,
        params.id,
        {
          title: optStr(body?.title),
          description: optStr(body?.description),
          agenda: optStr(body?.agenda),
          scheduledAt: optStr(body?.scheduledAt),
          durationMins: optNum(body?.durationMins),
          waitingRoom: body?.waitingRoom === true ? true : undefined,
          guestAccess: body?.guestAccess === true ? true : undefined,
          password: body?.password === null ? null : optStr(body?.password),
          recordingEnabled: body?.recordingEnabled === true ? true : undefined,
        },
        meta({ ip, userAgent }),
      ),
  });

  route({
    method: "POST",
    pattern: "meetings/:id/cancel",
    permission: "",
    handler: async ({ user, params, ip, userAgent }) => cancelMeeting(user!, params.id, meta({ ip, userAgent })),
  });

  route({
    method: "DELETE",
    pattern: "meetings/:id",
    permission: "",
    handler: async ({ user, params, ip, userAgent }) => deleteMeeting(user!, params.id, meta({ ip, userAgent })),
  });

  route({
    method: "POST",
    pattern: "meetings/:id/end",
    permission: "",
    handler: async ({ user, params, ip, userAgent }) => endMeeting(user!, params.id, meta({ ip, userAgent })),
  });

  route({
    method: "POST",
    pattern: "meetings/:id/join",
    permission: "",
    handler: async ({ user, params, body, ip, userAgent }) =>
      joinMeeting(user!, params.id, { password: optStr(body?.password) }, meta({ ip, userAgent })),
  });

  route({
    method: "GET",
    pattern: "meetings/:id/token",
    permission: "",
    handler: async ({ user, params }) => issueJoinToken(user!, params.id),
  });

  route({
    method: "POST",
    pattern: "meetings/:id/admit",
    permission: "",
    handler: async ({ user, params, body }) => {
      const participantId = optStr(body?.participantId);
      if (!participantId) throw badRequest("participantId is required.");
      return admitParticipant(user!, params.id, participantId);
    },
  });

  route({
    method: "POST",
    pattern: "meetings/:id/remove-participant",
    permission: "",
    handler: async ({ user, params, body }) => {
      const participantId = optStr(body?.participantId);
      if (!participantId) throw badRequest("participantId is required.");
      return removeParticipant(user!, params.id, participantId);
    },
  });

  route({
    method: "POST",
    pattern: "meetings/:id/decline",
    permission: "",
    handler: async ({ user, params }) => declineInvite(user!, params.id),
  });

  route({
    method: "GET",
    pattern: "meetings/:id/chat",
    permission: "",
    handler: async ({ user, params }) => getChatMessages(user!, params.id),
  });

  route({
    method: "POST",
    pattern: "meetings/:id/chat",
    permission: "",
    handler: async ({ user, params, body }) => {
      const bodyText = optStr(body?.body) ?? "";
      const kind = optStr(body?.kind) === "announcement" ? "announcement" : "chat";
      return postChatMessage(user!, params.id, bodyText, kind);
    },
  });

  route({
    method: "GET",
    pattern: "meetings/:id/attendance",
    permission: "",
    handler: async ({ user, params }) => attendanceReport(user!, params.id),
  });

  route({
    method: "POST",
    pattern: "meetings/:id/recordings/start",
    permission: "",
    handler: async ({ user, params }) => startRecording(user!, params.id),
  });

  route({
    method: "POST",
    pattern: "meetings/:id/recordings/stop",
    permission: "",
    handler: async ({ user, params }) => stopRecording(user!, params.id),
  });

  // Guest join — public (no session): guarded by guestAccess + optional access
  // code + LiveKit token. Meeting ids are unguessable cuids.
  route({
    method: "GET",
    pattern: "meetings/:id/guest-info",
    isPublic: true,
    handler: async ({ params }) => guestMeetingInfo(params.id),
  });

  route({
    method: "POST",
    pattern: "meetings/:id/guest-token",
    isPublic: true,
    handler: async ({ params, body }) =>
      guestJoinToken(params.id, { name: optStr(body?.name), password: optStr(body?.password) }),
  });

  route({
    method: "GET",
    pattern: "meetings/:id/guest-status/:participantId",
    isPublic: true,
    handler: async ({ params }) => guestJoinStatus(params.id, params.participantId),
  });
}
