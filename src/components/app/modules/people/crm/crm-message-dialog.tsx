"use client";

/**
 * People CRM — "Message selection" composer (bulk bar → explicit ids only).
 *
 * Three-step flow, all consent-safe:
 *   1. Compose — pick a route (cascade / email / sms) + write the message.
 *      Only routes the viewer may actually send on are offered.
 *   2. Review — POST /comms/selection-preview shows how many of the selected
 *      people are REALLY contactable after consent + do-not-contact +
 *      addressability filtering (no send permission needed to preview).
 *   3. Send — creates the Message + recipients and fires it via the standard
 *      /comms/messages + /messages/:id/send contract, so it appears in the
 *      Communications module history like any other broadcast.
 *
 * Explicit selection only: "select all N matching" messaging is intentionally
 * out of scope here (use Communications → audience segments for that).
 */
import { useMemo, useState } from "react";
import { AlertTriangle, ArrowRight, Loader2, Mail, MessageSquare, Send, Smartphone, Users } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Textarea } from "@/components/ui/textarea";
import { api } from "@/lib/api";
import { cn } from "@/lib/utils";
import { errMessage } from "@/components/app/pipeline/pipeline-shared";

type Route = "cascade" | "email" | "sms";

interface PreviewResp {
  channel: Route;
  selected: number;
  count: number;
  sample?: { name: string; firstChannel?: string }[];
  byFirstChannel?: Record<string, number>;
  creditsEstimate?: number;
}

interface MessageResp {
  id: string;
  recipientCount: number;
  creditsEstimate?: number;
}

const CHANNEL_SEND_PERMISSION: Record<string, string> = {
  sms: "comms.sms.send",
  email: "comms.email.send",
  whatsapp: "comms.whatsapp.send",
};

/** Client-side mirror of canSendChannel (server still decides for real). */
function canSend(userPerms: string[], route: Route): boolean {
  if (route === "cascade") {
    return userPerms.some((p) => p === "comms.send" || Object.values(CHANNEL_SEND_PERMISSION).includes(p));
  }
  return userPerms.some((p) => p === "comms.send" || p === CHANNEL_SEND_PERMISSION[route]);
}

export function MessageSelectionDialog({ personIds, permissions, onClose }: {
  personIds: string[];
  permissions: string[];
  onClose: () => void;
}) {
  const [route, setRoute] = useState<Route | null>(null);
  const [subject, setSubject] = useState("");
  const [body, setBody] = useState("");
  const [phase, setPhase] = useState<"compose" | "review" | "sending" | "sent">("compose");
  const [preview, setPreview] = useState<PreviewResp | null>(null);
  const [busy, setBusy] = useState(false);

  const availableRoutes = useMemo(() => {
    const routes: { id: Route; label: string; icon: React.ElementType; hint: string }[] = [];
    if (canSend(permissions, "cascade")) {
      routes.push({ id: "cascade", label: "Smart cascade", icon: MessageSquare, hint: "WhatsApp → SMS → Email per person's preference" });
    }
    if (canSend(permissions, "email")) {
      routes.push({ id: "email", label: "Email", icon: Mail, hint: "Opted-in email addresses only" });
    }
    if (canSend(permissions, "sms")) {
      routes.push({ id: "sms", label: "SMS", icon: Smartphone, hint: "Opted-in phone numbers only" });
    }
    return routes;
  }, [permissions]);

  if (availableRoutes.length === 0) {
    return (
      <Dialog open onOpenChange={(o) => !o && onClose()}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Messaging not available</DialogTitle>
            <DialogDescription>
              Your role doesn&apos;t include a message-sending permission (comms.send, comms.whatsapp.send,
              comms.sms.send or comms.email.send). Ask an admin to enable it.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter><Button onClick={onClose}>Close</Button></DialogFooter>
        </DialogContent>
      </Dialog>
    );
  }

  async function review() {
    if (!route || !body.trim()) return;
    setBusy(true);
    try {
      const res = await api.post<PreviewResp>("/comms/selection-preview", { personIds, channel: route });
      setPreview(res);
      setPhase("review");
    } catch (err) {
      toast.error(errMessage(err));
    } finally {
      setBusy(false);
    }
  }

  async function send() {
    if (!route || !body.trim()) return;
    setBusy(true);
    try {
      // 1) create the message with the explicit audience (consent re-applied server-side)
      // Route contract: message create/send live under bare "messages" (see
      // routes/comms.ts); only the preview/credit helpers use the comms/ prefix.
      const msg = await api.post<MessageResp>("/messages", {
        channel: route,
        subject: route === "email" ? subject.trim() || undefined : undefined,
        bodyText: body.trim(),
        audience: { segment: { personIds } },
      });
      // 2) fire it now
      await api.post(`/messages/${msg.id}/send`);
      setPhase("sent");
      toast.success(`Message sent to ${msg.recipientCount} ${msg.recipientCount === 1 ? "person" : "people"}.`);
    } catch (err) {
      toast.error(errMessage(err));
      setPhase("compose"); // let them retry without retyping
    } finally {
      setBusy(false);
    }
  }

  const unreachable = preview ? preview.selected - preview.count : 0;

  return (
    <Dialog open onOpenChange={(o) => { if (!o && !busy) onClose(); }}>
      <DialogContent className="sm:max-w-lg">
        {phase === "compose" ? (
          <>
            <DialogHeader>
              <DialogTitle className="flex items-center gap-2">
                <Users className="h-4 w-4" aria-hidden /> Message {personIds.length} selected {personIds.length === 1 ? "person" : "people"}
              </DialogTitle>
              <DialogDescription>
                Only people who have opted in to the chosen channel will be contacted — consent is applied
                automatically before anything sends.
              </DialogDescription>
            </DialogHeader>

            <div className="space-y-4">
              <div className="space-y-2" role="radiogroup" aria-label="Message route">
                {availableRoutes.map((r) => {
                  const Icon = r.icon;
                  return (
                    <button
                      key={r.id}
                      type="button"
                      role="radio"
                      aria-checked={route === r.id}
                      disabled={busy}
                      onClick={() => setRoute(r.id)}
                      className={cn(
                        "flex w-full items-start gap-3 rounded-lg border p-3 text-left transition-colors",
                        route === r.id ? "border-primary bg-primary/5" : "hover:bg-muted/60",
                      )}
                    >
                      <Icon className="mt-0.5 h-4 w-4 shrink-0 text-primary" aria-hidden />
                      <span className="min-w-0">
                        <span className="block text-sm font-medium">{r.label}</span>
                        <span className="block text-xs text-muted-foreground">{r.hint}</span>
                      </span>
                    </button>
                  );
                })}
              </div>

              {route === "email" ? (
                <div className="space-y-1.5">
                  <Label htmlFor="msg-subject">Subject</Label>
                  <Input id="msg-subject" value={subject} onChange={(e) => setSubject(e.target.value)} placeholder="Subject line" />
                </div>
              ) : null}

              <div className="space-y-1.5">
                <Label htmlFor="msg-body">Message</Label>
                <Textarea
                  id="msg-body"
                  value={body}
                  onChange={(e) => setBody(e.target.value)}
                  placeholder="Write your message…"
                  className="min-h-[110px]"
                />
                {route === "sms" ? (
                  <p className="text-xs text-muted-foreground">{body.trim().length} characters · {Math.max(1, Math.ceil(body.trim().length / 160))} SMS segment(s) per recipient</p>
                ) : null}
              </div>
            </div>

            <DialogFooter>
              <Button variant="outline" onClick={onClose} disabled={busy}>Cancel</Button>
              <Button onClick={() => void review()} disabled={!route || !body.trim() || busy}>
                Review audience <ArrowRight className="h-3.5 w-3.5" aria-hidden />
              </Button>
            </DialogFooter>
          </>
        ) : phase === "review" && preview ? (
          <>
            <DialogHeader>
              <DialogTitle className="flex items-center gap-2">
                <Users className="h-4 w-4" aria-hidden /> {preview.count} of {preview.selected} will receive this
              </DialogTitle>
              <DialogDescription>
                {unreachable === 0
                  ? "Everyone selected is contactable on this route."
                  : `${unreachable} ${unreachable === 1 ? "person will be" : "people will be"} skipped — no consent, no address on this channel, or do-not-contact.`}
              </DialogDescription>
            </DialogHeader>

            <div className="space-y-3">
              {preview.byFirstChannel ? (
                <div className="flex flex-wrap gap-1.5">
                  {Object.entries(preview.byFirstChannel).map(([ch, n]) => (
                    <Badge key={ch} variant="secondary" className="capitalize">{ch}: {n}</Badge>
                  ))}
                </div>
              ) : null}
              {preview.creditsEstimate ? (
                <p className="text-xs text-muted-foreground">Estimated cost: {preview.creditsEstimate} SMS credit{preview.creditsEstimate === 1 ? "" : "s"}.</p>
              ) : null}
              {preview.sample?.length ? (
                <div className="rounded-lg border p-3">
                  <p className="mb-1.5 text-xs font-semibold text-muted-foreground">First recipients</p>
                  <ul className="space-y-1 text-sm">
                    {preview.sample.map((s) => (
                      <li key={s.name} className="flex items-center justify-between gap-2">
                        <span className="truncate">{s.name}</span>
                        {s.firstChannel ? <Badge variant="outline" className="capitalize">{s.firstChannel}</Badge> : null}
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}
              {preview.count === 0 ? (
                <p className="flex items-center gap-2 rounded-lg border border-dashed px-3 py-3 text-sm text-muted-foreground">
                  <AlertTriangle className="h-4 w-4 text-warning" aria-hidden />
                  Nobody in this selection has consented to this channel. Nothing will send.
                </p>
              ) : (
                <div className="rounded-lg border bg-muted/40 p-3">
                  <p className="whitespace-pre-wrap text-sm">{body}</p>
                </div>
              )}
            </div>

            <DialogFooter>
              <Button variant="outline" onClick={() => setPhase("compose")} disabled={busy}>Back</Button>
              <Button onClick={() => void send()} disabled={busy || preview.count === 0}>
                {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <Send className="h-3.5 w-3.5" aria-hidden />}
                Send now
              </Button>
            </DialogFooter>
          </>
        ) : (
          <>
            <DialogHeader>
              <DialogTitle>Message sent</DialogTitle>
              <DialogDescription>
                Delivered through the same pipeline as Communications broadcasts — delivery status and any SMS
                credits used are tracked there.
              </DialogDescription>
            </DialogHeader>
            <DialogFooter><Button onClick={onClose}>Done</Button></DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
