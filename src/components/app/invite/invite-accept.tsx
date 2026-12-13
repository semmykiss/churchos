"use client";

/**
 * Public invite-accept page (/invite/<token>).
 *
 * The invitee recognizes the email (church name + their own address + who
 * invited them), fills in the basics — full name and a password they can
 * generate — and lands signed in. Nothing else is required; the rest of the
 * profile is completed later from inside the app.
 *
 * This surface renders OUTSIDE the SPA (no Toaster, no shell), so every
 * error is shown inline rather than as a toast.
 */
import { useEffect, useState } from "react";
import { api } from "@/lib/api";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { CheckCircle2, Church, Eye, EyeOff, RefreshCw, UserPlus } from "lucide-react";

interface InvitePreview {
  valid: boolean;
  message?: string;
  orgName?: string;
  email?: string;
  inviterName?: string | null;
  name?: string | null;
  prefill?: {
    birthdate?: string;
    weddingAnniversary?: string;
    phone?: string;
    address?: string;
    parish?: string;
  };
}

/** Strong, readable suggestion: mixed case, digits, symbol, 40+ chars. */
function suggestPassword(): string {
  const bytes = new Uint8Array(18);
  crypto.getRandomValues(bytes);
  const body = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  const tail = Math.floor(Math.random() * 90 + 10);
  return `Ch-${body}-${tail}!`;
}

function Card({ children }: { children: React.ReactNode }) {
  return (
    <div className="w-full max-w-lg rounded-2xl border border-border bg-surface p-6 shadow-xs sm:p-8">
      {children}
    </div>
  );
}

export default function InviteAccept({ token }: { token: string }) {
  const [preview, setPreview] = useState<InvitePreview | null>(null);
  const [loading, setLoading] = useState(true);
  const [name, setName] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [birthdate, setBirthdate] = useState("");
  const [weddingAnniversary, setWeddingAnniversary] = useState("");
  const [phone, setPhone] = useState("");
  const [address, setAddress] = useState("");
  const [parish, setParish] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [joinedAs, setJoinedAs] = useState<string | null>(null);

  useEffect(() => {
    let stopped = false;
    api
      .get<InvitePreview>(`/auth/invites/${encodeURIComponent(token)}`)
      .then((res) => {
        if (stopped) return;
        setPreview(res);
        if (res.valid && res.name) setName(res.name);
        if (res.valid && res.prefill) {
          if (res.prefill.birthdate) setBirthdate(res.prefill.birthdate.slice(0, 10));
          if (res.prefill.weddingAnniversary) setWeddingAnniversary(res.prefill.weddingAnniversary.slice(0, 10));
          if (res.prefill.phone) setPhone(res.prefill.phone);
          if (res.prefill.address) setAddress(res.prefill.address);
          if (res.prefill.parish) setParish(res.prefill.parish);
        }
      })
      .catch(() => {
        if (!stopped) setPreview({ valid: false, message: "This invite link could not be verified. Ask your administrator to send a fresh one." });
      })
      .finally(() => { if (!stopped) setLoading(false); });
    return () => { stopped = true; };
  }, [token]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    const trimmed = name.trim().replace(/\s+/g, " ");
    if (trimmed.length < 2) { setError("Enter your full name."); return; }
    if (password.length < 8) { setError("Choose a password of at least 8 characters."); return; }
    if (password !== confirm) { setError("The two passwords don't match."); return; }
    setBusy(true);
    try {
      await api.post<{ user?: { name?: string } }>(`/auth/invites/${encodeURIComponent(token)}`, {
        name: trimmed,
        password,
        birthdate: birthdate || undefined,
        weddingAnniversary: weddingAnniversary || undefined,
        phone: phone.trim() || undefined,
        address: address.trim() || undefined,
        parish: parish.trim() || undefined,
      });
      setJoinedAs(trimmed);
      // Hand off to the app — the session cookie is already set.
      window.setTimeout(() => window.location.assign("/"), 900);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not create your account. Try again.");
      setBusy(false);
    }
  }

  const shell = (content: React.ReactNode) => (
    <div className="flex min-h-dvh items-center justify-center bg-background px-4 py-10">
      {content}
    </div>
  );

  if (loading) {
    return shell(
      <Card>
        <div className="flex items-center gap-3 text-sm text-ink-muted">
          <RefreshCw className="h-4 w-4 animate-spin" aria-hidden />
          Checking your invitation…
        </div>
      </Card>,
    );
  }

  if (joinedAs) {
    return shell(
      <Card>
        <div className="flex flex-col items-center gap-3 text-center">
          <span className="flex h-12 w-12 items-center justify-center rounded-full bg-success-bg text-success">
            <CheckCircle2 className="h-6 w-6" aria-hidden />
          </span>
          <h1 className="font-display text-lg font-bold text-ink">Welcome, {joinedAs.split(" ")[0]}!</h1>
          <p className="text-sm text-ink-muted">
            Your account is ready — taking you into {preview?.orgName ?? "ChurchOS"}…
          </p>
        </div>
      </Card>,
    );
  }

  if (!preview?.valid) {
    return shell(
      <Card>
        <div className="flex flex-col items-center gap-3 text-center">
          <span className="flex h-12 w-12 items-center justify-center rounded-full bg-warning-bg text-warning">
            <Church className="h-6 w-6" aria-hidden />
          </span>
          <h1 className="font-display text-lg font-bold text-ink">This invite isn't valid</h1>
          <p className="text-sm text-ink-muted">
            {preview?.message ?? "This invite link is invalid, already used, or expired."}
          </p>
          <p className="text-xs text-ink-muted">
            Ask your church administrator to send a fresh invite, or sign in if you already have an account.
          </p>
          <Button variant="outline" onClick={() => window.location.assign("/")}>Go to sign in</Button>
        </div>
      </Card>,
    );
  }

  return shell(
    <Card>
      <div className="mb-5 flex flex-col items-center gap-2 text-center">
        <span className="flex h-11 w-11 items-center justify-center rounded-xl bg-primary text-primary-foreground">
          <Church className="h-5 w-5" aria-hidden />
        </span>
        <h1 className="font-display text-lg font-bold tracking-[-0.01em] text-ink">
          Join {preview.orgName}
        </h1>
        <p className="text-sm text-ink-muted">
          {preview.inviterName ? (
            <>You were invited by <span className="font-medium text-ink">{preview.inviterName}</span>.</>
          ) : (
            "You've been invited to join this church on ChurchOS."
          )}
        </p>
      </div>

      <form onSubmit={(e) => void submit(e)} className="space-y-4">
        <div className="space-y-1.5">
          <Label htmlFor="invite-email">Email</Label>
          <Input id="invite-email" value={preview.email ?? ""} readOnly className="bg-surface-sunken text-ink-muted" />
        </div>

        <div className="space-y-1.5">
          <Label htmlFor="invite-name">Full name</Label>
          <Input
            id="invite-name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="e.g. Jane Adeyemi"
            autoComplete="name"
            autoFocus
            maxLength={120}
          />
        </div>

        <div className="space-y-1.5">
          <div className="flex items-center justify-between">
            <Label htmlFor="invite-password">Password</Label>
            <button
              type="button"
              onClick={() => { const p = suggestPassword(); setPassword(p); setConfirm(p); setShowPassword(true); }}
              className="inline-flex items-center gap-1 text-xs font-medium text-primary hover:underline"
            >
              <RefreshCw className="h-3 w-3" aria-hidden /> Generate a strong one
            </button>
          </div>
          <div className="relative">
            <Input
              id="invite-password"
              type={showPassword ? "text" : "password"}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="At least 8 characters"
              autoComplete="new-password"
              className="pr-10 font-mono text-sm"
            />
            <button
              type="button"
              onClick={() => setShowPassword((s) => !s)}
              aria-label={showPassword ? "Hide password" : "Show password"}
              className="absolute right-2 top-1/2 -translate-y-1/2 rounded-md p-1.5 text-ink-muted hover:text-ink"
            >
              {showPassword ? <EyeOff className="h-4 w-4" aria-hidden /> : <Eye className="h-4 w-4" aria-hidden />}
            </button>
          </div>
        </div>

        <div className="space-y-1.5">
          <Label htmlFor="invite-confirm">Confirm password</Label>
          <Input
            id="invite-confirm"
            type={showPassword ? "text" : "password"}
            value={confirm}
            onChange={(e) => setConfirm(e.target.value)}
            placeholder="Repeat the password"
            autoComplete="new-password"
            className="font-mono text-sm"
          />
        </div>

        <div className="space-y-4 rounded-xl border border-border bg-surface-sunken/40 p-4">
          <div>
            <p className="text-sm font-medium text-ink">A few details (optional)</p>
            <p className="text-xs text-ink-muted">Helps your church celebrate with you and stay in touch.</p>
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="invite-birthday">Birthday</Label>
              <Input id="invite-birthday" type="date" value={birthdate} onChange={(e) => setBirthdate(e.target.value)} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="invite-anniversary">Wedding anniversary</Label>
              <Input id="invite-anniversary" type="date" value={weddingAnniversary} onChange={(e) => setWeddingAnniversary(e.target.value)} />
            </div>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="invite-phone">Phone</Label>
            <Input id="invite-phone" type="tel" value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="+234 803 555 0199" autoComplete="tel" />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="invite-address">Home address</Label>
            <Input id="invite-address" value={address} onChange={(e) => setAddress(e.target.value)} placeholder="Street, area, city" autoComplete="street-address" />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="invite-parish">Parish / Branch</Label>
            <Input id="invite-parish" value={parish} onChange={(e) => setParish(e.target.value)} placeholder="e.g. Lekki Parish" />
          </div>
        </div>

        {error ? (
          <p role="alert" className="rounded-lg border border-danger/30 bg-danger-bg px-3 py-2 text-sm text-danger">
            {error}
          </p>
        ) : null}

        <Button type="submit" className="w-full" disabled={busy}>
          <UserPlus className="h-4 w-4" aria-hidden />
          {busy ? "Creating your account…" : "Create my account & join"}
        </Button>
        <p className="text-center text-xs text-ink-muted">
          The rest of your profile can be completed later from inside the app.
        </p>
      </form>
    </Card>,
  );
}
