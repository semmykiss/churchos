"use client";

/**
 * MeetingRoom — the real-time audio/video conference surface.
 * Built directly on livekit-client (SFU-backed): genuine WebRTC tracks from
 * the LiveKit server, not a simulation. The provider URL + JWT come from
 * GET /meetings/:id/token (the server issues them only to admitted participants).
 *
 * Real-time chat rides the LiveKit data channel (instant, in-room) and is
 * ALSO persisted via /meetings/:id/chat so history survives the call.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { Room, RoomEvent, Track, TrackPublication, type RemoteParticipant } from "livekit-client";
import { api } from "@/lib/api";
import { toast } from "sonner";
import type { MeetingDetailDTO, MeetingChatMessageDTO } from "@/lib/types";
import { Button } from "@/components/ui/button";
import { X, Mic, MicOff, Video as VideoIcon, VideoOff, MonitorUp, LogOut, Users, MessageSquare, Hand, Crown, Wifi, WifiOff, Send, VolumeX, UserPlus, Copy, Check, Share2 } from "lucide-react";
import { cn } from "@/lib/utils";

interface Props {
  detail: MeetingDetailDTO;
  token: string;
  wsUrl: string;
  identity: string;
  onEnded: () => void;
  onClosed: () => void;
  /**
   * External guest mode: no session exists on the guest landing page, so the
   * roster/chat persistence endpoints are skipped. In-room chat still rides the
   * LiveKit data channel; history is per-call for guests.
   */
  guestMode?: boolean;
}

interface Tile {
  identity: string;
  name: string;
  isHost: boolean;
  camPub: TrackPublication | undefined;
  micPub: TrackPublication | undefined;
  screenPub: TrackPublication | undefined;
  isLocal: boolean;
  speaking: boolean;
  handRaised: boolean;
}

// NOTE: these tile components are deliberately at MODULE scope. Declaring them inside MeetingRoom creates a new component type on every render, which remounts every <video>/<audio> element (the meeting video flicker).

/**
 * Teams-style gallery sizing: square tiles that auto-fit the measured video
 * area for the current attendee count. Tries every column count (1…7) and
 * keeps the largest square that satisfies BOTH dimensions for its row count —
 * wide screens get more columns, tall/narrow screens get fewer, tiles are
 * always the biggest legible size that fits (no scrolling, no ragged gaps).
 * Exact-size ties prefer the arrangement whose used block is squarer (4 people
 * → 2×2, not 3+1). Returns { size, cols }; rows are then chunked explicitly
 * so the packing is deterministic, with partial last rows centered.
 */
function galleryLayout(n: number, w: number, h: number, gap: number): { size: number; cols: number } | null {
  if (n <= 0 || w <= 0 || h <= 0) return null;
  let bestSize = 0;
  let bestCols = 1;
  const maxCols = Math.min(7, n);
  for (let cols = 1; cols <= maxCols; cols++) {
    const rows = Math.ceil(n / cols);
    const size = Math.floor(Math.min((w - gap * (cols - 1)) / cols, (h - gap * (rows - 1)) / rows));
    if (size <= 0) continue;
    if (size > bestSize) {
      bestSize = size;
      bestCols = cols;
    } else if (size === bestSize) {
      // Same tile size either way — prefer the squarer used block.
      const used = (c: number, r: number) => ({ w: c * size + (c - 1) * gap, h: r * size + (r - 1) * gap });
      const oldU = used(bestCols, Math.ceil(n / bestCols));
      const newU = used(cols, rows);
      if (Math.abs(newU.w - newU.h) < Math.abs(oldU.w - oldU.h)) bestCols = cols;
    }
  }
  return { size: Math.max(bestSize, 24), cols: bestCols };
}

// Remote microphones are rendered once, outside the tile/grid tree, so audio
// keeps flowing even when a participant's tile moves (screen-share stage).
function RemoteAudio({ tile }: { tile: Tile }) {
  const audioRef = useRef<HTMLAudioElement | null>(null);

  useEffect(() => {
    const el = audioRef.current;
    const track = tile.micPub?.track;
    if (!el || !track || tile.isLocal) return;
    void track.attach(el);
    return () => {
      track.detach(el);
    };
  }, [tile.micPub, tile.isLocal]);

  if (tile.isLocal || !tile.micPub?.track) return null;
  return <audio ref={audioRef} autoPlay className="hidden" />;
}

// ── video tile ─────────────────────────────────────────────────────────────
function VideoTile({ tile, localMicOn, compact = false, size }: { tile: Tile; localMicOn: boolean; compact?: boolean; size?: number }) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const sharing = !!tile.screenPub && !tile.screenPub.isMuted && !!tile.screenPub.track;
  const camOnTile = !!tile.camPub && !tile.camPub.isMuted && !!tile.camPub.track;
  const videoOn = camOnTile;
  const micMuted = tile.isLocal ? !localMicOn : tile.micPub ? tile.micPub.isMuted : true;

  useEffect(() => {
    const el = videoRef.current;
    // Tiles always show the camera; an active screen share moves to the
    // main stage above the grid so everyone sees it full size.
    const track = tile.camPub?.track;
    if (!el || !track || !videoOn) return;
    void track.attach(el);
    return () => {
      track.detach(el);
    };
  }, [tile.camPub, videoOn]);

  return (
    <div
      className={cn(
        "relative flex items-center justify-center overflow-hidden rounded-xl border bg-slate-900",
        compact ? "h-24 w-full" : size ? "" : "aspect-square w-[min(320px,60vw)]",
        tile.speaking ? "border-primary ring-2 ring-primary/60" : "border-white/10",
      )}
      style={size && !compact ? { width: size, height: size } : undefined}
    >
      <video ref={videoRef} className={cn("h-full w-full object-cover", videoOn ? "" : "hidden")} muted={tile.isLocal} autoPlay playsInline />
      {!videoOn ? (
        <span className="flex h-14 w-14 items-center justify-center rounded-full bg-primary/80 text-lg font-semibold text-primary-foreground">
          {(tile.name || "?").slice(0, 2).toUpperCase()}
        </span>
      ) : null}
      {sharing ? (
        <span className="absolute right-1.5 top-1.5 inline-flex items-center gap-1 rounded-md bg-sky-500/90 px-2 py-1 text-[10px] font-semibold text-white">
          <MonitorUp className="h-3 w-3" aria-hidden /> Sharing screen
        </span>
      ) : null}
      {tile.handRaised ? (
        <span className={cn("absolute right-1.5 inline-flex h-7 w-7 items-center justify-center rounded-full bg-amber-400 text-slate-900 shadow-lg", sharing ? "top-9" : "top-1.5")} title={`${tile.name} has a question`} aria-label="Hand raised">
          <Hand className="h-4 w-4" aria-hidden />
        </span>
      ) : null}
      <div className="absolute bottom-1.5 left-1.5 flex items-center gap-1.5 rounded-md bg-black/60 px-2 py-1 text-[11px] text-white">
        {tile.isHost ? <Crown className="h-3 w-3 text-amber-400" aria-hidden /> : null}
        <span className="max-w-40 truncate">{tile.name || tile.identity}</span>
        {micMuted ? <MicOff className="h-3 w-3 text-red-400" aria-hidden /> : null}
        {tile.handRaised ? <Hand className="h-3 w-3 text-amber-400" aria-hidden /> : null}
      </div>
    </div>
  );
}

// Full-width stage for an active screen share — like a Zoom/Meet main view.
function VideoStage({ tile }: { tile: Tile }) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const active = !!tile.screenPub && !tile.screenPub.isMuted && !!tile.screenPub.track;

  useEffect(() => {
    const el = videoRef.current;
    const track = tile.screenPub?.track;
    if (!el || !track || !active) return;
    void track.attach(el);
    return () => {
      track.detach(el);
    };
  }, [tile.screenPub, active]);

  return (
    <div className="relative flex h-full min-h-0 w-full items-center justify-center overflow-hidden rounded-xl border border-white/10 bg-slate-900">
      <video ref={videoRef} className="h-full w-full object-contain" autoPlay playsInline />
      <div className="absolute bottom-2 left-2 flex items-center gap-1.5 rounded-md bg-black/60 px-2 py-1 text-[11px] font-medium text-white">
        <MonitorUp className="h-3 w-3" aria-hidden />
        <span className="max-w-64 truncate">{tile.isLocal ? "You are sharing a screen" : `${tile.name} is sharing a screen`}</span>
      </div>
    </div>
  );
}

export default function MeetingRoom({ detail, token, wsUrl, identity, onEnded, onClosed, guestMode = false }: Props) {
  const roomRef = useRef<Room | null>(null);
  const wasConnectedRef = useRef(false);
  const [connected, setConnected] = useState(false);
  const [connecting, setConnecting] = useState(true);
  const [connectError, setConnectError] = useState<string | null>(null);
  const [connQuality, setConnQuality] = useState<"good" | "poor" | "lost">("good");
  const [tiles, setTiles] = useState<Tile[]>([]);
  const [micOn, setMicOn] = useState(true);
  const [camOn, setCamOn] = useState(true);
  const [audioBlocked, setAudioBlocked] = useState(false);
  const [sharing, setSharing] = useState(false);
  const [handRaised, setHandRaised] = useState(false);
  const [hands, setHands] = useState<Record<string, boolean>>({});
  const handsRef = useRef<Record<string, boolean>>({});
  // Latest speaking identity for event handlers registered once at connect —
  // reading React state inside them would be stale and wipe the speaking
  // ring on every TrackSubscribed/Muted refresh.
  const speakingRef = useRef<string | null>(null);
  const [view, setView] = useState<"gallery" | "speaker">("gallery");
  const [showChat, setShowChat] = useState(false);
  const [showParticipants, setShowParticipants] = useState(false);
  const [chat, setChat] = useState<MeetingChatMessageDTO[]>(detail.messages.map((m) => ({ ...m })));
  const [chatInput, setChatInput] = useState("");
  const [speakingId, setSpeakingId] = useState<string | null>(null);
  const [participants, setParticipants] = useState<MeetingDetailDTO["participants"]>(detail.participants);
  const [waitCount, setWaitCount] = useState(detail.participants.filter((p) => p.status === "waiting").length);
  const [showInvite, setShowInvite] = useState(false);
  // Local mirror of meeting.guestAccess — the host can turn it on from the
  // invite dialog mid-call without a full detail refetch.
  const [guestAccessOn, setGuestAccessOn] = useState(detail.meeting.guestAccess);
  const bottomRef = useRef<HTMLDivElement | null>(null);

  // Teams-style gallery: measure the video area so square tiles auto-fit the
  // attendee count (see gallerySize). contentRect excludes the p-3 padding.
  const areaRef = useRef<HTMLDivElement | null>(null);
  const [area, setArea] = useState({ w: 0, h: 0 });

  useEffect(() => {
    const el = areaRef.current;
    if (!el) return;
    const ro = new ResizeObserver((entries) => {
      const r = entries[0]?.contentRect;
      if (!r) return;
      setArea((prev) =>
        Math.abs(prev.w - r.width) < 1 && Math.abs(prev.h - r.height) < 1 ? prev : { w: r.width, h: r.height },
      );
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const isHost = detail.isHost;
  const meeting = detail.meeting;

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [chat.length, showChat]);

  // Live roster: people can enter the waiting room after the host opened the
  // room, so the one-time detail snapshot must be refreshed.
  useEffect(() => {
    if (guestMode) return;
    let stopped = false;
    const load = async () => {
      try {
        const next = await api.get<MeetingDetailDTO>(`/meetings/${meeting.id}`);
        if (stopped) return;
        setParticipants(next.participants);
        setWaitCount(next.participants.filter((p) => p.status === "waiting").length);
      } catch {
        /* transient — keep the last known roster */
      }
    };
    void load();
    const timer = window.setInterval(() => void load(), 4000);
    return () => {
      stopped = true;
      window.clearInterval(timer);
    };
  }, [meeting.id, guestMode]);

  const refresh = useCallback((room: Room, spk: string | null) => {
    const local: Tile = {
      identity: room.localParticipant.identity,
      name: room.localParticipant.name || "You",
      isHost,
      camPub: room.localParticipant.getTrackPublication(Track.Source.Camera),
      micPub: room.localParticipant.getTrackPublication(Track.Source.Microphone),
      screenPub: room.localParticipant.getTrackPublication(Track.Source.ScreenShare),
      isLocal: true,
      speaking: spk === room.localParticipant.identity,
      handRaised: handsRef.current[room.localParticipant.identity] === true,
    };
    const remotes: Tile[] = [...room.remoteParticipants.values()].map((p: RemoteParticipant) => ({
      identity: p.identity,
      name: p.name || p.identity,
      isHost: false,
      camPub: p.getTrackPublication(Track.Source.Camera),
      micPub: p.getTrackPublication(Track.Source.Microphone),
      screenPub: p.getTrackPublication(Track.Source.ScreenShare),
      isLocal: false,
      speaking: spk === p.identity,
      handRaised: handsRef.current[p.identity] === true,
    }));
    setTiles([local, ...remotes]);
  }, [isHost]);

  // Keep tile badges in sync with the shared hand state.
  useEffect(() => {
    if (roomRef.current) refresh(roomRef.current, speakingRef.current);
  }, [hands]);

  // ── connect ────────────────────────────────────────────────────────────────
  useEffect(() => {
    const room = new Room({ adaptiveStream: true, dynacast: true });
    roomRef.current = room;

    const refreshNow = () => refresh(room, speakingRef.current);
    const onDC = (payload: Uint8Array) => {
      try {
        const evt = JSON.parse(new TextDecoder().decode(payload)) as {
          type: string; msg?: MeetingChatMessageDTO; name?: string; identity?: string; raised?: boolean;
        };
        if (evt.type === "chat" && evt.msg) {
          // Data-channel messages always come from ANOTHER participant (LiveKit
          // does not echo to the publisher), so the sender's `mine` flag must
          // never leak — otherwise their messages render as your own (right-
          // aligned, no sender name) instead of Teams-style left bubbles.
          const incoming: MeetingChatMessageDTO = { ...evt.msg, mine: false };
          setChat((c) => (c.some((m) => m.id === incoming.id) ? c : [...c, incoming]));
        }
        if (evt.type === "hand" && evt.name) {
          const key = evt.identity || evt.name;
          const raised = evt.raised !== false;
          handsRef.current = { ...handsRef.current, [key]: raised };
          setHands(handsRef.current);
          setChat((c) => [...c, {
            id: `hand-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
            senderName: evt.name ?? "", kind: "system",
            body: raised ? "raised a hand" : "lowered a hand",
            createdAt: new Date().toISOString(), mine: false,
          }]);
        }
      } catch {
        /* ignore malformed frames */
      }
    };

    room.on(RoomEvent.TrackSubscribed, refreshNow);
    room.on(RoomEvent.TrackUnsubscribed, refreshNow);
    room.on(RoomEvent.TrackMuted, refreshNow);
    room.on(RoomEvent.TrackUnmuted, refreshNow);
    room.on(RoomEvent.LocalTrackPublished, refreshNow);
    room.on(RoomEvent.LocalTrackUnpublished, refreshNow);
    room.on(RoomEvent.ParticipantConnected, refreshNow);
    room.on(RoomEvent.ParticipantDisconnected, refreshNow);
    room.on(RoomEvent.ActiveSpeakersChanged, (speakers: { identity: string }[]) => {
      const id = speakers[0]?.identity ?? null;
      // Fires many times a second during speech — skip identical updates so
      // the grid doesn't re-render (and re-border) on no-op events.
      if (speakingRef.current === id) return;
      speakingRef.current = id;
      setSpeakingId(id);
      refresh(room, id);
    });
    room.on(RoomEvent.DataReceived, onDC);
    // Browsers can block autoplay of remote audio until the user interacts —
    // surface a one-click "enable sound" affordance when that happens.
    room.on(RoomEvent.AudioPlaybackStatusChanged, (playing: boolean) => {
      setAudioBlocked(!playing);
    });
    room.on(RoomEvent.ConnectionQualityChanged, (q) => {
      setConnQuality(q === "excellent" || q === "good" ? "good" : q === "poor" ? "poor" : "lost");
    });
    room.on(RoomEvent.Disconnected, () => {
      setConnected(false);
      // StrictMode double-mounts effects in dev: the first cleanup disconnects
      // before the second mount connects. Only a REAL post-connect drop ends
      // the meeting surface.
      if (wasConnectedRef.current) onEnded();
    });

    void room
      .connect(wsUrl, token, { autoSubscribe: true })
      .then(() => {
        wasConnectedRef.current = true;
        setConnectError(null);
        setConnected(true);
        setConnecting(false);
        setMicOn(room.localParticipant.isMicrophoneEnabled);
        setCamOn(room.localParticipant.isCameraEnabled);
        setAudioBlocked(!room.canPlaybackAudio);
        speakingRef.current = null;
        setSpeakingId(null);
        refresh(room, null);
      })
      .catch((err) => {
        console.error("LiveKit connect failed:", err);
        setConnecting(false);
        setConnected(false);
        const isLocal = /^(wss?:\/\/)?(localhost|127\.0\.0\.1)(:|\/|$)/i.test(wsUrl);
        setConnectError(
          isLocal
            ? `Cannot reach the local LiveKit server at ${wsUrl}. Start it, or switch to LiveKit Cloud by setting LIVEKIT_URL, LIVEKIT_API_KEY and LIVEKIT_API_SECRET in .env and restarting the app.`
            : `Could not connect to the meeting service at ${wsUrl}. Check your connection and the LiveKit project credentials, then try again.`,
        );
      });

    return () => {
      void room.disconnect();
      roomRef.current = null;
    };
  }, []);

  // ── controls ───────────────────────────────────────────────────────────────
  const local = roomRef.current?.localParticipant;

  const toggleMic = async () => {
    if (!local) return;
    try {
      await local.setMicrophoneEnabled(!local.isMicrophoneEnabled);
    } catch (e) {
      const raw = e instanceof Error ? e.message : "";
      toast.error(
        /denied|not allowed|permission/i.test(raw)
          ? "Microphone access is blocked for this site. Allow it in your browser's address-bar settings, then try again."
          : raw || "Microphone could not be enabled. Check that a microphone is connected.",
      );
    } finally {
      setMicOn(local.isMicrophoneEnabled);
    }
  };
  const toggleCam = async () => {
    if (!local) return;
    try {
      await local.setCameraEnabled(!local.isCameraEnabled);
    } catch (e) {
      const raw = e instanceof Error ? e.message : "";
      toast.error(
        /denied|not allowed|permission/i.test(raw)
          ? "Camera access is blocked for this site. Allow it in your browser's address-bar settings, then try again."
          : raw || "Camera could not be enabled. Check that a camera is connected.",
      );
    } finally {
      setCamOn(local.isCameraEnabled);
    }
  };
  const toggleShare = async () => {
    if (!local) return;
    try {
      const publication = await local.setScreenShareEnabled(!sharing);
      setSharing(!!publication);
      if (roomRef.current) refresh(roomRef.current, speakingId);
    } catch (e) {
      // Screen capture is a user gesture + browser permission; never fail silently.
      toast.error(e instanceof Error ? e.message : "Screen sharing could not start. Check browser permission and supported browsers.");
    }
  };
  const raiseHand = () => {
    if (!local) return;
    const next = !handRaised;
    setHandRaised(next);
    const identity = local.identity;
    handsRef.current = { ...handsRef.current, [identity]: next };
    setHands(handsRef.current);
    const enc = new TextEncoder();
    void local.publishData(
      enc.encode(JSON.stringify({ type: "hand", name: local.name || "You", identity, raised: next })),
      { reliable: true },
    );
  };
  const leave = async () => {
    await roomRef.current?.disconnect();
    onEnded();
  };
  const endForAll = async () => {
    try {
      await api.post(`/meetings/${meeting.id}/end`);
    } catch {
      /* ignore */
    }
    await roomRef.current?.disconnect();
    onEnded();
  };

  const sendChat = async () => {
    const text = chatInput.trim();
    if (!text) return;
    setChatInput("");
    if (guestMode) {
      const msg: MeetingChatMessageDTO = {
        id: `guest-${Date.now()}`,
        senderName: local?.name || "Guest",
        kind: "chat",
        body: text,
        createdAt: new Date().toISOString(),
        mine: true,
      };
      setChat((c) => [...c, msg]);
      const enc = new TextEncoder();
      void local?.publishData(enc.encode(JSON.stringify({ type: "chat", msg })), { reliable: true });
      return;
    }
    try {
      const msg = await api.post<MeetingChatMessageDTO>(`/meetings/${meeting.id}/chat`, { body: text });
      setChat((c) => (c.some((m) => m.id === msg.id) ? c : [...c, msg]));
      const enc = new TextEncoder();
      void local?.publishData(enc.encode(JSON.stringify({ type: "chat", msg })), { reliable: true });
    } catch {
      pushSystem("Message failed to send.");
    }
  };

  function pushSystem(body: string) {
    setChat((c) => [...c, { id: `sys-${Date.now()}`, senderName: "System", kind: "system", body, createdAt: new Date().toISOString(), mine: false }]);
  }

  // The first active screen share owns the main stage (host tiles listed
  // first via the tiles order — local participant is tiles[0]).
  const sharingTile = tiles.find((t) => !!t.screenPub && !t.screenPub.isMuted && !!t.screenPub.track) ?? null;
  const speakerTile = tiles.find((t) => t.identity === speakingId) ?? tiles[0];
  const shown = view === "speaker" && tiles.length > 1 && speakerTile ? [speakerTile] : tiles;
  // gap-2 between tiles — must match the gap classes on the gallery rows.
  const layout = galleryLayout(shown.length, area.w, area.h, 8);

  return (
    <div className="fixed inset-0 z-[60] flex flex-col bg-slate-950 text-white" role="dialog" aria-modal="true" aria-label={`Meeting: ${meeting.title}`}>
      {/* header */}
      <div className="flex shrink-0 items-center justify-between gap-3 border-b border-white/10 px-4 py-2.5">
        <div className="min-w-0">
          <p className="truncate text-sm font-semibold">{meeting.title}</p>
          <p className="flex items-center gap-2 text-[11px] text-white/60">
            {connected ? (
              <>
                <Wifi className="h-3 w-3 text-emerald-400" aria-hidden /> Live · {tiles.length} in call
                {connQuality === "poor" ? <span className="text-amber-400">· poor connection</span> : null}
              </>
            ) : (
              <>
                <WifiOff className="h-3 w-3 text-red-400" aria-hidden /> {connecting ? "Connecting…" : connectError ? "Connection failed" : "Reconnecting…"}
              </>
            )}
          </p>
        </div>
        <div className="flex items-center gap-1">
          {isHost && waitCount > 0 ? (
            <button onClick={() => { setShowParticipants(true); setShowChat(false); }} className="mr-1 rounded-full bg-amber-500/90 px-3 py-1 text-xs font-semibold text-black">
              {waitCount} waiting
            </button>
          ) : null}
          <button onClick={() => { setShowParticipants((v) => !v); setShowChat(false); }} aria-label="Participants" className={cn("rounded-lg p-2 hover:bg-white/10", showParticipants ? "bg-white/10" : "")}>
            <Users className="h-4 w-4" aria-hidden />
          </button>
          <button onClick={() => { setShowChat((v) => !v); setShowParticipants(false); }} aria-label="Chat" className={cn("rounded-lg p-2 hover:bg-white/10", showChat ? "bg-white/10" : "")}>
            <MessageSquare className="h-4 w-4" aria-hidden />
          </button>
          <button onClick={() => setShowInvite(true)} aria-label="Invite people" title="Invite people" className="rounded-lg p-2 hover:bg-white/10">
            <UserPlus className="h-4 w-4" aria-hidden />
          </button>
          <button onClick={onClosed} aria-label="Hide meeting surface" className="rounded-lg p-2 hover:bg-white/10">
            <X className="h-4 w-4" aria-hidden />
          </button>
        </div>
      </div>

      <div className="flex min-h-0 flex-1">
        {tiles.map((t) => (
          <RemoteAudio key={`audio-${t.identity}`} tile={t} />
        ))}
        {/* video area */}
        <div className="flex min-w-0 flex-1 flex-col">
          {audioBlocked && connected ? (
            <button
              onClick={() => void roomRef.current?.startAudio()}
              className="mx-3 mt-3 flex shrink-0 items-center justify-center gap-2 rounded-lg border border-amber-400/40 bg-amber-400/10 px-3 py-2 text-xs font-medium text-amber-200 transition-colors hover:bg-amber-400/20"
            >
              <VolumeX className="h-4 w-4" aria-hidden /> Your browser muted the call's sound — click to enable audio
            </button>
          ) : null}
          {/* Measured wrapper (ResizeObserver → square tile sizing). One
              element for both modes so the observer never detaches. */}
          <div ref={areaRef} className="flex min-h-0 flex-1 flex-col p-3">
            {sharingTile ? (
              // Screen-share stage: the shared screen takes the main view,
              // everyone's camera stays visible in the strip below.
              <>
                <div className="min-h-0 flex-1">
                  <VideoStage tile={sharingTile} />
                </div>
                <div className="mt-2 flex shrink-0 gap-2 overflow-x-auto pb-1">
                  {tiles
                    .filter((t) => t.identity !== sharingTile.identity)
                    .map((t) => (
                      <div key={t.identity} className="w-44 shrink-0">
                        <VideoTile tile={t} localMicOn={micOn} compact />
                      </div>
                    ))}
                </div>
              </>
            ) : (
              /* Teams gallery: fixed-size squares in explicitly chunked rows —
                 deterministic columns, partial last row centered, rows
                 centered vertically. Re-measures as attendees join/leave. */
              <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 overflow-hidden">
                {connectError ? (
                  <div className="flex w-full max-w-xl flex-col items-center justify-center gap-3 rounded-xl border border-red-400/30 bg-red-950/30 px-5 py-8 text-center">
                    <WifiOff className="h-8 w-8 text-red-400" aria-hidden />
                    <p className="max-w-md text-sm font-medium text-red-100">Could not join the call</p>
                    <p className="max-w-md text-xs leading-relaxed text-white/60">{connectError}</p>
                    <button onClick={onClosed} className="rounded-full border border-white/20 px-4 py-1.5 text-xs text-white/80 hover:bg-white/10">
                      Close
                    </button>
                  </div>
                ) : connecting && tiles.length <= 1 ? (
                  <div className="flex w-full items-center justify-center py-10 text-sm text-white/60">Connecting to the meeting…</div>
                ) : null}
                {layout
                  ? Array.from({ length: Math.ceil(shown.length / layout.cols) }, (_, i) =>
                      shown.slice(i * layout.cols, (i + 1) * layout.cols),
                    ).map((row, i) => (
                      <div key={i} className="flex shrink-0 justify-center gap-2">
                        {row.map((t) => (
                          <VideoTile key={t.identity} tile={t} localMicOn={micOn} size={layout.size} />
                        ))}
                      </div>
                    ))
                  : shown.map((t) => (
                      <VideoTile key={t.identity} tile={t} localMicOn={micOn} />
                    ))}
              </div>
            )}
          </div>
          {tiles.length > 1 && !sharingTile ? (
            <div className="flex shrink-0 justify-center gap-2 pb-2">
              <button
                onClick={() => setView(view === "gallery" ? "speaker" : "gallery")}
                className="rounded-full border border-white/20 px-3 py-1 text-xs text-white/70 transition-colors hover:bg-white/10"
              >
                {view === "gallery" ? "Speaker view" : "Gallery view"}
              </button>
            </div>
          ) : null}
        </div>

        {/* chat */}
        {showChat ? (
          <div className="flex w-80 shrink-0 flex-col border-l border-white/10 bg-slate-900/80">
            <p className="border-b border-white/10 px-3 py-2 text-xs font-semibold uppercase tracking-wide text-white/60">In-meeting chat</p>
            <div className="min-h-0 flex-1 space-y-2 overflow-y-auto p-3 text-xs">
              {/* Teams convention: own messages right-aligned in a solid
                  bubble, others left with sender name + time above. */}
              {chat.map((m) => {
                const time = new Date(m.createdAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
                if (m.kind === "system") {
                  return <p key={m.id} className="text-center italic text-white/50">{m.body}</p>;
                }
                if (m.kind === "announcement") {
                  return (
                    <div key={m.id} className="rounded-md border border-amber-400/40 bg-amber-400/10 p-2">
                      <p className="text-[10px] text-amber-300/80">{m.senderName} · {time} · announcement</p>
                      <p className="leading-snug text-white/90">{m.body}</p>
                    </div>
                  );
                }
                return m.mine ? (
                  <div key={m.id} className="flex flex-col items-end">
                    <div className="max-w-[85%] rounded-2xl rounded-br-md bg-indigo-500 px-3 py-1.5 text-sm leading-snug text-white shadow-sm">{m.body}</div>
                    <p className="mt-0.5 px-1 text-[10px] text-white/40">{time}</p>
                  </div>
                ) : (
                  <div key={m.id} className="flex flex-col items-start">
                    <p className="mb-0.5 px-1 text-[10px] text-white/50">{m.senderName} · {time}</p>
                    <div className="max-w-[85%] rounded-2xl rounded-bl-md bg-white/10 px-3 py-1.5 text-sm leading-snug text-white/90">{m.body}</div>
                  </div>
                );
              })}
              <div ref={bottomRef} />
            </div>
            <div className="flex gap-2 border-t border-white/10 p-2">
              {/* Plain input, NOT the shared <Input>: that component bakes in
                  bg-surface-sunken + focus-visible:bg-surface, which resolve to
                  the LIGHT theme's white surface inside this dark overlay — the
                  typed text was white-on-white. Explicit dark classes here have
                  no competing base styles to lose to. */}
              <input
                type="text"
                value={chatInput}
                onChange={(e) => setChatInput(e.target.value)}
                onKeyDown={(e) => { if (e.key === "Enter") void sendChat(); }}
                placeholder="Message everyone…"
                aria-label="Message everyone"
                className="h-9 min-w-0 flex-1 rounded-lg border border-white/15 bg-white/10 px-3 text-sm text-white placeholder:text-white/40 outline-none transition-colors focus:border-primary/60 focus:bg-white/15"
              />
              <Button size="icon" onClick={() => void sendChat()} aria-label="Send message">
                <Send className="h-4 w-4" aria-hidden />
              </Button>
            </div>
          </div>
        ) : null}

        {/* participants */}
        {showParticipants ? (
          <div className="flex w-80 shrink-0 flex-col border-l border-white/10 bg-slate-900/80">
            <p className="border-b border-white/10 px-3 py-2 text-xs font-semibold uppercase tracking-wide text-white/60">
              Participants ({tiles.length} in call)
            </p>
            <div className="min-h-0 flex-1 overflow-y-auto p-3 text-xs">
              {participants
                .filter((p) => p.status !== "declined")
                .map((p) => (
                  <div key={p.id} className="flex items-center justify-between gap-2 py-1.5">
                    <span className="min-w-0 truncate">
                      {p.role === "host" ? <Crown className="mr-1 inline h-3 w-3 text-amber-400" aria-hidden /> : null}
                      {p.name ?? "Member"}
                      {p.isMe ? " (you)" : ""}
                      {p.status === "waiting" ? <span className="ml-1 text-amber-300">· waiting</span> : null}
                    </span>
                    {isHost && p.status === "waiting" ? (
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={async () => {
                          try {
                            await api.post(`/meetings/${meeting.id}/admit`, { participantId: p.id });
                            setParticipants((list) => list.map((x) => (x.id === p.id ? { ...x, status: "admitted" } : x)));
                            setWaitCount((n) => Math.max(0, n - 1));
                            pushSystem(`${p.name ?? "Participant"} admitted.`);
                          } catch (err) {
                            pushSystem(`Could not admit ${p.name ?? "participant"} — please retry.`);
                          }
                        }}
                      >
                        Admit
                      </Button>
                    ) : (
                      <span className="text-white/40">{p.status}</span>
                    )}
                  </div>
                ))}
            </div>
          </div>
        ) : null}
      </div>

      {/* invite people (external guest link) */}
      {showInvite ? (
        <InviteDialog
          meetingId={meeting.id}
          title={meeting.title}
          guestAccess={guestAccessOn}
          isHost={isHost}
          onClose={() => setShowInvite(false)}
          onEnabled={() => setGuestAccessOn(true)}
        />
      ) : null}

      {/* control bar */}
      <div className="flex shrink-0 items-center justify-center gap-2 border-t border-white/10 px-4 py-3">
        <RoomButton active={micOn} danger={!micOn} onClick={() => void toggleMic()} label={micOn ? "Mute microphone" : "Unmute microphone"}>
          {micOn ? <Mic className="h-5 w-5" aria-hidden /> : <MicOff className="h-5 w-5" aria-hidden />}
        </RoomButton>
        <RoomButton active={camOn} danger={!camOn} onClick={() => void toggleCam()} label={camOn ? "Stop video" : "Start video"}>
          {camOn ? <VideoIcon className="h-5 w-5" aria-hidden /> : <VideoOff className="h-5 w-5" aria-hidden />}
        </RoomButton>
        <RoomButton active={sharing} onClick={() => void toggleShare()} label={sharing ? "Stop sharing" : "Share screen"}>
          <MonitorUp className="h-5 w-5" aria-hidden />
        </RoomButton>
        <RoomButton active={handRaised} onClick={raiseHand} label="Raise hand">
          <Hand className="h-5 w-5" aria-hidden />
        </RoomButton>
        <button
          onClick={() => void leave()}
          className="flex h-11 items-center gap-2 rounded-full bg-red-600 px-5 text-sm font-semibold transition-colors hover:bg-red-500"
          aria-label="Leave meeting"
        >
          <LogOut className="h-4 w-4" aria-hidden /> Leave
        </button>
        {isHost ? (
          <button
            onClick={() => void endForAll()}
            className="flex h-11 items-center rounded-full border border-red-400/60 px-4 text-sm font-semibold text-red-300 transition-colors hover:bg-red-600/20"
            aria-label="End meeting for everyone"
            title="End the meeting for everyone"
          >
            End
          </button>
        ) : null}
      </div>
    </div>
  );
}

/**
 * InviteDialog — mid-meeting share sheet. Shows the public guest join link
 * (/join/<id>) with copy + native share, and lets the host turn guest access
 * on without leaving the call (enable-only PATCH). Guests enter their name
 * (+ access code when set) and land in the waiting room when it's enabled.
 */
function InviteDialog({ meetingId, title, guestAccess, isHost, onClose, onEnabled }: {
  meetingId: string;
  title: string;
  guestAccess: boolean;
  isHost: boolean;
  onClose: () => void;
  onEnabled: () => void;
}) {
  const [origin, setOrigin] = useState("");
  const [copied, setCopied] = useState(false);
  const [enabling, setEnabling] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    setOrigin(window.location.origin);
  }, []);

  const link = origin ? `${origin}/join/${meetingId}` : "";

  async function copyLink() {
    if (!link) return;
    try {
      await navigator.clipboard.writeText(link);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      toast.error("Could not copy automatically — select the link and copy it.");
    }
  }

  async function shareLink() {
    if (!link) return;
    if (typeof navigator.share === "function") {
      try {
        await navigator.share({ title: `Join “${title}”`, text: `You're invited to join “${title}”.`, url: link });
        return;
      } catch {
        /* user cancelled or share failed — fall back to copy */
      }
    }
    void copyLink();
  }

  async function enableGuestAccess() {
    setEnabling(true);
    setErr(null);
    try {
      await api.patch(`/meetings/${meetingId}`, { guestAccess: true });
      onEnabled();
      toast.success("Guest access is on — the link is ready to share.");
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Could not enable guest access.");
    } finally {
      setEnabling(false);
    }
  }

  return (
    <div className="fixed inset-0 z-[70] flex items-center justify-center bg-black/60 p-4" role="dialog" aria-modal="true" aria-label="Invite people">
      <div className="w-full max-w-md rounded-2xl border border-white/10 bg-slate-900 p-5 shadow-2xl">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h2 className="text-sm font-semibold">Invite people</h2>
            <p className="mt-0.5 text-xs leading-relaxed text-white/60">
              Share this link with anyone outside the church — they join from their browser, no account needed.
            </p>
          </div>
          <button onClick={onClose} aria-label="Close invite dialog" className="shrink-0 rounded-lg p-1.5 hover:bg-white/10">
            <X className="h-4 w-4" aria-hidden />
          </button>
        </div>

        {/* guest link */}
        <div className="mt-4 space-y-2">
          <label htmlFor="invite-link" className="text-[11px] font-medium uppercase tracking-wide text-white/50">Guest join link</label>
          <div className="flex items-center gap-2">
            <input
              id="invite-link"
              readOnly
              value={link}
              onFocus={(e) => e.currentTarget.select()}
              className="min-w-0 flex-1 rounded-lg border border-white/15 bg-white/5 px-3 py-2 text-xs text-white/90 outline-none focus:border-white/40"
            />
            <button
              onClick={() => void copyLink()}
              disabled={!link}
              aria-label="Copy invite link"
              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-white/10 transition-colors hover:bg-white/20 disabled:opacity-40"
            >
              {copied ? <Check className="h-4 w-4 text-emerald-400" aria-hidden /> : <Copy className="h-4 w-4" aria-hidden />}
            </button>
            <button
              onClick={() => void shareLink()}
              disabled={!link}
              aria-label="Share invite link"
              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-white/10 transition-colors hover:bg-white/20 disabled:opacity-40"
            >
              <Share2 className="h-4 w-4" aria-hidden />
            </button>
          </div>
        </div>

        {/* guest access state */}
        {guestAccess ? (
          <p className="mt-3 rounded-lg border border-emerald-400/30 bg-emerald-400/10 px-3 py-2 text-xs leading-relaxed text-emerald-200">
            Guest access is <strong>on</strong>. Guests enter their name (and your meeting access code if one is set), then join — or wait in the lobby
            while the waiting room is active.
          </p>
        ) : (
          <div className="mt-3 space-y-2 rounded-lg border border-amber-400/30 bg-amber-400/10 px-3 py-2 text-xs leading-relaxed text-amber-200">
            <p>
              Guest access is <strong>off</strong> — the link won&apos;t work yet.
              {isHost ? " Turn it on below to start sharing." : " Only the host can turn it on."}
            </p>
            {isHost ? (
              <button
                onClick={() => void enableGuestAccess()}
                disabled={enabling}
                className="rounded-full bg-amber-400 px-3 py-1.5 text-xs font-semibold text-black transition-colors hover:bg-amber-300 disabled:opacity-60"
              >
                {enabling ? "Turning on…" : "Turn on guest access"}
              </button>
            ) : null}
            {err ? <p className="text-red-300">{err}</p> : null}
          </div>
        )}

        <p className="mt-3 text-[11px] leading-relaxed text-white/50">
          Church members keep joining from the Meetings tab in the app — this link is only for external guests.
        </p>
      </div>
    </div>
  );
}

function RoomButton({ children, onClick, label, active, danger }: {
  children: React.ReactNode;
  onClick: () => void;
  label: string;
  active?: boolean;
  danger?: boolean;
}) {
  return (
    <button
      onClick={onClick}
      aria-label={label}
      title={label}
      className={cn(
        "flex h-11 w-11 items-center justify-center rounded-full transition-colors",
        danger ? "bg-red-600/90 hover:bg-red-500" : active ? "bg-primary text-primary-foreground hover:bg-primary/80" : "bg-white/10 hover:bg-white/20",
      )}
    >
      {children}
    </button>
  );
}
