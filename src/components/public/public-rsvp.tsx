"use client";

/**
 * Public event registration (/e/<eventId>) — no ChurchOS sign-in required.
 * Uses the SAME capacity/waitlist and QR ticket machinery as the staff flow,
 * but exposes only event details the organiser explicitly configured.
 */
import { useEffect, useState } from "react";
import QRCode from "qrcode";
import { api, ApiError } from "@/lib/api";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { buildEventQrPayload } from "@/components/app/events/qr";
import { PublicBrand } from "@/components/public/public-brand";
import {
  CalendarDays, CheckCircle2, Clock, Loader2, MapPin, Minus, Plus, RefreshCw, Ticket, Users,
} from "lucide-react";

interface PublicEventInfo {
  churchName: string;
  logoUrl: string | null;
  open: boolean;
  full: boolean;
  event: {
    id: string;
    name: string;
    kind: string;
    startsAt: string;
    endsAt: string;
    roomText: string | null;
    note: string | null;
    seatsLeft: number | null;
    currency: string;
  };
  ticketTypes: {
    id: string;
    name: string;
    description: string | null;
    priceCents: number;
    maxPerOrder: number;
    seatsLeft: number | null;
  }[];
}

interface RegisterResult {
  ok: boolean;
  registrationId: string | null;
  status: string;
  qrToken: string;
  message: string;
}

function money(cents: number, currency: string): string {
  if (!cents) return "Free";
  return `${currency === "NGN" ? "₦" : ""}${(cents / 100).toLocaleString("en-NG")}`;
}

export default function PublicRsvp({ eventId }: { eventId: string }) {
  const [info, setInfo] = useState<PublicEventInfo | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [ticketTypeId, setTicketTypeId] = useState("");
  const [quantity, setQuantity] = useState(1);
  const [guestName, setGuestName] = useState("");
  const [guestEmail, setGuestEmail] = useState("");
  const [guestPhone, setGuestPhone] = useState("");
  const [notes, setNotes] = useState("");
  const [website, setWebsite] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<RegisterResult | null>(null);
  const [qrUrl, setQrUrl] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    api.get<PublicEventInfo>(`/public/events/${encodeURIComponent(eventId)}`)
      .then((d) => {
        if (!alive) return;
        setInfo(d);
        if (d.ticketTypes.length) setTicketTypeId(d.ticketTypes[0].id);
      })
      .catch((e) => {
        if (alive) setLoadError(e instanceof ApiError ? e.message : "Could not load this event.");
      });
    return () => { alive = false; };
  }, [eventId]);

  useEffect(() => {
    if (!result?.qrToken) return;
    let cancelled = false;
    QRCode.toDataURL(buildEventQrPayload(result.qrToken), {
      width: 320,
      margin: 1,
      errorCorrectionLevel: "M",
      color: { dark: "#14161c", light: "#ffffff" },
    }).then((url) => { if (!cancelled) setQrUrl(url); }).catch(() => undefined);
    return () => { cancelled = true; };
  }, [result]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const res = await api.post<RegisterResult>(`/public/events/${encodeURIComponent(eventId)}/register`, {
        guestName,
        guestEmail,
        guestPhone,
        ticketTypeId,
        quantity,
        notes,
        website,
      });
      setResult(res);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : err instanceof Error ? err.message : "Could not register.");
    } finally {
      setBusy(false);
    }
  }

  if (loadError) {
    return (
      <main className="grid min-h-screen place-items-center bg-background px-4">
        <div className="w-full max-w-md rounded-2xl border border-border bg-surface p-8 text-center shadow-xs">
          <p className="font-display text-lg font-semibold text-ink">Registration is unavailable</p>
          <p className="mt-2 text-sm text-ink-muted">{loadError}</p>
        </div>
      </main>
    );
  }

  if (!info) {
    return (
      <main className="grid min-h-screen place-items-center bg-background px-4">
        <Loader2 className="h-6 w-6 animate-spin text-primary" aria-label="Loading" />
      </main>
    );
  }

  const starts = new Date(info.event.startsAt);
  const ends = new Date(info.event.endsAt);

  return (
    <main className="min-h-screen bg-background px-4 py-8 sm:py-14">
      <div className="mx-auto w-full max-w-lg space-y-5">
        <header>
          <PublicBrand churchName={info.churchName} logoUrl={info.logoUrl} subtitle="Event registration" />
        </header>

        {result ? (
          <div className="rounded-2xl border border-border bg-surface p-6 text-center shadow-xs sm:p-8">
            <div className="mx-auto grid h-12 w-12 place-items-center rounded-full bg-success-bg">
              <CheckCircle2 className="h-6 w-6 text-success" aria-hidden />
            </div>
            <h1 className="mt-4 font-display text-xl font-semibold tracking-[-0.01em] text-ink">
              {result.status === "waitlist" ? "You're on the list" : "You're registered"}
            </h1>
            <p className="mx-auto mt-2 max-w-sm text-sm leading-relaxed text-ink-muted">{result.message}</p>

            <div className="mx-auto mt-6 max-w-xs rounded-xl border border-border bg-surface-sunken/50 p-4">
              <p className="text-[10px] font-semibold uppercase tracking-wider text-ink-muted">Your ticket</p>
              <p className="mt-1 font-display text-base font-semibold text-ink">{info.event.name}</p>
              <p className="mt-1 text-xs text-ink-muted">
                {starts.toLocaleString("en-GB", { day: "numeric", month: "long", year: "numeric", hour: "2-digit", minute: "2-digit" })}
              </p>
              <div className="mx-auto mt-4 grid h-40 w-40 place-items-center rounded-lg bg-white p-2">
                {qrUrl ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={qrUrl} alt="Ticket QR code" className="h-full w-full object-contain" />
                ) : (
                  <Loader2 className="h-5 w-5 animate-spin text-ink-muted" aria-label="Generating ticket" />
                )}
              </div>
              <p className="mt-3 font-mono text-xs tracking-widest text-ink-muted">REF {result.qrToken}</p>
              <p className="mt-1 text-[11px] text-ink-muted">Show this code at the door for each seat.</p>
            </div>

            <Button
              type="button"
              variant="outline"
              className="mt-6 gap-2"
              onClick={() => { setResult(null); setQrUrl(null); setGuestName(""); setGuestEmail(""); setGuestPhone(""); }}
            >
              <RefreshCw className="h-4 w-4" aria-hidden /> Register someone else
            </Button>
          </div>
        ) : !info.open ? (
          <div className="rounded-2xl border border-border bg-surface p-8 text-center shadow-xs">
            <Ticket className="mx-auto h-6 w-6 text-ink-muted" aria-hidden />
            <h1 className="mt-4 font-display text-xl font-semibold text-ink">Registration has closed</h1>
            <p className="mt-2 text-sm text-ink-muted">Contact the church office if you still need a place.</p>
          </div>
        ) : (
          <form onSubmit={submit} className="rounded-2xl border border-border bg-surface p-5 shadow-xs sm:p-7">
            <p className="inline-flex items-center gap-1.5 rounded-full bg-info-bg px-2.5 py-1 text-[10px] font-semibold uppercase tracking-wider text-info">
              <CalendarDays className="h-3 w-3" aria-hidden /> {info.event.kind.replaceAll("_", " ")}
            </p>
            <h1 className="mt-3 font-display text-[26px] font-semibold leading-tight tracking-[-0.02em] text-ink">
              {info.event.name}
            </h1>
            <div className="mt-4 space-y-2 text-sm text-ink-secondary">
              <p className="flex items-start gap-2">
                <Clock className="mt-0.5 h-4 w-4 shrink-0 text-ink-muted" aria-hidden />
                {starts.toLocaleString("en-GB", { day: "numeric", month: "long", year: "numeric", hour: "2-digit", minute: "2-digit" })}
                {" – "}{ends.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })}
              </p>
              {info.event.roomText ? (
                <p className="flex items-start gap-2"><MapPin className="mt-0.5 h-4 w-4 shrink-0 text-ink-muted" aria-hidden /> {info.event.roomText}</p>
              ) : null}
              {info.event.seatsLeft != null ? (
                <p className="flex items-start gap-2"><Users className="mt-0.5 h-4 w-4 shrink-0 text-ink-muted" aria-hidden /> {info.event.seatsLeft} seat(s) left</p>
              ) : null}
            </div>
            {info.event.note ? (
              <p className="mt-4 rounded-lg bg-surface-sunken/70 p-3 text-sm leading-relaxed text-ink-secondary">{info.event.note}</p>
            ) : null}

            <div className="mt-6 border-t border-border pt-5">
              <p className="text-xs font-semibold uppercase tracking-wider text-ink-muted">Your registration</p>

              {info.ticketTypes.length ? (
                <div className="mt-3 space-y-2">
                  {info.ticketTypes.map((tt) => (
                    <button
                      key={tt.id}
                      type="button"
                      onClick={() => setTicketTypeId(tt.id)}
                      aria-pressed={ticketTypeId === tt.id}
                      className={`flex w-full items-center justify-between gap-3 rounded-xl border px-4 py-3 text-left transition-colors ${
                        ticketTypeId === tt.id ? "border-primary bg-primary/5" : "border-border hover:bg-surface-sunken"
                      }`}
                    >
                      <span className="min-w-0">
                        <span className="block truncate text-sm font-medium text-ink">{tt.name}</span>
                        {tt.description ? <span className="mt-0.5 block text-xs text-ink-muted">{tt.description}</span> : null}
                      </span>
                      <span className="shrink-0 text-sm font-semibold tabular-nums text-ink">{money(tt.priceCents, info.event.currency)}</span>
                    </button>
                  ))}
                </div>
              ) : null}

              <div className="mt-4 flex items-center justify-between">
                <Label htmlFor="seats">Number of seats</Label>
                <div className="flex items-center gap-2">
                  <Button type="button" size="icon" variant="outline" className="h-8 w-8" aria-label="One fewer seat" disabled={quantity <= 1} onClick={() => setQuantity((q) => Math.max(1, q - 1))}>
                    <Minus className="h-3.5 w-3.5" aria-hidden />
                  </Button>
                  <span id="seats" className="w-6 text-center text-sm font-semibold tabular-nums" aria-live="polite">{quantity}</span>
                  <Button type="button" size="icon" variant="outline" className="h-8 w-8" aria-label="One more seat" disabled={quantity >= 10} onClick={() => setQuantity((q) => Math.min(10, q + 1))}>
                    <Plus className="h-3.5 w-3.5" aria-hidden />
                  </Button>
                </div>
              </div>

              <div className="mt-4 grid gap-3 sm:grid-cols-2">
                <div className="space-y-1.5 sm:col-span-2">
                  <Label htmlFor="guest-name">Full name</Label>
                  <Input id="guest-name" required maxLength={120} value={guestName} onChange={(e) => setGuestName(e.target.value)} autoComplete="name" />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="guest-email">Email <span className="font-normal text-ink-muted">(optional)</span></Label>
                  <Input id="guest-email" type="email" value={guestEmail} onChange={(e) => setGuestEmail(e.target.value)} autoComplete="email" />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="guest-phone">Phone <span className="font-normal text-ink-muted">(optional)</span></Label>
                  <Input id="guest-phone" type="tel" value={guestPhone} onChange={(e) => setGuestPhone(e.target.value)} autoComplete="tel" placeholder="0803…" />
                </div>
              </div>
              <div className="absolute -left-[9999px]" aria-hidden>
                <label htmlFor="website">Website</label>
                <input id="website" tabIndex={-1} autoComplete="off" value={website} onChange={(e) => setWebsite(e.target.value)} />
              </div>
            </div>

            {error ? (
              <p className="mt-4 rounded-lg bg-danger-bg px-3 py-2 text-sm text-danger" role="alert">{error}</p>
            ) : null}

            <Button type="submit" disabled={busy || !guestName.trim() || (!guestEmail.trim() && !guestPhone.trim())} className="mt-6 w-full gap-2">
              {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <Ticket className="h-4 w-4" aria-hidden />}
              {busy ? "Registering…" : info.full ? "Join the waiting list" : "Register"}
            </Button>
          </form>
        )}

        <p className="pb-4 text-center text-[11px] text-ink-muted">Powered by ChurchOS</p>
      </div>
    </main>
  );
}
