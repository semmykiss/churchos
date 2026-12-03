"use client";

/**
 * Campaigns — reusable templates, per-recipient personalization, tracked links,
 * open/click analytics and one-click unsubscribe. Built on the consent-aware
 * audience resolver, so a campaign can never outrun someone's opt-in.
 */
import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { api, ApiError } from "@/lib/api";
import { LIFECYCLE_STAGES, STAGE_LABELS } from "@/lib/types";
import { toast } from "sonner";
import { useApiQuery, Section, EmptyState } from "@/components/app/shared";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import {
  Eye, FileText, Mail, MousePointerClick, Plus, Send, Sparkles, Trash2, TrendingUp, Users,
} from "lucide-react";

interface Template {
  id: string;
  name: string;
  subject: string;
  bodyText: string;
  category: "operational" | "marketing";
  createdAt: string;
}

interface CampaignStat {
  id: string;
  name: string;
  channel: string;
  subject: string | null;
  sentAt: string | null;
  total: number;
  delivered: number;
  bounced: number;
  failed: number;
  opened: number;
  clicked: number;
  unsubscribed: number;
}

interface Preview {
  person: string;
  subject: string;
  text: string;
}

function pct(n: number, total: number) {
  return total > 0 ? Math.round((n / total) * 100) : 0;
}

export function CampaignsTab({ canSend }: { canSend: boolean }) {
  const qc = useQueryClient();
  const templatesQ = useApiQuery<Template[]>(["campaigns", "templates"], "/campaigns/templates");
  const statsQ = useApiQuery<CampaignStat[]>(["campaigns", "stats"], "/campaigns/stats");
  const templates = templatesQ.data ?? [];
  const stats = statsQ.data ?? [];

  const [showCreate, setShowCreate] = useState(false);
  const [name, setName] = useState("");
  const [subject, setSubject] = useState("");
  const [body, setBody] = useState("");
  const [category, setCategory] = useState("operational");
  const [templateId, setTemplateId] = useState("");
  const [channel, setChannel] = useState("email");
  const [stage, setStage] = useState("");
  const [preview, setPreview] = useState<Preview | null>(null);
  const [busy, setBusy] = useState(false);

  const selected = templates.find((t) => t.id === templateId) ?? templates[0];

  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ["campaigns"] });
  };

  async function createTemplate() {
    setBusy(true);
    try {
      const next = await api.post<Template[]>("/campaigns/templates", { name, subject, bodyText: body, category });
      setTemplateId(next[0]?.id ?? "");
      setName(""); setSubject(""); setBody(""); setShowCreate(false);
      toast.success("Template saved.");
      refresh();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not save the template.");
    } finally { setBusy(false); }
  }

  async function removeTemplate(id: string) {
    try {
      await api.del(`/campaigns/templates/${id}`);
      if (templateId === id) setTemplateId("");
      toast.success("Template removed.");
      refresh();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not remove the template.");
    }
  }

  async function showPreview() {
    try {
      const p = await api.post<Preview>("/campaigns/preview", {
        templateId: selected?.id ?? "",
        bodyText: selected?.bodyText ?? "",
        subject: selected?.subject ?? "",
      });
      setPreview(p);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not render a preview.");
    }
  }

  async function send() {
    if (!selected) return;
    setBusy(true);
    try {
      const res = await api.post<{ recipients: number; delivered: number }>("/campaigns/send", {
        templateId: selected.id,
        channel,
        segment: { stage: stage ? [stage] : undefined },
      });
      toast.success(`Campaign sent to ${res.recipients} person(s).`);
      refresh();
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : e instanceof Error ? e.message : "Could not send the campaign.");
    } finally { setBusy(false); }
  }

  return (
    <div className="space-y-6">
      <div className="grid gap-5 lg:grid-cols-2">
        {/* Templates */}
        <Section title="Templates" description="Reusable messages with {{firstName}}, {{church}} and {{unsubscribe}} tokens." actions={
          canSend ? <Button size="sm" variant="outline" className="h-11 gap-1.5 lg:h-8" onClick={() => setShowCreate((v) => !v)}>
            {showCreate ? "Cancel" : <><Plus className="h-3.5 w-3.5" /> New template</>}
          </Button> : null
        }>
          <Card>
            <CardContent className="space-y-3 px-4 py-4">
              {showCreate ? (
                <div className="space-y-3 rounded-xl border border-border bg-surface-sunken/50 p-4">
                  <div className="grid gap-3 sm:grid-cols-2">
                    <div className="space-y-1.5">
                      <Label htmlFor="tpl-name">Name</Label>
                      <Input id="tpl-name" value={name} onChange={(e) => setName(e.target.value)} placeholder="Weekly note" />
                    </div>
                    <div className="space-y-1.5">
                      <Label htmlFor="tpl-subject">Subject</Label>
                      <Input id="tpl-subject" value={subject} onChange={(e) => setSubject(e.target.value)} placeholder="Hello {{firstName}}" />
                    </div>
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="tpl-body">Message</Label>
                    <Textarea id="tpl-body" rows={5} value={body} onChange={(e) => setBody(e.target.value)} placeholder={"Hi {{firstName}},\n\nSee you at {{church}} this Sunday.\nhttps://yourchurch.example/visit\n\n{{unsubscribe}}"} />
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <Select value={category} onValueChange={setCategory}>
                      <SelectTrigger className="w-44" aria-label="Consent category"><SelectValue /></SelectTrigger>
                      <SelectContent>
                        <SelectItem value="operational">Operational</SelectItem>
                        <SelectItem value="marketing">Marketing</SelectItem>
                      </SelectContent>
                    </Select>
                    <Button size="sm" disabled={busy || !name.trim() || !body.trim()} onClick={() => void createTemplate()}>
                      <Plus className="h-3.5 w-3.5" /> Save template
                    </Button>
                  </div>
                </div>
              ) : null}

              {templates.length === 0 ? (
                <EmptyState icon={FileText} title="No templates yet" description="Create one to start sending personalized campaigns." />
              ) : (
                <ul className="divide-y">
                  {templates.map((t) => (
                    <li key={t.id} className="flex items-start gap-3 py-3 first:pt-0 last:pb-0">
                      <button
                        type="button"
                        disabled={!canSend}
                        onClick={() => { setTemplateId(t.id); setPreview(null); }}
                        className={`min-w-0 flex-1 rounded-lg p-2 text-left transition-colors ${selected?.id === t.id ? "bg-primary/5" : "hover:bg-surface-sunken"}`}
                      >
                        <span className="flex items-center gap-2">
                          <span className="truncate text-sm font-medium text-ink">{t.name}</span>
                          <Badge variant="outline" className="border-transparent bg-muted text-[10px] text-muted-foreground">{t.category}</Badge>
                        </span>
                        <span className="mt-0.5 block truncate text-xs text-ink-muted">{t.subject}</span>
                      </button>
                      {canSend ? (
                        <Button variant="ghost" size="icon" className="h-8 w-8 text-ink-muted" aria-label={`Delete ${t.name}`} onClick={() => void removeTemplate(t.id)}>
                          <Trash2 className="h-3.5 w-3.5" aria-hidden />
                        </Button>
                      ) : null}
                    </li>
                  ))}
                </ul>
              )}
            </CardContent>
          </Card>
        </Section>

        {/* Composer */}
        <Section title="Compose & send" description="Consent, do-not-contact and per-channel opt-ins are always enforced.">
          <Card>
            <CardContent className="space-y-4 px-4 py-4">
              <div className="space-y-1.5">
                <Label>Template</Label>
                <Select value={selected?.id ?? ""} onValueChange={(v) => { setTemplateId(v); setPreview(null); }}>
                  <SelectTrigger><SelectValue placeholder="Choose a template" /></SelectTrigger>
                  <SelectContent>
                    {templates.map((t) => <SelectItem key={t.id} value={t.id}>{t.name}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
              <div className="grid gap-4 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label>Channel</Label>
                  <RadioGroup value={channel} onValueChange={setChannel} className="flex gap-4">
                    <Label htmlFor="c-email" className="flex cursor-pointer items-center gap-2 text-sm font-normal">
                      <RadioGroupItem value="email" id="c-email" /> Email
                    </Label>
                    <Label htmlFor="c-sms" className="flex cursor-pointer items-center gap-2 text-sm font-normal">
                      <RadioGroupItem value="sms" id="c-sms" /> SMS
                    </Label>
                  </RadioGroup>
                </div>
                <div className="space-y-1.5">
                  <Label>Audience stage</Label>
                  <Select value={stage} onValueChange={setStage}>
                    <SelectTrigger><SelectValue placeholder="Everyone consenting" /></SelectTrigger>
                    <SelectContent>
                      {LIFECYCLE_STAGES.map((s) => <SelectItem key={s} value={s}>{STAGE_LABELS[s] ?? s}</SelectItem>)}
                    </SelectContent>
                  </Select>
                </div>
              </div>

              {selected ? (
                <div className="rounded-xl border border-border bg-surface-sunken/50 p-3">
                  <p className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-ink-muted">
                    <Sparkles className="h-3.5 w-3.5 text-primary" aria-hidden /> Template content
                  </p>
                  <p className="mt-2 text-sm font-medium text-ink">{selected.subject}</p>
                  <p className="mt-1 whitespace-pre-wrap text-xs leading-relaxed text-ink-secondary">{selected.bodyText}</p>
                </div>
              ) : null}

              <div className="flex flex-wrap gap-2">
                <Button variant="outline" size="sm" disabled={!selected} onClick={() => void showPreview()}>
                  <Eye className="h-3.5 w-3.5" /> Preview for a person
                </Button>
                <Button size="sm" disabled={!canSend || !selected || busy} onClick={() => void send()}>
                  <Send className="h-3.5 w-3.5" /> {busy ? "Sending…" : "Send campaign"}
                </Button>
              </div>

              {preview ? (
                <div className="rounded-xl border border-border p-3">
                  <p className="text-[10px] font-semibold uppercase tracking-wider text-ink-muted">Rendered for {preview.person}</p>
                  <p className="mt-1.5 text-sm font-semibold text-ink">{preview.subject}</p>
                  <p className="mt-1 whitespace-pre-wrap text-xs leading-relaxed text-ink-secondary">{preview.text}</p>
                </div>
              ) : null}
            </CardContent>
          </Card>
        </Section>
      </div>

      <Section title="Campaign performance" description="Delivery, engagement and opt-outs for the last 25 campaigns.">
        <Card>
          <CardContent className="px-4 py-3">
            {stats.length === 0 ? (
              <EmptyState icon={TrendingUp} title="No campaigns sent yet" description="Send your first campaign to see delivery and engagement here." />
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[720px] text-sm">
                  <thead>
                    <tr className="border-b border-border text-left text-[11px] font-semibold uppercase tracking-wider text-ink-muted">
                      <th className="py-2 pr-3">Campaign</th>
                      <th className="py-2 pr-3">Sent</th>
                      <th className="py-2 pr-3">Delivered</th>
                      <th className="py-2 pr-3">Opened</th>
                      <th className="py-2 pr-3">Clicked</th>
                      <th className="py-2 pr-3">Opt-outs</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y">
                    {stats.map((s) => (
                      <tr key={s.id} className="text-ink-secondary">
                        <td className="py-2.5 pr-3">
                          <p className="font-medium text-ink">{s.name}</p>
                          <p className="text-xs text-ink-muted">{s.channel} · {s.sentAt ? new Date(s.sentAt).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : "—"}</p>
                        </td>
                        <td className="py-2.5 pr-3 tabular-nums"><span className="inline-flex items-center gap-1"><Users className="h-3.5 w-3.5 text-ink-muted" aria-hidden />{s.total}</span></td>
                        <td className="py-2.5 pr-3 tabular-nums"><span className="inline-flex items-center gap-1"><Mail className="h-3.5 w-3.5 text-success" aria-hidden />{s.delivered}<span className="text-xs text-ink-muted">({pct(s.delivered, s.total)}%)</span></span></td>
                        <td className="py-2.5 pr-3 tabular-nums"><span className="inline-flex items-center gap-1"><Eye className="h-3.5 w-3.5 text-info" aria-hidden />{s.opened}<span className="text-xs text-ink-muted">({pct(s.opened, s.total)}%)</span></span></td>
                        <td className="py-2.5 pr-3 tabular-nums"><span className="inline-flex items-center gap-1"><MousePointerClick className="h-3.5 w-3.5 text-violet" aria-hidden />{s.clicked}<span className="text-xs text-ink-muted">({pct(s.clicked, s.total)}%)</span></span></td>
                        <td className="py-2.5 pr-3 tabular-nums">{s.unsubscribed}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </CardContent>
        </Card>
      </Section>
    </div>
  );
}
