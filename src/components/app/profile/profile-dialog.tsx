"use client";

/**
 * My profile — self-service identity editor, opened from the account menu's
 * identity block. Three sections:
 *   1. Photo        — client-downscaled (≤256px) base64 upload to the linked
 *                     person record (PATCH /people/:id/photo, the same DB-backed
 *                     file pipeline the People module uses; self-edit is allowed
 *                     by canEditPerson for the signed-in user's own record).
 *   2. Identity     — display name (login account) + phone (linked person).
 *                     Email is READ-ONLY (it is the sign-in identity).
 *   3. Security     — change own password; every OTHER session is revoked.
 */

import { useRef, useState, type ChangeEvent, type FormEvent } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { api, ApiError } from "@/lib/api";
import type { SessionUser } from "@/lib/types";
import { useApiQuery } from "@/components/app/shared";
import { PersonAvatar } from "@/components/app/shared";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Separator } from "@/components/ui/separator";
import {
  Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import { Camera, KeyRound, Loader2, Save } from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";

interface MeProfile {
  user: { id: string; email: string; name: string | null; mustChangePassword: boolean; memberSince: string };
  person: { id: string; name: string; phone: string | null; phoneE164: string | null; photoUrl: string | null } | null;
  roles: string[];
  org: { id: string; name: string; campus: string | null };
}

/** Downscale an picked image file to ≤256px JPEG data URL (server cap: 512 KB). */
async function fileToAvatarDataUrl(file: File): Promise<string> {
  const dataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error("Could not read the image."));
    reader.readAsDataURL(file);
  });
  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error("Unsupported image."));
    image.src = dataUrl;
  });
  const side = Math.min(img.width, img.height);
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 256;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas unavailable.");
  ctx.drawImage(img, (img.width - side) / 2, (img.height - side) / 2, side, side, 0, 0, 256, 256);
  return canvas.toDataURL("image/jpeg", 0.85);
}

export default function ProfileDialog({ open, onClose, user }: { open: boolean; onClose: () => void; user: SessionUser }) {
  const queryClient = useQueryClient();
  const q = useApiQuery<MeProfile>(["me", "profile"], "/users/me/profile", { enabled: open });
  const me = q.data;

  const [name, setName] = useState<string>("");
  const [phone, setPhone] = useState<string>("");
  const [hydrated, setHydrated] = useState(false);
  const [savingProfile, setSavingProfile] = useState(false);

  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [savingPassword, setSavingPassword] = useState(false);

  const [uploadingPhoto, setUploadingPhoto] = useState(false);
  const fileInput = useRef<HTMLInputElement | null>(null);

  // Hydrate the editable fields from the fetched profile exactly once per open.
  if (open && me && !hydrated) {
    setName(me.user.name ?? "");
    setPhone(me.person?.phone ?? "");
    setHydrated(true);
  }
  if (!open && hydrated) setHydrated(false);

  const photoUrl = me?.person?.photoUrl ?? null;
  const canEditPhoto = !!me?.person?.id;

  async function saveProfile(e: FormEvent) {
    e.preventDefault();
    setSavingProfile(true);
    try {
      await api.put("/users/me/profile", { name: name.trim(), phone: phone.trim() });
      toast.success("Profile saved.");
      setHydrated(false);
      await queryClient.invalidateQueries({ queryKey: ["me", "profile"] });
      // The header chip carries the session snapshot — it refreshes on next load.
      toast.info("Your new name appears across the app on your next page load.");
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "Could not save your profile.");
    } finally {
      setSavingProfile(false);
    }
  }

  async function onPhotoPicked(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file || !me?.person?.id) return;
    setUploadingPhoto(true);
    try {
      const dataUrl = await fileToAvatarDataUrl(file);
      const res = await api.patch<{ photoUrl: string | null }>(`/people/${me.person.id}/photo`, { dataUrl });
      toast.success("Photo updated.");
      await queryClient.invalidateQueries({ queryKey: ["me", "profile"] });
      void res;
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "Could not update the photo.");
    } finally {
      setUploadingPhoto(false);
    }
  }

  async function removePhoto() {
    if (!me?.person?.id) return;
    setUploadingPhoto(true);
    try {
      await api.patch<{ photoUrl: string | null }>(`/people/${me.person.id}/photo`, { dataUrl: null });
      toast.success("Photo removed.");
      await queryClient.invalidateQueries({ queryKey: ["me", "profile"] });
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "Could not remove the photo.");
    } finally {
      setUploadingPhoto(false);
    }
  }

  async function changePassword(e: FormEvent) {
    e.preventDefault();
    if (newPassword !== confirmPassword) {
      toast.error("New passwords do not match.");
      return;
    }
    setSavingPassword(true);
    try {
      await api.post("/users/me/password", { currentPassword: currentPassword, newPassword });
      toast.success("Password changed — other devices have been signed out.");
      setCurrentPassword("");
      setNewPassword("");
      setConfirmPassword("");
      await queryClient.invalidateQueries({ queryKey: ["me", "profile"] });
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "Could not change the password.");
    } finally {
      setSavingPassword(false);
    }
  }

  const passwordReady = currentPassword && newPassword.length >= 10 && newPassword === confirmPassword;

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="max-h-[90vh] max-w-lg overflow-y-auto scroll-slim">
        <DialogHeader>
          <DialogTitle>My profile</DialogTitle>
          <DialogDescription>
            Your identity, contact details and sign-in security. Email is your sign-in identity and can’t be changed here.
          </DialogDescription>
        </DialogHeader>

        {q.isLoading || !me ? (
          <div className="flex items-center justify-center py-10">
            <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" aria-hidden />
          </div>
        ) : (
          <>
            {/* ── photo + identity summary ─────────────────────────────────── */}
            <div className="flex items-center gap-4">
              <div className="relative">
                <PersonAvatar
                  name={me.person?.name || me.user.name || me.user.email}
                  src={photoUrl}
                  className="h-16 w-16 text-lg"
                />
                {canEditPhoto ? (
                  <>
                    <button
                      type="button"
                      onClick={() => fileInput.current?.click()}
                      disabled={uploadingPhoto}
                      aria-label="Change profile photo"
                      title="Change photo"
                      className="absolute -bottom-1 -right-1 flex h-7 w-7 items-center justify-center rounded-full border border-border bg-background text-ink-secondary shadow-sm transition-colors hover:text-ink"
                    >
                      {uploadingPhoto ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden /> : <Camera className="h-3.5 w-3.5" aria-hidden />}
                    </button>
                    <input ref={fileInput} type="file" accept="image/png,image/jpeg,image/webp" className="hidden" onChange={onPhotoPicked} />
                  </>
                ) : null}
              </div>
              <div className="min-w-0 flex-1">
                <p className="truncate text-base font-semibold">{me.person?.name || me.user.name || me.user.email}</p>
                <p className="truncate text-xs text-muted-foreground">{me.user.email}</p>
                <div className="mt-1.5 flex flex-wrap gap-1">
                  {me.roles.map((r) => (
                    <Badge key={r} variant="outline" className="text-[10px]">{r}</Badge>
                  ))}
                </div>
              </div>
            </div>
            {canEditPhoto && photoUrl ? (
              <button
                type="button"
                onClick={() => void removePhoto()}
                disabled={uploadingPhoto}
                className="-mt-2 self-start text-[11px] text-muted-foreground underline-offset-2 hover:underline"
              >
                Remove photo
              </button>
            ) : null}

            <Separator />

            {/* ── identity fields ──────────────────────────────────────────── */}
            <form onSubmit={saveProfile} className="space-y-3">
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label htmlFor="me-name">Display name</Label>
                  <Input id="me-name" value={name} onChange={(e) => setName(e.target.value)} maxLength={80} required />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="me-phone">Phone {me.person ? "" : "(no linked member record)"}</Label>
                  <Input
                    id="me-phone"
                    value={phone}
                    onChange={(e) => setPhone(e.target.value)}
                    placeholder={me.person ? "e.g. 0802 123 4510" : "—"}
                    disabled={!me.person}
                    maxLength={30}
                  />
                </div>
                <div className="space-y-1.5 sm:col-span-2">
                  <Label htmlFor="me-email">Email (sign-in identity)</Label>
                  <Input id="me-email" value={me.user.email} disabled aria-readonly />
                </div>
              </div>
              <Button type="submit" size="sm" disabled={savingProfile || !name.trim()}>
                {savingProfile ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" aria-hidden /> : <Save className="mr-1.5 h-3.5 w-3.5" aria-hidden />}
                Save profile
              </Button>
            </form>

            <Separator />

            {/* ── security ─────────────────────────────────────────────────── */}
            <form onSubmit={changePassword} className="space-y-3">
              <p className="flex items-center gap-2 text-sm font-semibold">
                <KeyRound className="h-4 w-4" aria-hidden /> Password
              </p>
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-1.5 sm:col-span-2">
                  <Label htmlFor="me-pwd-current">Current password</Label>
                  <Input id="me-pwd-current" type="password" value={currentPassword} onChange={(e) => setCurrentPassword(e.target.value)} autoComplete="current-password" required />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="me-pwd-new">New password</Label>
                  <Input
                    id="me-pwd-new"
                    type="password"
                    value={newPassword}
                    onChange={(e) => setNewPassword(e.target.value)}
                    minLength={10}
                    maxLength={128}
                    autoComplete="new-password"
                    aria-invalid={newPassword.length > 0 && newPassword.length < 10}
                    required
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="me-pwd-confirm">Confirm new password</Label>
                  <Input
                    id="me-pwd-confirm"
                    type="password"
                    value={confirmPassword}
                    onChange={(e) => setConfirmPassword(e.target.value)}
                    autoComplete="new-password"
                    aria-invalid={confirmPassword.length > 0 && confirmPassword !== newPassword}
                    required
                  />
                  {confirmPassword.length > 0 && confirmPassword !== newPassword ? (
                    <p className="text-xs text-destructive" role="alert">Passwords do not match.</p>
                  ) : null}
                </div>
              </div>
              <div className="flex items-center justify-between gap-3">
                <p className="text-[11px] text-muted-foreground">Min 10 characters. Changing it signs out your other devices.</p>
                <Button type="submit" size="sm" variant="outline" disabled={savingPassword || !passwordReady}>
                  {savingPassword ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" aria-hidden /> : <KeyRound className="mr-1.5 h-3.5 w-3.5" aria-hidden />}
                  Change password
                </Button>
              </div>
            </form>

            <Separator />
            <p className={cn("text-[11px] text-muted-foreground")}>
              Member since {new Date(me.user.memberSince).toLocaleDateString("en-US", { month: "long", year: "numeric" })} · {me.org.name}
              {me.org.campus ? ` — ${me.org.campus}` : ""}
            </p>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
