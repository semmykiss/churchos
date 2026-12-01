"use client";

/**
 * Administration → Data & backup tab — self-service tenant export.
 * "Your data is yours": admins can snapshot the whole church database (JSON
 * or Excel) and download past snapshots. Weekly automatic backups are listed
 * alongside; every run and download is audited.
 */
import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { DatabaseBackup, Download, FileJson, FileSpreadsheet, Loader2 } from "lucide-react";
import { api, ApiError } from "@/lib/api";
import { fmtDateTime } from "@/lib/types";
import type { SessionUser } from "@/lib/types";
import { EmptyState, ErrorBlock, LoadingBlock, Section, useApiQuery } from "@/components/app/shared";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";

interface BackupRowDTO {
  id: string;
  kind: string; // manual | weekly
  format: string; // json | xlsx
  sizeBytes: number;
  tableCounts: Record<string, number>;
  createdByName: string | null;
  createdAt: string;
}

const errMsg = (e: unknown) => (e instanceof ApiError ? e.message : "Something went wrong.");

function fmtSize(bytes: number): string {
  if (bytes >= 1_048_576) return `${(bytes / 1_048_576).toFixed(1)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${bytes} B`;
}

export function BackupTab({ user }: { user: SessionUser }) {
  const qc = useQueryClient();
  const backupsQ = useApiQuery<{ items: BackupRowDTO[] }>(["admin", "backups"], "/admin/backups");
  const [busy, setBusy] = useState<string | null>(null);
  const canManage = user.permissions.includes("admin.manage") || user.permissions.includes("*");

  async function runBackup(format: "json" | "xlsx") {
    setBusy(format);
    try {
      await api.post("/admin/backups", { format });
      toast.success(format === "json" ? "JSON snapshot created." : "Excel workbook created.");
      void qc.invalidateQueries({ queryKey: ["admin", "backups"] });
    } catch (err) {
      toast.error(errMsg(err));
    } finally {
      setBusy(null);
    }
  }

  async function download(id: string, format: string) {
    setBusy(id);
    try {
      const res = await fetch(`/api/v1/admin/backups/${id}/download`, { credentials: "include" });
      if (!res.ok) throw new Error("Download failed.");
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `churchos-backup.${format === "xlsx" ? "xlsx" : "json"}`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Download failed.");
    } finally {
      setBusy(null);
    }
  }

  const items = backupsQ.data?.items ?? [];

  return (
    <div className="space-y-6">
      <Section
        title="Export your data"
        description="A complete snapshot of this church's records — people, groups, attendance, giving, comms, care and the audit log. Passwords and payment credentials are never included."
        actions={
          canManage ? (
            <div className="flex gap-2">
              <Button variant="outline" className="gap-1.5" onClick={() => runBackup("json")} disabled={!!busy}>
                {busy === "json" ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <FileJson className="h-4 w-4" aria-hidden />}
                Export JSON
              </Button>
              <Button variant="outline" className="gap-1.5" onClick={() => runBackup("xlsx")} disabled={!!busy}>
                {busy === "xlsx" ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <FileSpreadsheet className="h-4 w-4" aria-hidden />}
                Export Excel
              </Button>
            </div>
          ) : undefined
        }
      >
        <p className="text-sm text-muted-foreground">
          A weekly automatic snapshot also runs server-side (visible below as <Badge variant="outline">weekly</Badge> rows). Exports carry
          sensitive pastoral-care notes — store them encrypted and delete copies you no longer need.
        </p>
      </Section>

      <Section title="Backup history">
        {backupsQ.isLoading ? (
          <LoadingBlock label="Loading backups…" />
        ) : backupsQ.isError ? (
          <ErrorBlock error={backupsQ.error} />
        ) : items.length === 0 ? (
          <EmptyState icon={DatabaseBackup} title="No backups yet" description="Create your first export above — or wait for tonight's automatic snapshot." />
        ) : (
          <div className="overflow-x-auto rounded-lg border">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>When</TableHead>
                  <TableHead>Type</TableHead>
                  <TableHead>Format</TableHead>
                  <TableHead>Size</TableHead>
                  <TableHead>By</TableHead>
                  <TableHead className="text-right">Download</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {items.map((b) => (
                  <TableRow key={b.id}>
                    <TableCell className="whitespace-nowrap">{fmtDateTime(b.createdAt)}</TableCell>
                    <TableCell>
                      <Badge variant={b.kind === "weekly" ? "outline" : "secondary"} className="capitalize">
                        {b.kind}
                      </Badge>
                    </TableCell>
                    <TableCell className="uppercase">{b.format}</TableCell>
                    <TableCell className="tabular-nums">{fmtSize(b.sizeBytes)}</TableCell>
                    <TableCell className="text-muted-foreground">{b.createdByName ?? "—"}</TableCell>
                    <TableCell className="text-right">
                      <Button variant="ghost" size="sm" className="gap-1.5" onClick={() => download(b.id, b.format)} disabled={!!busy}>
                        {busy === b.id ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden /> : <Download className="h-3.5 w-3.5" aria-hidden />}
                        Download
                      </Button>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        )}
      </Section>
    </div>
  );
}
