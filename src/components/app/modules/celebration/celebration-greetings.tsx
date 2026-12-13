"use client";

/**
 * Celebration greetings panel.
 *
 * Auto-generated birthday & wedding-anniversary messages. No WhatsApp
 * API is involved: email goes out through the church's own SMTP settings
 * (automatically on the day, or on demand) as a text-only designed message,
 * and group delivery is one-tap — the admin copies the ready-to-post message.
 */
import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  CalendarHeart, Check, Copy, ImageDown, Mail, MessageCircle,
  Send, Settings2, Sparkles,
} from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { useApiQuery, type ModuleProps } from "@/components/app/shared";
import { api } from "@/lib/api";
import { cn } from "@/lib/utils";

export interface CelebrationGreeting {
  key: string;
  personId: string;
  type: "birthday" | "anniversary";
  name: string;
  coupleName: string | null;
  firstName: string;
  age: number | null;
  years: number | null;
  dateLabel: string;
  campusName: string | null;
  email: string | null;
  whatsappText: string;
  emailSubject: string;
  shareUrl: string;
  /** Designed 1080×1080 card (same image embedded in the email). */
  cardUrl: string;
  emailSentAt: string | null;
  sharedAt: string | null;
}

interface GreetingSettings {
  autoEmail: boolean;
  sendTime: string;
  groupLink: string;
  signature: string;
  birthdayTemplate: string;
  anniversaryTemplate: string;
  emailConfigured: boolean;
  logoUrl: string | null;
  canManage: boolean;
}

export function CelebrationGreetings({ user }: ModuleProps) {
  const qc = useQueryClient();
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);

  const greetingsQ = useApiQuery<CelebrationGreeting[]>(
    ["celebrations", "greetings", "today"],
    "/celebrations/greetings/today",
  );
  const settingsQ = useApiQuery<GreetingSettings>(
    ["celebrations", "greetings", "settings"],
    "/celebrations/greetings/settings",
  );

  const greetings = greetingsQ.data ?? [];
  const settings = settingsQ.data;
  const canManage = settings?.canManage ?? false;

  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ["celebrations", "greetings"] });
  };

  const copyText = async (text: string, label: string) => {
    try {
      await navigator.clipboard.writeText(text);
      toast.success(`${label} copied — paste it in your WhatsApp group.`);
    } catch {
      toast.error("Could not copy. Select the message and copy it manually.");
    }
  };

  /** Download the same designed card that is embedded in the celebrant's email. */
  const downloadCard = async (g: CelebrationGreeting) => {
    setBusy(`card-${g.key}`);
    try {
      const res = await fetch(g.cardUrl, { credentials: "include" });
      if (!res.ok) throw new Error("Card unavailable");
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `${g.type}-${slug(g.name)}.png`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      toast.success("Card downloaded — attach it when you post.");
    } catch {
      toast.error("Could not download the card image.");
    } finally {
      setBusy(null);
    }
  };

  /** One tap: copy the message, grab the card, open the group, record the share. */
  const postToGroup = async (g: CelebrationGreeting) => {
    await copyText(g.whatsappText, "Message");
    void downloadCard(g);
    if (settings?.groupLink) window.open(settings.groupLink, "_blank", "noopener,noreferrer");
    else window.open(g.shareUrl, "_blank", "noopener,noreferrer");
    try {
      await api.post("/celebrations/greetings/mark-shared", { personId: g.personId, type: g.type });
      refresh();
      toast.success("Ready to paste in the church group — card downloaded.");
    } catch {
      /* non-critical bookkeeping */
    }
  };

  const sendEmail = async (g: CelebrationGreeting) => {
    setBusy(g.key);
    try {
      const res = await api.post<{ ok: boolean; error?: string }>("/celebrations/greetings/send-email", {
        personId: g.personId,
        type: g.type,
      });
      if (!res.ok) toast.error(res.error ?? "Could not send the email.");
      else toast.success(`Greeting emailed to ${g.name}.`);
      refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not send the email.");
    } finally {
      setBusy(null);
    }
  };

  const openShare = (g: CelebrationGreeting) => {
    window.open(g.shareUrl, "_blank", "noopener,noreferrer");
  };

  if (greetingsQ.isLoading) return null;

  if (greetings.length === 0) {
    return (
      <Card className="border-dashed">
        <CardContent className="flex flex-col items-start gap-3 py-5 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-start gap-3">
            <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-muted">
              <Sparkles className="h-4 w-4 text-amber-500" aria-hidden />
            </span>
            <div>
              <p className="text-sm font-semibold">No celebrations today</p>
              <p className="text-xs text-muted-foreground">
                Greetings appear here on the day, ready to email or post in the church group.
                {settings?.autoEmail ? ` Automatic email is delivered once daily (preferred ${settings.sendTime}).` : ""}
              </p>
            </div>
          </div>
          {canManage ? (
            <Button variant="outline" size="sm" onClick={() => setSettingsOpen(true)}>
              <Settings2 className="h-4 w-4" /> Greeting settings
            </Button>
          ) : null}
        </CardContent>
      </Card>
    );
  }

  return (
    <Card className="overflow-hidden border-amber-200/70 bg-gradient-to-br from-amber-50/70 via-card to-card dark:border-amber-900/50 dark:from-amber-950/20">
      <CardContent className="space-y-3 p-4 sm:p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-amber-100 text-amber-700 dark:bg-amber-950 dark:text-amber-300">
              <CalendarHeart className="h-4 w-4" aria-hidden />
            </span>
            <div>
              <p className="text-sm font-semibold">
                Today&apos;s greetings
                <span className="ml-1.5 text-xs font-normal tabular-nums text-muted-foreground">
                  {greetings.length}
                </span>
              </p>
              <p className="text-xs text-muted-foreground">
                {settings?.autoEmail
                  ? `Automatic email is on — delivered once daily (preferred ${settings.sendTime}).`
                  : "Automatic email is off. Send manually or enable it in settings."}
                {settings && !settings.emailConfigured ? " Email (SMTP) isn’t configured yet." : ""}
              </p>
            </div>
          </div>
          {canManage ? (
            <Button variant="outline" size="sm" onClick={() => setSettingsOpen(true)}>
              <Settings2 className="h-4 w-4" /> Settings
            </Button>
          ) : null}
        </div>

        <ul className="space-y-2">
          {greetings.map((g) => {
            const isBirthday = g.type === "birthday";
            return (
              <li key={g.key} className="rounded-xl border bg-card/90 p-3 shadow-xs">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="flex min-w-0 items-start gap-3">
                    <img
                      src={g.cardUrl}
                      alt="Greeting card preview"
                      className="h-16 w-16 shrink-0 rounded-lg border object-cover shadow-sm"
                    />
                    <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-sm font-semibold">{g.name}</span>
                      {g.coupleName ? <span className="text-sm text-muted-foreground">&amp; {g.coupleName}</span> : null}
                      <Badge
                        variant="outline"
                        className={cn(
                          "text-[10px]",
                          isBirthday
                            ? "border-amber-300 text-amber-700 dark:border-amber-800 dark:text-amber-300"
                            : "border-rose-300 text-rose-700 dark:border-rose-800 dark:text-rose-300",
                        )}
                      >
                        {isBirthday ? "Birthday" : "Anniversary"}
                      </Badge>
                      {g.emailSentAt ? (
                        <Badge variant="secondary" className="gap-1 text-[10px]">
                          <Check className="h-3 w-3" /> Emailed
                        </Badge>
                      ) : null}
                      {g.sharedAt ? (
                        <Badge variant="secondary" className="gap-1 text-[10px]">
                          <Check className="h-3 w-3" /> Posted
                        </Badge>
                      ) : null}
                    </div>
                    <p className="mt-0.5 text-xs text-muted-foreground">
                      {g.dateLabel}
                      {isBirthday && g.age != null ? ` · turning ${g.age}` : ""}
                      {!isBirthday && g.years != null ? ` · ${g.years} year${g.years === 1 ? "" : "s"}` : ""}
                      {g.campusName ? ` · ${g.campusName}` : ""}
                    </p>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-1">
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => void copyText(g.whatsappText, "Message")}
                      title="Copy the ready-to-post message"
                    >
                      <Copy className="h-4 w-4" /> Copy
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => void downloadCard(g)}
                      disabled={busy === `card-${g.key}`}
                      title="Download the designed card with your church logo"
                    >
                      <ImageDown className="h-4 w-4" /> Card
                    </Button>
                    <Button variant="ghost" size="sm" onClick={() => openShare(g)} title="Open WhatsApp with the message ready">
                      <MessageCircle className="h-4 w-4 text-emerald-600 dark:text-emerald-400" /> WhatsApp
                    </Button>
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => void sendEmail(g)}
                      disabled={busy === g.key || !g.email || !settings?.emailConfigured}
                      title={!g.email ? "No email address on file" : "Send the designed email with card and logo"}
                    >
                      <Mail className="h-4 w-4" /> Email
                    </Button>
                    <Button
                      size="sm"
                      onClick={() => void postToGroup(g)}
                      title="Copy message, download card, open the group and record the share"
                    >
                      <Send className="h-4 w-4" /> Post to group
                    </Button>
                  </div>
                </div>

                <details className="group mt-2">
                  <summary className="cursor-pointer text-xs font-medium text-muted-foreground hover:text-foreground">
                    Preview message
                  </summary>
                  <pre className="mt-2 max-h-56 overflow-auto whitespace-pre-wrap rounded-lg bg-muted/60 p-3 text-xs leading-relaxed">
                    {g.whatsappText}
                  </pre>
                  <div className="mt-2 flex flex-wrap items-center gap-2 text-[11px] text-muted-foreground">
                    {settings?.groupLink ? (
                      <a href={settings.groupLink} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 underline">
                        <MessageCircle className="h-3 w-3" /> Open church group
                      </a>
                    ) : null}
                  </div>
                </details>
              </li>
            );
          })}
        </ul>

        <p className="text-[11px] leading-relaxed text-muted-foreground">
          <span className="font-medium">Post to group</span> copies the message, downloads the designed card,
          opens your church group and records the share — one tap. WhatsApp groups cannot be posted to by any
          official API, so the final paste is yours. Emails are sent automatically through your church SMTP.
        </p>
      </CardContent>

      {settingsOpen && settings ? (
        <GreetingSettingsDialog
          open={settingsOpen}
          onOpenChange={setSettingsOpen}
          settings={settings}
          user={user}
          onSaved={refresh}
        />
      ) : null}
    </Card>
  );
}

function GreetingSettingsDialog({
  open, onOpenChange, settings, user, onSaved,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  settings: GreetingSettings;
  user: ModuleProps["user"];
  onSaved: () => void;
}) {
  const [autoEmail, setAutoEmail] = useState(settings.autoEmail);
  const [sendTime, setSendTime] = useState(settings.sendTime);
  const [groupLink, setGroupLink] = useState(settings.groupLink);
  const [signature, setSignature] = useState(settings.signature);
  const [birthdayTemplate, setBirthdayTemplate] = useState(settings.birthdayTemplate);
  const [anniversaryTemplate, setAnniversaryTemplate] = useState(settings.anniversaryTemplate);
  const [saving, setSaving] = useState(false);

  const save = async () => {
    setSaving(true);
    try {
      await api.put("/celebrations/greetings/settings", {
        autoEmail, sendTime, groupLink, signature, birthdayTemplate, anniversaryTemplate,
      });
      toast.success("Greeting settings saved.");
      onSaved();
      onOpenChange(false);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not save settings.");
    } finally {
      setSaving(false);
    }
  };

  const vars = "{church} {first_name} {name} {couple} {age} {years} {campus} {verse} {signature} {date}";

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>Celebration greeting settings</DialogTitle>
          <DialogDescription>
            Birthday and anniversary messages are generated from your people records, branded with your
            church logo, and sent from {user.orgName}.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-5">
          <div className="flex items-start justify-between gap-4 rounded-xl border p-3">
            <div>
              <Label htmlFor="autoEmail" className="text-sm font-medium">Send greetings automatically</Label>
              <p className="mt-0.5 text-xs text-muted-foreground">
                Emails each celebrant automatically on their day with a designed card and your church logo.
                {settings.emailConfigured ? "" : " Configure email (SMTP) under Integrations first."}
              </p>
            </div>
            <Switch id="autoEmail" checked={autoEmail} onCheckedChange={setAutoEmail} />
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="sendTime">Preferred send time (24-hour)</Label>
              <Input id="sendTime" type="time" value={sendTime} onChange={(e) => setSendTime(e.target.value)} />
              <p className="text-[11px] text-muted-foreground">The daily scheduler delivers once per day; this is your reference time.</p>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="groupLink">Church WhatsApp group link</Label>
              <Input
                id="groupLink"
                value={groupLink}
                onChange={(e) => setGroupLink(e.target.value)}
                placeholder="https://chat.whatsapp.com/…"
              />
              <p className="text-[11px] text-muted-foreground">Optional. Makes “Post to group” open your group in one tap.</p>
            </div>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="signature">Sign-off</Label>
            <Input id="signature" value={signature} onChange={(e) => setSignature(e.target.value)} />
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="birthdayTemplate">Birthday message</Label>
            <Textarea
              id="birthdayTemplate"
              value={birthdayTemplate}
              onChange={(e) => setBirthdayTemplate(e.target.value)}
              rows={7}
              className="font-mono text-xs"
            />
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="anniversaryTemplate">Wedding anniversary message</Label>
            <Textarea
              id="anniversaryTemplate"
              value={anniversaryTemplate}
              onChange={(e) => setAnniversaryTemplate(e.target.value)}
              rows={7}
              className="font-mono text-xs"
            />
          </div>

          <p className="rounded-lg bg-muted/60 p-2.5 text-[11px] leading-relaxed text-muted-foreground">
            Available tags: <span className="font-mono">{vars}</span>. Use *asterisks* for bold in WhatsApp.
            Age, years, verse and signature are filled in automatically. Your church logo is taken from
            Integrations → Church Logo and appears on the card and at the top of every email.
          </p>
        </div>

        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button onClick={() => void save()} disabled={saving}>
            {saving ? "Saving…" : "Save settings"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function slug(name: string) {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "greeting";
}
