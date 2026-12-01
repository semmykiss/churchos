"use client";

/**
 * Offline action queue for the check-in kiosk — when the venue network drops,
 * check-in/checkout actions are queued in localStorage with a client-generated
 * id (clientRef) and replayed automatically when connectivity returns.
 *
 * Replay safety is server-enforced: AttendanceRecord carries
 * @@unique([orgId, clientRef]) and the kiosk endpoints return the original
 * record for a replayed clientRef, so flushing twice never double-checks-in.
 *
 * Online/offline detection trusts `online`/`offline` EVENTS only —
 * navigator.onLine lies (see documents-module). A failed POST is also proof
 * of being offline, whatever the flag says.
 */

const QUEUE_KEY = "chms:kiosk-queue-v1";

export type QueuedKind = "checkin" | "checkout";

export interface QueuedAction {
  clientRef: string; // crypto.randomUUID() — the server's dedupe key
  kind: QueuedKind;
  payload: Record<string, unknown>; // kiosk endpoint body (token added at flush)
  queuedAt: string; // ISO
  summary: string; // human label for the kiosk banner ("2 kids · Adebayo family")
}

type Listener = (queue: QueuedAction[]) => void;

let listeners = new Set<Listener>();
let cache: QueuedAction[] | null = null;

function load(): QueuedAction[] {
  if (cache) return cache;
  try {
    const raw = localStorage.getItem(QUEUE_KEY);
    const parsed = raw ? (JSON.parse(raw) as unknown) : [];
    cache = Array.isArray(parsed) ? (parsed as QueuedAction[]) : [];
  } catch {
    cache = [];
  }
  return cache;
}

function save(queue: QueuedAction[]) {
  cache = queue;
  try {
    localStorage.setItem(QUEUE_KEY, JSON.stringify(queue));
  } catch {
    /* storage full/blocked — the in-memory copy still works for this session */
  }
  listeners.forEach((fn) => fn(cache!));
}

/** Current queue (shared across kiosk instances via the module cache). */
export function getQueue(): QueuedAction[] {
  return [...load()];
}

export function queueSize(): number {
  return load().length;
}

export function subscribeQueue(fn: Listener): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

/** Queue an action when a send fails offline. Returns the clientRef to display. */
export function enqueueOffline(kind: QueuedKind, payload: Record<string, unknown>, summary: string): QueuedAction {
  const action: QueuedAction = {
    clientRef: crypto.randomUUID(),
    kind,
    payload,
    queuedAt: new Date().toISOString(),
    summary,
  };
  save([...load(), action]);
  return action;
}

export function isNetworkError(err: unknown): boolean {
  // fetch() rejects with TypeError on network failure; ApiError means the
  // server answered (a 4xx/5xx is NOT offline — never queue those)
  return err instanceof TypeError || (err instanceof Error && err.message === "NetworkError when attempting to fetch resource.");
}

/** Remove one action (after a successful flush or a permanent rejection). */
function removeRef(clientRef: string) {
  save(load().filter((a) => a.clientRef !== clientRef));
}

export interface FlushResult {
  synced: number;
  remaining: number;
  /** refs rejected non-retryably (4xx) — dropped with the error surfaced */
  dropped: Array<{ summary: string; error: string }>;
}

/**
 * Replay queued actions against the kiosk endpoints. `send` does the actual
 * POST (so the kiosk owns its auth token + error handling) and must THROW on
 * failure. Network failures stop the flush and keep items queued; a 4xx drop
 * that item permanently (bad token, missing child) — the server would reject
 * it every retry.
 */
export async function flushQueue(
  send: (kind: QueuedKind, payload: Record<string, unknown>, clientRef: string) => Promise<void>,
): Promise<FlushResult> {
  const queue = load();
  const dropped: FlushResult["dropped"] = [];
  let synced = 0;

  for (const action of queue) {
    try {
      await send(action.kind, action.payload, action.clientRef);
      removeRef(action.clientRef);
      synced++;
    } catch (err) {
      if (isNetworkError(err)) {
        // still offline — stop here, keep the rest queued in order
        break;
      }
      const message = err instanceof Error ? err.message : "Rejected by the server";
      dropped.push({ summary: action.summary, error: message });
      removeRef(action.clientRef);
    }
  }

  return { synced, remaining: queueSize(), dropped };
}
