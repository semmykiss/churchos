/**
 * Shared frontend types — mirrors docs/api-contract.md.
 * FRONTEND ONLY: no server imports.
 */

export interface SessionUser {
  sessionId: string;
  userId: string;
  membershipId: string;
  orgId: string;
  orgName: string;
  campusId: string | null;
  campusName: string | null;
  email: string;
  name: string;
  personId: string | null;
  /** Linked person record photo (live on session resolve). */
  photoUrl?: string | null;
  roleKeys: string[];
  roleNames: string[];
  permissions: string[];
  /** Effective per-module access levels (max across roles). 0=OFF, 4=Full. */
  moduleAccess?: Record<string, number>;
  amr: string;
  /** Raw JSON preferences blob (e.g. {"theme":"midnight"}). Optional/additive. */
  preferences?: string | null;
  /** True when the account holds a partner-issued temporary password. */
  mustChangePassword?: boolean;
  /** Present when this is a partner support session (amr "impersonation"):
   *  the partner's label for the in-app banner. Cosmetic — the server trusts
   *  only the session's amr, never this value. */
  impersonator?: { label: string } | null;
}

/** Granular module access levels — mirrors the server's ACCESS_LEVELS. */
export const ACCESS_LEVELS = [
  { value: 0, label: "OFF", description: "No access — module hidden" },
  { value: 1, label: "Read only", description: "View existing records" },
  { value: 2, label: "Edit / Modify", description: "Read + change existing records" },
  { value: 3, label: "Create", description: "Read + edit + add new records" },
  { value: 4, label: "Delete (Full)", description: "Everything, including remove/archive" },
] as const;

/** Effective module access level for the signed-in user (0 when absent). */
export function moduleLevel(
  user: Pick<SessionUser, "moduleAccess"> | null | undefined,
  key: string
): number {
  if (!user?.moduleAccess) return 0;
  return user.moduleAccess[key] ?? 0;
}

export interface PersonListItem {
  id: string;
  firstName: string;
  lastName: string;
  preferredName?: string | null;
  email?: string | null;
  phone?: string | null;
  birthdate?: string | null;
  gender?: string | null;
  status: string;
  lifecycleStage: string;
  membershipStatus: string;
  allergies?: string | null;
  photoUrl?: string | null;
  firstVisitAt?: string | null;
  lastActivityAt?: string | null;
  household?: { id: string; name: string; role: string } | null;
  tags?: { id: string; name: string; color: string }[];
}

/** A linked guardian↔dependent relationship (display label). */
export type GuardianRelationshipType = "parent" | "guardian" | "foster" | "other";
export const GUARDIAN_RELATIONSHIP_TYPES: GuardianRelationshipType[] = ["parent", "guardian", "foster", "other"];

/** Reciprocal of `guardians` — shown on a PARENT's profile. */
export interface Dependent {
  personId: string;
  name: string;
  photoUrl?: string | null;
  birthdate?: string | null;
  relationshipType: GuardianRelationshipType;
  isPrimary: boolean;
}

export interface GuardianLink {
  personId: string;
  name: string;
  photoUrl?: string | null;
  phone?: string | null;
  relationshipType: GuardianRelationshipType;
  authorizedPickup: boolean;
  custodyRestricted: boolean;
}

export const HOUSEHOLD_ROLES = ["head", "spouse", "adult", "child", "dependent", "other"] as const;
export const HOUSEHOLD_ROLE_LABELS: Record<string, string> = {
  head: "Head", spouse: "Spouse", adult: "Adult", child: "Child", dependent: "Dependent", other: "Other",
};

export interface Paged<T> {
  total: number;
  page: number;
  pageSize: number;
  items: T[];
}

export interface GroupDTO {
  id: string;
  name: string;
  type: string;
  campusId?: string;
  leaderPersonId?: string | null;
  leaderName?: string | null;
  meetingDay?: string | null;
  meetingTime?: string | null;
  locationText?: string | null;
  capacity?: number | null;
  description?: string | null;
  isOpen?: boolean;
  isConfidential?: boolean;
  status: string;
  memberCount: number;
}

export interface EventDTO {
  id: string;
  name: string;
  kind: string;
  campusId?: string;
  serviceId?: string | null;
  groupId?: string | null;
  startsAt: string;
  endsAt: string;
  roomText?: string | null;
  capacity?: number | null;
  checkinEnabled?: boolean;
  status: string;
  headcount?: number;
}

/* ── Assets & Facilities ─────────────────────────────────────────────────── */

export interface AssetDTO {
  id: string;
  tag: string | null;
  name: string;
  category: string; // equipment | instrument | furniture | vehicle | building | it
  location: string | null;
  custodianName: string | null;
  condition: string; // good | fair | damaged | unserviceable
  status: string; // active | in_maintenance | retired | disposed
  serialNumber: string | null;
  purchaseCostCents: number | null;
  currentValueCents: number | null;
  acquiredAt: string | null;
  notes: string | null;
  createdByName: string | null;
  createdAt: string;
  updatedAt: string;
  // disposal record + GL state (server-provided)
  disposedAt?: string | null;
  disposalProceedsCents?: number | null;
  disposalBookValueCents?: number | null;
  disposedByName?: string | null;
  disposalNotes?: string | null;
  acquisitionPosted?: boolean;
}

export interface AssetListResp {
  items: AssetDTO[];
  total: number;
  page: number;
  pageSize: number;
  stats: {
    total: number;
    totalValueCents: number;
    byCategory: Record<string, number>;
    byCondition: Record<string, number>;
    byStatus: Record<string, number>;
    needsAttention: number;
  };
}

export interface AssetMaintenanceDTO {
  id: string;
  servicedOn: string;
  description: string;
  vendorName: string | null;
  costCents: number | null;
  performedByName: string | null;
}

export interface AssetBookingDTO {
  id: string;
  assetId: string;
  assetName: string;
  assetLocation?: string | null;
  title: string;
  purpose: string | null;
  requesterId: string | null;
  requesterName: string | null;
  startAt: string;
  endAt: string;
  status: string; // pending | approved | declined | cancelled
  decidedByName?: string | null;
  decisionNote?: string | null;
  mine: boolean;
}

export interface AssetBookingsResp {
  items: AssetBookingDTO[];
  total: number;
}

export interface AssetGlLineDTO {
  accountCode: string;
  accountName: string;
  debitCents: number;
  creditCents: number;
}

export interface AssetGlEntryDTO {
  entryId: string;
  reference: string | null;
  entryDate: string;
  memo: string | null;
  reversed: boolean;
  lines: AssetGlLineDTO[];
}

export interface AssetDetailResp {
  asset: AssetDTO;
  maintenance: AssetMaintenanceDTO[];
  bookings: { id: string; title: string; requesterName: string | null; startAt: string; endAt: string; status: string }[];
  gl?: {
    acquisition: AssetGlEntryDTO | null;
    disposal: AssetGlEntryDTO | null;
  };
}

export interface DonationDTO {
  id: string;
  person?: { id: string; name: string } | null;
  householdName?: string | null;
  amountCents: number;
  currency: string;
  method: string;
  status: string;
  receivedOn: string;
  source?: string;
  feeCents?: number;
  netCents?: number | null;
  checkNumber?: string | null;
  memo?: string | null;
  isAnonymous?: boolean;
  batch?: { id: string; name: string; status: string; serviceName?: string | null; countedByOne?: string | null } | null;
  splits?: { fundId: string; fundName: string; amountCents: number }[];
  reversalOfId?: string | null;
  createdByName?: string | null;
  verificationStatus?: string | null;
  verifiedByUsherAt?: string | null;
  verifiedByAccountantAt?: string | null;
  rejectionNote?: string | null;
}

export interface FundDTO {
  id: string;
  name: string;
  code: string;
  type: string;
  isTaxDeductible: boolean;
  glAccountCode?: string | null;
  revenueAccountId?: string | null;
  defaultCashAccountId?: string | null;
  restriction?: string;
  goalCents?: number | null;
  isActive: boolean;
  receivedCentsYTD?: number;
}

export interface BatchDTO {
  id: string;
  name: string;
  kind: string;
  serviceDate: string;
  status: string;
  serviceName?: string | null;
  totalCents: number;
  donationCount?: number;
  pendingCount?: number;
  depositAccount?: string | null;
  countedByOne?: string | null;
  countedByTwo?: string | null;
  postedByName?: string | null;
  postedAt?: string | null;
  verificationStatus?: string | null;
  denominationsJson?: string | null;
  verifiedByUsherAt?: string | null;
  verifiedByAccountantAt?: string | null;
  rejectionNote?: string | null;
}

// ── Enterprise accounting DTOs (Nigerian) ─────────────────────────────────────

export interface AccountDTO {
  id: string;
  code: string;
  name: string;
  type: string; // asset | liability | net_asset | revenue | expense
  fundRestriction?: string;
  functionalClass?: string | null;
  parentAccountId?: string | null;
  isActive: boolean;
  balanceCents: number;
}

export interface JournalEntryDTO {
  id: string;
  entryDate: string;
  memo: string | null;
  sourceType: string;
  sourceId: string | null;
  reversedByEntryId?: string | null;
  lines: { accountCode: string; accountName: string; fundId: string | null; debitCents: number; creditCents: number }[];
}

export interface PaymentVoucherDTO {
  id: string;
  voucherNumber: string;
  requesterId?: string | null;
  department?: string | null;
  payeeName: string;
  payeeBankName?: string | null;
  payeeAccountNumber?: string | null;
  purpose?: string | null;
  expenseAccountId?: string | null;
  fundId?: string | null;
  amountCents: number;
  whtRateBps: number;
  whtCents: number;
  netCents: number;
  status: string; // draft | pending_approval | approved | paid | rejected | void
  approvedById?: string | null;
  approvedAt?: string | null;
  paidById?: string | null;
  paidAt?: string | null;
  bankAccountId?: string | null;
  paymentMethod?: string | null;
  paymentRef?: string | null;
  journalEntryId?: string | null;
  rejectionNote?: string | null;
  createdByName?: string | null;
  createdAt: string;
}

export interface RemittanceDestinationDTO {
  id: string;
  name: string;
  tier: string; // area | province | region | national
  bankName?: string | null;
  accountNumberNuban?: string | null;
  accountName?: string | null;
  liabilityAccountId?: string | null;
  expenseAccountId?: string | null;
  isActive: boolean;
}

export interface RemittanceRuleDTO {
  id: string;
  name: string;
  destinationId: string;
  destinationName?: string | null;
  destinationTier?: string | null;
  sourceType: string; // fund_percentage | total_unrestricted_percentage | fixed_monthly
  fundId?: string | null;
  fundName?: string | null;
  percentageBps: number;
  fixedAmountCents?: number | null;
  accrueOnPosting: boolean;
  isActive: boolean;
}

export interface RemittanceScheduleDTO {
  id: string;
  periodMonth: string;
  destinationId: string;
  destinationName?: string | null;
  tier?: string | null;
  bankName?: string | null;
  accountNumberNuban?: string | null;
  accountName?: string | null;
  grossBaseCents: number;
  calculatedDueCents: number;
  adjustmentCents: number;
  adjustmentNote?: string | null;
  netDueCents: number;
  paidCents: number;
  balanceCents: number;
  status: string; // draft | approved | part_paid | paid
  paymentRef?: string | null;
  journalEntryId?: string | null;
}

export interface OtherReceiptDTO {
  id: string;
  receiptNumber: string;
  receiptDate: string;
  category: string;
  description?: string | null;
  amountCents: number;
  bankAccountId?: string | null;
  revenueAccountId?: string | null;
  paymentMethod?: string | null;
  paymentRef?: string | null;
  journalEntryId?: string | null;
  createdByName?: string | null;
  createdAt: string;
}

export interface CashDepositDTO {
  id: string;
  depositDate: string;
  bankAccountId: string;
  tellerSlipNumber?: string | null;
  totalCents: number;
  batchIdsJson?: string | null;
  journalEntryId?: string | null;
  createdByName?: string | null;
  createdAt: string;
}

export interface PettyCashStatusDTO {
  accountId: string;
  balanceCents: number;
}

export interface PettyCashDisbursementDTO {
  id: string;
  voucherRef?: string | null;
  disbursedOn: string;
  payeeName: string;
  purpose?: string | null;
  expenseAccountId?: string | null;
  amountCents: number;
  journalEntryId?: string | null;
  createdByName?: string | null;
  createdAt: string;
}

export interface StipendBatchDTO {
  id: string;
  periodMonth: string;
  description?: string | null;
  grossCents: number;
  deductionsCents: number;
  netCents: number;
  bankAccountId?: string | null;
  status: string; // draft | posted
  journalEntryId?: string | null;
  createdByName?: string | null;
  createdAt: string;
  lineCount?: number;
  lines?: StipendLineDTO[];
}

export interface StipendLineDTO {
  id: string;
  payeeName: string;
  roleLabel?: string | null;
  grossCents: number;
  payeCents: number;
  pensionCents: number;
  netCents: number;
}

export interface MessageDTO {
  id: string;
  channel: string; // email | sms | cascade
  subject?: string | null;
  bodyText?: string | null;
  status: string;
  audience?: string | null;
  scheduledAt?: string | null;
  sentAt?: string | null;
  recipientCount?: number;
  deliveredCount?: number;
  bouncedCount?: number;
  failedCount?: number;
  byChannel?: Record<string, { total: number; delivered: number; failed: number }>;
  createdByName?: string | null;
  costCents?: number;
  /** cascade only — planned first-channel counts / actual credits billed */
  creditsEstimate?: number;
  byFirstChannel?: Record<string, number>;
  creditsSpent?: number;
}

export interface MessageRecipientDTO {
  personId: string;
  name: string;
  address: string;
  status: string;
  channel?: string | null; // channel the recipient actually went out on (cascade)
  attempts?: Array<{ channel: string; status: string; error?: string; at: string }>;
  sentAt?: string | null;
  error?: string | null;
  costCents?: number;
}

export interface SmsCreditsDTO {
  balance: number;
  ledger: Array<{
    id: string;
    delta: number;
    reason: string;
    refType?: string | null;
    refId?: string | null;
    balanceAfter: number;
    by?: string | null;
    at: string;
  }>;
}

export interface CareCaseDTO {
  id: string;
  person: { id: string; name: string };
  type: string;
  stage: string;
  ownerName?: string | null;
  urgency: string;
  dueDate?: string | null;
  confidentialityTier: string;
  status: string;
  closeReason?: string | null;
  summary?: string | null;
  openedAt: string;
  isSafeguarding?: boolean;
  noteCount?: number;
}

export interface AssignmentDTO {
  id: string;
  roleName: string;
  person: { id: string; name: string };
  eventId: string;
  eventName?: string;
  startsAt: string;
  status: string;
  callTime?: string | null;
  responseToken?: string;
}

export interface PlanDTO {
  eventId: string;
  startsAt: string;
  eventName?: string;
  positions: { roleId: string; roleName: string; person: { id: string; name: string } | null; status: string; callTime?: string | null }[];
  fillRate: number;
  needsAttention?: boolean;
}

export interface WorkflowRunDTO {
  id: string;
  workflow: { name: string };
  subjectName?: string | null;
  status: string;
  firedReason?: string | null;
  detail?: string | null;
  startedAt: string;
  finishedAt?: string | null;
}

export interface AuditRow {
  id: string;
  createdAt: string;
  actorLabel?: string | null;
  actorType: string;
  action: string;
  entityType: string;
  before?: string | null;
  after?: string | null;
  ip?: string | null;
}

export const LIFECYCLE_STAGES = ["guest", "returning_guest", "attender", "member", "leader", "inactive", "archived"] as const;
export const STAGE_LABELS: Record<string, string> = {
  guest: "Guest", returning_guest: "Returning guest", attender: "Attender",
  member: "Member", leader: "Leader", inactive: "Inactive", archived: "Archived",
};
export const STATUS_LABELS: Record<string, string> = {
  asked: "Asked", accepted: "Accepted", declined: "Declined", confirmed: "Confirmed",
  served: "Served", no_show: "No-show", pending: "Pending", posted: "Posted",
  reversed: "Reversed", open: "Open", closed: "Closed", scheduled: "Scheduled",
  completed: "Completed", cancelled: "Cancelled", draft: "Draft", sent: "Sent",
  delivered: "Delivered", bounced: "Bounced", failed: "Failed", queued: "Queued",
  active: "Active", paused: "Paused", new: "New", in_progress: "In progress",
  waiting: "Waiting", archived: "Archived", deceased: "Deceased",
  // Access control — membership lifecycle (invited = registration pending)
  invited: "Invited",
  // Documents (DMS) workflow + quarantine
  in_review: "In review", published: "Published", quarantined: "Quarantined",
};

/** Wildcard-aware permission check — client mirror of the server's can(). */
export function canDo(user: Pick<SessionUser, "permissions"> | null, required: string): boolean {
  if (!user) return false;
  for (const p of user.permissions) {
    if (p === "*" || p === required) return true;
    if (p.endsWith(".*") && required.startsWith(p.slice(0, -1))) return true;
  }
  return false;
}

export function fmtMoney(cents?: number | null): string {
  if (cents == null) return "—";
  // Nigerian Naira (₦) — amounts are stored in kobo (minor units, 1 ₦ = 100 kobo).
  const neg = cents < 0;
  const abs = Math.abs(cents);
  const decimals = abs % 100 === 0 ? 0 : 2;
  const body = (abs / 100).toLocaleString("en-US", { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
  return `${neg ? "-" : ""}₦${body}`;
}
export function fmtDate(d?: string | Date | null): string {
  if (!d) return "—";
  return new Date(d).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
}
export function fmtDateShort(d?: string | Date | null): string {
  if (!d) return "—";
  return new Date(d).toLocaleDateString("en-US", { month: "short", day: "numeric" });
}
export function fmtDateTime(d?: string | Date | null): string {
  if (!d) return "—";
  return new Date(d).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}
export function fmtTime(d?: string | Date | null): string {
  if (!d) return "—";
  return new Date(d).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
}
export function initials(name: string): string {
  return name.split(/\s+/).filter(Boolean).slice(0, 2).map((p) => p[0]?.toUpperCase()).join("");
}
export function ageOf(birthdate?: string | null): number | null {
  if (!birthdate) return null;
  const bd = new Date(birthdate);
  const now = new Date();
  let a = now.getFullYear() - bd.getFullYear();
  const m = now.getMonth() - bd.getMonth();
  if (m < 0 || (m === 0 && now.getDate() < bd.getDate())) a--;
  return a;
}
export function roomForAge(birthdate?: string | null): string {
  const a = ageOf(birthdate);
  if (a == null) return "Adults";
  if (a < 2) return "Nursery";
  if (a < 6) return "Preschool";
  if (a < 12) return "K–5th";
  if (a < 18) return "Students";
  return "Adults";
}

// ── Partner console (SaaS vendor layer) ─────────────────────────────────────

export interface PartnerPrincipal {
  sessionId?: string;
  partnerUserId: string;
  email: string;
  name: string;
  /** owner | admin | support | readonly — drives the console RBAC (server-enforced). */
  role?: string;
  /** Set on temp-password accounts — console forces a password reset first. */
  mustChangePassword?: boolean;
}

export interface PartnerLicense {
  id: string;
  orgId: string;
  key: string;
  plan: string;
  seats: number;
  status: string;
  issuedAt: string;
  expiresAt: string;
  notes: string | null;
}

/** One row of the append-only license lifecycle trail (LicenseEvent). */
export interface PartnerLicenseEvent {
  id: string;
  orgId: string;
  licenseId: string;
  type: "issued" | "renewed" | "plan_changed" | "seats_changed" | "status_changed" | "key_revealed" | string;
  before?: string | null;
  after?: string | null;
  note?: string | null;
  actorPartnerUserId?: string | null;
  actorLabel?: string | null;
  createdAt: string;
}

export interface PartnerTenantRow {
  id: string;
  name: string;
  slug: string;
  /** Canonical tenant URL (https://<slug>.<TENANT_URL_BASE>). */
  url: string;
  status: string;
  createdAt: string;
  plan: string;
  licenseStatus: string;
  /** MASKED license key (e.g. GCHMS-••••-••••-XR9T) — full key never listed. */
  licenseKey: string | null;
  /** License id — lets the console open the manage dialog without extra requests. */
  licenseId?: string | null;
  seats: number;
  seatsUsed: number;
  expiresAt: string | null;
  daysLeft: number | null;
  campuses: number;
  people: number;
  /** "partner" | "self_signup" — how this church was onboarded. */
  onboardedVia?: string;
  /** Owner-claim status for partner-provisioned tenants; null for self-signups. */
  onboarding?: "invited" | "active" | null;
}

export interface PartnerTenantDetail {
  id: string;
  name: string;
  slug: string;
  /** Canonical tenant URL (https://<slug>.<TENANT_URL_BASE>). */
  url: string;
  status: string;
  timezone: string;
  currency: string;
  plan: string;
  createdAt: string;
  license: PartnerLicense | null;
  /** Seat tracking: active memberships vs licensed seats. */
  seatUsage?: { used: number; limit: number; remaining: number; overLimit: boolean };
  campuses: { id: string; name: string; code: string; isPrimary: boolean }[];
  users: { membershipId: string; email: string; name: string; status: string; roles: string[]; lastLoginAt: string | null }[];
  peopleCount: number;
  audit: { action: string; actorLabel: string | null; actorType: string; createdAt: string }[];
}

export interface PartnerLicenseRow extends PartnerLicense {
  orgName: string;
  orgStatus: string;
  daysLeft: number;
  monthlyPriceCents: number;
  /** Active memberships vs licensed seats — over-allocation warning feed. */
  seatsUsed?: number;
  seatsRemaining?: number;
  /** Recent lifecycle events (detail fetch only; list omits them). */
  events?: PartnerLicenseEvent[];
  /** Optimistic-concurrency token (ISO timestamp). Sent back as expectedUpdatedAt on PATCH. */
  updatedAt?: string | null;
}

/** Paginated GET /partner/licenses response (single source of truth with the service). */
export interface PartnerLicensePage {
  rows: PartnerLicenseRow[];
  total: number;
  page: number;
  pageSize: number;
  pageCount: number;
}

export interface PartnerOverview {
  tenants: { total: number; active: number; pending: number; suspended: number };
  licenses: { total: number; active: number; trial: number; pastDue: number; suspended: number };
  mrrCents: number;
  totalPeople: number;
  totalUsers: number;
  /** Fleet-wide seat tracking across all access-granting licenses. */
  seats: { used: number; limit: number; remaining: number; utilizationPct: number };
  expiringSoon: {
    id: string;
    orgId: string;
    orgName: string;
    plan: string;
    status: string;
    expiresAt: string;
    daysLeft: number;
    /** Optimistic-concurrency token — sent back as expectedUpdatedAt when renewing from this row. */
    updatedAt: string | null;
  }[];
  /** Server-computed total of licenses expiring within 30 days (the list above is truncated). */
  expiringSoonTotal: number;
}

/** Paginated tenant list (server-side search + filter + pagination). */
export interface PartnerTenantPage {
  rows: PartnerTenantRow[];
  total: number;
  page: number;
  pageSize: number;
  pageCount: number;
}

/** Impact preview shown before scheduling a tenant deletion. */
export interface TenantDeletePreview {
  id: string;
  name: string;
  slug: string;
  status: string;
  people: number;
  users: number;
  donations: number;
  documents: number;
}

/** Plan catalog served by GET /partner/plans — never hardcode prices in the UI. */
export interface PartnerPlan {
  key: string;
  label: string;
  monthlyPriceCents: number;
  defaultSeats: number;
}

/* ────────────────────────────── Chat (Communications) ────────────────────────────── */

export interface ChatLastMessage {
  id: string;
  body: string;
  senderName: string;
  createdAt: string;
  mine: boolean;
}

export interface ChatConversationDTO {
  id: string;
  type: "direct" | "group" | "churchwide";
  title: string;
  groupId: string | null;
  memberCount: number;
  unreadCount: number;
  updatedAt: string;
  lastMessage: ChatLastMessage | null;
  otherPersonId: string | null;
  canModerate: boolean;
}

export interface ChatConversationsResp {
  items: ChatConversationDTO[];
  me: { personId: string; name: string };
  churchwideAvailable: boolean;
}

export interface ChatReplyToDTO {
  id: string;
  senderName: string;
  body: string; // empty string = original was deleted
}

export interface ChatMessageDTO {
  id: string;
  conversationId: string;
  senderPersonId: string;
  senderUserId: string | null;
  senderName: string;
  body: string;
  kind: string;
  createdAt: string;
  mine: boolean;
  replyTo: ChatReplyToDTO | null;
}

export interface ChatMessagesResp {
  items: ChatMessageDTO[];
  hasMore: boolean;
}

export interface ChatDirectoryPerson {
  id: string;
  name: string;
  preferredName: string | null;
  email: string | null;
  stage: string;
  hasPortalAccess: boolean;
}

export interface ChatDirectoryGroup {
  id: string;
  name: string;
  type: string;
  myRole: string;
  memberCount: number;
}

/* socket events */
export interface ChatSocketMessage {
  conversationId: string;
  message: ChatMessageDTO;
}

export interface ChatSocketTyping {
  conversationId: string;
  personId: string;
  name: string;
  typing: boolean;
}

export interface ChatSocketDelete {
  conversationId: string;
  messageId: string;
}

export interface ChatSocketRead {
  conversationId: string;
  personId: string;
  name: string;
  at: string;
}

export interface ChatSocketPresence {
  personId: string;
  name: string;
  online: boolean;
}

/* ── notifications (topbar bell) ── */

export interface NotificationDTO {
  id: string;
  module: string;
  type: string;
  title: string;
  body: string | null;
  entityType: string | null;
  entityId: string | null;
  linkModule: string | null;
  readAt: string | null;
  read: boolean;
  createdAt: string;
}

export interface NotificationsResp {
  items: NotificationDTO[];
  unread: number;
}

// ── Meetings (LiveKit video conferencing) ────────────────────────────────────
export interface MeetingRowDTO {
  id: string;
  title: string;
  description: string | null;
  agenda: string | null;
  category: string;
  accessType: string;
  groupId: string | null;
  groupName: string | null;
  scheduledAt: string;
  durationMins: number;
  status: string;
  waitingRoom: boolean;
  recordingEnabled: boolean;
  guestAccess: boolean;
  /** Public guest join path (null unless guest access is on). */
  guestJoinPath: string | null;
  recurrence: string | null;
  hostName: string | null;
  isHost: boolean;
  myStatus: string | null;
  participantCount: number;
}

export interface MeetingParticipantDTO {
  id: string;
  name: string | null;
  role: string;
  status: string;
  joinedAt: string | null;
  leftAt: string | null;
  isMe: boolean;
}

export interface MeetingChatMessageDTO {
  id: string;
  senderName: string;
  kind: string;
  body: string;
  createdAt: string;
  mine: boolean;
}

export interface MeetingDetailDTO {
  meeting: MeetingRowDTO;
  isHost: boolean;
  participants: MeetingParticipantDTO[];
  messages: MeetingChatMessageDTO[];
  recordings: { id: string; startedAt: string; endedAt: string | null; status: string; fileUrl: string | null }[];
  provider: { configured: boolean; url?: string };
}

export interface MeetingsDashboardDTO {
  live: MeetingRowDTO[];
  upcoming: MeetingRowDTO[];
  mine: MeetingRowDTO[];
  invited: MeetingRowDTO[];
  past: MeetingRowDTO[];
  provider: { configured: boolean; url?: string };
}
