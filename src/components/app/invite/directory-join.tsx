"use client";

/**
 * Public directory-join page (/join-us/<token>).
 *
 * A church admin shares one link in a WhatsApp group / bulletin / flyer.
 * Anyone can open it and add themselves to the church directory — name,
 * contact details, birthday, anniversary, address and parish. No account or
 * password is created; the church sees them in People as a guest to follow up.
 *
 * Renders outside the SPA shell, so errors are shown inline (not toasts).
 */
import { useEffect, useState } from "react";
import { api } from "@/lib/api";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { CheckCircle2, Church, RefreshCw, UserPlus } from "lucide-react";

interface JoinPreview {
  valid: boolean;
  message?: string;
  orgName?: string;
  orgSlug?: string;
  label?: string | null;
}

function Card({ children }: { children: React.ReactNode }) {
  return (
    <div className="w-full max-w-lg rounded-2xl border border-border bg-surface p-6 shadow-xs sm:p-8">
      {children}
    </div>
  );
}

export default function DirectoryJoin({ token }: { token: string }) {
  const [preview, setPreview] = useState<JoinPreview | null>(null);
  const [loading, setLoading] = useState(true);
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [phone, setPhone] = useState("");
  const [birthdate, setBirthdate] = useState("");
  const [weddingAnniversary, setWeddingAnniversary] = useState("");
  const [address, setAddress] = useState("");
  const [parish, setParish] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<{ orgName: string; existing: boolean } | null>(null);

  useEffect(() => {
    let stopped = false;
    api
      .get<JoinPreview>(`/auth/directory-invites/${encodeURIComponent(token)}`)
      .then((res) => { if (!stopped) setPreview(res); })
      .catch(() => {
        if (!stopped) setPreview({ valid: false, message: "This join link could not be verified." });
      })
      .finally(() => { if (!stopped) setLoading(false); });
    return () => { stopped = true; };
  }, [token]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    const trimmed = name.trim().replace(/\s+/g, " ");
    if (trimmed.length < 2) { setError("Enter your full name."); return; }
    if (email.trim() && !email.trim().includes("@")) { setError("Enter a valid email address, or leave it blank."); return; }
    setBusy(true);
    try {
      const res = await api.post<{ ok: boolean; orgName: string; existing: boolean }>(
        `/auth/directory-invites/${encodeURIComponent(token)}`,
        {
          name: trimmed,
          email: email.trim() || undefined,
          phone: phone.trim() || undefined,
          birthdate: birthdate || undefined,
          weddingAnniversary: weddingAnniversary || undefined,
          address: address.trim() || undefined,
          parish: parish.trim() || undefined,
        },
      );
      setDone({ orgName: res.orgName, existing: res.existing });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not add you to the directory. Try again.");
      setBusy(false);
    }
  }

  const shell = (content: React.ReactNode) => (
    <div className="flex min-h-dvh items-center justify-center bg-background px-4 py-10">{content}</div>
  );

  if (loading) {
    return shell(
      <Card>
        <div className="flex items-center gap-3 text-sm text-ink-muted">
          <RefreshCw className="h-4 w-4 animate-spin" aria-hidden />
          Loading…
        </div>
      </Card>,
    );
  }

  if (done) {
    return shell(
      <Card>
        <div className="flex flex-col items-center gap-3 text-center">
          <span className="flex h-12 w-12 items-center justify-center rounded-full bg-success-bg text-success">
            <CheckCircle2 className="h-6 w-6" aria-hidden />
          </span>
          <h1 className="font-display text-lg font-bold text-ink">You&apos;re in the directory</h1>
          <p className="text-sm text-ink-muted">
            {done.existing
              ? `We updated your details at ${done.orgName}. Thank you!`
              : `Thanks, ${name.trim().split(" ")[0]}! ${done.orgName} now has your details.`}
          </p>
          <p className="text-xs text-ink-muted">
            No account was created — this is just so the church can stay in touch.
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
          <h1 className="font-display text-lg font-bold text-ink">This link isn&apos;t available</h1>
          <p className="text-sm text-ink-muted">
            {preview?.message ?? "This join link is invalid, expired, or turned off."}
          </p>
          <p className="text-xs text-ink-muted">Ask your church office for a fresh link.</p>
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
          {preview.orgName} — add your details
        </h1>
        <p className="text-sm text-ink-muted">
          Share a few details so {preview.orgName} can stay in touch. This does not create a login.
        </p>
      </div>

      <form onSubmit={(e) => void submit(e)} className="space-y-4">
        <div className="space-y-1.5">
          <Label htmlFor="join-name">Full name</Label>
          <Input id="join-name" value={name} onChange={(e) => setName(e.target.value)}
            placeholder="e.g. Jane Adeyemi" autoComplete="name" autoFocus maxLength={120} />
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-1.5">
            <Label htmlFor="join-email">Email <span className="text-ink-muted">(optional)</span></Label>
            <Input id="join-email" type="email" value={email} onChange={(e) => setEmail(e.target.value)}
              placeholder="you@example.com" autoComplete="email" />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="join-phone">Phone <span className="text-ink-muted">(optional)</span></Label>
            <Input id="join-phone" type="tel" value={phone} onChange={(e) => setPhone(e.target.value)}
              placeholder="+234 803 555 0199" autoComplete="tel" />
          </div>
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-1.5">
            <Label htmlFor="join-birthday">Birthday <span className="text-ink-muted">(optional)</span></Label>
            <Input id="join-birthday" type="date" value={birthdate} onChange={(e) => setBirthdate(e.target.value)} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="join-anniversary">Wedding anniversary <span className="text-ink-muted">(optional)</span></Label>
            <Input id="join-anniversary" type="date" value={weddingAnniversary} onChange={(e) => setWeddingAnniversary(e.target.value)} />
          </div>
        </div>

        <div className="space-y-1.5">
          <Label htmlFor="join-address">Home address <span className="text-ink-muted">(optional)</span></Label>
          <Input id="join-address" value={address} onChange={(e) => setAddress(e.target.value)}
            placeholder="Street, area, city" autoComplete="street-address" />
        </div>

        <div className="space-y-1.5">
          <Label htmlFor="join-parish">Parish / Branch <span className="text-ink-muted">(optional)</span></Label>
          <Input id="join-parish" value={parish} onChange={(e) => setParish(e.target.value)}
            placeholder="e.g. Lekki Parish" />
        </div>

        {error ? (
          <p role="alert" className="rounded-lg border border-danger/30 bg-danger-bg px-3 py-2 text-sm text-danger">
            {error}
          </p>
        ) : null}

        <Button type="submit" className="w-full" disabled={busy}>
          <UserPlus className="h-4 w-4" aria-hidden />
          {busy ? "Saving…" : "Add me to the directory"}
        </Button>
        <p className="text-center text-xs text-ink-muted">
          We only use these details to stay in touch. No account is created.
        </p>
      </form>
    </Card>,
  );
}
