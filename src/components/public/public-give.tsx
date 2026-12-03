"use client";

/**
 * Public giving page (/g/<slug>) — no ChurchOS sign-in required.
 * The church's unique slug is the only tenant key; all amounts and identities
 * are validated again on the server, and every gift lands in the accountant
 * verification queue (never posted straight to the ledger).
 */
import { useEffect, useState } from "react";
import { api, ApiError } from "@/lib/api";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import {
  ArrowRight, CheckCircle2, HandCoins, Loader2, Lock, RefreshCw, ShieldCheck,
} from "lucide-react";
import { PublicBrand } from "@/components/public/public-brand";

interface PublicGivingInfo {
  churchName: string;
  orgId: string;
  logoUrl: string | null;
  currency: string;
  funds: { id: string; name: string; type: string }[];
  enabled: boolean;
  reason: string | null;
  demo: boolean;
  maxCents: number;
}

const AMOUNT_CHIPS = [50000, 100000, 500000, 1000000]; // ₦500, ₦1,000, ₦5,000, ₦10,000

function naira(cents: number): string {
  return `₦${(cents / 100).toLocaleString("en-NG")}`;
}

export default function PublicGive({ slug }: { slug: string }) {
  const [info, setInfo] = useState<PublicGivingInfo | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [amountCents, setAmountCents] = useState<number>(100000);
  const [custom, setCustom] = useState("");
  const [fundId, setFundId] = useState("");
  const [frequency, setFrequency] = useState("one_time");
  const [method, setMethod] = useState("card");
  const [firstName, setFirstName] = useState("");
  const [lastName, setLastName] = useState("");
  const [email, setEmail] = useState("");
  const [phone, setPhone] = useState("");
  const [message, setMessage] = useState("");
  const [website, setWebsite] = useState(""); // honeypot
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    api.get<PublicGivingInfo>(`/public/give/${encodeURIComponent(slug)}`)
      .then((d) => {
        if (!alive) return;
        setInfo(d);
        if (d.funds.length) setFundId(d.funds[0].id);
      })
      .catch((e) => {
        if (alive) setLoadError(e instanceof ApiError ? e.message : "Could not load this giving page.");
      });
    return () => { alive = false; };
  }, [slug]);

  const effectiveCents = custom.trim()
    ? Math.round((Number(custom) || 0) * 100)
    : amountCents;

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const res = await api.post<{ ok: boolean; message: string }>(`/public/give/${encodeURIComponent(slug)}`, {
        amountCents: String(effectiveCents),
        fundId,
        method,
        frequency,
        firstName,
        lastName,
        email,
        phone,
        message,
        website,
      });
      setDone(res.message);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : err instanceof Error ? err.message : "Could not record your gift.");
    } finally {
      setBusy(false);
    }
  }

  function reset() {
    setDone(null);
    setError(null);
    setCustom("");
    setAmountCents(100000);
    setFirstName("");
    setLastName("");
    setEmail("");
    setPhone("");
    setMessage("");
    setFrequency("one_time");
  }

  if (loadError) {
    return (
      <main className="grid min-h-screen place-items-center bg-background px-4 py-10">
        <div className="w-full max-w-md rounded-2xl border border-border bg-surface p-8 text-center shadow-xs">
          <p className="font-display text-lg font-semibold text-ink">Giving is unavailable</p>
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

  return (
    <main className="min-h-screen bg-background px-4 py-8 sm:py-14">
      <div className="mx-auto w-full max-w-lg space-y-5">
        <header className="flex items-center justify-between gap-3">
          <PublicBrand churchName={info.churchName} logoUrl={info.logoUrl} subtitle="Secure giving" />
          <span className="inline-flex items-center gap-1.5 rounded-full border border-border bg-surface px-2.5 py-1 text-[10px] font-semibold uppercase tracking-wider text-ink-muted">
            <Lock className="h-3 w-3" aria-hidden /> Private
          </span>
        </header>

        {!info.enabled ? (
          <div className="rounded-2xl border border-border bg-surface p-8 text-center shadow-xs">
            <div className="mx-auto grid h-11 w-11 place-items-center rounded-xl bg-surface-sunken">
              <HandCoins className="h-5 w-5 text-ink-muted" aria-hidden />
            </div>
            <h1 className="mt-4 font-display text-xl font-semibold tracking-[-0.01em] text-ink">Online giving is paused</h1>
            <p className="mt-2 text-sm leading-relaxed text-ink-muted">
              {info.reason ?? "Please contact the church office for giving arrangements."}
            </p>
          </div>
        ) : done ? (
          <div className="rounded-2xl border border-border bg-surface p-8 text-center shadow-xs">
            <div className="mx-auto grid h-12 w-12 place-items-center rounded-full bg-success-bg">
              <CheckCircle2 className="h-6 w-6 text-success" aria-hidden />
            </div>
            <h1 className="mt-4 font-display text-xl font-semibold tracking-[-0.01em] text-ink">Thank you</h1>
            <p className="mx-auto mt-2 max-w-sm text-sm leading-relaxed text-ink-muted">{done}</p>
            <Button type="button" variant="outline" className="mt-6 gap-2" onClick={reset}>
              <RefreshCw className="h-4 w-4" aria-hidden /> Give again
            </Button>
          </div>
        ) : (
          <form onSubmit={submit} className="rounded-2xl border border-border bg-surface p-5 shadow-xs sm:p-7">
            <div>
              <h1 className="font-display text-[26px] font-semibold leading-tight tracking-[-0.02em] text-ink">
                Give to {info.churchName}
              </h1>
              <p className="mt-1 text-sm text-ink-muted">Your gift supports the ministry and work of the church.</p>
            </div>

            {/* amount */}
            <div className="mt-6 space-y-2">
              <Label>Choose an amount</Label>
              <div className="grid grid-cols-4 gap-2">
                {AMOUNT_CHIPS.map((cents) => (
                  <button
                    key={cents}
                    type="button"
                    aria-pressed={!custom.trim() && amountCents === cents}
                    onClick={() => { setAmountCents(cents); setCustom(""); }}
                    className={`rounded-lg border py-2.5 text-sm font-semibold tabular-nums transition-colors ${
                      !custom.trim() && amountCents === cents
                        ? "border-primary bg-primary text-primary-foreground"
                        : "border-border hover:bg-surface-sunken"
                    }`}
                  >
                    {naira(cents)}
                  </button>
                ))}
              </div>
              <Input
                type="number"
                min={1}
                step={1}
                inputMode="numeric"
                placeholder="Other amount (₦)"
                value={custom}
                onChange={(e) => setCustom(e.target.value)}
                aria-label="Custom amount in naira"
              />
              {effectiveCents > info.maxCents ? (
                <p className="text-xs text-danger">The maximum single gift is ₦500,000.</p>
              ) : null}
            </div>

            {/* fund + frequency + method */}
            <div className="mt-5 grid gap-4 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="fund">Fund</Label>
                <Select value={fundId} onValueChange={setFundId}>
                  <SelectTrigger id="fund"><SelectValue placeholder="Choose a fund" /></SelectTrigger>
                  <SelectContent>
                    {info.funds.map((f) => <SelectItem key={f.id} value={f.id}>{f.name}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1.5">
                <Label>Frequency</Label>
                <RadioGroup value={frequency} onValueChange={setFrequency} className="flex gap-4">
                  <Label htmlFor="f-one" className="flex cursor-pointer items-center gap-2 text-sm font-normal">
                    <RadioGroupItem value="one_time" id="f-one" /> One-time
                  </Label>
                  <Label htmlFor="f-month" className="flex cursor-pointer items-center gap-2 text-sm font-normal">
                    <RadioGroupItem value="monthly" id="f-month" /> Monthly
                  </Label>
                </RadioGroup>
              </div>
            </div>
            <div className="mt-4 space-y-1.5">
              <Label htmlFor="method">Giving method</Label>
              <Select value={method} onValueChange={setMethod}>
                <SelectTrigger id="method"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="card">Card</SelectItem>
                  <SelectItem value="ach">Bank transfer</SelectItem>
                  <SelectItem value="cash">Cash at church</SelectItem>
                </SelectContent>
              </Select>
            </div>

            {/* donor details */}
            <div className="mt-6 border-t border-border pt-5">
              <p className="text-xs font-semibold uppercase tracking-wider text-ink-muted">Your details</p>
              <div className="mt-3 grid gap-3 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label htmlFor="first">First name</Label>
                  <Input id="first" required maxLength={80} value={firstName} onChange={(e) => setFirstName(e.target.value)} autoComplete="given-name" />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="last">Last name</Label>
                  <Input id="last" required maxLength={80} value={lastName} onChange={(e) => setLastName(e.target.value)} autoComplete="family-name" />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="email">Email <span className="font-normal text-ink-muted">(optional)</span></Label>
                  <Input id="email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="email" />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="phone">Phone <span className="font-normal text-ink-muted">(optional)</span></Label>
                  <Input id="phone" type="tel" value={phone} onChange={(e) => setPhone(e.target.value)} autoComplete="tel" placeholder="0803…" />
                </div>
              </div>
              <div className="mt-3 space-y-1.5">
                <Label htmlFor="note">A note for the church <span className="font-normal text-ink-muted">(optional)</span></Label>
                <Input id="note" maxLength={400} value={message} onChange={(e) => setMessage(e.target.value)} placeholder="Prayer request, designated purpose…" />
              </div>
              {/* bots fill this; humans never see it */}
              <div className="absolute -left-[9999px]" aria-hidden>
                <label htmlFor="website">Website</label>
                <input id="website" tabIndex={-1} autoComplete="off" value={website} onChange={(e) => setWebsite(e.target.value)} />
              </div>
            </div>

            {error ? (
              <p className="mt-4 rounded-lg bg-danger-bg px-3 py-2 text-sm text-danger" role="alert">{error}</p>
            ) : null}

            <Button type="submit" disabled={busy || !fundId || effectiveCents < 100 || effectiveCents > info.maxCents || !firstName.trim() || !lastName.trim()} className="mt-6 w-full gap-2">
              {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <HandCoins className="h-4 w-4" aria-hidden />}
              {busy ? "Recording your gift…" : `Give ${naira(effectiveCents)}`}
              {!busy ? <ArrowRight className="ml-auto h-4 w-4" aria-hidden /> : null}
            </Button>

            <p className="mt-4 flex items-start gap-2 text-xs leading-relaxed text-ink-muted">
              <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
              <span>
                No card details are collected here. Your gift is recorded for church-office confirmation
                {info.demo ? " — this build runs in demo mode, so no card is charged." : "."}
              </span>
            </p>
          </form>
        )}

        <p className="pb-4 text-center text-[11px] text-ink-muted">Powered by ChurchOS</p>
      </div>
    </main>
  );
}
