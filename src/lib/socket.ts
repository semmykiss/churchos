"use client";

/**
 * Chat websocket client (FRONTEND ONLY).
 * Connects to the chat socket.io service through the gateway
 * (`/?XTransformPort=3003`) or, on direct Windows deployments without the
 * gateway, to NEXT_PUBLIC_CHAT_WS_URL (e.g. http://localhost:3003).
 *
 * Auth: a short-lived ticket (the session id) is fetched from
 * POST /chat/socket-ticket and validated server-side on handshake.
 */
import { io, type Socket } from "socket.io-client";
import { api } from "@/lib/api";

let socket: Socket | null = null;
let connecting: Promise<Socket> | null = null;
// Set when no socket service is reachable at all (e.g. serverless hosting).
// The UI then uses the SSE/HTTP live fallback instead of retrying forever.
let unavailable = false;

function gatewayUrl(): string {
  return process.env.NEXT_PUBLIC_CHAT_WS_URL || "/?XTransformPort=3003";
}

/**
 * Same-origin gateway probe: when no chat service is mounted (serverless
 * hosting), the "gateway" path is just the Next.js app, so a real socket
 * attempt would spam failed WebSocket handshakes. A single Engine.IO polling
 * handshake reveals whether the service exists without touching the console.
 * Explicit NEXT_PUBLIC_CHAT_WS_URL deployments are trusted and skipped.
 */
async function socketServiceReachable(): Promise<boolean> {
  if (process.env.NEXT_PUBLIC_CHAT_WS_URL) return true;
  try {
    const url = `${gatewayUrl()}&EIO=4&transport=polling`;
    const res = await fetch(url, { method: "GET", credentials: "omit", cache: "no-store" });
    if (!res.ok) return false;
    const type = res.headers.get("content-type") ?? "";
    if (!type.includes("text/plain")) return false; // HTML app shell, not Engine.IO
    const body = await res.text();
    return body.startsWith("0");
  } catch {
    return false;
  }
}

export function chatSocket(): Socket | null {
  return socket;
}

export async function getChatSocket(): Promise<Socket> {
  if (socket) return socket;
  if (unavailable) throw new Error("Chat socket service unavailable");
  if (connecting) return connecting;

  connecting = (async () => {
    if (!(await socketServiceReachable())) {
      unavailable = true;
      throw new Error("Chat socket service unavailable");
    }
    const { ticket } = await api.post<{ ticket: string }>("/chat/socket-ticket");
    const s = io(gatewayUrl(), {
      path: "/",
      transports: ["websocket", "polling"],
      auth: { ticket },
      reconnection: true,
      reconnectionAttempts: 10,
      reconnectionDelay: 1000,
      timeout: 10000,
    });
    // If the service is simply not deployed (e.g. Vercel), stop after a few
    // attempts and let the SSE fallback own live updates.
    let failed = 0;
    let everConnected = false;
    s.on("connect", () => {
      everConnected = true;
      failed = 0;
    });
    s.on("connect_error", () => {
      if (everConnected) return;
      failed += 1;
      if (failed >= 3) {
        unavailable = true;
        socket = null;
        s.disconnect();
      }
    });
    // rotate the ticket on reconnects (cheap; keeps the handshake valid)
    s.on("reconnect_attempt", async () => {
      try {
        const t = await api.post<{ ticket: string }>("/chat/socket-ticket");
        s.auth = { ticket: t.ticket };
      } catch {
        // session gone — the handshake will fail and the UI can react
      }
    });
    socket = s;
    return s;
  })();

  try {
    return await connecting;
  } finally {
    connecting = null;
  }
}

export function disconnectChatSocket() {
  socket?.disconnect();
  socket = null;
  unavailable = false;
}
