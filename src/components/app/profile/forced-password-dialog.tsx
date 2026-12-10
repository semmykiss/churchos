"use client";

/**
 * Forced password change — shown after a partner issues (or resets) a church
 * account with a temporary password. The dialog cannot be dismissed: the
 * account keeps working, but the holder must set a permanent password before
 * continuing. On success the session is refreshed so the flag clears.
 */
import { useState, type FormEvent } from "react";
import { KeyRound, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { api } from "@/lib/api";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";

export default function ForcedPasswordDialog({ email }: { email: string }) {
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [saving, setSaving] = useState(false);

  const ready =
    currentPassword.length > 0 && newPassword.length >= 10 && newPassword === confirmPassword;

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (newPassword !== confirmPassword) {
      toast.error("New passwords do not match.");
      return;
    }
    setSaving(true);
    try {
      await api.post("/users/me/password", { currentPassword, newPassword });
      toast.success("Password updated. Signing you back in…");
      window.location.reload();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not change the password.");
      setSaving(false);
    }
  }

  return (
    <Dialog open>
      <DialogContent
        className="max-w-md"
        showCloseButton={false}
        onInteractOutside={(e) => e.preventDefault()}
        onEscapeKeyDown={(e) => e.preventDefault()}
        aria-describedby={undefined}
      >
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <KeyRound className="h-5 w-5" aria-hidden /> Set your permanent password
          </DialogTitle>
          <DialogDescription>
            You signed in to <b>{email}</b> with a temporary password. Choose a new one to continue — it must be at
            least 10 characters. Your other devices will be signed out.
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={submit} className="space-y-3 py-1">
          <div className="space-y-1.5">
            <Label htmlFor="forced-pwd-current">Temporary password</Label>
            <Input
              id="forced-pwd-current"
              type="password"
              value={currentPassword}
              onChange={(e) => setCurrentPassword(e.target.value)}
              autoComplete="current-password"
              autoFocus
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="forced-pwd-new">New password</Label>
            <Input
              id="forced-pwd-new"
              type="password"
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
              autoComplete="new-password"
              aria-invalid={newPassword.length > 0 && newPassword.length < 10}
            />
            <p className="text-[11px] text-muted-foreground">At least 10 characters.</p>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="forced-pwd-confirm">Confirm new password</Label>
            <Input
              id="forced-pwd-confirm"
              type="password"
              value={confirmPassword}
              onChange={(e) => setConfirmPassword(e.target.value)}
              autoComplete="new-password"
              aria-invalid={confirmPassword.length > 0 && confirmPassword !== newPassword}
            />
          </div>
          <DialogFooter>
            <Button type="submit" disabled={!ready || saving} className="w-full sm:w-auto">
              {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <KeyRound className="h-4 w-4" />}
              Update password
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
