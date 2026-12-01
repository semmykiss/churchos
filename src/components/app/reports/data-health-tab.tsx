"use client";

/**
 * Data Health tab — the "is our membership database clean?" dashboard.
 * Duplicate people (email/phone/name), missing contact details, and this
 * week's birthdays & anniversaries with copyable phone numbers so Care and
 * WhatsApp broadcasts can act on the lists directly.
 */
import { useState } from "react";
import { toast } from "sonner";
import {
  Cake,
  Copy,
  Heart,
  Search,
  TriangleAlert,
  UserX,
} from "lucide-react";
import {
  EmptyState,
  ErrorBlock,
  LoadingBlock,
  Section,
  StatCard,
  useApiQuery,
} from "@/components/app/shared";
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

// ── local shapes (mirrors src/server/services/data-health.ts) ────────────────
interface DupPerson { id: string; name: string; phone: string | null; email: string | null; lifecycleStage: string | null }
interface DuplicateGroup { kind: "email" | "phone" | "name"; value: string; people: DupPerson[] }
interface MissingSummary {
  noEmail: number;
  noPhone: number;
  noEmailNoPhone: number;
  unparseablePhone: number;
  sampleNoEmailNoPhone: Array<{ id: string; name: string; lifecycleStage: string | null }>;
  sampleUnparseablePhone: Array<{ id: string; name: string; phone: string | null }>;
}
interface BirthdayRow { id: string; name: string; birthdate: string; dayLabel: string; ageTurning: number | null; phone: string | null; whatsappE164: string | null; email: string | null; lifecycleStage: string | null }
interface AnniversaryRow { id: string; name: string; spouseName: string | null; weddingAnniversary: string; dayLabel: string; yearsMarried: number | null; phone: string | null; whatsappE164: string | null; email: string | null }
interface DataHealthReport {
  generatedAt: string;
  summary: { duplicateGroups: number; noEmailNoPhone: number; birthdays: number; anniversaries: number };
  duplicates: DuplicateGroup[];
  missing: MissingSummary;
  birthdays: BirthdayRow[];
  anniversaries: AnniversaryRow[];
}

const DUP_KIND_LABEL: Record<DuplicateGroup["kind"], string> = {
  email: "Same email",
  phone: "Same phone",
  name: "Name collision",
};

function downloadCsv(filename: string, headers: string[], rows: (string | number | null)[][]) {
  const esc = (v: string | number | null) => {
    const s = v == null ? "" : String(v);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const csv = "\uFEFF" + [headers.map(esc).join(","), ...rows.map((r) => r.map(esc).join(","))].join("\r\n");
  const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

async function copyText(value: string, what: string) {
  try {
    await navigator.clipboard.writeText(value);
    toast.success(`${what} copied.`);
  } catch {
    toast.error("Copy failed — select the text manually.");
  }
}

export function DataHealthTab() {
  const q = useApiQuery<DataHealthReport>(["reports", "data-health"], "/reports/data-health");
  const [busy, setBusy] = useState(false);
  if (q.isLoading) return <LoadingBlock label="Sweeping the membership database…" />;
  if (q.error) return <ErrorBlock error={q.error} />;
  const r = q.data;
  if (!r) return <EmptyState title="No report" />;

  async function copyBirthdayNumbers() {
    const nums = r!.birthdays.map((b) => b.whatsappE164 || b.phone || "").filter(Boolean);
    if (!nums.length) return toast.error("No phone numbers on this list yet — see Missing contact details below.");
    await copyText(nums.join(","), `${nums.length} number(s)`);
  }
  async function exportBirthdays() {
    setBusy(true);
    try {
      downloadCsv(
        "birthdays-this-week.csv",
        ["Name", "Day", "Turning", "Phone", "WhatsApp", "Email"],
        r!.birthdays.map((b) => [b.name, b.dayLabel, b.ageTurning ?? "", b.phone, b.whatsappE164, b.email]),
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-6">
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <StatCard label="Duplicate groups" value={r.summary.duplicateGroups} sub="same email, phone or name" icon={Search} tone={r.summary.duplicateGroups ? "warning" : "positive"} />
        <StatCard label="No email or phone" value={r.summary.noEmailNoPhone} sub="unreachable on any channel" icon={UserX} tone={r.summary.noEmailNoPhone ? "warning" : "positive"} />
        <StatCard label="Birthdays this week" value={r.summary.birthdays} sub="say hello or plan a visit" icon={Cake} />
        <StatCard label="Anniversaries this week" value={r.summary.anniversaries} sub="wedding milestones" icon={Heart} tone="violet" />
      </div>

      <DuplicatesSection groups={r.duplicates} />
      <MissingSection missing={r.missing} />
      <Section
        title="Birthdays this week"
        description="Phone/WhatsApp numbers are included so the list can feed a broadcast or a Care call."
        actions={
          r.birthdays.length ? (
            <div className="flex gap-2">
              <Button variant="outline" className="gap-1.5" onClick={copyBirthdayNumbers}>
                <Copy className="h-4 w-4" aria-hidden /> Copy numbers
              </Button>
              <Button variant="outline" className="gap-1.5" onClick={exportBirthdays} disabled={busy}>
                Export CSV
              </Button>
            </div>
          ) : undefined
        }
      >
        {r.birthdays.length === 0 ? (
          <EmptyState icon={Cake} title="No birthdays in the next 7 days" />
        ) : (
          <div className="overflow-x-auto rounded-lg border">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Name</TableHead>
                  <TableHead>Day</TableHead>
                  <TableHead>Turning</TableHead>
                  <TableHead>Phone / WhatsApp</TableHead>
                  <TableHead>Email</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {r.birthdays.map((b) => (
                  <TableRow key={b.id}>
                    <TableCell className="font-medium">{b.name}</TableCell>
                    <TableCell>{b.dayLabel}</TableCell>
                    <TableCell>{b.ageTurning ?? "—"}</TableCell>
                    <TableCell className="font-mono text-xs">{b.whatsappE164 || b.phone || "—"}</TableCell>
                    <TableCell className="text-xs text-muted-foreground">{b.email ?? "—"}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        )}
      </Section>

      <Section title="Wedding anniversaries this week" description="Congratulate the couple — spouse names come from the family record.">
        {r.anniversaries.length === 0 ? (
          <EmptyState icon={Heart} title="No anniversaries in the next 7 days" />
        ) : (
          <div className="overflow-x-auto rounded-lg border">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Couple</TableHead>
                  <TableHead>Day</TableHead>
                  <TableHead>Years</TableHead>
                  <TableHead>Phone / WhatsApp</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {r.anniversaries.map((a) => (
                  <TableRow key={a.id}>
                    <TableCell className="font-medium">
                      {a.name}
                      {a.spouseName ? <span className="text-muted-foreground"> & {a.spouseName}</span> : null}
                    </TableCell>
                    <TableCell>{a.dayLabel}</TableCell>
                    <TableCell>{a.yearsMarried ? `${a.yearsMarried}` : "—"}</TableCell>
                    <TableCell className="font-mono text-xs">{a.whatsappE164 || a.phone || "—"}</TableCell>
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

function DuplicatesSection({ groups }: { groups: DuplicateGroup[] }) {
  if (!groups.length) {
    return (
      <Section title="Duplicate people" description="Nobody shares an email, phone or full name — the roster is clean.">
        <EmptyState icon={Search} title="No duplicates detected" description="New records are still checked at entry — this sweep covers the whole database." />
      </Section>
    );
  }
  return (
    <Section title="Duplicate people" description="Review in People before merging — merges keep the survivor's record and re-point attendance, giving and groups.">
      <div className="space-y-3">
        {groups.slice(0, 25).map((g, i) => (
          <div key={`${g.kind}-${g.value}-${i}`} className="rounded-lg border p-3">
            <div className="mb-2 flex items-center gap-2">
              <Badge variant="outline" className="gap-1 text-[10px] uppercase tracking-wide">
                <TriangleAlert className="h-3 w-3" aria-hidden /> {DUP_KIND_LABEL[g.kind]}
              </Badge>
              <span className="truncate font-mono text-xs text-muted-foreground">{g.value}</span>
            </div>
            <div className="divide-y rounded-md">
              {g.people.map((p) => (
                <div key={p.id} className="flex flex-wrap items-center justify-between gap-2 py-1.5 text-sm">
                  <span className="font-medium">{p.name}</span>
                  <span className="text-xs text-muted-foreground">
                    {[p.phone, p.email, p.lifecycleStage].filter(Boolean).join(" · ") || "no contact details"}
                  </span>
                </div>
              ))}
            </div>
          </div>
        ))}
        {groups.length > 25 ? <p className="text-xs text-muted-foreground">…and {groups.length - 25} more group(s).</p> : null}
      </div>
    </Section>
  );
}

function MissingSection({ missing }: { missing: MissingSummary }) {
  return (
    <Section title="Missing contact details" description="Members the church cannot reach by email or SMS — collect these at the next service.">
      <div className="grid gap-3 sm:grid-cols-3">
        <div className="rounded-lg border p-3">
          <p className="text-2xl font-semibold">{missing.noEmail}</p>
          <p className="text-xs text-muted-foreground">missing an email address</p>
        </div>
        <div className="rounded-lg border p-3">
          <p className="text-2xl font-semibold">{missing.noPhone}</p>
          <p className="text-xs text-muted-foreground">missing a phone number</p>
        </div>
        <div className="rounded-lg border p-3">
          <p className="text-2xl font-semibold">{missing.unparseablePhone}</p>
          <p className="text-xs text-muted-foreground">phone the system cannot parse for SMS/WhatsApp</p>
        </div>
      </div>
      {missing.sampleNoEmailNoPhone.length ? (
        <div className="mt-3">
          <p className="mb-1 text-xs font-medium uppercase tracking-wide text-muted-foreground">
            Unreachable on any channel ({missing.noEmailNoPhone} total)
          </p>
          <p className="text-sm text-muted-foreground">
            {missing.sampleNoEmailNoPhone.map((p) => p.name).join(", ")}
            {missing.noEmailNoPhone > missing.sampleNoEmailNoPhone.length ? "…" : ""}
          </p>
        </div>
      ) : null}
    </Section>
  );
}
