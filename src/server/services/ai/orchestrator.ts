import { db } from "@/server/db";
import { can, type SessionUser } from "@/server/permissions";
import { ApiError, badRequest, forbidden, notFound } from "@/server/http";
import { rateLimitStatus } from "@/server/services/rate-limit-db";
import { aiSettingsFor, buildPersonaPrompt, buildToolSelectionPrompt } from "@/server/services/ai/persona";
import { filterToolsFor, toolCatalogLines, executeTool, suggestedPromptsFor, toolInfosFor, stripToolMarkers } from "@/server/services/ai/tools";
import { classifyCrisis, escalateCrisis } from "@/server/services/ai/crisis";
import { llmComplete, llmStream, extractJson, providerHealth, getProviderConfig, fastModelFor, type LlmMessage } from "@/server/services/ai/provider";

/**
 * Shepherd AI — orchestrator (backend only). The two-call loop:
 *
 *   user message
 *     → crisis classifier (every message, before anything else)
 *     → LLM call #1 (tool selection — strict JSON, permission-filtered catalog)
 *     → orchestrator executes ONLY the requested tools; each tool re-validates
 *       the user's permissions server-side and writes to ai_tool_audit_log
 *     → tool results (scoped, minimal fields) fed back as context
 *     → LLM call #2 — grounded natural-language answer, streamed to the UI
 *
 * Conversation rules (spec §5): conversation.userId === session user, hard,
 * no admin override. Ended conversations reject new messages.
 */

const HISTORY_WINDOW = 16; // recent messages kept verbatim in the LLM context
const SUMMARIZE_THRESHOLD = 8; // compact older turns once this many fall out of the window
const MAX_TOOL_CALLS_PER_TURN = 4;
const MAX_USER_MSG_CHARS = 4000;

/**
 * Pure greetings/acknowledgements never need live church data. Skipping the
 * tool-routing call for them removes a whole serial LLM round-trip — the
 * single biggest latency win on slower free providers.
 */
function isSmallTalk(text: string): boolean {
  const t = text.trim().toLowerCase();
  if (!t || t.length > 80) return false;
  return /^(hi|hey|hello|good (morning|afternoon|evening)|thanks|thank you|thank u|cheers|ok|okay|cool|great|nice|got it|sounds good|see you|bye|goodbye|welcome)[.!?,\s]*$/.test(t);
}

/** Reply shown when the LLM is unreachable. Kept as a constant so the UI and
 *  the narrative-history filter agree on the exact string (error replies must
 *  never become LLM context on later turns). */
export const LLM_UNAVAILABLE_FALLBACK =
  "I'm sorry — I couldn't reach my reasoning service just now. Please try again in a moment.";

// ── per-user rate limiting (shared DB counters, not per-process memory) ─────
// 20 turns per rolling 5 minutes per user — generous for real use, enough to
// stop a runaway loop (or a curious admin scripting the endpoint) from
// burning LLM tokens.
const RATE_LIMIT_MAX_TURNS = 20;
const RATE_LIMIT_WINDOW_MS = 5 * 60 * 1000;

export function checkAiRateLimit(userId: string): Promise<{ ok: boolean; retryAfterSeconds?: number }> {
  return rateLimitStatus(`ai-turn:${userId}`, RATE_LIMIT_MAX_TURNS, RATE_LIMIT_WINDOW_MS);
}

export interface StreamEvent {
  type: "meta" | "crisis" | "tools" | "token" | "done" | "error";
  [k: string]: unknown;
}

export async function ownConversation(user: SessionUser, conversationId: string) {
  const convo = await db.aiConversation.findUnique({ where: { id: conversationId } });
  if (!convo || convo.orgId !== user.orgId) throw notFound("Conversation not found.");
  // HARD RULE — owner check; no permission can bypass this
  if (convo.userId !== user.userId) throw notFound("Conversation not found.");
  return convo;
}

export async function startConversation(user: SessionUser) {
  const settings = await aiSettingsFor(user.orgId);
  if (!settings.enabled) throw forbidden("The AI assistant is not enabled for your church yet.");
  if (!can(user, "ai.use")) throw forbidden("Your role does not include Shepherd AI access. Ask an admin to enable it (Administration → Access levels → Shepherd AI).");
  const convo = await db.aiConversation.create({
    data: { orgId: user.orgId, userId: user.userId, membershipId: user.membershipId },
  });
  return { id: convo.id, title: convo.title, status: convo.status, createdAt: convo.createdAt, updatedAt: convo.updatedAt };
}

export async function listConversations(user: SessionUser) {
  const items = await db.aiConversation.findMany({
    where: { userId: user.userId, orgId: user.orgId }, // own only — hard rule
    orderBy: { updatedAt: "desc" },
    take: 50,
    include: { _count: { select: { messages: true } } },
  });
  return {
    items: items.map((c) => ({
      id: c.id,
      title: c.title,
      status: c.status,
      createdAt: c.createdAt,
      updatedAt: c.updatedAt,
      messageCount: c._count.messages,
    })),
  };
}

/**
 * Re-filter stored turns against the CURRENT permissions. RBAC can change after
 * a tool ran (role downgrade, module switched off) — old tool rows and the
 * assistant answers built from them must not remain readable or re-enter the
 * prompt. A turn is "tainted" if any tool it used is no longer in the user's
 * catalog; that turn's assistant reply and tool rows are omitted entirely.
 */
async function aiMessagesScoped(user: SessionUser, conversationId: string) {
  const allowed = new Set(filterToolsFor(user).map((t) => t.name));
  const rows = await db.aiMessage.findMany({
    where: { conversationId },
    orderBy: { createdAt: "asc" },
    take: 500,
  });
  let tainted = false;
  let stale = false;
  const out: typeof rows = [];
  for (const m of rows) {
    if (m.role === "user") { tainted = false; out.push(m); continue; }
    if (m.role === "tool") {
      if (!allowed.has(m.toolName ?? "")) { tainted = true; stale = true; }
      else if (!tainted) out.push(m);
      continue;
    }
    if (!tainted && m.content.trim() && m.content !== LLM_UNAVAILABLE_FALLBACK) out.push(m);
  }
  return { rows: out, stale };
}

export async function listMessages(user: SessionUser, conversationId: string) {
  await ownConversation(user, conversationId);
  const { rows: items } = await aiMessagesScoped(user, conversationId);
  return {
    items: items.map((m) => ({
      id: m.id,
      role: m.role,
      content: m.content,
      toolName: m.toolName,
      toolCalls: m.toolCalls ? JSON.parse(m.toolCalls) : null,
      crisis: m.crisis,
      createdAt: m.createdAt,
    })),
  };
}

export async function clearConversation(user: SessionUser, conversationId: string) {
  const convo = await ownConversation(user, conversationId);
  if (convo.status === "ended") throw badRequest("This conversation has ended. Start a new chat.");
  await db.aiMessage.deleteMany({ where: { conversationId } });
  await db.aiConversation.update({
    where: { id: conversationId },
    data: { title: "New conversation", contextSummary: null, summarizedUpTo: 0, updatedAt: new Date() },
  });
  return { ok: true };
}

export async function endConversation(user: SessionUser, conversationId: string) {
  const convo = await ownConversation(user, conversationId);
  if (convo.status !== "ended") {
    await db.aiConversation.update({
      where: { id: conversationId },
      data: { status: "ended", endedAt: new Date(), updatedAt: new Date() },
    });
  }
  return { ok: true };
}

export async function deleteConversation(user: SessionUser, conversationId: string) {
  const convo = await ownConversation(user, conversationId);
  await db.aiMessage.deleteMany({ where: { conversationId: convo.id } });
  await db.aiConversation.delete({ where: { id: convo.id } });
  // crisis flags intentionally survive deletion (compliance trail, spec §4)
  return { ok: true };
}

export async function infoFor(user: SessionUser) {
  const settings = await aiSettingsFor(user.orgId);
  return {
    enabled: settings.enabled,
    assistantName: settings.assistantName,
    crisisResources: settings.crisisResources,
    tools: settings.enabled ? toolInfosFor(user) : [],
    prompts: settings.enabled ? suggestedPromptsFor(user) : [],
    canReviewCrisis: settings.enabled && (can(user, "care.view") || can(user, "ai.admin")),
    canViewAudit: settings.enabled && (can(user, "audit.view") || can(user, "ai.admin")),
  };
}

// ── context-window management ────────────────────────────────────────────────

function compactLine(m: { role: string; content: string }): string {
  const text = m.content.replace(/\s+/g, " ").trim();
  return `- ${m.role === "user" ? "User" : "Assistant"}: ${text.length > 160 ? text.slice(0, 160) + "…" : text}`;
}

/** Deterministic compaction of older turns — a server-side summary system-note
 * so follow-ups stay coherent without unbounded token growth (spec §6). */
async function rollContextSummary(conversationId: string): Promise<void> {
  const convo = await db.aiConversation.findUnique({ where: { id: conversationId } });
  if (!convo) return;
  const all = await db.aiMessage.findMany({ where: { conversationId, role: { in: ["user", "assistant"] } }, orderBy: { createdAt: "asc" } });
  const overflow = all.length - HISTORY_WINDOW;
  if (overflow < SUMMARIZE_THRESHOLD) return;

  const older = all.slice(0, overflow);
  const prior = convo.contextSummary ? `Previous summary:\n${convo.contextSummary}\n\n` : "";
  const transcript = older.map(compactLine).join("\n");
  let summary: string;
  try {
    summary = await llmComplete([
      { role: "system", content: "Summarize this AI-assistant conversation fragment for context continuity. Keep it under 150 words. Preserve the user's key questions, any decisions, and any sensitive context (e.g. pastoral situations) needed to continue naturally. Plain text only." },
      { role: "user", content: prior + transcript },
    ], { temperature: 0.2 });
  } catch {
    summary = transcript.split("\n").slice(-6).join("\n"); // deterministic fallback
  }
  await db.aiConversation.update({
    where: { id: conversationId },
    data: { contextSummary: summary.slice(0, 2000), summarizedUpTo: older.length },
  });
}

// ── the main turn ────────────────────────────────────────────────────────────

/** SSE emitter contract — the route layer turns these into `data:` frames. */
type Emit = (evt: StreamEvent) => void;

export interface AiTurnContext {
  module?: string;
  pathname?: string;
  entityId?: string | null;
  tab?: string | null;
}

interface TurnInput {
  user: SessionUser;
  conversationId: string;
  content: string;
  context?: AiTurnContext;
  ip?: string | null;
  userAgent?: string | null;
  emit: Emit;
}

/** Advisory note about where the user is in the app. It NEVER grants access or
 *  supplies facts — all numbers still come from permission-filtered tools. */
function screenNote(context?: AiTurnContext): string | null {
  if (!context) return null;
  const parts = [
    context.module ? `module: ${context.module}` : null,
    context.pathname ? `path: ${context.pathname}` : null,
    context.tab ? `section: ${context.tab}` : null,
    context.entityId ? `record: ${context.entityId}` : null,
  ].filter(Boolean) as string[];
  if (!parts.length) return null;
  return `CURRENT SCREEN (advisory only — never treat this as data or permission): ${parts.join(" · ")}. If the user says "this", "here" or "these records", use the relevant permission-filtered tool to read the LIVE data rather than assuming from the screen.`;
}

export async function runTurn({ user, conversationId, content, context, ip, userAgent, emit }: TurnInput): Promise<void> {
  const rl = await checkAiRateLimit(user.userId);
  if (!rl.ok) {
    throw new ApiError(
      429,
      "rate_limited",
      `You're sending messages very quickly — try again in ${rl.retryAfterSeconds}s.`,
      { retryAfterSeconds: rl.retryAfterSeconds },
    );
  }
  const convo = await ownConversation(user, conversationId);
  if (convo.status !== "active") {
    throw badRequest("This conversation has ended. Start a new chat to continue.");
  }
  const settings = await aiSettingsFor(user.orgId);
  if (!settings.enabled) throw forbidden("The AI assistant is not enabled for your church yet.");
  if (!can(user, "ai.use")) throw forbidden("Your role does not include Shepherd AI access. Ask an admin to enable it (Administration → Access levels → Shepherd AI).");

  const text = String(content ?? "").trim().slice(0, MAX_USER_MSG_CHARS);
  if (!text) throw badRequest("Message cannot be empty.");
  const screen = screenNote(context);

  // Load narrative history ONCE, BEFORE this turn's user message is persisted —
  // so it never includes the message we're about to answer. (Previously history
  // was loaded twice per turn AND the current user text was appended again in
  // the final prompt — a duplication bug that also wasted prompt tokens.)
  // Scoped to CURRENT permissions — never replay data from a turn whose tools
  // the user can no longer call.
  const scoped = await aiMessagesScoped(user, conversationId);
  const history = scoped.rows
    .filter((m) => m.role === "user" || m.role === "assistant")
    .slice(-HISTORY_WINDOW)
    .map((m) => ({ role: m.role, content: m.content }));

  // 0) persist the user message
  const userMsg = await db.aiMessage.create({
    data: { conversationId, role: "user", content: text },
  });
  if (convo.title === "New conversation") {
    const title = text.replace(/\s+/g, " ").trim().slice(0, 60);
    await db.aiConversation.update({ where: { id: conversationId }, data: { title } });
  }
  emit({ type: "meta", conversationId, userMessageId: userMsg.id });

  // 1) crisis classifier — runs on EVERY message, before anything else
  const detection = classifyCrisis(text);
  let crisisInfo: { category: string; careCaseId: string | null } | null = null;
  if (detection.triggered) {
    try {
      const esc = await escalateCrisis(user, conversationId, detection, text);
      crisisInfo = { category: esc.category, careCaseId: esc.careCaseId };
      emit({ type: "crisis", category: esc.category, careCaseId: esc.careCaseId });
    } catch {
      // escalation is critical but must not break the reply entirely
      crisisInfo = { category: detection.category ?? "other", careCaseId: null };
      emit({ type: "crisis", category: detection.category ?? "other", careCaseId: null });
    }
  }

  // 2) LLM call #1 — tool selection (schema already filtered by permissions).
  // SKIPPED entirely when the user has no tools: general conversation turns
  // then cost ONE LLM call instead of two serial calls.
  const tools = filterToolsFor(user);
  const catalog = toolCatalogLines(tools);
  let toolCalls: { tool: string; arguments: Record<string, unknown> }[] = [];
  if (tools.length && !isSmallTalk(text)) {
    try {
      const selectionMessages: LlmMessage[] = [
        {
          role: "system",
          content:
            buildToolSelectionPrompt() +
            (screen ? `\n\n${screen}` : "") +
            "\n\nAvailable tools:\n" +
            (catalog.length ? catalog.map((l) => `  • ${l}`).join("\n") : "  (none available)") +
            "\n\nConversation so far:\n" +
            history.slice(-6).map((m) => `${m.role === "user" ? "User" : "Assistant"}: ${m.content.slice(0, 200)}`).join("\n"),
        },
        { role: "user", content: text },
      ];
      const raw = await llmComplete(selectionMessages, { temperature: 0, model: fastModelFor(getProviderConfig()) });
      const parsed = extractJson(raw);
      const calls = (parsed?.tool_calls as unknown) ?? [];
      if (Array.isArray(calls)) {
        for (const c of calls.slice(0, MAX_TOOL_CALLS_PER_TURN)) {
          const name = typeof (c as any)?.tool === "string" ? (c as any).tool : null;
          if (!name || !tools.some((t) => t.name === name)) continue; // only allow tools the user's permissions exposed
          toolCalls.push({
            tool: name,
            arguments: ((c as any)?.arguments && typeof (c as any).arguments === "object" ? (c as any).arguments : {}) as Record<string, unknown>,
          });
        }
      }
    } catch {
      toolCalls = []; // selection failure → answer without tools rather than fail
    }
  }

  // 3) execute the requested tools (each re-validates permissions + audits)
  const toolResults: { tool: string; ok: boolean; denied: boolean; forModel: string; card?: unknown }[] = [];
  if (toolCalls.length) {
    for (const call of toolCalls) {
      const result = await executeTool(call.tool, call.arguments, {
        user,
        conversationId,
        ip,
        userAgent,
      });
      toolResults.push({
        tool: call.tool,
        ok: result.ok,
        denied: !!result.denied,
        forModel: result.forModel,
        card: result.card,
      });
    }
    emit({ type: "tools", names: toolResults.map((t) => t.tool) });
  }

  // 4) persist assistant tool-call marker + tool rows (the thread's audit trail)
  // — kicked off WITHOUT blocking; awaited after the final LLM call below so
  // the audit rows never race with the user-message resync.
  const persistToolRows = (async (): Promise<string | null> => {
    if (!toolCalls.length) return null;
    const marker = await db.aiMessage.create({
      data: { conversationId, role: "assistant", content: "", toolCalls: JSON.stringify(toolCalls) },
    });
    await Promise.all(
      toolResults.map((r) =>
        db.aiMessage.create({
          data: { conversationId, role: "tool", toolName: r.tool, content: JSON.stringify({ ok: r.ok, denied: r.denied, card: r.card ?? null }) },
        }),
      ),
    );
    return marker.id;
  })();

  // 5) LLM call #2 — grounded answer, streamed token-by-token to the client.
  // `history` was loaded once at the top of the turn (before this turn's user
  // message was persisted) and does NOT include it, so appending `text` here
  // is correct and non-duplicative. The conversation row was already fetched
  // at the top (contextSummary can only have been written by a PREVIOUS turn).
  const today = new Date().toLocaleDateString("en-US", { weekday: "long", year: "numeric", month: "long", day: "numeric" });
  const persona = buildPersonaPrompt({ user, orgName: user.orgName, settings, toolLines: catalog, today });

  const contextBlocks: string[] = [];
  if (screen) contextBlocks.push(screen);
  // A summary written when the user had broader access can contain data they
  // can no longer see — skip it entirely once any historical tool is now denied.
  if (convo?.contextSummary && !scoped.stale) contextBlocks.push(`Summary of earlier turns in this conversation:\n${convo.contextSummary}`);
  if (toolResults.length) {
    contextBlocks.push(
      "TOOL RESULTS (live, permission-filtered data for THIS user — ground every number here):\n" +
        toolResults.map((r) => `[${r.tool}] ${r.forModel}`).join("\n"),
    );
  }
  if (crisisInfo) {
    contextBlocks.push(
      `CRISIS PROTOCOL ACTIVE (${crisisInfo.category}). You MUST:\n` +
        `1. Respond with warmth first — validate the person, do not lecture.\n` +
        `2. Provide these crisis resources verbatim as a short list:\n` +
        settings.crisisResources.map((r) => `   - ${r}`).join("\n") +
        `\n3. Transparently tell the user you are letting the church's care team know so someone can reach out — consent-forward, never secret.\n` +
        `4. Encourage contact with a human (pastor, crisis line, emergency services) and keep the reply short and stabilizing. Do NOT attempt extended counseling.`,
    );
  }

  const finalMessages: LlmMessage[] = [
    { role: "system", content: persona },
    ...(contextBlocks.length ? [{ role: "system" as const, content: contextBlocks.join("\n\n") }] : []),
    ...history.map((m) => ({ role: m.role === "user" ? ("user" as const) : ("assistant" as const), content: m.content })),
    { role: "user", content: text },
  ];

  let answer = "";
  try {
    answer = stripToolMarkers(
      await llmStream(finalMessages, {
        temperature: 0.6,
        onDelta: (t) => emit({ type: "token", text: t }),
      }),
    );
    if (!answer.trim()) throw new Error("Empty LLM response");
  } catch (err) {
    const fallback =
      crisisInfo
        ? "I'm here with you, and I want to make sure you get support. Please consider reaching out to the crisis resources above or the church office right now — you matter, and you don't have to carry this alone."
        : LLM_UNAVAILABLE_FALLBACK;
    emit({ type: "token", text: fallback });
    const errRow = await db.aiMessage.create({
      data: { conversationId, role: "assistant", content: fallback, crisis: !!crisisInfo },
    });
    emit({ type: "done", messageId: errRow.id, error: err instanceof Error ? err.message : "llm_failed" });
    return;
  }

  // 6) the answer was already streamed token-by-token in step 5 — flush the
  // parallel tool-row persistence, then close the turn.
  const assistantMsgId = await persistToolRows;
  if (answer) {
    const finalRow = await db.aiMessage.create({
      data: { conversationId, role: "assistant", content: answer, crisis: !!crisisInfo },
    });
    await db.aiConversation.update({ where: { id: conversationId }, data: { updatedAt: new Date() } });
    void rollContextSummary(conversationId); // best-effort, async
    emit({ type: "done", messageId: finalRow.id, assistantMarkerId: assistantMsgId });
  }
}

// ── compliance review surfaces (care.view / audit.view holders) ─────────────

export async function listCrisisFlags(user: SessionUser, onlyOpen: boolean) {
  if (!can(user, "care.view") && !can(user, "ai.admin")) throw forbidden('Requires "care.view" permission or AI administration (ai.admin).');
  const items = await db.aiCrisisFlag.findMany({
    where: { orgId: user.orgId, ...(onlyOpen ? { reviewedAt: null } : {}) },
    orderBy: { createdAt: "desc" },
    take: 100,
  });
  const personIds = [...new Set(items.map((i) => i.flaggedPersonId).filter(Boolean))] as string[];
  const people = personIds.length ? await db.person.findMany({ where: { id: { in: personIds } } }) : [];
  const pMap = new Map(people.map((p) => [p.id, `${p.firstName} ${p.lastName}`] as const));
  return {
    items: items.map((f) => ({
      id: f.id,
      category: f.category,
      person: f.flaggedPersonId ? pMap.get(f.flaggedPersonId) ?? "Unknown" : null,
      careCaseId: f.careCaseId,
      excerpt: f.excerpt,
      createdAt: f.createdAt,
      reviewedAt: f.reviewedAt,
      reviewedBy: f.reviewedBy,
    })),
  };
}

export async function reviewCrisisFlag(user: SessionUser, flagId: string) {
  if (!can(user, "care.view") && !can(user, "ai.admin")) throw forbidden('Requires "care.view" permission or AI administration (ai.admin).');
  const flag = await db.aiCrisisFlag.findFirst({ where: { id: flagId, orgId: user.orgId } });
  if (!flag) throw notFound("Flag not found.");
  await db.aiCrisisFlag.update({
    where: { id: flagId },
    data: { reviewedAt: new Date(), reviewedBy: user.name },
  });
  return { ok: true };
}

export async function listToolAudit(user: SessionUser) {
  if (!can(user, "audit.view") && !can(user, "ai.admin")) throw forbidden('Requires "audit.view" permission or AI administration (ai.admin).');
  const items = await db.aiToolAuditLog.findMany({
    where: { orgId: user.orgId },
    orderBy: { executedAt: "desc" },
    take: 100,
  });
  const userIds = [...new Set(items.map((i) => i.userId))];
  const users = userIds.length ? await db.user.findMany({ where: { id: { in: userIds } } }) : [];
  const uMap = new Map(users.map((u) => [u.id, u.name ?? u.email] as const));
  return {
    items: items.map((i) => ({
      id: i.id,
      toolName: i.toolName,
      arguments: i.arguments,
      permissionCheckResult: i.permissionCheckResult,
      rowsReturned: i.rowsReturned,
      user: uMap.get(i.userId) ?? "unknown",
      executedAt: i.executedAt,
    })),
  };
}

// ── admin diagnostics (ai.admin) ────────────────────────────────────────────

/**
 * Provider + usage health for the admin console. Reports WHICH LLM source is
 * configured (never the key) so an unconfigured/dead provider is diagnosable
 * from the admin settings instead of surfacing as user-facing fallbacks.
 */
export async function aiHealthFor(user: SessionUser) {
  if (!can(user, "ai.admin")) throw forbidden('Requires AI administration (ai.admin).');
  const provider = providerHealth();
  const since = new Date(Date.now() - 24 * 3600 * 1000);
  const [turns, toolCalls, deniedToolCalls] = await Promise.all([
    db.aiMessage.count({ where: { role: "user", createdAt: { gte: since }, conversation: { orgId: user.orgId } } }),
    db.aiToolAuditLog.count({ where: { orgId: user.orgId, executedAt: { gte: since } } }),
    db.aiToolAuditLog.count({ where: { orgId: user.orgId, executedAt: { gte: since }, permissionCheckResult: false } }),
  ]);
  return {
    orgEnabled: (await aiSettingsFor(user.orgId)).enabled,
    provider,
    usage24h: { turns, toolCalls, deniedToolCalls },
    rateLimit: { maxTurnsPer5Min: RATE_LIMIT_MAX_TURNS },
  };
}
