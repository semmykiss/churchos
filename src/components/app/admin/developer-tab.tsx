"use client";

/**
 * Developer settings — API keys and outbound webhooks. Keys are stored as
 * hashes server-side; the plaintext token and webhook secret are shown once at
 * creation. Every change is audited by the server.
 */
import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { toast } from "sonner";
import { useApiQuery, Section, EmptyState } from "@/components/app/shared";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import { Switch } from "@/components/ui/switch";
import { KeyRound, Plus, Trash2, Webhook } from "lucide-react";

const SCOPES = ["people:read", "groups:read", "events:read", "giving:read", "documents:read"];
const EVENTS = ["person.created", "donation.created", "event.registration.created"];

interface KeyRow {
  id: string; name: string; prefix: string; scopes: string[];
  createdAt: string; lastUsedAt: string | null; revoked: boolean;
}
interface KeyCreated extends KeyRow { token: string }
interface HookRow {
  id: string; url: string; events: string[]; enabled: boolean;
  createdAt: string; delivered: number; failed: number;
}
interface HookCreated extends HookRow { secret: string }
interface DeliveryRow {
  id: string; event: string; status: string; attempts: number; lastError: string | null; createdAt: string;
}
interface DeveloperData { hooks: HookRow[]; deliveries: DeliveryRow[] }

export function DeveloperTab() {
  const qc = useQueryClient();
  const keysQ = useApiQuery<KeyRow[]>(["developer", "keys"], "/developer/keys");
  const hooksQ = useApiQuery<DeveloperData>(["developer", "hooks"], "/developer/webhooks");
  const [keyOpen, setKeyOpen] = useState(false);
  const [hookOpen, setHookOpen] = useState(false);
  const [keyName, setKeyName] = useState("");
  const [keyScopes, setKeyScopes] = useState<string[]>(["people:read"]);
  const [hookUrl, setHookUrl] = useState("");
  const [hookEvents, setHookEvents] = useState<string[]>(["person.created"]);
  const [newToken, setNewToken] = useState<string | null>(null);
  const [newSecret, setNewSecret] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ["developer"] });
  };

  async function createKey() {
    setBusy(true);
    try {
      const res = await api.post<KeyCreated>("/developer/keys", { name: keyName, scopes: keyScopes });
      setNewToken(res.token);
      setKeyName("");
      refresh();
    } catch (e) { toast.error(e instanceof Error ? e.message : "Could not create the key."); }
    finally { setBusy(false); }
  }

  async function createHook() {
    setBusy(true);
    try {
      const res = await api.post<HookCreated>("/developer/webhooks", { url: hookUrl, events: hookEvents });
      setNewSecret(res.secret);
      setHookUrl("");
      refresh();
    } catch (e) { toast.error(e instanceof Error ? e.message : "Could not create the webhook."); }
    finally { setBusy(false); }
  }

  async function act(path: string, method: "post" | "del" = "post", body?: unknown, message = "Updated.") {
    try {
      if (method === "del") await api.del(path);
      else await api.post(path, body ?? {});
      toast.success(message);
      refresh();
    } catch (e) { toast.error(e instanceof Error ? e.message : "Action failed."); }
  }

  return (
    <div className="space-y-6">
      <Section
        title="API keys"
        description="Read-only REST access to your church data. Keys carry explicit scopes and are stored as hashes."
        actions={<Button size="sm" className="h-11 gap-1.5 lg:h-8" onClick={() => { setNewToken(null); setKeyOpen(true); }}>
          <Plus className="h-3.5 w-3.5" aria-hidden /> New key
        </Button>}
      >
        <Card>
          <CardContent className="px-4 py-3">
            <p className="text-xs text-ink-muted">Base URL: <code className="rounded bg-surface-sunken px-1.5 py-0.5">/api/public/v1</code> · send <code className="rounded bg-surface-sunken px-1.5 py-0.5">Authorization: Bearer &lt;token&gt;</code></p>
            {(keysQ.data ?? []).length === 0 ? (
              <EmptyState icon={KeyRound} title="No API keys" description="Create a scoped key to connect your own tools." />
            ) : (
              <ul className="mt-3 divide-y">
                {keysQ.data!.map((k) => (
                  <li key={k.id} className="flex flex-wrap items-center gap-2 py-2.5 text-sm">
                    <KeyRound className="h-4 w-4 text-ink-muted" aria-hidden />
                    <span className="font-medium text-ink">{k.name}</span>
                    <code className="text-xs text-ink-muted">{k.prefix}…</code>
                    {k.revoked ? <Badge variant="outline" className="border-transparent bg-danger-bg text-[10px] text-danger">revoked</Badge> : null}
                    {k.scopes.map((s) => <Badge key={s} variant="outline" className="border-transparent bg-info-bg text-[10px] text-info">{s}</Badge>)}
                    <span className="ml-auto text-xs text-ink-muted">{k.lastUsedAt ? `used ${new Date(k.lastUsedAt).toLocaleDateString("en-GB")}` : "never used"}</span>
                    {!k.revoked ? (
                      <Button variant="ghost" size="sm" className="text-danger" aria-label={`Revoke ${k.name}`} onClick={() => void act(`/developer/keys/${k.id}`, "del", undefined, "Key revoked.")}>
                        <Trash2 className="h-3.5 w-3.5" aria-hidden /> Revoke
                      </Button>
                    ) : null}
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>
      </Section>

      <Section
        title="Webhooks"
        description="Signed HTTPS callbacks when people, gifts or registrations are created."
        actions={<Button size="sm" variant="outline" className="h-11 gap-1.5 lg:h-8" onClick={() => { setNewSecret(null); setHookOpen(true); }}>
          <Plus className="h-3.5 w-3.5" aria-hidden /> New webhook
        </Button>}
      >
        <Card>
          <CardContent className="px-4 py-3">
            {(hooksQ.data?.hooks ?? []).length === 0 ? (
              <EmptyState icon={Webhook} title="No webhooks" description="Subscribe an HTTPS endpoint to church events." />
            ) : (
              <ul className="divide-y">
                {hooksQ.data!.hooks.map((h) => (
                  <li key={h.id} className="flex flex-wrap items-center gap-2 py-2.5 text-sm">
                    <Webhook className="h-4 w-4 text-ink-muted" aria-hidden />
                    <span className="min-w-0 flex-1 truncate text-ink" title={h.url}>{h.url}</span>
                    {h.events.map((e) => <Badge key={e} variant="outline" className="border-transparent bg-surface-sunken text-[10px] text-ink-muted">{e}</Badge>)}
                    <span className="text-xs text-ink-muted">{h.delivered} delivered · {h.failed} failed</span>
                    <Switch checked={h.enabled} aria-label={`${h.enabled ? "Disable" : "Enable"} ${h.url}`} onCheckedChange={(v) => void act(`/developer/webhooks/${h.id}/toggle`, "post", { enabled: v })} />
                    <Button variant="ghost" size="icon" className="text-danger" aria-label={`Delete ${h.url}`} onClick={() => void act(`/developer/webhooks/${h.id}`, "del", undefined, "Webhook deleted.")}>
                      <Trash2 className="h-3.5 w-3.5" aria-hidden />
                    </Button>
                  </li>
                ))}
              </ul>
            )}
            {(hooksQ.data?.deliveries ?? []).length ? (
              <div className="mt-4 border-t border-border pt-3">
                <p className="text-xs font-semibold uppercase tracking-wider text-ink-muted">Recent deliveries</p>
                <ul className="mt-2 divide-y">
                  {hooksQ.data!.deliveries.slice(0, 8).map((d) => (
                    <li key={d.id} className="flex flex-wrap gap-2 py-1.5 text-xs">
                      <span className="font-medium text-ink">{d.event}</span>
                      <Badge variant="outline" className={`border-transparent text-[10px] ${d.status === "delivered" ? "bg-success-bg text-success" : d.status === "failed" ? "bg-warning-bg text-warning" : "bg-surface-sunken text-ink-muted"}`}>{d.status}</Badge>
                      <span className="text-ink-muted">{d.attempts} attempt(s){d.lastError ? ` · ${d.lastError}` : ""}</span>
                      <span className="ml-auto text-ink-muted">{new Date(d.createdAt).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}</span>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
          </CardContent>
        </Card>
      </Section>

      <Dialog open={keyOpen} onOpenChange={setKeyOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{newToken ? "Your new API key" : "Create an API key"}</DialogTitle>
            <DialogDescription>{newToken ? "Copy this token now — it is shown only once and stored as a hash." : "Give it a name and only the scopes it needs."}</DialogDescription>
          </DialogHeader>
          {newToken ? (
            <div className="space-y-3">
              <code className="block break-all rounded-lg border border-border bg-surface-sunken p-3 text-xs text-ink">{newToken}</code>
              <Button variant="outline" onClick={() => { void navigator.clipboard.writeText(newToken); toast.success("Copied."); }}>Copy token</Button>
            </div>
          ) : (
            <div className="space-y-4">
              <div className="space-y-1.5">
                <Label htmlFor="key-name">Name</Label>
                <Input id="key-name" value={keyName} onChange={(e) => setKeyName(e.target.value)} placeholder="Website integration" />
              </div>
              <div className="space-y-2">
                <Label>Scopes</Label>
                {SCOPES.map((s) => (
                  <label key={s} className="flex items-center gap-2 text-sm">
                    <Checkbox checked={keyScopes.includes(s)} onCheckedChange={(v) => setKeyScopes((prev) => v ? [...prev, s] : prev.filter((x) => x !== s))} />
                    <code>{s}</code>
                  </label>
                ))}
              </div>
            </div>
          )}
          <DialogFooter>
            {newToken ? <Button onClick={() => setKeyOpen(false)}>Done</Button> : (
              <>
                <Button variant="outline" onClick={() => setKeyOpen(false)}>Cancel</Button>
                <Button disabled={busy || !keyName.trim() || !keyScopes.length} onClick={() => void createKey()}>{busy ? "Creating…" : "Create key"}</Button>
              </>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={hookOpen} onOpenChange={setHookOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{newSecret ? "Webhook created" : "New webhook"}</DialogTitle>
            <DialogDescription>{newSecret ? "Save this signing secret now — it is shown only once. Verify the X-ChurchOS-Signature header (sha256=HMAC of the raw body)." : "We'll POST a signed JSON body to your endpoint."}</DialogDescription>
          </DialogHeader>
          {newSecret ? (
            <div className="space-y-3">
              <code className="block break-all rounded-lg border border-border bg-surface-sunken p-3 text-xs text-ink">{newSecret}</code>
              <Button variant="outline" onClick={() => { void navigator.clipboard.writeText(newSecret); toast.success("Copied."); }}>Copy secret</Button>
            </div>
          ) : (
            <div className="space-y-4">
              <div className="space-y-1.5">
                <Label htmlFor="hook-url">HTTPS endpoint</Label>
                <Input id="hook-url" value={hookUrl} onChange={(e) => setHookUrl(e.target.value)} placeholder="https://example.com/hooks/churchos" />
              </div>
              <div className="space-y-2">
                <Label>Events</Label>
                {EVENTS.map((e) => (
                  <label key={e} className="flex items-center gap-2 text-sm">
                    <Checkbox checked={hookEvents.includes(e)} onCheckedChange={(v) => setHookEvents((prev) => v ? [...prev, e] : prev.filter((x) => x !== e))} />
                    <code>{e}</code>
                  </label>
                ))}
              </div>
            </div>
          )}
          <DialogFooter>
            {newSecret ? <Button onClick={() => setHookOpen(false)}>Done</Button> : (
              <>
                <Button variant="outline" onClick={() => setHookOpen(false)}>Cancel</Button>
                <Button disabled={busy || !hookUrl.trim() || !hookEvents.length} onClick={() => void createHook()}>{busy ? "Creating…" : "Create webhook"}</Button>
              </>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
