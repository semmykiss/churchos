"use client";

/**
 * Partner Console — Team (RBAC staff management).
 *
 * Enterprise upgrade: the vendor layer is no longer a single all-powerful
 * login. Owners/admins create staff accounts with bounded roles:
 *   owner   — everything, including team management
 *   admin   — all tenant/license operations incl. deletes + key reveals
 *   support — read + suspend/reactivate + backups + resend invites
 *   readonly — read-only dashboards and lists
 * Permissions are SERVER-enforced per route (partnerPermission on RouteDef);
 * the UI merely mirrors them to avoid dead buttons.
 *
 * A created account gets a one-time temp password (shown exactly once) and is
 * flagged mustChangePassword — the console forces a reset at first login.
 */

import { useState, type FormEvent } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { api, ApiError } from "@/lib/api";
import { fmtDateShort, fmtDateTime } from "@/lib/types";
import type { PartnerPrincipal } from "@/lib/types";
import { EmptyState, ErrorBlock, LoadingBlock, PageHeader, useApiQuery } from "@/components/app/shared";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Textarea } from "@/components/ui/textarea";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { CheckCircle2, Circle, Copy, Plus, UserPlus } from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { ConfirmActionDialog } from "@/components/partner/confirm-action-dialog";

const ROLE_OPTIONS = [
  { value: "owner", label: "Owner — full control incl. team" },
  { value: "admin", label: "Admin — tenants, licenses, deletes" },
  { value: "support", label: "Support — read, suspend, backups" },
  { value: "readonly", label: "Read-only — dashboards and lists" },
] as const;

const ROLE_BADGE: Record<string, string> = {
  owner: "bg-violet-50 text-violet-700 border-violet-200",
  admin: "bg-sky-50 text-sky-700 border-sky-200",
  support: "bg-emerald-50 text-emerald-700 border-emerald-200",
  readonly: "bg-muted text-muted-foreground border-border",
};

interface PartnerUserRow {
  id: string;
  email: string;
  name: string;
  role: string;
  status: string;
  mustChangePassword: boolean;
  lastLoginAt: string | null;
  createdAt: string;
}

export default function PartnerTeam({ partner }: { partner: PartnerPrincipal }) {
  const queryClient = useQueryClient();
  const { data, isLoading, error } = useApiQuery<{ rows: PartnerUserRow[] }>(
    ["partner", "users"],
    "/partner/users",
  );
  const [addOpen, setAddOpen] = useState(false);
  const [disableRow, setDisableRow] = useState<PartnerUserRow | null>(null);
  const [roleRow, setRoleRow] = useState<{ user: PartnerUserRow; role: string } | null>(null);

  // Server enforces "admin" for every team route; the client gates the UI so
  // readonly/support never see dead controls.
  const canManage = partner.role === "owner" || partner.role === "admin";

  async function changeRole(user: PartnerUserRow, role: string) {
    if (role === user.role) return;
    setRoleRow({ user, role });
  }

  async function confirmRoleChange() {
    if (!roleRow) return;
    try {
      await api.patch(`/partner/users/${roleRow.user.id}`, { role: roleRow.role });
      toast.success(`${roleRow.user.name} is now ${roleRow.role}.`);
      setRoleRow(null);
      await queryClient.invalidateQueries({ queryKey: ["partner", "users"] });
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "Role change failed.");
    }
  }

  async function confirmDisable() {
    if (!disableRow) return;
    const next = disableRow.status === "active" ? "disabled" : "active";
    try {
      await api.patch(`/partner/users/${disableRow.id}`, { status: next });
      toast.success(next === "disabled" ? "Account disabled and signed out." : "Account re-enabled.");
      setDisableRow(null);
      await queryClient.invalidateQueries({ queryKey: ["partner", "users"] });
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "Status change failed.");
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex items-start justify-between gap-3">
        <PageHeader
          title="Team"
          description="Partner staff accounts and their authority. Every role is enforced server-side — the console only hides what the API would reject."
        />
        {canManage ? (
          <Button size="sm" onClick={() => setAddOpen(true)}>
            <UserPlus className="mr-2 h-4 w-4" /> Add member
          </Button>
        ) : null}
      </div>

      {isLoading ? (
        <LoadingBlock label="Loading team…" />
      ) : error ? (
        <ErrorBlock error={error} />
      ) : (data?.rows ?? []).length === 0 ? (
        <EmptyState icon={UserPlus} title="No team members" description="Add staff accounts with bounded roles." />
      ) : (
        <div className="rounded-lg border">
          <div className="max-h-[62vh] overflow-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Member</TableHead>
                  <TableHead>Role</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead>Last sign-in</TableHead>
                  <TableHead>Added</TableHead>
                  {canManage ? <TableHead className="text-right">Actions</TableHead> : null}
                </TableRow>
              </TableHeader>
              <TableBody>
                {(data?.rows ?? []).map((u) => (
                  <TableRow key={u.id}>
                    <TableCell>
                      <p className="font-medium">{u.name}</p>
                      <p className="text-[11px] text-muted-foreground">{u.email}</p>
                      {u.id === partner.partnerUserId ? (
                        <Badge variant="outline" className="mt-1 text-[10px]">You</Badge>
                      ) : null}
                    </TableCell>
                    <TableCell>
                      <Badge variant="outline" className={cn("text-[11px]", ROLE_BADGE[u.role] ?? "")}>
                        {u.role}
                      </Badge>
                    </TableCell>
                    <TableCell>
                      <span className={cn("inline-flex items-center gap-1.5 text-xs", u.status === "active" ? "text-emerald-600" : "text-muted-foreground")}>
                        {u.status === "active" ? <CheckCircle2 className="h-3.5 w-3.5" /> : <Circle className="h-3.5 w-3.5" />}
                        {u.status}
                      </span>
                      {u.mustChangePassword ? (
                        <Badge variant="outline" className="ml-2 bg-amber-50 text-amber-700 border-amber-200 text-[10px]">
                          temp password
                        </Badge>
                      ) : null}
                    </TableCell>
                    <TableCell className="text-xs text-muted-foreground">
                      {u.lastLoginAt ? fmtDateTime(u.lastLoginAt) : "never"}
                    </TableCell>
                    <TableCell className="text-xs text-muted-foreground">{fmtDateShort(u.createdAt)}</TableCell>
                    {canManage ? (
                      <TableCell className="text-right">
                        <div className="flex justify-end gap-2">
                          <Select
                            value={u.role}
                            onValueChange={(v) => void changeRole(u, v)}
                            disabled={u.id === partner.partnerUserId}
                            aria-label={`Role for ${u.name}`}
                          >
                            <SelectTrigger className="h-8 w-[110px]"><SelectValue /></SelectTrigger>
                            <SelectContent>
                              {ROLE_OPTIONS.map((r) => (
                                <SelectItem key={r.value} value={r.value}>{r.value}</SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                          {u.status === "active" ? (
                            <Button
                              size="sm"
                              variant="outline"
                              disabled={u.id === partner.partnerUserId}
                              onClick={() => setDisableRow(u)}
                            >
                              Disable
                            </Button>
                          ) : (
                            <Button size="sm" variant="outline" onClick={() => setDisableRow(u)}>
                              Enable
                            </Button>
                          )}
                        </div>
                      </TableCell>
                    ) : null}
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        </div>
      )}

      <AddMemberDialog open={addOpen} onOpenChange={setAddOpen} />

      <ConfirmActionDialog
        open={!!roleRow}
        onOpenChange={(o) => { if (!o) setRoleRow(null); }}
        tone="default"
        title={`Change role to ${roleRow?.role}?`}
        description={roleRow ? <><span className="font-medium">{roleRow.user.name}</span> will immediately gain/lose the permissions of the <span className="font-medium">{roleRow.role}</span> role.</> : null}
        impacts={[
          "Role changes take effect on the member's next request — no sign-out needed.",
          "Demoting the last active owner is rejected by the server.",
        ]}
        confirmLabel="Change role"
        onConfirm={() => void confirmRoleChange()}
      />

      <ConfirmActionDialog
        open={!!disableRow}
        onOpenChange={(o) => { if (!o) setDisableRow(null); }}
        tone={disableRow?.status === "active" ? "destructive" : "default"}
        title={disableRow?.status === "active" ? `Disable ${disableRow.name}?` : `Re-enable ${disableRow?.name}?`}
        description={
          disableRow?.status === "active"
            ? "The account will be signed out immediately and cannot sign in until re-enabled."
            : "The account will be able to sign in again."
        }
        impacts={
          disableRow?.status === "active"
            ? ["All active sessions are revoked right away.", "Audit history is preserved."]
            : []
        }
        confirmLabel={disableRow?.status === "active" ? "Disable account" : "Enable account"}
        onConfirm={() => void confirmDisable()}
      />
    </div>
  );
}

/** Create a staff account — temp password shown exactly once. */
function AddMemberDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const queryClient = useQueryClient();
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [role, setRole] = useState("support");
  const [busy, setBusy] = useState(false);
  const [created, setCreated] = useState<{ name: string; email: string; tempPassword: string } | null>(null);

  function reset() {
    setName("");
    setEmail("");
    setRole("support");
    setCreated(null);
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      const res = await api.post<{ name: string; email: string; tempPassword: string }>("/partner/users", {
        name,
        email,
        role,
      });
      setCreated(res);
      await queryClient.invalidateQueries({ queryKey: ["partner", "users"] });
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "Could not create the account.");
    } finally {
      setBusy(false);
    }
  }

  async function copyTemp() {
    if (!created) return;
    try {
      await navigator.clipboard.writeText(created.tempPassword);
      toast.success("Temp password copied — it will not be shown again.");
    } catch {
      toast.error("Clipboard unavailable.");
    }
  }

  function close() {
    onOpenChange(false);
    // Reset AFTER the close animation so the temp-password step never flashes.
    setTimeout(reset, 200);
  }

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) close(); }}>
      <DialogContent className="max-w-md">
        {created ? (
          <>
            <DialogHeader>
              <DialogTitle className="flex items-center gap-2">
                <CheckCircle2 className="h-4 w-4 text-emerald-600" /> Account created
              </DialogTitle>
              <DialogDescription>
                Share this one-time temp password with <span className="font-medium">{created.name}</span> ({created.email}).
                They will be forced to set a new password at first sign-in.
              </DialogDescription>
            </DialogHeader>
            <div className="flex items-center gap-2 rounded-md border bg-muted px-3 py-2">
              <code className="min-w-0 flex-1 truncate font-mono text-sm">{created.tempPassword}</code>
              <Button size="sm" variant="outline" onClick={() => void copyTemp()}>
                <Copy className="mr-1.5 h-3.5 w-3.5" /> Copy
              </Button>
            </div>
            <p className="text-xs text-muted-foreground">
              This is the only time the password is visible. If it is lost, disable the account and create a new one.
            </p>
            <DialogFooter>
              <Button onClick={close}>Done</Button>
            </DialogFooter>
          </>
        ) : (
          <form onSubmit={submit}>
            <DialogHeader>
              <DialogTitle>Add team member</DialogTitle>
              <DialogDescription>
                The new account starts with a temp password and the selected role.
              </DialogDescription>
            </DialogHeader>
            <div className="grid gap-4 py-2">
              <div className="space-y-1.5">
                <Label htmlFor="pt-name">Name</Label>
                <Input id="pt-name" value={name} onChange={(e) => setName(e.target.value)} required maxLength={80} />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="pt-email">Email</Label>
                <Input id="pt-email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} required maxLength={254} />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="pt-role">Role</Label>
                <Select value={role} onValueChange={setRole}>
                  <SelectTrigger id="pt-role"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {ROLE_OPTIONS.map((r) => (
                      <SelectItem key={r.value} value={r.value}>{r.label}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              {role === "owner" ? (
                <Textarea
                  readOnly
                  rows={2}
                  value="Owners can manage the team itself — promote only people you trust."
                  className="resize-none bg-muted text-xs text-muted-foreground"
                />
              ) : null}
            </div>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={close} disabled={busy}>Cancel</Button>
              <Button type="submit" disabled={busy || !name.trim() || !email.trim()}>
                <Plus className="mr-1.5 h-4 w-4" aria-hidden /> Create account
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
