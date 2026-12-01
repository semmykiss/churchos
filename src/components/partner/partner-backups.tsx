"use client";

/**
 * Partner console → Backups tab — per-tenant backup overview.
 * Weekly JSON snapshots run automatically (lazily triggered when this console
 * loads); the partner can run one on demand per tenant and download any
 * snapshot. A trust-builder: every church's data is recoverable here.
 */
import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { DatabaseBackup, Download, FileJson, FileSpreadsheet, Loader2 } from "lucide-react";
import { api, ApiError } from "@/lib/api";
import { fmtDateTime } from "@/lib/types";
import { ErrorBlock, LoadingBlock, PageHeader, useApiQuery } from "@/components/app/shared";
import { TenantStatusBadge } from "@/components/partner/partner-shared";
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

interface PartnerBackupsRow {
  org: { id: string; name: string; slug: string; status: string };
  latest: {
    id: string;
    kind: string;
    format: string;
    sizeBytes: number;
    createdAt: string;
  } | null;
}

const errMsg = (e: unknown) => (e instanceof ApiError ? e.message : "Something went wrong.");

function fmtSize(bytes: number): string {
  if (bytes >= 1_048_576) return `${(bytes / 1_048_576).toFixed(1)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${bytes} B`;
}

function ageDays(iso: string): number {
  return Math.floor((Date.now() - new Date(iso).getTime()) / 86_400_000);
}

export default function PartnerBackups() {
  const qc = useQueryClient();
  const q = useApiQuery<{ items: PartnerBackupsRow[] }>(["partner", "backups"], "/partner/backups/overview");
  const [busy, setBusy] = useState<string | null>(null);

  async function runNow(orgId: string, format: "json" | "xlsx") {
    setBusy(`${orgId}:${format}`);
    try {
      await api.post(`/partner/tenants/${orgId}/backups`, { format });
      toast.success(format === "json" ? "JSON snapshot created." : "Excel workbook created.");
      void qc.invalidateQueries({ queryKey: ["partner", "backups"] });
    } catch (err) {
      toast.error(errMsg(err));
    } finally {
      setBusy(null);
    }
  }

  async function download(orgId: string, backupId: string) {
    setBusy(backupId);
    try {
      const res = await fetch(`/api/v1/partner/tenants/${orgId}/backups/${backupId}/download`, { credentials: "include" });
      if (!res.ok) throw new Error("Download failed.");
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `tenant-backup-${backupId}.json`;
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

  return (
    <div className="space-y-5">
      <PageHeader
        title="Backups"
        description="Every church tenant gets an automatic weekly JSON snapshot (created server-side, retained on the host). Run an on-demand snapshot or download any file."
      />
      {q.isLoading ? (
        <LoadingBlock label="Loading tenant backups…" />
      ) : q.isError ? (
        <ErrorBlock error={q.error} />
      ) : !q.data?.items.length ? (
        <p className="text-sm text-muted-foreground">No tenants yet.</p>
      ) : (
        <div className="overflow-x-auto rounded-lg border">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Church</TableHead>
                <TableHead>Status</TableHead>
                <TableHead>Latest backup</TableHead>
                <TableHead>Age</TableHead>
                <TableHead className="text-right">Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {q.data.items.map((row) => (
                <TableRow key={row.org.id}>
                  <TableCell>
                    <p className="font-medium">{row.org.name}</p>
                    <p className="text-xs text-muted-foreground">{row.org.slug}</p>
                  </TableCell>
                  <TableCell><TenantStatusBadge status={row.org.status} /></TableCell>
                  <TableCell>
                    {row.latest ? (
                      <span className="flex flex-wrap items-center gap-1.5 text-sm">
                        <Badge variant={row.latest.kind === "weekly" ? "outline" : "secondary"} className="capitalize">
                          {row.latest.kind}
                        </Badge>
                        <span className="uppercase">{row.latest.format}</span>
                        <span className="text-xs text-muted-foreground">
                          {fmtDateTime(row.latest.createdAt)} · {fmtSize(row.latest.sizeBytes)}
                        </span>
                      </span>
                    ) : (
                      <span className="text-xs text-muted-foreground">none yet</span>
                    )}
                  </TableCell>
                  <TableCell>
                    {row.latest ? (
                      <Badge variant={ageDays(row.latest.createdAt) >= 7 ? "destructive" : "outline"}>
                        {ageDays(row.latest.createdAt)}d ago
                      </Badge>
                    ) : (
                      "—"
                    )}
                  </TableCell>
                  <TableCell>
                    <div className="flex flex-wrap justify-end gap-1.5">
                      {row.latest ? (
                        <Button variant="ghost" size="sm" className="gap-1.5" onClick={() => download(row.org.id, row.latest!.id)} disabled={!!busy}>
                          {busy === row.latest.id ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden /> : <Download className="h-3.5 w-3.5" aria-hidden />}
                          Download
                        </Button>
                      ) : null}
                      <Button variant="outline" size="sm" className="gap-1.5" onClick={() => runNow(row.org.id, "json")} disabled={!!busy}>
                        {busy === `${row.org.id}:json` ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden /> : <FileJson className="h-3.5 w-3.5" aria-hidden />}
                        Snapshot
                      </Button>
                      <Button variant="outline" size="sm" className="gap-1.5" onClick={() => runNow(row.org.id, "xlsx")} disabled={!!busy}>
                        {busy === `${row.org.id}:xlsx` ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden /> : <FileSpreadsheet className="h-3.5 w-3.5" aria-hidden />}
                        Excel
                      </Button>
                    </div>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
      <p className="flex items-start gap-2 text-xs text-muted-foreground">
        <DatabaseBackup className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />
        Snapshots contain full member records including pastoral-care notes — handle per your data-processing agreement.
      </p>
    </div>
  );
}
