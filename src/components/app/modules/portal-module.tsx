"use client";

/**
 * Member portal — Aisha's phone-first self-service.
 * Giving (only when visible), serving schedule with respond, groups, family,
 * preferences with a consent ledger, and prayer requests.
 */
import { useEffect, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { api, ApiError } from "@/lib/api";
import { fmtDate, fmtDateTime, fmtDateShort, fmtMoney } from "@/lib/types";
import { cn } from "@/lib/utils";
import { toast } from "sonner";
import {
  Bell, BellRing, CalendarClock, CalendarDays, CheckCircle2, Gift, Heart, Home, Hourglass, Mail, MapPin, MessageSquare, Pencil, QrCode, Send, Ticket, Users,
} from "lucide-react";
import { QrTicketDialog } from "@/components/app/events/qr";
import { enablePush, disablePush, getPushState, type PushState } from "@/components/app/pwa/push";
import {
  EmptyState, ErrorBlock, LoadingBlock, PageHeader, PersonAvatar, StatCard, StatusBadge, useApiQuery, type ModuleProps,
} from "@/components/app/shared";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";

// ── local shapes ─────────────────────────────────────────────────────────────
interface PortalMe {
  person: {
    id: string; name: string; firstName?: string; email: string | null; phone: string | null; preferredChannel?: string | null;
    household: { id: string; name: string; members: { personId: string; name: string; role: string }[] } | null;
    tags: { id: string; name: string; color: string }[];
  };
  giving: {
    visible: boolean; ytdCents: number | null;
    recent: { id: string; amountCents: number; method: string; status: string; receivedOn: string; funds: { name: string; amountCents: number }[] }[];
    recurring: { id: string; fund: string; amountCents: number; frequency: string; nextRunAt: string; status: string }[];
  };
  groups: { id: string; name: string; role: string; meetingDay: string | null; meetingTime: string | null; locationText: string | null }[];
  schedule: { id: string; roleName: string; eventName: string; startsAt: string; status: string; callTime: string | null }[];
  children: { personId: string; name: string; age?: number; room: string }[];
  prayerRequests: { id: string; body: string; audience: string; status: string; isAnonymous: boolean; createdAt: string; expiresAt: string | null }[];
  consents: { channel: string; category: string; optedIn: boolean }[];
  upcomingEvents: { id: string; name: string; startsAt: string }[];
}
interface FundLite { id: string; name: string; isActive?: boolean; }

const AUDIENCES = [
  { value: "private", label: "Private" },
  { value: "group", label: "Group" },
  { value: "staff", label: "Staff" },
  { value: "church", label: "Church-wide" },
] as const;

function errMsg(err: unknown): string {
  return err instanceof ApiError ? err.message : err instanceof Error ? err.message : "Something went wrong.";
}
function capitalize(s: string): string {
  return s ? s[0].toUpperCase() + s.slice(1) : s;
}
/** callTime arrives as "HH:mm" (not ISO) — format 12h without Date parsing. */
function fmtCallTime(t?: string | null): string {
  if (!t) return "";
  const m = /^(\d{1,2}):(\d{2})/.exec(t);
  if (!m) {
    const d = new Date(t);
    return isNaN(d.getTime()) ? t : d.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
  }
  const h = Number(m[1]);
  const suffix = h >= 12 ? "PM" : "AM";
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${h12}:${m[2]} ${suffix}`;
}

// ── module ───────────────────────────────────────────────────────────────────
import { MyAvailabilityCard } from "@/components/app/portal/my-availability";

// ── shared panel chrome ──────────────────────────────────────────────────────
/** Quiet enterprise panel: hairline border, white surface, zero outer gap. */
function Panel({ className, children }: { className?: string; children: React.ReactNode }) {
  return (
    <Card className={cn("gap-0 overflow-hidden rounded-xl border-border/70 bg-surface py-0 shadow-xs", className)}>
      {children}
    </Card>
  );
}

function PanelHead({
  icon: Icon, title, hint, action,
}: {
  icon?: React.ElementType; title: string; hint?: React.ReactNode; action?: React.ReactNode;
}) {
  return (
    <div className="flex items-start justify-between gap-3 border-b border-border/70 px-5 py-4">
      <div className="flex min-w-0 items-start gap-2.5">
        {Icon ? (
          <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-surface-sunken text-ink-muted">
            <Icon className="h-4 w-4" aria-hidden />
          </span>
        ) : null}
        <div className="min-w-0">
          <h3 className="font-display text-[15px] font-semibold leading-tight tracking-[-0.01em] text-ink">{title}</h3>
          {hint ? <p className="mt-0.5 text-xs leading-snug text-ink-muted">{hint}</p> : null}
        </div>
      </div>
      {action ? <div className="flex shrink-0 items-center gap-2">{action}</div> : null}
    </div>
  );
}

/** Small calendar leaf used in schedule / upcoming rows. */
function DateLeaf({ iso, className }: { iso: string; className?: string }) {
  const d = new Date(iso);
  return (
    <div className={cn("flex h-11 w-11 shrink-0 flex-col items-center justify-center rounded-lg bg-surface-sunken", className)}>
      <span className="text-[10px] font-semibold uppercase tracking-wide text-ink-muted">
        {d.toLocaleDateString("en-US", { month: "short" })}
      </span>
      <span className="font-display text-base font-semibold leading-none text-ink">{d.getDate()}</span>
    </div>
  );
}

export default function PortalModule({ user }: ModuleProps) {
  const queryClient = useQueryClient();
  const meQ = useApiQuery<PortalMe>(["portal", "me"], "/portal/me");

  const [profileOpen, setProfileOpen] = useState(false);
  const [giveOpen, setGiveOpen] = useState(false);
  const [prayerOpen, setPrayerOpen] = useState(false);

  const me = meQ.data;
  const firstName = me?.person.firstName ?? me?.person.name.split(" ")[0] ?? user.name.split(" ")[0];
  // Funds come from portal/me (portal-scoped) — members can give without staff permission.
  const portalFunds: FundLite[] = (me?.giving as unknown as { funds?: { id: string; name: string }[] })?.funds ?? [];
  const showGiving = !!me?.giving.visible;
  const activeRecurring = me?.giving.recurring.filter((r) => r.status === "active") ?? [];
  const nextServe = me
    ? [...me.schedule]
        .filter((s) => s.status !== "declined" && new Date(s.startsAt).getTime() >= Date.now())
        .sort((a, b) => new Date(a.startsAt).getTime() - new Date(b.startsAt).getTime())[0]
    : undefined;
  const householdMembers = me?.person.household?.members ?? [];

  const consentMut = useMutation({
    mutationFn: (input: { channel: string; category: string; optedIn: boolean }) =>
      api.post("/portal/me/consent", input),
    onSuccess: () => {
      toast.success("Saved — consent ledger updated");
      queryClient.invalidateQueries({ queryKey: ["portal", "me"] });
    },
    onError: (err) => toast.error(errMsg(err)),
  });

  const respondMut = useMutation({
    mutationFn: ({ id, action }: { id: string; action: "accept" | "decline" }) =>
      api.post(`/assignments/${id}/respond`, { action }),
    onSuccess: (_res, vars) => {
      toast.success(vars.action === "accept" ? "You're confirmed — see you Sunday!" : "Declined — thanks for letting us know.");
      queryClient.invalidateQueries({ queryKey: ["portal", "me"] });
    },
    onError: (err) => toast.error(errMsg(err)),
  });

  return (
    <div className="space-y-6">
      <PageHeader
        title={`Good to see you, ${firstName}`}
        description={`${user.orgName} · your giving, serving schedule, family, and preferences in one place.`}
        actions={
          <Button variant="outline" size="sm" onClick={() => setProfileOpen(true)}>
            <Pencil aria-hidden /> Edit profile
          </Button>
        }
      />

      {meQ.isLoading ? (
        <LoadingBlock label="Loading your info…" />
      ) : meQ.error ? (
        <ErrorBlock error={meQ.error} />
      ) : !me ? null : (
        <div className="space-y-4">
          {/* ── snapshot KPIs ─────────────────────────────────────────────── */}
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            {showGiving ? (
              <StatCard
                label="Given this year"
                value={fmtMoney(me.giving.ytdCents)}
                sub={activeRecurring.length ? `${activeRecurring.length} recurring gift${activeRecurring.length === 1 ? "" : "s"} active` : "One-time gifts only"}
                icon={Gift}
                tone="positive"
              />
            ) : null}
            <StatCard
              label="Next serving"
              value={nextServe ? fmtDateShort(nextServe.startsAt) : "—"}
              sub={nextServe ? `${nextServe.roleName} · ${nextServe.eventName}` : "Not rostered yet"}
              icon={CalendarClock}
            />
            <StatCard
              label="Departments"
              value={me.groups.length}
              sub={me.groups.length ? "Teams you belong to" : "None yet"}
              icon={Users}
              tone="violet"
            />
            <StatCard
              label="Household"
              value={householdMembers.length || "—"}
              sub={me.person.household?.name ?? "Not linked"}
              icon={Home}
            />
          </div>

          {/* ── workspace ─────────────────────────────────────────────────── */}
          <div className="grid gap-4 xl:grid-cols-3">
            <div className="space-y-4 xl:col-span-2">
              {/* My giving */}
              {showGiving ? (
                <Panel>
                  <PanelHead
                    icon={Gift}
                    title="My giving"
                    hint="Your generosity at a glance"
                    action={<Button size="sm" onClick={() => setGiveOpen(true)}><Gift aria-hidden /> Give</Button>}
                  />
                  <div className="px-5 py-4">
                    <div className="flex flex-wrap items-end justify-between gap-3 rounded-lg bg-surface-sunken/60 px-4 py-3">
                      <div>
                        <p className="text-[11px] font-semibold uppercase tracking-[0.08em] text-ink-muted">Given year-to-date</p>
                        <p className="mt-1 font-display text-[28px] font-semibold leading-none tracking-[-0.02em] tabular-nums text-success">
                          {fmtMoney(me.giving.ytdCents)}
                        </p>
                      </div>
                      <p className="max-w-[16rem] text-xs leading-snug text-ink-muted">
                        {activeRecurring.length
                          ? `${activeRecurring.length} recurring gift${activeRecurring.length === 1 ? "" : "s"} active — next run ${fmtDate(activeRecurring[0]?.nextRunAt)}.`
                          : "No active recurring gift."}
                      </p>
                    </div>

                    <div className="mt-4 flex items-center justify-between">
                      <p className="text-[11px] font-semibold uppercase tracking-[0.08em] text-ink-muted">Recent gifts</p>
                      <span className="text-xs text-ink-muted">{me.giving.recent.length} recorded</span>
                    </div>
                    {me.giving.recent.length ? (
                      <ul className="mt-1 max-h-64 divide-y divide-border/70 overflow-y-auto scroll-slim">
                        {me.giving.recent.map((g) => (
                          <li key={g.id} className="flex items-center justify-between gap-3 py-2.5">
                            <div className="min-w-0">
                              <p className="truncate text-sm font-medium text-ink">{g.funds.map((f) => f.name).join(", ") || "Gift"}</p>
                              <p className="text-xs text-ink-muted">{fmtDate(g.receivedOn)}</p>
                            </div>
                            <div className="flex shrink-0 items-center gap-3">
                              <span className="text-sm font-medium tabular-nums text-ink">{fmtMoney(g.amountCents)}</span>
                              <StatusBadge status={g.status} />
                            </div>
                          </li>
                        ))}
                      </ul>
                    ) : (
                      <p className="py-4 text-sm text-ink-muted">No gifts recorded yet this year.</p>
                    )}
                  </div>
                </Panel>
              ) : null}

              {/* My schedule */}
              <Panel>
                <PanelHead
                  icon={CalendarDays}
                  title="My serving schedule"
                  hint={nextServe ? `Next: ${nextServe.roleName} · ${fmtDateTime(nextServe.startsAt)}` : undefined}
                />
                <div className="px-5 py-4">
                  {me.schedule.length ? (
                    <ul className="space-y-2">
                      {me.schedule.map((s) => (
                        <li key={s.id} className="flex flex-wrap items-center gap-3 rounded-lg border border-border/70 p-3">
                          <DateLeaf iso={s.startsAt} />
                          <div className="min-w-0 flex-1">
                            <p className="truncate text-sm font-medium text-ink">{s.roleName}</p>
                            <p className="truncate text-xs text-ink-muted">
                              {s.eventName} · {fmtDateTime(s.startsAt)}
                              {s.callTime ? ` · call time ${fmtCallTime(s.callTime)}` : ""}
                            </p>
                          </div>
                          <div className="flex shrink-0 items-center gap-2">
                            <StatusBadge status={s.status} />
                            {s.status === "asked" ? (
                              <>
                                <Button size="sm" disabled={respondMut.isPending} onClick={() => respondMut.mutate({ id: s.id, action: "accept" })}>
                                  <CheckCircle2 aria-hidden /> Accept
                                </Button>
                                <Button size="sm" variant="outline" disabled={respondMut.isPending} onClick={() => respondMut.mutate({ id: s.id, action: "decline" })}>
                                  Decline
                                </Button>
                              </>
                            ) : null}
                          </div>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <EmptyState icon={CalendarDays} title="Nothing on your schedule" description="When you're rostered to serve, it shows up here." />
                  )}
                </div>
              </Panel>

              {/* My serving availability — self-service (server-enforced to own record) */}
              <MyAvailabilityCard />

              {/* Events & tickets — RSVP, buy tickets, show door QR */}
              <EventsTicketsCard />

              {/* Prayer requests */}
              <Panel>
                <PanelHead
                  icon={Heart}
                  title="My prayer requests"
                  hint="Shared only with the audience you choose"
                  action={<Button size="sm" variant="outline" onClick={() => setPrayerOpen(true)}><Send aria-hidden /> Submit request</Button>}
                />
                <div className="px-5 py-4">
                  {me.prayerRequests.length ? (
                    <ul className="grid gap-2 sm:grid-cols-2">
                      {me.prayerRequests.map((p) => (
                        <li key={p.id} className="rounded-lg border border-border/70 p-3">
                          <p className="text-sm text-ink">{p.body}</p>
                          <div className="mt-2 flex flex-wrap items-center gap-1.5 text-xs text-ink-muted">
                            <StatusBadge status={p.status} />
                            <Badge variant="outline" className="capitalize">{p.audience}</Badge>
                            {p.isAnonymous ? <span>Anonymous</span> : null}
                            <span>· {fmtDate(p.createdAt)}</span>
                          </div>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <EmptyState icon={Heart} title="No prayer requests" description="Share a need privately with pastors or with the church." />
                  )}
                </div>
              </Panel>
            </div>

            {/* ── right rail ─────────────────────────────────────────────── */}
            <div className="space-y-4">
              {/* Coming up at church */}
              <Panel>
                <PanelHead icon={CalendarClock} title="Coming up" hint="Services and events at church" />
                <div className="px-5 py-2">
                  {me.upcomingEvents.length ? (
                    <ul className="divide-y divide-border/70">
                      {me.upcomingEvents.map((e) => (
                        <li key={e.id} className="flex items-center gap-3 py-3">
                          <DateLeaf iso={e.startsAt} className="h-10 w-10" />
                          <div className="min-w-0 flex-1">
                            <p className="truncate text-sm font-medium text-ink">{e.name}</p>
                            <p className="text-xs text-ink-muted">{fmtDateTime(e.startsAt)}</p>
                          </div>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="py-6 text-center text-sm text-ink-muted">No upcoming services yet.</p>
                  )}
                </div>
              </Panel>

              {/* My departments */}
              <Panel>
                <PanelHead icon={Users} title="My departments" hint={`${me.groups.length} team${me.groups.length === 1 ? "" : "s"}`} />
                <div className="px-5 py-2">
                  {me.groups.length ? (
                    <ul className="divide-y divide-border/70">
                      {me.groups.map((g) => (
                        <li key={g.id} className="flex items-start gap-3 py-3">
                          <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-violet-bg text-violet">
                            <Users className="h-4 w-4" aria-hidden />
                          </span>
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center justify-between gap-2">
                              <p className="truncate text-sm font-medium text-ink">{g.name}</p>
                              <Badge variant="outline" className="shrink-0 capitalize">{g.role}</Badge>
                            </div>
                            <p className="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-ink-muted">
                              {g.meetingDay ? <span>{capitalize(g.meetingDay)}{g.meetingTime ? ` · ${g.meetingTime}` : ""}</span> : null}
                              {g.locationText ? <span className="inline-flex items-center gap-1"><MapPin className="h-3 w-3" aria-hidden /> {g.locationText}</span> : null}
                            </p>
                          </div>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <EmptyState icon={Users} title="You're not in a department yet" description="Departments are the best way to belong — ask a pastor to connect you." />
                  )}
                </div>
              </Panel>

              {/* My family */}
              <Panel>
                <PanelHead icon={Home} title="My family" hint={me.person.household?.name ?? "Household not linked"} />
                <div className="space-y-4 px-5 py-4">
                  {me.person.household ? (
                    <ul className="flex flex-wrap gap-2">
                      {me.person.household.members.map((m) => (
                        <li key={m.personId} className="flex items-center gap-2 rounded-full border border-border/70 py-1 pl-1 pr-3">
                          <PersonAvatar name={m.name} className="h-7 w-7 text-[10px]" />
                          <span className="text-sm text-ink">{m.name}</span>
                          <Badge variant="secondary" className="capitalize">{m.role}</Badge>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="text-sm text-ink-muted">No household linked yet.</p>
                  )}

                  {me.children.length ? (
                    <div className="border-t border-border/70 pt-4">
                      <p className="mb-2 text-[11px] font-semibold uppercase tracking-[0.08em] text-ink-muted">Children</p>
                      <ul className="flex flex-wrap gap-2">
                        {me.children.map((c) => (
                          <li key={c.personId} className="flex items-center gap-2 rounded-full bg-warning-bg px-3 py-1 text-sm text-ink">
                            {c.name}
                            <Badge variant="outline" className="border-warning/30 bg-transparent text-warning">{c.room}</Badge>
                          </li>
                        ))}
                      </ul>
                      <p className="mt-2 text-xs leading-snug text-ink-muted">
                        Only authorized guardians may pick up children — the room code is required at checkout.
                      </p>
                    </div>
                  ) : null}
                </div>
              </Panel>

              {/* Preferences */}
              <Panel>
                <PanelHead icon={Bell} title="Preferences" hint="How the church reaches you" />
                <div className="px-5 py-4">
                  <PushPreferenceRow />
                  <PreferredChannelRow preferred={me.person.preferredChannel ?? null} />
                  {me.consents.length ? (
                    <ul className="space-y-2">
                      {me.consents.map((c) => {
                        const Icon = c.channel === "email" ? Mail : c.channel === "sms" ? MessageSquare : Bell;
                        const key = `${c.channel}-${c.category}`;
                        return (
                          <li key={key} className="flex items-center justify-between gap-3 rounded-lg border border-border/70 p-3">
                            <span className="flex min-w-0 items-center gap-2 text-sm">
                              <Icon className="h-4 w-4 shrink-0 text-ink-muted" aria-hidden />
                              <span className="font-medium capitalize text-ink">{c.channel}</span>
                              <span className="truncate text-ink-muted">· {capitalize(c.category)}</span>
                            </span>
                            <Switch
                              checked={c.optedIn}
                              aria-label={`${c.optedIn ? "Opted in" : "Opted out"}: ${c.channel} ${c.category}`}
                              disabled={consentMut.isPending}
                              onCheckedChange={(v) => consentMut.mutate({ channel: c.channel, category: c.category, optedIn: v })}
                            />
                          </li>
                        );
                      })}
                    </ul>
                  ) : (
                    <p className="text-sm leading-relaxed text-ink-muted">
                      No communication preferences yet. We only message you when a consent exists — flip your first one from a link in any message.
                    </p>
                  )}
                </div>
              </Panel>
            </div>
          </div>
        </div>
      )}

      <ProfileDialog open={profileOpen} onClose={() => setProfileOpen(false)} email={me?.person.email ?? ""} phone={me?.person.phone ?? ""} />
      <GiveDialog open={giveOpen} onClose={() => setGiveOpen(false)} funds={portalFunds} />
      <PrayerDialog open={prayerOpen} onClose={() => setPrayerOpen(false)} />
    </div>
  );
}


// ── profile edit ─────────────────────────────────────────────────────────────
function ProfileDialog({ open, onClose, email, phone }: { open: boolean; onClose: () => void; email: string; phone: string }) {
  const queryClient = useQueryClient();
  const [emailV, setEmailV] = useState(email);
  const [phoneV, setPhoneV] = useState(phone);

  const mut = useMutation({
    mutationFn: () => api.put("/portal/me", { email: emailV.trim() || undefined, phone: phoneV.trim() || undefined }),
    onSuccess: () => {
      toast.success("Profile updated.");
      onClose();
      queryClient.invalidateQueries({ queryKey: ["portal", "me"] });
    },
    onError: (err) => toast.error(errMsg(err)),
  });

  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-sm">
        <DialogHeader>
          <DialogTitle>Edit profile</DialogTitle>
          <DialogDescription>You can update your own email and phone. Everything else is kept by the office.</DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <div className="space-y-1.5">
            <Label htmlFor="pf-email">Email</Label>
            <Input id="pf-email" type="email" value={emailV} onChange={(e) => setEmailV(e.target.value)} placeholder="you@example.com" />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="pf-phone">Mobile phone</Label>
            <Input id="pf-phone" type="tel" value={phoneV} onChange={(e) => setPhoneV(e.target.value)} placeholder="(555) 010-1234" />
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button disabled={mut.isPending} onClick={() => mut.mutate()}>{mut.isPending ? "Saving…" : "Save"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ── give flow ────────────────────────────────────────────────────────────────
const AMOUNT_CHIPS = [25, 50, 100, 250];

function GiveDialog({ open, onClose, funds }: { open: boolean; onClose: () => void; funds: FundLite[] }) {
  const queryClient = useQueryClient();
  const [chip, setChip] = useState<number | null>(50);
  const [custom, setCustom] = useState("");
  const [fundId, setFundId] = useState("");
  const [frequency, setFrequency] = useState("one_time");
  const [method, setMethod] = useState("card");
  const [done, setDone] = useState(false);

  const naira = custom.trim() !== "" ? Number(custom) : chip;
  const amountCents = naira != null && Number.isFinite(naira) && naira > 0 ? Math.round(naira * 100) : 0;

  const mut = useMutation({
    mutationFn: () => api.post<{ ok: boolean; donationId: string }>("/portal/me/gift", { amountCents, fundId, method, frequency }),
    onSuccess: () => {
      setDone(true);
      queryClient.invalidateQueries({ queryKey: ["portal", "me"] });
    },
    onError: (err) => toast.error(errMsg(err)),
  });

  const reset = () => { setChip(50); setCustom(""); setFundId(""); setFrequency("one_time"); setMethod("card"); setDone(false); };

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) { reset(); onClose(); } }}>
      <DialogContent className="max-w-sm">
        <DialogHeader>
          <DialogTitle>Give</DialogTitle>
          <DialogDescription>
            {method === "cash"
              ? "Record a cash gift you will hand in — an usher or the church office receives it."
              : "Demo processor — no card data is stored, only the method name."}{" "}
            Every gift shows as Pending until the finance team confirms it.
          </DialogDescription>
        </DialogHeader>

        {done ? (
          <div className="flex flex-col items-center gap-3 py-6 text-center">
            <div className="rounded-full bg-teal-100 p-4 dark:bg-teal-950">
              <CheckCircle2 className="h-8 w-8 text-teal-700 dark:text-teal-400" aria-hidden />
            </div>
            <p className="font-medium">Thank you for your gift.</p>
            <p className="text-sm text-muted-foreground">{fmtMoney(amountCents)} · {frequency === "monthly" ? "Monthly" : "One-time"}</p>
            <p className="text-xs text-muted-foreground">
              {method === "cash"
                ? "Hand the cash to an usher or the church office — it shows as Pending until finance confirms it."
                : "It shows as Pending until the finance team confirms it."}
            </p>
            <Button onClick={() => { reset(); onClose(); }}>Done</Button>
          </div>
        ) : (
          <div className="space-y-4">
            <div className="space-y-2">
              <Label>Amount</Label>
              <div className="grid grid-cols-4 gap-2">
                {AMOUNT_CHIPS.map((a) => (
                  <button
                    key={a} type="button"
                    aria-pressed={chip === a && custom.trim() === ""}
                    className={cn(
                      "rounded-md border py-2 text-sm font-semibold transition-colors",
                      chip === a && custom.trim() === ""
                        ? "border-teal-700 bg-teal-700 text-white dark:bg-teal-600 dark:border-teal-600"
                        : "hover:bg-accent",
                    )}
                    onClick={() => { setChip(a); setCustom(""); }}
                  >
                    ${a}
                  </button>
                ))}
              </div>
              <Input
                type="number" min={1} step="1" placeholder="Custom amount (₦)"
                value={custom} onChange={(e) => setCustom(e.target.value)} aria-label="Custom amount in naira"
              />
            </div>

            <div className="space-y-1.5">
              <Label>Fund</Label>
              <Select value={fundId} onValueChange={setFundId}>
                <SelectTrigger aria-label="Fund"><SelectValue placeholder="Choose a fund" /></SelectTrigger>
                <SelectContent>
                  {funds.map((f) => <SelectItem key={f.id} value={f.id}>{f.name}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>

            <div className="space-y-1.5">
              <Label>Frequency</Label>
              <RadioGroup value={frequency} onValueChange={setFrequency} className="grid grid-cols-2 gap-2">
                <Label htmlFor="freq-one" className="flex cursor-pointer items-center gap-2 rounded-md border p-3 text-sm font-normal has-[button[data-state=checked]]:border-teal-700">
                  <RadioGroupItem value="one_time" id="freq-one" /> One-time
                </Label>
                <Label htmlFor="freq-month" className="flex cursor-pointer items-center gap-2 rounded-md border p-3 text-sm font-normal has-[button[data-state=checked]]:border-teal-700">
                  <RadioGroupItem value="monthly" id="freq-month" /> Monthly
                </Label>
              </RadioGroup>
            </div>

            <div className="space-y-1.5">
              <Label>Method</Label>
              <Select value={method} onValueChange={setMethod}>
                <SelectTrigger aria-label="Payment method"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="card">Card</SelectItem>
                  <SelectItem value="ach">Bank (ACH)</SelectItem>
                  <SelectItem value="cash">Cash — hand in at church</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>
        )}

        {!done ? (
          <DialogFooter>
            <Button variant="outline" onClick={() => { reset(); onClose(); }}>Cancel</Button>
            <Button disabled={!amountCents || !fundId || mut.isPending} onClick={() => mut.mutate()}>
              {mut.isPending ? "Processing…" : `Give ${amountCents ? fmtMoney(amountCents) : ""}`}
            </Button>
          </DialogFooter>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

// ── prayer request ───────────────────────────────────────────────────────────
function PrayerDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const queryClient = useQueryClient();
  const [body, setBody] = useState("");
  const [audience, setAudience] = useState("private");
  const [isAnonymous, setIsAnonymous] = useState(false);

  const mut = useMutation({
    mutationFn: () => api.post("/prayer-requests", { body: body.trim(), audience, isAnonymous }),
    onSuccess: () => {
      toast.success("Request submitted — thank you for sharing.");
      setBody(""); setAudience("private"); setIsAnonymous(false);
      onClose();
      queryClient.invalidateQueries({ queryKey: ["portal", "me"] });
    },
    onError: (err) => toast.error(errMsg(err)),
  });

  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-sm">
        <DialogHeader>
          <DialogTitle>Submit a prayer request</DialogTitle>
          <DialogDescription>Private goes to pastors only; church-wide is reviewed before publishing.</DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <div className="space-y-1.5">
            <Label htmlFor="portal-prayer-body">Request</Label>
            <Textarea id="portal-prayer-body" rows={4} value={body} onChange={(e) => setBody(e.target.value)} placeholder="What can we pray for?" />
          </div>
          <div className="space-y-1.5">
            <Label>Who can see it</Label>
            <Select value={audience} onValueChange={setAudience}>
              <SelectTrigger aria-label="Audience"><SelectValue /></SelectTrigger>
              <SelectContent>
                {AUDIENCES.map((a) => <SelectItem key={a.value} value={a.value}>{a.label}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          <div className="flex items-center justify-between rounded-md border p-3">
            <div>
              <Label htmlFor="portal-prayer-anon" className="text-sm font-medium">Submit anonymously</Label>
              <p className="text-xs text-muted-foreground">Your name is hidden from the request.</p>
            </div>
            <Switch id="portal-prayer-anon" checked={isAnonymous} onCheckedChange={setIsAnonymous} />
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button disabled={!body.trim() || mut.isPending} onClick={() => mut.mutate()}>{mut.isPending ? "Submitting…" : "Submit"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ── events & tickets ─────────────────────────────────────────────────────────

interface CatalogEvent {
  id: string;
  name: string;
  kind: string;
  startsAt: string;
  endsAt: string;
  roomText: string | null;
  registrationNote: string | null;
  registrationDeadline: string | null;
  remainingSeats: number | null;
  ticketTypes: {
    id: string; name: string; description: string | null;
    priceCents: number; currency: string; maxPerOrder: number; remaining: number | null;
    salesEndAt: string | null;
  }[];
  myRegistration: { id: string; status: string; quantity: number; amountDueCents: number; amountPaidCents: number } | null;
}

interface MyTicket {
  id: string;
  eventId: string;
  eventName: string;
  eventStartsAt: string;
  eventRoomText: string | null;
  kind: string;
  ticketTypeName: string;
  quantity: number;
  status: string;
  amountDueCents: number;
  amountPaidCents: number;
  checkedInSeats: number;
  qrToken: string;
}

const TICKET_LABELS: Record<string, string> = {
  pending_payment: "Awaiting payment",
  confirmed: "Confirmed",
  waitlist: "Waitlisted",
};

const TICKET_TONES: Record<string, string> = {
  pending_payment: "bg-warning-bg text-warning",
  confirmed: "bg-success-bg text-success",
  waitlist: "bg-violet-bg text-violet",
};

function fmtNairaPortal(cents: number | null | undefined): string {
  if (cents == null) return "—";
  return `₦${(cents / 100).toLocaleString("en-NG", { maximumFractionDigits: 2 })}`;
}

function EventsTicketsCard() {
  const [qrToken, setQrToken] = useState<string | null>(null);
  const [qrTitle, setQrTitle] = useState("");

  const catalogQ = useApiQuery<{ items: CatalogEvent[] }>(["events", "me", "catalog"], "/events/me/catalog");
  const ticketsQ = useApiQuery<{ items: MyTicket[] }>(["events", "me", "registrations"], "/events/me/registrations");

  const openEvents = catalogQ.data?.items ?? [];
  const tickets = ticketsQ.data?.items ?? [];

  return (
    <Panel>
      <PanelHead icon={Ticket} title="Events &amp; tickets" hint="RSVP, manage tickets, and show your door QR" />
      <div className="grid gap-5 px-5 py-4 sm:grid-cols-2">
        {/* open for registration */}
        <div className="space-y-2">
          <p className="text-[11px] font-semibold uppercase tracking-[0.08em] text-ink-muted">Open for registration</p>
          {catalogQ.isLoading ? (
            <LoadingBlock label="Loading…" />
          ) : catalogQ.isError ? (
            <ErrorBlock error={catalogQ.error} />
          ) : openEvents.length === 0 ? (
            <p className="text-sm text-muted-foreground">Nothing is open right now — check back soon.</p>
          ) : (
            openEvents.map((e) => (
              <div key={e.id} className="rounded-lg border border-border/70 p-3">
                <p className="text-sm font-medium">{e.name}</p>
                {e.myRegistration ? (
                  <div className="mt-2 flex flex-wrap items-center gap-2">
                    {e.myRegistration.status === "waitlist" ? (
                      <span className="rounded-full bg-violet-bg px-2 py-0.5 text-xs font-medium text-violet">
                        On waitlist · {e.myRegistration.quantity} seat(s)
                      </span>
                    ) : e.myRegistration.status === "pending_payment" && e.myRegistration.amountDueCents > e.myRegistration.amountPaidCents ? (
                      <span className="rounded-full bg-warning-bg px-2 py-0.5 text-xs font-medium text-warning">
                        Registered · {fmtNairaPortal(e.myRegistration.amountDueCents - e.myRegistration.amountPaidCents)} due
                      </span>
                    ) : (
                      <span className="rounded-full bg-success-bg px-2 py-0.5 text-xs font-medium text-success">
                        Registered ✓ · {e.myRegistration.quantity} seat(s)
                      </span>
                    )}
                    <span className="text-xs text-muted-foreground">Ticket under “My tickets” →</span>
                  </div>
                ) : null}
                <p className="mt-0.5 flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
                  <CalendarDays className="h-3 w-3" aria-hidden /> {fmtDateTime(e.startsAt)}
                  {e.roomText ? (
                    <>
                      <MapPin className="h-3 w-3" aria-hidden /> {e.roomText}
                    </>
                  ) : null}
                  {e.remainingSeats != null ? <span>· {e.remainingSeats} seats left</span> : null}
                </p>
                {e.registrationNote ? <p className="mt-1 text-xs text-muted-foreground">{e.registrationNote}</p> : null}
                {e.ticketTypes.length ? (
                  <p className="mt-1 text-xs text-muted-foreground">
                    {e.ticketTypes
                      .map((t) => `${t.name}${t.priceCents > 0 ? ` ${fmtNairaPortal(t.priceCents)}` : " (free)"}`)
                      .join(" · ")}
                  </p>
                ) : null}
                {!e.myRegistration ? (
                  <div className="mt-2">
                    <RsvpDialog event={e} />
                  </div>
                ) : null}
              </div>
            ))
          )}
        </div>

        {/* my tickets */}
        <div className="space-y-2">
          <p className="text-[11px] font-semibold uppercase tracking-[0.08em] text-ink-muted">My tickets</p>
          {ticketsQ.isLoading ? (
            <LoadingBlock label="Loading…" />
          ) : ticketsQ.isError ? (
            <ErrorBlock error={ticketsQ.error} />
          ) : tickets.length === 0 ? (
            <p className="text-sm text-muted-foreground">No tickets yet — RSVP to an event and your door QR appears here.</p>
          ) : (
            tickets.slice(0, 6).map((t) => (
              <div key={t.id} className="rounded-lg border border-border/70 p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-sm font-medium">{t.eventName}</p>
                  <Badge variant="outline" className={`border-transparent ${TICKET_TONES[t.status] ?? ""}`}>
                    {TICKET_LABELS[t.status] ?? t.status}
                  </Badge>
                </div>
                <p className="mt-0.5 flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
                  <CalendarDays className="h-3 w-3" aria-hidden /> {fmtDateTime(t.eventStartsAt)}
                  {t.eventRoomText ? (
                    <>
                      <MapPin className="h-3 w-3" aria-hidden /> {t.eventRoomText}
                    </>
                  ) : null}
                </p>
                <p className="mt-0.5 text-xs text-muted-foreground">
                  {t.ticketTypeName} · {t.quantity} seat(s)
                  {t.status === "pending_payment" ? ` · ${fmtNairaPortal(t.amountDueCents)} due` : ""}
                  {t.checkedInSeats > 0 ? ` · ${t.checkedInSeats} checked in` : ""}
                </p>
                <div className="mt-2 flex items-center gap-2">
                  {t.status === "confirmed" || t.status === "pending_payment" ? (
                    <Button
                      size="sm"
                      variant="outline"
                      className="gap-1.5"
                      onClick={() => {
                        setQrToken(t.qrToken);
                        setQrTitle(`Ticket — ${t.eventName}`);
                      }}
                    >
                      <QrCode className="h-3.5 w-3.5" aria-hidden /> Show QR
                    </Button>
                  ) : null}
                  {t.status === "waitlist" ? (
                    <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
                      <Hourglass className="h-3.5 w-3.5" aria-hidden /> Waiting for a seat
                    </span>
                  ) : null}
                  {t.status === "pending_payment" ? <PayNowButton ticketId={t.id} /> : null}
                </div>
              </div>
            ))
          )}
        </div>
      </div>

      <QrTicketDialog
        open={!!qrToken}
        onOpenChange={(o) => {
          if (!o) setQrToken(null);
        }}
        token={qrToken}
        title={qrTitle}
        description="Show this at the door — each scan admits one seat."
      />
    </Panel>
  );
}

function RsvpDialog({ event }: { event: CatalogEvent }) {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [ticketTypeId, setTicketTypeId] = useState(event.ticketTypes[0]?.id ?? "none");
  const [quantity, setQuantity] = useState("1");
  const [busy, setBusy] = useState(false);

  const selectedType = event.ticketTypes.find((t) => t.id === ticketTypeId) ?? null;
  const qty = Math.max(1, Math.round(Number(quantity) || 1));
  const dueCents = selectedType ? selectedType.priceCents * qty : 0;
  const maxQty = selectedType?.maxPerOrder ?? 5;

  async function submit() {
    setBusy(true);
    try {
      const resp = await api.post<{ id: string; status: string; amountDueCents: number }>(
        `/events/me/${event.id}/rsvp`,
        {
          ticketTypeId: ticketTypeId === "none" ? undefined : ticketTypeId,
          quantity: qty,
        }
      );
      if (resp.status === "waitlist") {
        toast.info("You're on the waitlist — we'll confirm when a seat opens.");
      } else if (resp.status === "pending_payment") {
        toast.success(`Registered — ${fmtNairaPortal(resp.amountDueCents)} due. Pay under My tickets.`);
      } else {
        toast.success("You're in! Your QR ticket is under My tickets.");
      }
      setOpen(false);
      void qc.invalidateQueries({ queryKey: ["events", "me"] });
    } catch (err) {
      toast.error(errMsg(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <Button size="sm" className="gap-1.5" onClick={() => setOpen(true)}>
        <Ticket className="h-3.5 w-3.5" aria-hidden /> RSVP
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        {/* wide enough for the full closing date at any viewport */}
        <DialogContent className="max-w-[calc(100%-2rem)] sm:max-w-md">
          <DialogHeader>
            <DialogTitle>RSVP — {event.name}</DialogTitle>
            <DialogDescription asChild>
              <div className="space-y-0.5">
                <p>{fmtDateTime(event.startsAt)}{event.remainingSeats != null ? ` · ${event.remainingSeats} seats left` : ""}</p>
                {event.registrationDeadline ? (
                  <p>
                    Sales close: <span className="font-medium text-foreground">{fmtDateTime(event.registrationDeadline)}</span>
                  </p>
                ) : null}
              </div>
            </DialogDescription>
          </DialogHeader>
          <div className="grid gap-3">
            {event.ticketTypes.length ? (
              <div className="space-y-1.5">
                <Label htmlFor="rsvp-type">Ticket</Label>
                <Select value={ticketTypeId} onValueChange={setTicketTypeId}>
                  <SelectTrigger id="rsvp-type">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {event.ticketTypes.map((t) => (
                      <SelectItem key={t.id} value={t.id} disabled={t.remaining === 0}>
                        {t.name} — {t.priceCents === 0 ? "Free" : fmtNairaPortal(t.priceCents)}
                        {t.remaining != null ? ` (${t.remaining} left)` : ""}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                {selectedType?.description ? (
                  <p className="text-xs text-muted-foreground">{selectedType.description}</p>
                ) : null}
                {selectedType?.salesEndAt ? (
                  <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
                    <CalendarClock className="h-3.5 w-3.5 shrink-0" aria-hidden />
                    <span>
                      Ticket sales close: <span className="font-medium text-foreground">{fmtDateTime(selectedType.salesEndAt)}</span>
                    </span>
                  </p>
                ) : null}
              </div>
            ) : null}
            <div className="space-y-1.5">
              <Label htmlFor="rsvp-qty">Seats</Label>
              <Input
                id="rsvp-qty"
                type="number"
                min={1}
                max={maxQty}
                value={quantity}
                onChange={(e) => setQuantity(e.target.value)}
              />
              <p className="text-xs text-muted-foreground">Up to {maxQty} per order.</p>
            </div>
            {dueCents > 0 ? (
              <p className="rounded-md border bg-muted/30 px-3 py-2 text-sm">
                {fmtNairaPortal(dueCents)} — pay after RSVP (card demo or at the office).
              </p>
            ) : null}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setOpen(false)}>Cancel</Button>
            <Button onClick={submit} disabled={busy || selectedType?.remaining === 0}>
              {dueCents > 0 ? "Register & pay at desk" : "Confirm RSVP"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

function PayNowButton({ ticketId }: { ticketId: string }) {
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);

  async function pay() {
    setBusy(true);
    try {
      await api.post(`/events/me/registrations/${ticketId}/pay`);
      toast.success("Payment received — your ticket is confirmed.");
      void qc.invalidateQueries({ queryKey: ["events", "me"] });
    } catch (err) {
      toast.error(errMsg(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Button size="sm" variant="outline" disabled={busy} onClick={() => void pay()}>
      {busy ? "Paying…" : "Pay now (demo)"}
    </Button>
  );
}

/**
 * Push notifications preference row (PWA). Turning it on asks the browser for
 * permission and registers this device; off unsubscribes it. Hidden entirely
 * in browsers without Web Push support (e.g. in-app webviews).
 */
function PushPreferenceRow() {
  const [state, setState] = useState<PushState | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    void getPushState().then(setState).catch(() => setState({ supported: false, permission: "unsupported", subscribed: false }));
  }, []);

  if (!state) return null;
  if (!state.supported) {
    return (
      <p className="mb-3 text-xs text-muted-foreground">
        Push notifications are not available in this browser — use the installed church app instead.
      </p>
    );
  }

  async function toggle(on: boolean) {
    setBusy(true);
    try {
      setState(on ? await enablePush() : await disablePush());
      toast.success(on ? "Notifications on — you'll hear from church here." : "Notifications off for this device.");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not update notifications.");
      setState(await getPushState());
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mb-2 flex items-center justify-between gap-3 rounded-lg border border-border/70 p-3">
      <span className="flex min-w-0 items-center gap-2 text-sm">
        <BellRing className="h-4 w-4 shrink-0 text-ink-muted" aria-hidden />
        <span className="font-medium text-ink">Device notifications</span>
        <span className="truncate text-ink-muted">
          {state.permission === "denied"
            ? "· blocked in browser settings"
            : state.subscribed
              ? "· on for this device"
              : "· off"}
        </span>
      </span>
      <Switch
        checked={state.subscribed}
        disabled={busy || state.permission === "denied"}
        aria-label="Device push notifications"
        onCheckedChange={(v) => void toggle(v)}
      />
    </div>
  );
}

/**
 * Preferred contact channel — the smart cascade tries this channel first
 * (then WhatsApp → SMS → Email). "No preference" restores the default order.
 */
const PREFERRED_CHANNEL_OPTIONS = [
  { value: "any", label: "No preference" },
  { value: "whatsapp", label: "WhatsApp" },
  { value: "sms", label: "SMS" },
  { value: "email", label: "Email" },
] as const;

function PreferredChannelRow({ preferred }: { preferred: string | null }) {
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const value = preferred && preferred !== "any" ? preferred : "any";

  async function change(next: string) {
    setBusy(true);
    try {
      await api.post("/portal/me/preferred-channel", { preferredChannel: next });
      toast.success(next === "any" ? "Using the default channel order." : `Church will reach you on ${next} first.`);
      void qc.invalidateQueries({ queryKey: ["portal", "me"] });
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "Could not save your preference.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mb-2 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border/70 p-3">
      <span className="flex items-center gap-2 text-sm">
        <MessageSquare className="h-4 w-4 text-ink-muted" aria-hidden />
        <span className="font-medium text-ink">Reach me first on</span>
      </span>
      <Select value={value} onValueChange={(v) => void change(v)} disabled={busy}>
        <SelectTrigger className="h-8 w-44" aria-label="Preferred contact channel">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {PREFERRED_CHANNEL_OPTIONS.map((o) => (
            <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}
