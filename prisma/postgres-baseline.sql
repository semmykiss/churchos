-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "public";

-- CreateTable
CREATE TABLE "Organization" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "timezone" TEXT NOT NULL DEFAULT 'America/Chicago',
    "currency" TEXT NOT NULL DEFAULT 'NGN',
    "locale" TEXT NOT NULL DEFAULT 'en-US',
    "plan" TEXT NOT NULL DEFAULT 'growth',
    "fiscalYearStartMonth" INTEGER NOT NULL DEFAULT 1,
    "taxYearStartMonth" INTEGER NOT NULL DEFAULT 1,
    "settings" TEXT DEFAULT '{}',
    "status" TEXT NOT NULL DEFAULT 'active',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "registeredLegalName" TEXT,
    "cacNumber" TEXT,
    "cacRegistrationDate" TIMESTAMP(3),
    "cacCertificateFileId" TEXT,
    "tin" TEXT,
    "scumlNumber" TEXT,
    "denomination" TEXT,
    "foundedOn" TIMESTAMP(3),
    "registeredAddressLine1" TEXT,
    "registeredAddressLine2" TEXT,
    "registeredState" TEXT,
    "registeredLga" TEXT,
    "registeredCountry" TEXT NOT NULL DEFAULT 'NG',
    "headPastorName" TEXT,
    "headPastorPhone" TEXT,
    "headPastorEmail" TEXT,
    "headPastorNinEnc" TEXT,
    "bankName" TEXT,
    "bankAccountNumberEnc" TEXT,
    "bankAccountName" TEXT,
    "memberCountEstimate" INTEGER,
    "ndpaAcknowledgedAt" TIMESTAMP(3),
    "ndpaAcknowledgedBy" TEXT,
    "dpaVersionAccepted" TEXT,
    "customDomain" TEXT,
    "onboardedVia" TEXT,
    "deletedAt" TIMESTAMP(3),
    "deletionReason" TEXT,
    "recoverUntil" TIMESTAMP(3),

    CONSTRAINT "Organization_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Campus" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "address" TEXT,
    "city" TEXT,
    "region" TEXT,
    "postal" TEXT,
    "phone" TEXT,
    "timezone" TEXT NOT NULL DEFAULT 'America/Chicago',
    "serviceTimes" TEXT,
    "isPrimary" BOOLEAN NOT NULL DEFAULT false,
    "deletedAt" TIMESTAMP(3),

    CONSTRAINT "Campus_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "User" (
    "id" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "name" TEXT,
    "passwordHash" TEXT NOT NULL,
    "mfaEnforced" BOOLEAN NOT NULL DEFAULT false,
    "status" TEXT NOT NULL DEFAULT 'active',
    "mustChangePassword" BOOLEAN NOT NULL DEFAULT false,
    "lastLoginAt" TIMESTAMP(3),
    "failedAttempts" INTEGER NOT NULL DEFAULT 0,
    "lockedUntil" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "preferences" TEXT,
    "twoFactorEnabled" BOOLEAN NOT NULL DEFAULT false,
    "twoFactorSecretEnc" TEXT,
    "twoFactorRecoveryHashes" TEXT,

    CONSTRAINT "User_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AuthToken" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "purpose" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "usedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AuthToken_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Membership" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "personId" TEXT,
    "status" TEXT NOT NULL DEFAULT 'active',
    "defaultCampusId" TEXT,
    "invitedBy" TEXT,
    "joinedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Membership_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Session" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "membershipId" TEXT,
    "amr" TEXT NOT NULL DEFAULT 'pwd',
    "ip" TEXT,
    "userAgent" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "revokedAt" TIMESTAMP(3),

    CONSTRAINT "Session_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Role" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "isSystem" BOOLEAN NOT NULL DEFAULT true,
    "accessMatrix" TEXT,

    CONSTRAINT "Role_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RolePermission" (
    "roleId" TEXT NOT NULL,
    "permission" TEXT NOT NULL,

    CONSTRAINT "RolePermission_pkey" PRIMARY KEY ("roleId","permission")
);

-- CreateTable
CREATE TABLE "RoleAssignment" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "membershipId" TEXT NOT NULL,
    "roleId" TEXT NOT NULL,
    "scopeType" TEXT NOT NULL DEFAULT 'campus',
    "scopeId" TEXT,
    "grantedBy" TEXT,
    "grantedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3),

    CONSTRAINT "RoleAssignment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Person" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "firstName" TEXT NOT NULL,
    "lastName" TEXT NOT NULL,
    "preferredName" TEXT,
    "email" TEXT,
    "phone" TEXT,
    "birthdate" TIMESTAMP(3),
    "gender" TEXT,
    "status" TEXT NOT NULL DEFAULT 'active',
    "lifecycleStage" TEXT NOT NULL DEFAULT 'guest',
    "membershipStatus" TEXT NOT NULL DEFAULT 'none',
    "homeCampusId" TEXT,
    "firstVisitAt" TIMESTAMP(3),
    "lastActivityAt" TIMESTAMP(3),
    "title" TEXT,
    "maritalStatus" TEXT,
    "weddingAnniversary" TIMESTAMP(3),
    "occupation" TEXT,
    "employer" TEXT,
    "phoneE164" TEXT,
    "whatsappE164" TEXT,
    "preferredChannel" TEXT,
    "state" TEXT,
    "lga" TEXT,
    "membershipDate" TIMESTAMP(3),
    "salvationDate" TIMESTAMP(3),
    "baptismDate" TIMESTAMP(3),
    "source" TEXT,
    "invitedByPersonId" TEXT,
    "assignedShepherdId" TEXT,
    "directoryPrivacy" TEXT DEFAULT '{}',
    "lastAttendedAt" TIMESTAMP(3),
    "lastContactedAt" TIMESTAMP(3),
    "photoUrl" TEXT,
    "allergies" TEXT,
    "notes" TEXT,
    "mergedIntoId" TEXT,
    "importBatchId" TEXT,
    "custom" TEXT DEFAULT '{}',
    "birthdateYearKnown" BOOLEAN NOT NULL DEFAULT true,
    "deletedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Person_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Household" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "addressLine1" TEXT,
    "addressLine2" TEXT,
    "city" TEXT,
    "region" TEXT,
    "postalCode" TEXT,
    "country" TEXT NOT NULL DEFAULT 'US',
    "phone" TEXT,
    "campusId" TEXT,
    "headPersonId" TEXT,
    "isStatementUnit" BOOLEAN NOT NULL DEFAULT true,
    "deletedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Household_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "HouseholdMember" (
    "id" TEXT NOT NULL,
    "householdId" TEXT NOT NULL,
    "personId" TEXT NOT NULL,
    "role" TEXT NOT NULL DEFAULT 'adult',
    "isPrimaryContact" BOOLEAN NOT NULL DEFAULT false,
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "endedAt" TIMESTAMP(3),

    CONSTRAINT "HouseholdMember_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PersonRelationship" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "fromPersonId" TEXT NOT NULL,
    "toPersonId" TEXT NOT NULL,
    "type" TEXT NOT NULL DEFAULT 'guardian',
    "relationshipType" TEXT,
    "isGuardian" BOOLEAN NOT NULL DEFAULT false,
    "authorizedPickup" BOOLEAN NOT NULL DEFAULT false,
    "custodyRestricted" BOOLEAN NOT NULL DEFAULT false,
    "notes" TEXT,

    CONSTRAINT "PersonRelationship_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CustomFieldDefinition" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "entity" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "dataType" TEXT NOT NULL DEFAULT 'text',
    "options" TEXT,
    "required" BOOLEAN NOT NULL DEFAULT false,
    "searchable" BOOLEAN NOT NULL DEFAULT false,
    "showInList" BOOLEAN NOT NULL DEFAULT false,
    "pii" BOOLEAN NOT NULL DEFAULT false,
    "visibility" TEXT NOT NULL DEFAULT 'staff',
    "visibleToRoles" TEXT,
    "editableByRoles" TEXT,
    "filterable" BOOLEAN NOT NULL DEFAULT false,
    "archivedAt" TIMESTAMP(3),

    CONSTRAINT "CustomFieldDefinition_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "StageHistory" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "personId" TEXT NOT NULL,
    "stage" TEXT NOT NULL,
    "previousStage" TEXT,
    "changedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "changedByName" TEXT,
    "note" TEXT,

    CONSTRAINT "StageHistory_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PersonMilestone" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "personId" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "date" TIMESTAMP(3),
    "notes" TEXT,
    "certificateUrl" TEXT,
    "recordedBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PersonMilestone_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PersonNote" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "personId" TEXT NOT NULL,
    "type" TEXT NOT NULL DEFAULT 'General',
    "body" TEXT NOT NULL,
    "pinned" BOOLEAN NOT NULL DEFAULT false,
    "confidentialityTier" TEXT NOT NULL DEFAULT 'standard',
    "authorId" TEXT,
    "authorName" TEXT,
    "deletedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PersonNote_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PersonConsent" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "personId" TEXT NOT NULL,
    "channel" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "source" TEXT,
    "note" TEXT,
    "occurredAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "recordedById" TEXT,
    "recordedByName" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PersonConsent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Tag" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "color" TEXT NOT NULL DEFAULT 'amber',

    CONSTRAINT "Tag_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PersonTag" (
    "personId" TEXT NOT NULL,
    "tagId" TEXT NOT NULL,

    CONSTRAINT "PersonTag_pkey" PRIMARY KEY ("personId","tagId")
);

-- CreateTable
CREATE TABLE "SavedView" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "ownerId" TEXT,
    "scope" TEXT NOT NULL DEFAULT 'personal',
    "name" TEXT NOT NULL,
    "viewType" TEXT NOT NULL DEFAULT 'table',
    "filterJson" TEXT,
    "columnsJson" TEXT,
    "sortJson" TEXT,
    "deletedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SavedView_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Group" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "campusId" TEXT,
    "name" TEXT NOT NULL,
    "type" TEXT NOT NULL DEFAULT 'small_group',
    "description" TEXT,
    "leaderPersonId" TEXT,
    "meetingDay" TEXT,
    "meetingTime" TEXT,
    "locationText" TEXT,
    "capacity" INTEGER,
    "isOpen" BOOLEAN NOT NULL DEFAULT true,
    "isConfidential" BOOLEAN NOT NULL DEFAULT false,
    "status" TEXT NOT NULL DEFAULT 'active',
    "custom" TEXT DEFAULT '{}',
    "deletedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Group_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "GroupMember" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "groupId" TEXT NOT NULL,
    "personId" TEXT NOT NULL,
    "role" TEXT NOT NULL DEFAULT 'member',
    "status" TEXT NOT NULL DEFAULT 'active',
    "joinedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "leftAt" TIMESTAMP(3),

    CONSTRAINT "GroupMember_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "JoinRequest" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "groupId" TEXT NOT NULL,
    "personId" TEXT NOT NULL,
    "message" TEXT,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "decidedAt" TIMESTAMP(3),

    CONSTRAINT "JoinRequest_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Service" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "campusId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "rruleText" TEXT NOT NULL DEFAULT 'FREQ=WEEKLY;BYDAY=SU',
    "byDay" TEXT NOT NULL DEFAULT 'SU',
    "timeOfDay" TEXT NOT NULL DEFAULT '09:00',
    "durationMinutes" INTEGER NOT NULL DEFAULT 75,
    "locationText" TEXT,
    "checkinEnabled" BOOLEAN NOT NULL DEFAULT false,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "startsOn" TIMESTAMP(3),
    "endsOn" TIMESTAMP(3),

    CONSTRAINT "Service_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Event" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "campusId" TEXT NOT NULL,
    "serviceId" TEXT,
    "groupId" TEXT,
    "name" TEXT NOT NULL,
    "kind" TEXT NOT NULL DEFAULT 'service',
    "startsAt" TIMESTAMP(3) NOT NULL,
    "endsAt" TIMESTAMP(3) NOT NULL,
    "roomText" TEXT,
    "capacity" INTEGER,
    "checkinEnabled" BOOLEAN NOT NULL DEFAULT false,
    "status" TEXT NOT NULL DEFAULT 'scheduled',
    "createdByName" TEXT,
    "canceledReason" TEXT,
    "registrationEnabled" BOOLEAN NOT NULL DEFAULT false,
    "registrationCapacity" INTEGER,
    "registrationDeadline" TIMESTAMP(3),
    "registrationNote" TEXT,
    "publicToken" TEXT,

    CONSTRAINT "Event_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CheckinSession" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "opensAt" TIMESTAMP(3) NOT NULL,
    "closesAt" TIMESTAMP(3) NOT NULL,
    "mode" TEXT NOT NULL DEFAULT 'kiosk',
    "requirePickupCode" BOOLEAN NOT NULL DEFAULT true,
    "kioskToken" TEXT NOT NULL,
    "closedAt" TIMESTAMP(3),
    "createdByName" TEXT,

    CONSTRAINT "CheckinSession_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AttendanceRecord" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "personId" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "checkinSessionId" TEXT,
    "status" TEXT NOT NULL DEFAULT 'present',
    "method" TEXT NOT NULL DEFAULT 'roster',
    "checkedInAt" TIMESTAMP(3),
    "checkedOutAt" TIMESTAMP(3),
    "checkedInByName" TEXT,
    "pickupCode" TEXT,
    "roomText" TEXT,
    "firstTime" BOOLEAN NOT NULL DEFAULT false,
    "isVolunteer" BOOLEAN NOT NULL DEFAULT false,
    "notes" TEXT,
    "correctedByName" TEXT,
    "correctedReason" TEXT,
    "clientRef" TEXT,

    CONSTRAINT "AttendanceRecord_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Fund" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "type" TEXT NOT NULL DEFAULT 'general',
    "isSystemFund" BOOLEAN NOT NULL DEFAULT false,
    "isTaxDeductible" BOOLEAN NOT NULL DEFAULT true,
    "glAccountCode" TEXT,
    "revenueAccountId" TEXT,
    "defaultCashAccountId" TEXT,
    "restriction" TEXT NOT NULL DEFAULT 'unrestricted',
    "goalCents" INTEGER,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "Fund_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Donation" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "personId" TEXT,
    "householdId" TEXT,
    "batchId" TEXT,
    "recurringGiftId" TEXT,
    "amountCents" INTEGER NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'NGN',
    "method" TEXT NOT NULL DEFAULT 'card',
    "status" TEXT NOT NULL DEFAULT 'posted',
    "receivedOn" TIMESTAMP(3) NOT NULL,
    "source" TEXT NOT NULL DEFAULT 'admin',
    "externalId" TEXT,
    "feeCents" INTEGER NOT NULL DEFAULT 0,
    "netCents" INTEGER,
    "checkNumber" TEXT,
    "memo" TEXT,
    "isAnonymous" BOOLEAN NOT NULL DEFAULT false,
    "reversalOfId" TEXT,
    "reversalReason" TEXT,
    "idempotencyKey" TEXT,
    "importBatchId" TEXT,
    "verificationStatus" TEXT,
    "verifiedByUsherId" TEXT,
    "verifiedByUsherAt" TIMESTAMP(3),
    "verifiedByAccountantId" TEXT,
    "verifiedByAccountantAt" TIMESTAMP(3),
    "rejectionNote" TEXT,
    "createdByName" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Donation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DonationSplit" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "donationId" TEXT NOT NULL,
    "fundId" TEXT NOT NULL,
    "pledgeId" TEXT,
    "amountCents" INTEGER NOT NULL,

    CONSTRAINT "DonationSplit_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Pledge" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "personId" TEXT NOT NULL,
    "householdId" TEXT,
    "fundId" TEXT NOT NULL,
    "campaign" TEXT NOT NULL,
    "amountCents" INTEGER NOT NULL,
    "frequency" TEXT NOT NULL DEFAULT 'one_time',
    "startsOn" TIMESTAMP(3) NOT NULL,
    "endsOn" TIMESTAMP(3),
    "status" TEXT NOT NULL DEFAULT 'active',
    "notes" TEXT,

    CONSTRAINT "Pledge_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PaymentMethod" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "personId" TEXT NOT NULL,
    "provider" TEXT NOT NULL DEFAULT 'demo',
    "providerMethodId" TEXT NOT NULL,
    "providerCustomerId" TEXT,
    "type" TEXT NOT NULL DEFAULT 'card',
    "brand" TEXT,
    "last4" TEXT,
    "expMonth" INTEGER,
    "expYear" INTEGER,
    "isDefault" BOOLEAN NOT NULL DEFAULT false,
    "status" TEXT NOT NULL DEFAULT 'active',

    CONSTRAINT "PaymentMethod_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "OnlinePayment" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "personId" TEXT NOT NULL,
    "donationId" TEXT,
    "provider" TEXT NOT NULL DEFAULT 'demo',
    "providerIntentId" TEXT NOT NULL,
    "paymentMethodId" TEXT,
    "amountCents" INTEGER NOT NULL,
    "feeCents" INTEGER NOT NULL DEFAULT 0,
    "donorCoveredFee" BOOLEAN NOT NULL DEFAULT false,
    "status" TEXT NOT NULL DEFAULT 'processing',
    "failureReason" TEXT,
    "splitsJson" TEXT NOT NULL DEFAULT '[]',
    "metaJson" TEXT NOT NULL DEFAULT '{}',
    "idempotencyKey" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "settledAt" TIMESTAMP(3),

    CONSTRAINT "OnlinePayment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RecurringGift" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "personId" TEXT NOT NULL,
    "paymentMethodId" TEXT,
    "fundId" TEXT NOT NULL,
    "amountCents" INTEGER NOT NULL,
    "frequency" TEXT NOT NULL DEFAULT 'monthly',
    "anchorDay" INTEGER NOT NULL DEFAULT 1,
    "nextRunAt" TIMESTAMP(3),
    "status" TEXT NOT NULL DEFAULT 'active',
    "failureCount" INTEGER NOT NULL DEFAULT 0,
    "lastFailureAt" TIMESTAMP(3),
    "startedOn" TIMESTAMP(3) NOT NULL,
    "canceledAt" TIMESTAMP(3),

    CONSTRAINT "RecurringGift_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Batch" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "campusId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "kind" TEXT NOT NULL DEFAULT 'offering',
    "serviceDate" TIMESTAMP(3) NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'open',
    "totalCents" INTEGER NOT NULL DEFAULT 0,
    "depositAccount" TEXT,
    "countedByOne" TEXT,
    "countedByTwo" TEXT,
    "postedByName" TEXT,
    "postedAt" TIMESTAMP(3),
    "externalRef" TEXT,
    "verificationStatus" TEXT,
    "serviceName" TEXT,
    "denominationsJson" TEXT,
    "verifiedByUsherId" TEXT,
    "verifiedByUsherAt" TIMESTAMP(3),
    "verifiedByAccountantId" TEXT,
    "verifiedByAccountantAt" TIMESTAMP(3),
    "rejectionNote" TEXT,

    CONSTRAINT "Batch_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "GivingStatement" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "personId" TEXT NOT NULL,
    "householdId" TEXT,
    "taxYear" INTEGER NOT NULL,
    "kind" TEXT NOT NULL DEFAULT 'annual',
    "totalCents" INTEGER NOT NULL DEFAULT 0,
    "status" TEXT NOT NULL DEFAULT 'generated',
    "generatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "sentAt" TIMESTAMP(3),

    CONSTRAINT "GivingStatement_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "GivingCommitment" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "personId" TEXT NOT NULL,
    "commitmentType" TEXT NOT NULL DEFAULT 'tithe_percent',
    "percent" DOUBLE PRECISION,
    "fixedAmountCents" INTEGER,
    "frequency" TEXT,
    "startedOn" TIMESTAMP(3),
    "endedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "GivingCommitment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Message" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "channel" TEXT NOT NULL,
    "subject" TEXT,
    "bodyHtml" TEXT,
    "bodyText" TEXT,
    "fromName" TEXT,
    "fromAddress" TEXT,
    "status" TEXT NOT NULL DEFAULT 'draft',
    "audience" TEXT,
    "scheduledAt" TIMESTAMP(3),
    "sentAt" TIMESTAMP(3),
    "campusId" TEXT,
    "templateKey" TEXT,
    "createdByName" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "deletedAt" TIMESTAMP(3),

    CONSTRAINT "Message_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MessageRecipient" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "messageId" TEXT NOT NULL,
    "personId" TEXT NOT NULL,
    "address" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'queued',
    "channel" TEXT,
    "attempts" TEXT,
    "providerMessageId" TEXT,
    "sentAt" TIMESTAMP(3),
    "deliveredAt" TIMESTAMP(3),
    "errorCode" TEXT,
    "costCents" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "MessageRecipient_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CommunicationPreference" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "personId" TEXT NOT NULL,
    "channel" TEXT NOT NULL,
    "category" TEXT NOT NULL DEFAULT 'operational',
    "optedIn" BOOLEAN NOT NULL DEFAULT true,
    "source" TEXT NOT NULL DEFAULT 'connection_card',
    "wordingVersion" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CommunicationPreference_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "VolunteerRole" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "campusId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "team" TEXT,
    "description" TEXT,
    "requiresBackgroundCheck" BOOLEAN NOT NULL DEFAULT false,
    "minAge" INTEGER,
    "clearanceRequired" TEXT,
    "isActive" BOOLEAN NOT NULL DEFAULT true,

    CONSTRAINT "VolunteerRole_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Assignment" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "volunteerRoleId" TEXT NOT NULL,
    "personId" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "startsAt" TIMESTAMP(3) NOT NULL,
    "endsAt" TIMESTAMP(3),
    "status" TEXT NOT NULL DEFAULT 'asked',
    "responseToken" TEXT NOT NULL,
    "respondedAt" TIMESTAMP(3),
    "respondedVia" TEXT,
    "callTime" TEXT,
    "notes" TEXT,
    "generatedBy" TEXT,
    "swapRequestedWithPersonId" TEXT,
    "swapStatus" TEXT,
    "remindedAt" TIMESTAMP(3),

    CONSTRAINT "Assignment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "BlockoutDate" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "personId" TEXT NOT NULL,
    "startsOn" TIMESTAMP(3) NOT NULL,
    "endsOn" TIMESTAMP(3) NOT NULL,
    "reason" TEXT,

    CONSTRAINT "BlockoutDate_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CareCase" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "personId" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "stage" TEXT NOT NULL DEFAULT 'new',
    "ownerMembershipId" TEXT,
    "ownerName" TEXT,
    "urgency" TEXT NOT NULL DEFAULT 'normal',
    "dueDate" TIMESTAMP(3),
    "confidentialityTier" TEXT NOT NULL DEFAULT 'staff',
    "status" TEXT NOT NULL DEFAULT 'open',
    "closeReason" TEXT,
    "summary" TEXT,
    "openedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "closedAt" TIMESTAMP(3),
    "isSafeguarding" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "CareCase_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CareNote" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "careCaseId" TEXT NOT NULL,
    "authorName" TEXT NOT NULL,
    "authorMembershipId" TEXT,
    "kind" TEXT NOT NULL DEFAULT 'note',
    "body" TEXT NOT NULL,
    "visibility" TEXT NOT NULL DEFAULT 'case_team',
    "occurredAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CareNote_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PrayerRequest" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "personId" TEXT,
    "body" TEXT NOT NULL,
    "audience" TEXT NOT NULL DEFAULT 'staff',
    "status" TEXT NOT NULL DEFAULT 'pending',
    "isAnonymous" BOOLEAN NOT NULL DEFAULT false,
    "expiresAt" TIMESTAMP(3),
    "approvedByName" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PrayerRequest_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Workflow" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "triggerType" TEXT NOT NULL,
    "triggerConfig" TEXT,
    "steps" TEXT,
    "isActive" BOOLEAN NOT NULL DEFAULT false,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdByName" TEXT,

    CONSTRAINT "Workflow_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WorkflowRun" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "workflowId" TEXT NOT NULL,
    "subjectType" TEXT NOT NULL DEFAULT 'person',
    "subjectId" TEXT NOT NULL,
    "subjectName" TEXT,
    "status" TEXT NOT NULL DEFAULT 'completed',
    "currentStep" INTEGER NOT NULL DEFAULT 0,
    "firedReason" TEXT,
    "detail" TEXT,
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finishedAt" TIMESTAMP(3),
    "idempotencyKey" TEXT NOT NULL,

    CONSTRAINT "WorkflowRun_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AuditLog" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "actorMembershipId" TEXT,
    "actorType" TEXT NOT NULL DEFAULT 'user',
    "actorLabel" TEXT,
    "action" TEXT NOT NULL,
    "entityType" TEXT NOT NULL,
    "entityId" TEXT,
    "before" TEXT,
    "after" TEXT,
    "ip" TEXT,
    "userAgent" TEXT,
    "requestId" TEXT,
    "actorPartnerUserId" TEXT,
    "actorSessionId" TEXT,
    "prevHash" TEXT,
    "hash" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AuditLog_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RateLimitHit" (
    "id" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "RateLimitHit_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PartnerLoginThreat" (
    "key" TEXT NOT NULL,
    "fails" TEXT NOT NULL DEFAULT '[]',
    "lockedUntil" TIMESTAMP(3),
    "violations" INTEGER NOT NULL DEFAULT 0,
    "lastLockAt" TIMESTAMP(3),
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PartnerLoginThreat_pkey" PRIMARY KEY ("key")
);

-- CreateTable
CREATE TABLE "ImportJob" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "kind" TEXT NOT NULL DEFAULT 'people',
    "source" TEXT NOT NULL DEFAULT 'csv',
    "fileName" TEXT,
    "rawContent" TEXT,
    "mapping" TEXT,
    "status" TEXT NOT NULL DEFAULT 'staged',
    "stats" TEXT,
    "importBatchId" TEXT,
    "createdByName" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "committedAt" TIMESTAMP(3),
    "rolledBackAt" TIMESTAMP(3),

    CONSTRAINT "ImportJob_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ImportRow" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "jobId" TEXT NOT NULL,
    "rowNumber" INTEGER NOT NULL,
    "rawData" TEXT NOT NULL,
    "normalized" TEXT,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "errorReason" TEXT,
    "action" TEXT,
    "duplicateOfId" TEXT,
    "duplicateScore" INTEGER,
    "createdPersonId" TEXT,
    "mergedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ImportRow_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ImportMappingTemplate" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "mapping" TEXT NOT NULL,
    "source" TEXT NOT NULL DEFAULT 'csv',
    "createdByName" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ImportMappingTemplate_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PersonExportLog" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "userId" TEXT,
    "userName" TEXT NOT NULL,
    "format" TEXT NOT NULL DEFAULT 'csv',
    "filters" TEXT,
    "columns" TEXT,
    "rowCount" INTEGER NOT NULL DEFAULT 0,
    "ip" TEXT,
    "userAgent" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PersonExportLog_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PublicForm" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "fields" TEXT NOT NULL,
    "thankYouMessage" TEXT,
    "requireApproval" BOOLEAN NOT NULL DEFAULT false,
    "createdByName" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PublicForm_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PublicFormSubmission" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "formId" TEXT NOT NULL,
    "payload" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "duplicateOfPersonId" TEXT,
    "convertedPersonId" TEXT,
    "reviewedByName" TEXT,
    "reviewedAt" TIMESTAMP(3),
    "ip" TEXT,
    "userAgent" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PublicFormSubmission_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FileRecord" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "ownerType" TEXT NOT NULL,
    "ownerId" TEXT,
    "kind" TEXT NOT NULL,
    "storageKey" TEXT NOT NULL,
    "contentType" TEXT,
    "byteSize" INTEGER,
    "visibility" TEXT NOT NULL DEFAULT 'staff',
    "uploadedBy" TEXT,
    "deletedAt" TIMESTAMP(3),

    CONSTRAINT "FileRecord_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PartnerUser" (
    "id" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "passwordHash" TEXT NOT NULL,
    "role" TEXT NOT NULL DEFAULT 'owner',
    "status" TEXT NOT NULL DEFAULT 'active',
    "mustChangePassword" BOOLEAN NOT NULL DEFAULT false,
    "lastLoginAt" TIMESTAMP(3),
    "failedAttempts" INTEGER NOT NULL DEFAULT 0,
    "lockedUntil" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PartnerUser_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PartnerSession" (
    "id" TEXT NOT NULL,
    "partnerUserId" TEXT NOT NULL,
    "ip" TEXT,
    "userAgent" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastSeenAt" TIMESTAMP(3),
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "revokedAt" TIMESTAMP(3),

    CONSTRAINT "PartnerSession_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "License" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "plan" TEXT NOT NULL DEFAULT 'growth',
    "seats" INTEGER NOT NULL DEFAULT 250,
    "status" TEXT NOT NULL DEFAULT 'trial',
    "issuedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "notes" TEXT,
    "updatedAt" TIMESTAMP(3),

    CONSTRAINT "License_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "LicenseEvent" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "licenseId" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "before" TEXT,
    "after" TEXT,
    "note" TEXT,
    "actorPartnerUserId" TEXT,
    "actorLabel" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "LicenseEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "IdempotencyRecord" (
    "key" TEXT NOT NULL,
    "endpoint" TEXT NOT NULL,
    "status" INTEGER NOT NULL DEFAULT 200,
    "responseJson" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "IdempotencyRecord_pkey" PRIMARY KEY ("key")
);

-- CreateTable
CREATE TABLE "ChatConversation" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "title" TEXT,
    "groupId" TEXT,
    "directKey" TEXT,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "archivedAt" TIMESTAMP(3),

    CONSTRAINT "ChatConversation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ChatParticipant" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "conversationId" TEXT NOT NULL,
    "personId" TEXT NOT NULL,
    "label" TEXT,
    "lastReadAt" TIMESTAMP(3),
    "joinedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "leftAt" TIMESTAMP(3),

    CONSTRAINT "ChatParticipant_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ChatMessage" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "conversationId" TEXT NOT NULL,
    "senderPersonId" TEXT NOT NULL,
    "senderUserId" TEXT,
    "senderName" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "kind" TEXT NOT NULL DEFAULT 'text',
    "replyToId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "deletedAt" TIMESTAMP(3),

    CONSTRAINT "ChatMessage_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Notification" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "module" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "body" TEXT,
    "entityType" TEXT,
    "entityId" TEXT,
    "linkModule" TEXT,
    "readAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Notification_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Account" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "fundRestriction" TEXT NOT NULL DEFAULT 'unrestricted',
    "functionalClass" TEXT,
    "parentAccountId" TEXT,
    "description" TEXT,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "isActive" BOOLEAN NOT NULL DEFAULT true,

    CONSTRAINT "Account_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "JournalEntry" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "entryDate" TIMESTAMP(3) NOT NULL,
    "memo" TEXT,
    "sourceType" TEXT NOT NULL,
    "sourceId" TEXT,
    "reference" TEXT,
    "createdByName" TEXT,
    "reversedByEntryId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "JournalEntry_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "JournalLine" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "journalEntryId" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "fundId" TEXT,
    "debitCents" INTEGER NOT NULL DEFAULT 0,
    "creditCents" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "JournalLine_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Vendor" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "email" TEXT,
    "phone" TEXT,
    "address" TEXT,
    "taxId" TEXT,
    "bankName" TEXT,
    "accountNumberNuban" TEXT,
    "whtApplicable" BOOLEAN NOT NULL DEFAULT false,
    "defaultExpenseAccountId" TEXT,
    "isActive" BOOLEAN NOT NULL DEFAULT true,

    CONSTRAINT "Vendor_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Bill" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "vendorId" TEXT NOT NULL,
    "billNumber" TEXT,
    "billDate" TIMESTAMP(3) NOT NULL,
    "dueDate" TIMESTAMP(3) NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'unpaid',
    "totalCents" INTEGER NOT NULL,
    "memo" TEXT,
    "createdByName" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Bill_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "BillLine" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "billId" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "fundId" TEXT,
    "description" TEXT,
    "amountCents" INTEGER NOT NULL,

    CONSTRAINT "BillLine_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "BillPayment" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "billId" TEXT NOT NULL,
    "paidOn" TIMESTAMP(3) NOT NULL,
    "method" TEXT NOT NULL DEFAULT 'check',
    "checkNumber" TEXT,
    "amountCents" INTEGER NOT NULL,
    "bankAccountId" TEXT,
    "journalEntryId" TEXT,
    "createdByName" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "BillPayment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "BankAccount" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "accountType" TEXT NOT NULL DEFAULT 'checking',
    "glAccountId" TEXT,
    "bankName" TEXT,
    "accountNumberNuban" TEXT,
    "accountName" TEXT,
    "isActive" BOOLEAN NOT NULL DEFAULT true,

    CONSTRAINT "BankAccount_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "BankTransaction" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "bankAccountId" TEXT NOT NULL,
    "postedDate" TIMESTAMP(3) NOT NULL,
    "description" TEXT,
    "amountCents" INTEGER NOT NULL,
    "matchedJournalEntryId" TEXT,
    "reconciled" BOOLEAN NOT NULL DEFAULT false,
    "importedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "BankTransaction_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Budget" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "fiscalYear" INTEGER NOT NULL,
    "accountId" TEXT NOT NULL,
    "fundId" TEXT,
    "monthlyCentsJson" TEXT NOT NULL DEFAULT '[0,0,0,0,0,0,0,0,0,0,0,0]',

    CONSTRAINT "Budget_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AiConversation" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "membershipId" TEXT,
    "title" TEXT NOT NULL DEFAULT 'New conversation',
    "status" TEXT NOT NULL DEFAULT 'active',
    "contextSummary" TEXT,
    "summarizedUpTo" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "endedAt" TIMESTAMP(3),

    CONSTRAINT "AiConversation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AiMessage" (
    "id" TEXT NOT NULL,
    "conversationId" TEXT NOT NULL,
    "role" TEXT NOT NULL,
    "content" TEXT NOT NULL,
    "toolCalls" TEXT,
    "toolName" TEXT,
    "crisis" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AiMessage_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AiToolAuditLog" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "conversationId" TEXT,
    "userId" TEXT NOT NULL,
    "toolName" TEXT NOT NULL,
    "arguments" TEXT,
    "permissionCheckResult" BOOLEAN NOT NULL,
    "rowsReturned" INTEGER,
    "executedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AiToolAuditLog_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AiCrisisFlag" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "conversationId" TEXT NOT NULL,
    "flaggedPersonId" TEXT,
    "category" TEXT NOT NULL,
    "careCaseId" TEXT,
    "excerpt" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "reviewedBy" TEXT,
    "reviewedAt" TIMESTAMP(3),

    CONSTRAINT "AiCrisisFlag_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ChurchTrustee" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "fullName" TEXT NOT NULL,
    "trusteeRole" TEXT,
    "phone" TEXT,
    "email" TEXT,
    "residentialAddress" TEXT,
    "idType" TEXT,
    "idNumberEnc" TEXT,
    "idDocumentFileId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ChurchTrustee_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SubdomainRegistry" (
    "subdomain" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "reservedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "releasedAt" TIMESTAMP(3),

    CONSTRAINT "SubdomainRegistry_pkey" PRIMARY KEY ("subdomain")
);

-- CreateTable
CREATE TABLE "TenantOnboardingAudit" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "step" TEXT NOT NULL,
    "payloadSnapshot" TEXT,
    "performedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TenantOnboardingAudit_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WhatsAppAccount" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "provider" TEXT NOT NULL DEFAULT 'sandbox',
    "phoneNumberId" TEXT NOT NULL,
    "displayPhoneNumber" TEXT,
    "businessAccountId" TEXT,
    "accessTokenEnc" TEXT,
    "appSecretEnc" TEXT,
    "webhookVerifyToken" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "lastError" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "WhatsAppAccount_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WhatsAppContact" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "personId" TEXT,
    "phoneNumber" TEXT NOT NULL,
    "displayName" TEXT,
    "optedIn" BOOLEAN NOT NULL DEFAULT false,
    "optedInAt" TIMESTAMP(3),
    "optedOutAt" TIMESTAMP(3),
    "onboardState" TEXT,
    "lastInboundAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "WhatsAppContact_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WhatsAppMessage" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "contactId" TEXT NOT NULL,
    "direction" TEXT NOT NULL,
    "messageType" TEXT NOT NULL DEFAULT 'text',
    "content" TEXT,
    "templateName" TEXT,
    "status" TEXT NOT NULL DEFAULT 'queued',
    "waMessageId" TEXT,
    "errorReason" TEXT,
    "metaJson" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "WhatsAppMessage_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WhatsAppTemplate" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "language" TEXT NOT NULL DEFAULT 'en',
    "category" TEXT NOT NULL DEFAULT 'utility',
    "body" TEXT NOT NULL,
    "variablesJson" TEXT,
    "status" TEXT NOT NULL DEFAULT 'draft',
    "statusInfo" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "WhatsAppTemplate_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WhatsAppBroadcast" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "templateId" TEXT,
    "audienceFilterJson" TEXT,
    "scheduledAt" TIMESTAMP(3),
    "status" TEXT NOT NULL DEFAULT 'draft',
    "sentCount" INTEGER NOT NULL DEFAULT 0,
    "failedCount" INTEGER NOT NULL DEFAULT 0,
    "skippedCount" INTEGER NOT NULL DEFAULT 0,
    "createdByMembershipId" TEXT,
    "createdByName" TEXT,
    "sentAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "WhatsAppBroadcast_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WhatsAppFlow" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "triggerType" TEXT NOT NULL DEFAULT 'manual',
    "eventId" TEXT,
    "stepsJson" TEXT NOT NULL,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "WhatsAppFlow_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WhatsAppFlowRun" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "flowId" TEXT NOT NULL,
    "contactId" TEXT NOT NULL,
    "currentStep" INTEGER NOT NULL DEFAULT 0,
    "status" TEXT NOT NULL DEFAULT 'active',
    "contextJson" TEXT,
    "nextStepAt" TIMESTAMP(3),
    "needsHuman" BOOLEAN NOT NULL DEFAULT false,
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastActivityAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completedAt" TIMESTAMP(3),

    CONSTRAINT "WhatsAppFlowRun_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WhatsAppGivingLink" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "personId" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "amountCents" INTEGER,
    "fundCode" TEXT,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "usedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "WhatsAppGivingLink_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PipelineStage" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "mapsToLifecycleStage" TEXT,
    "color" TEXT,
    "stallThresholdDays" INTEGER NOT NULL DEFAULT 14,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PipelineStage_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PersonPipelinePosition" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "personId" TEXT NOT NULL,
    "pipelineStageId" TEXT NOT NULL,
    "enteredStageAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "enteredByName" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PersonPipelinePosition_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FollowUpSequence" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "triggerStageId" TEXT,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "FollowUpSequence_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FollowUpStep" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "sequenceId" TEXT NOT NULL,
    "dayOffset" INTEGER NOT NULL,
    "actionType" TEXT NOT NULL,
    "channel" TEXT,
    "messageTemplate" TEXT,
    "assignToRole" TEXT,
    "moveTargetStageId" TEXT,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "FollowUpStep_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FollowUpTask" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "personId" TEXT NOT NULL,
    "sequenceId" TEXT,
    "stepId" TEXT,
    "title" TEXT,
    "assignedToMembershipId" TEXT,
    "assignedToName" TEXT,
    "dueDate" TIMESTAMP(3) NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "completedAt" TIMESTAMP(3),
    "outcomeNote" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "FollowUpTask_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ConnectionNote" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "personId" TEXT NOT NULL,
    "loggedByMembershipId" TEXT,
    "loggedByName" TEXT,
    "method" TEXT NOT NULL DEFAULT 'call',
    "note" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ConnectionNote_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FollowUpExecution" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "positionId" TEXT NOT NULL,
    "stepId" TEXT NOT NULL,
    "result" TEXT,
    "detail" TEXT,
    "executedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "FollowUpExecution_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SermonSeries" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT,
    "themeTags" TEXT NOT NULL DEFAULT '[]',
    "startDate" TIMESTAMP(3),
    "endDate" TIMESTAMP(3),
    "coverImageUrl" TEXT,
    "createdByMembershipId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SermonSeries_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Sermon" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "seriesId" TEXT,
    "title" TEXT NOT NULL,
    "primaryScriptureRef" TEXT,
    "theme" TEXT,
    "targetDate" TIMESTAMP(3),
    "status" TEXT NOT NULL DEFAULT 'draft',
    "createdByMembershipId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Sermon_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SermonDraft" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "sermonId" TEXT NOT NULL,
    "versionNumber" INTEGER NOT NULL,
    "outlineJson" TEXT,
    "crossRefsJson" TEXT,
    "illustrationsJson" TEXT,
    "generatedBy" TEXT NOT NULL DEFAULT 'ai',
    "editedSections" TEXT NOT NULL DEFAULT '[]',
    "promptInputJson" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SermonDraft_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WorshipSong" (
    "id" TEXT NOT NULL,
    "orgId" TEXT,
    "title" TEXT NOT NULL,
    "artist" TEXT,
    "ccliNumber" TEXT,
    "themeTags" TEXT NOT NULL DEFAULT '[]',
    "moodTags" TEXT NOT NULL DEFAULT '[]',
    "scriptureRefs" TEXT NOT NULL DEFAULT '[]',
    "key" TEXT,
    "tempo" TEXT,
    "lyricsExcerpt" TEXT,
    "isPublicDomain" BOOLEAN NOT NULL DEFAULT false,
    "addedByMembershipId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "WorshipSong_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SermonSongSuggestion" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "sermonId" TEXT NOT NULL,
    "songId" TEXT NOT NULL,
    "matchReason" TEXT NOT NULL DEFAULT '',
    "suggestedBy" TEXT NOT NULL DEFAULT 'ai',
    "orderIndex" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SermonSongSuggestion_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RiskScoringRule" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "signalType" TEXT NOT NULL,
    "thresholdJson" TEXT NOT NULL,
    "weight" INTEGER NOT NULL DEFAULT 1,
    "enabled" BOOLEAN NOT NULL DEFAULT true,

    CONSTRAINT "RiskScoringRule_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MemberRiskFlag" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "personId" TEXT NOT NULL,
    "riskLevel" TEXT NOT NULL,
    "signalsJson" TEXT NOT NULL,
    "computedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "status" TEXT NOT NULL DEFAULT 'new',
    "acknowledgedByMembershipId" TEXT,
    "acknowledgedByName" TEXT,
    "acknowledgedAt" TIMESTAMP(3),
    "resolutionNote" TEXT,
    "resolvedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MemberRiskFlag_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RiskFlagHistory" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "personId" TEXT NOT NULL,
    "flagId" TEXT,
    "riskLevel" TEXT NOT NULL,
    "signalsJson" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "actorMembershipId" TEXT,
    "actorName" TEXT,
    "note" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "RiskFlagHistory_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ServingConfig" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "personId" TEXT NOT NULL,
    "roleIdsJson" TEXT NOT NULL DEFAULT '[]',
    "maxTimesPerMonth" INTEGER NOT NULL DEFAULT 4,
    "minDaysBetweenServes" INTEGER NOT NULL DEFAULT 6,
    "status" TEXT NOT NULL DEFAULT 'active',
    "note" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ServingConfig_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ReportTemplate" (
    "id" TEXT NOT NULL,
    "orgId" TEXT,
    "name" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "sectionsJson" TEXT NOT NULL,
    "createdByMembershipId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "isActive" BOOLEAN NOT NULL DEFAULT true,

    CONSTRAINT "ReportTemplate_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ReportGeneration" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "templateId" TEXT,
    "templateType" TEXT NOT NULL,
    "requestedByMembershipId" TEXT NOT NULL,
    "requestedByName" TEXT NOT NULL,
    "periodStart" TIMESTAMP(3) NOT NULL,
    "periodEnd" TIMESTAMP(3) NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'generating',
    "snapshotJson" TEXT,
    "htmlSnapshot" TEXT,
    "generatedAt" TIMESTAMP(3),

    CONSTRAINT "ReportGeneration_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PaymentVoucher" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "voucherNumber" TEXT NOT NULL,
    "requesterId" TEXT,
    "department" TEXT,
    "payeeName" TEXT NOT NULL,
    "payeeBankName" TEXT,
    "payeeAccountNumber" TEXT,
    "purpose" TEXT,
    "expenseAccountId" TEXT,
    "fundId" TEXT,
    "amountCents" INTEGER NOT NULL,
    "whtRateBps" INTEGER NOT NULL DEFAULT 0,
    "status" TEXT NOT NULL DEFAULT 'draft',
    "approvedById" TEXT,
    "approvedAt" TIMESTAMP(3),
    "confirmedById" TEXT,
    "confirmedAt" TIMESTAMP(3),
    "paidById" TEXT,
    "paidAt" TIMESTAMP(3),
    "bankAccountId" TEXT,
    "paymentMethod" TEXT,
    "paymentRef" TEXT,
    "attachmentUrl" TEXT,
    "journalEntryId" TEXT,
    "rejectionNote" TEXT,
    "createdByName" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PaymentVoucher_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RemittanceDestination" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "tier" TEXT NOT NULL DEFAULT 'national',
    "bankName" TEXT,
    "accountNumberNuban" TEXT,
    "accountName" TEXT,
    "liabilityAccountId" TEXT,
    "expenseAccountId" TEXT,
    "isActive" BOOLEAN NOT NULL DEFAULT true,

    CONSTRAINT "RemittanceDestination_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RemittanceRule" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "destinationId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "sourceType" TEXT NOT NULL DEFAULT 'fund_percentage',
    "fundId" TEXT,
    "percentageBps" INTEGER NOT NULL DEFAULT 0,
    "fixedAmountCents" INTEGER,
    "accrueOnPosting" BOOLEAN NOT NULL DEFAULT false,
    "isActive" BOOLEAN NOT NULL DEFAULT true,

    CONSTRAINT "RemittanceRule_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RemittanceSchedule" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "periodMonth" TEXT NOT NULL,
    "destinationId" TEXT NOT NULL,
    "grossBaseCents" INTEGER NOT NULL DEFAULT 0,
    "calculatedDueCents" INTEGER NOT NULL DEFAULT 0,
    "adjustmentCents" INTEGER NOT NULL DEFAULT 0,
    "adjustmentNote" TEXT,
    "netDueCents" INTEGER NOT NULL DEFAULT 0,
    "paidCents" INTEGER NOT NULL DEFAULT 0,
    "balanceCents" INTEGER NOT NULL DEFAULT 0,
    "status" TEXT NOT NULL DEFAULT 'draft',
    "paymentRef" TEXT,
    "receiptUrl" TEXT,
    "journalEntryId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "RemittanceSchedule_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "OtherReceipt" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "receiptNumber" TEXT NOT NULL,
    "receiptDate" TIMESTAMP(3) NOT NULL,
    "category" TEXT NOT NULL,
    "description" TEXT,
    "amountCents" INTEGER NOT NULL,
    "bankAccountId" TEXT,
    "revenueAccountId" TEXT,
    "paymentMethod" TEXT,
    "paymentRef" TEXT,
    "journalEntryId" TEXT,
    "createdByName" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "OtherReceipt_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CashDeposit" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "depositDate" TIMESTAMP(3) NOT NULL,
    "bankAccountId" TEXT NOT NULL,
    "tellerSlipNumber" TEXT,
    "totalCents" INTEGER NOT NULL,
    "batchIdsJson" TEXT,
    "journalEntryId" TEXT,
    "createdByName" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CashDeposit_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PettyCashDisbursement" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "voucherRef" TEXT,
    "disbursedOn" TIMESTAMP(3) NOT NULL,
    "payeeName" TEXT NOT NULL,
    "purpose" TEXT,
    "expenseAccountId" TEXT,
    "amountCents" INTEGER NOT NULL,
    "journalEntryId" TEXT,
    "createdByName" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PettyCashDisbursement_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PettyCashReplenish" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "replenishedOn" TIMESTAMP(3) NOT NULL,
    "amountCents" INTEGER NOT NULL,
    "fromBankAccountId" TEXT,
    "journalEntryId" TEXT,
    "createdByName" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PettyCashReplenish_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "StipendBatch" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "periodMonth" TEXT NOT NULL,
    "description" TEXT,
    "grossCents" INTEGER NOT NULL DEFAULT 0,
    "deductionsCents" INTEGER NOT NULL DEFAULT 0,
    "netCents" INTEGER NOT NULL DEFAULT 0,
    "bankAccountId" TEXT,
    "status" TEXT NOT NULL DEFAULT 'draft',
    "journalEntryId" TEXT,
    "createdByName" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "StipendBatch_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "StipendLine" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "batchId" TEXT NOT NULL,
    "payeeName" TEXT NOT NULL,
    "roleLabel" TEXT,
    "grossCents" INTEGER NOT NULL DEFAULT 0,
    "payeCents" INTEGER NOT NULL DEFAULT 0,
    "pensionCents" INTEGER NOT NULL DEFAULT 0,
    "netCents" INTEGER NOT NULL DEFAULT 0,
    "bankAccountId" TEXT,
    "paymentRef" TEXT,

    CONSTRAINT "StipendLine_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "StaffPayProfile" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "payeeName" TEXT NOT NULL,
    "roleLabel" TEXT,
    "personId" TEXT,
    "category" TEXT NOT NULL DEFAULT 'payroll',
    "basicCents" INTEGER NOT NULL DEFAULT 0,
    "allowancesCents" INTEGER NOT NULL DEFAULT 0,
    "bonusCents" INTEGER NOT NULL DEFAULT 0,
    "payeCents" INTEGER NOT NULL DEFAULT 0,
    "pensionCents" INTEGER NOT NULL DEFAULT 0,
    "bankName" TEXT,
    "nuban" TEXT,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdByName" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "StaffPayProfile_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PayrollRun" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "periodMonth" TEXT NOT NULL,
    "kind" TEXT NOT NULL DEFAULT 'payroll',
    "description" TEXT,
    "status" TEXT NOT NULL DEFAULT 'draft',
    "grossCents" INTEGER NOT NULL DEFAULT 0,
    "allowancesCents" INTEGER NOT NULL DEFAULT 0,
    "bonusCents" INTEGER NOT NULL DEFAULT 0,
    "payeCents" INTEGER NOT NULL DEFAULT 0,
    "pensionCents" INTEGER NOT NULL DEFAULT 0,
    "netCents" INTEGER NOT NULL DEFAULT 0,
    "bankAccountId" TEXT,
    "submittedById" TEXT,
    "submittedByName" TEXT,
    "submittedAt" TIMESTAMP(3),
    "approvedById" TEXT,
    "approvedByName" TEXT,
    "approvedAt" TIMESTAMP(3),
    "rejectionNote" TEXT,
    "postedByName" TEXT,
    "postedAt" TIMESTAMP(3),
    "journalEntryId" TEXT,
    "createdByName" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PayrollRun_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PayrollLine" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "runId" TEXT NOT NULL,
    "profileId" TEXT,
    "payeeName" TEXT NOT NULL,
    "roleLabel" TEXT,
    "personId" TEXT,
    "basicCents" INTEGER NOT NULL DEFAULT 0,
    "allowancesCents" INTEGER NOT NULL DEFAULT 0,
    "bonusCents" INTEGER NOT NULL DEFAULT 0,
    "payeCents" INTEGER NOT NULL DEFAULT 0,
    "pensionCents" INTEGER NOT NULL DEFAULT 0,
    "netCents" INTEGER NOT NULL DEFAULT 0,
    "bankName" TEXT,
    "nuban" TEXT,
    "paymentRef" TEXT,
    "paidAt" TIMESTAMP(3),

    CONSTRAINT "PayrollLine_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Asset" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "tag" TEXT,
    "name" TEXT NOT NULL,
    "category" TEXT NOT NULL DEFAULT 'equipment',
    "location" TEXT,
    "custodianName" TEXT,
    "condition" TEXT NOT NULL DEFAULT 'good',
    "status" TEXT NOT NULL DEFAULT 'active',
    "serialNumber" TEXT,
    "purchaseCostCents" INTEGER,
    "currentValueCents" INTEGER,
    "acquiredAt" TIMESTAMP(3),
    "notes" TEXT,
    "createdByName" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "disposedAt" TIMESTAMP(3),
    "disposalProceedsCents" INTEGER,
    "disposalBookValueCents" INTEGER,
    "disposedByName" TEXT,
    "disposalNotes" TEXT,

    CONSTRAINT "Asset_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AssetMaintenanceLog" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "assetId" TEXT NOT NULL,
    "servicedOn" TIMESTAMP(3) NOT NULL,
    "description" TEXT NOT NULL,
    "vendorName" TEXT,
    "costCents" INTEGER,
    "performedByName" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AssetMaintenanceLog_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AssetBooking" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "assetId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "purpose" TEXT,
    "requesterId" TEXT,
    "requesterName" TEXT,
    "startAt" TIMESTAMP(3) NOT NULL,
    "endAt" TIMESTAMP(3) NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "decidedById" TEXT,
    "decidedByName" TEXT,
    "decidedAt" TIMESTAMP(3),
    "decisionNote" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AssetBooking_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Folder" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "parentId" TEXT,
    "color" TEXT NOT NULL DEFAULT 'teal',
    "createdById" TEXT,
    "createdByName" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "deletedAt" TIMESTAMP(3),

    CONSTRAINT "Folder_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Document" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT,
    "category" TEXT NOT NULL DEFAULT 'resource',
    "accessLevel" TEXT NOT NULL DEFAULT 'members',
    "status" TEXT NOT NULL DEFAULT 'draft',
    "folderId" TEXT,
    "currentVersion" INTEGER NOT NULL DEFAULT 1,
    "versionCount" INTEGER NOT NULL DEFAULT 1,
    "fileName" TEXT NOT NULL,
    "mimeType" TEXT NOT NULL,
    "byteSize" INTEGER NOT NULL,
    "checksum" TEXT NOT NULL,
    "storageKey" TEXT NOT NULL,
    "scanStatus" TEXT NOT NULL DEFAULT 'pending',
    "ownerId" TEXT,
    "ownerName" TEXT,
    "expiresAt" TIMESTAMP(3),
    "reviewAt" TIMESTAMP(3),
    "legalHold" BOOLEAN NOT NULL DEFAULT false,
    "downloadRestricted" BOOLEAN NOT NULL DEFAULT false,
    "watermark" BOOLEAN NOT NULL DEFAULT false,
    "lockedById" TEXT,
    "lockedByName" TEXT,
    "lockedAt" TIMESTAMP(3),
    "viewCount" INTEGER NOT NULL DEFAULT 0,
    "downloadCount" INTEGER NOT NULL DEFAULT 0,
    "approvedById" TEXT,
    "approvedByName" TEXT,
    "approvedAt" TIMESTAMP(3),
    "workflowNote" TEXT,
    "deletedAt" TIMESTAMP(3),
    "deletedByName" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Document_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DocumentVersion" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "documentId" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "fileName" TEXT NOT NULL,
    "mimeType" TEXT NOT NULL,
    "byteSize" INTEGER NOT NULL,
    "checksum" TEXT NOT NULL,
    "storageKey" TEXT NOT NULL,
    "changelog" TEXT,
    "scanStatus" TEXT NOT NULL DEFAULT 'pending',
    "uploadedById" TEXT,
    "uploadedByName" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "DocumentVersion_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DocumentTag" (
    "documentId" TEXT NOT NULL,
    "tagId" TEXT NOT NULL,

    CONSTRAINT "DocumentTag_pkey" PRIMARY KEY ("documentId","tagId")
);

-- CreateTable
CREATE TABLE "DocumentAcl" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "documentId" TEXT NOT NULL,
    "subjectType" TEXT NOT NULL,
    "subjectId" TEXT NOT NULL,
    "subjectLabel" TEXT NOT NULL,
    "level" TEXT NOT NULL,
    "createdByName" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "DocumentAcl_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ShareLink" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "documentId" TEXT NOT NULL,
    "token" TEXT NOT NULL,
    "passwordHash" TEXT,
    "expiresAt" TIMESTAMP(3),
    "maxDownloads" INTEGER,
    "downloadCount" INTEGER NOT NULL DEFAULT 0,
    "revokedAt" TIMESTAMP(3),
    "createdById" TEXT,
    "createdByName" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ShareLink_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DocumentComment" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "documentId" TEXT NOT NULL,
    "authorId" TEXT,
    "authorName" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "mentions" TEXT,
    "deletedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "DocumentComment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DocumentFavorite" (
    "documentId" TEXT NOT NULL,
    "membershipId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "DocumentFavorite_pkey" PRIMARY KEY ("documentId","membershipId")
);

-- CreateTable
CREATE TABLE "DocumentView" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "documentId" TEXT NOT NULL,
    "membershipId" TEXT NOT NULL,
    "viewedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "DocumentView_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DocumentSettings" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "allowedMimes" TEXT NOT NULL DEFAULT '["application/pdf","image/png","image/jpeg","image/webp","text/plain","text/csv","application/vnd.openxmlformats-officedocument.wordprocessingml.document","application/vnd.openxmlformats-officedocument.spreadsheetml.sheet","application/vnd.openxmlformats-officedocument.presentationml.presentation","application/msword","application/vnd.ms-excel","application/vnd.ms-powerpoint"]',
    "maxSizeMb" INTEGER NOT NULL DEFAULT 25,
    "staffMaxSizeMb" INTEGER NOT NULL DEFAULT 100,
    "quotaMb" INTEGER NOT NULL DEFAULT 2048,
    "retentionDays" INTEGER,
    "defaultAccessLevel" TEXT NOT NULL DEFAULT 'members',
    "requireApproval" BOOLEAN NOT NULL DEFAULT true,
    "watermarkedByDefault" BOOLEAN NOT NULL DEFAULT false,
    "virusScanEnabled" BOOLEAN NOT NULL DEFAULT true,
    "updatedById" TEXT,
    "updatedByName" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "DocumentSettings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EventTicketType" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "priceCents" INTEGER NOT NULL DEFAULT 0,
    "currency" TEXT NOT NULL DEFAULT 'NGN',
    "capacity" INTEGER,
    "soldCount" INTEGER NOT NULL DEFAULT 0,
    "maxPerOrder" INTEGER NOT NULL DEFAULT 2,
    "salesEndAt" TIMESTAMP(3),
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "EventTicketType_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EventRegistration" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "ticketTypeId" TEXT,
    "personId" TEXT,
    "guestName" TEXT,
    "guestEmail" TEXT,
    "guestPhone" TEXT,
    "quantity" INTEGER NOT NULL DEFAULT 1,
    "status" TEXT NOT NULL DEFAULT 'confirmed',
    "amountDueCents" INTEGER NOT NULL DEFAULT 0,
    "amountPaidCents" INTEGER NOT NULL DEFAULT 0,
    "paymentMethod" TEXT,
    "paymentRef" TEXT,
    "paidAt" TIMESTAMP(3),
    "qrToken" TEXT NOT NULL,
    "checkedInAt" TIMESTAMP(3),
    "checkedInSeats" INTEGER NOT NULL DEFAULT 0,
    "checkedInBy" TEXT,
    "notes" TEXT,
    "source" TEXT NOT NULL DEFAULT 'admin',
    "createdByName" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "EventRegistration_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EventProgramItem" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "speaker" TEXT,
    "startsAt" TIMESTAMP(3) NOT NULL,
    "endsAt" TIMESTAMP(3) NOT NULL,
    "roomText" TEXT,
    "notes" TEXT,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "EventProgramItem_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ServerSetting" (
    "key" TEXT NOT NULL,
    "value" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ServerSetting_pkey" PRIMARY KEY ("key")
);

-- CreateTable
CREATE TABLE "PushSubscription" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "endpoint" TEXT NOT NULL,
    "p256dh" TEXT NOT NULL,
    "auth" TEXT NOT NULL,
    "userAgent" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastErrorAt" TIMESTAMP(3),

    CONSTRAINT "PushSubscription_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SmsCreditLedger" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "delta" INTEGER NOT NULL,
    "reason" TEXT NOT NULL,
    "refType" TEXT,
    "refId" TEXT,
    "balanceAfter" INTEGER NOT NULL,
    "createdById" TEXT,
    "createdByName" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SmsCreditLedger_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Meeting" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "createdByMembershipId" TEXT,
    "title" TEXT NOT NULL,
    "description" TEXT,
    "agenda" TEXT,
    "category" TEXT NOT NULL DEFAULT 'department',
    "accessType" TEXT NOT NULL DEFAULT 'private',
    "groupId" TEXT,
    "scheduledAt" TIMESTAMP(3) NOT NULL,
    "durationMins" INTEGER NOT NULL DEFAULT 30,
    "status" TEXT NOT NULL DEFAULT 'scheduled',
    "waitingRoom" BOOLEAN NOT NULL DEFAULT false,
    "password" TEXT,
    "recordingEnabled" BOOLEAN NOT NULL DEFAULT false,
    "guestAccess" BOOLEAN NOT NULL DEFAULT false,
    "recurrence" TEXT,
    "endedAt" TIMESTAMP(3),
    "createdByName" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Meeting_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MeetingParticipant" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "meetingId" TEXT NOT NULL,
    "personId" TEXT,
    "userId" TEXT,
    "email" TEXT,
    "name" TEXT,
    "role" TEXT NOT NULL DEFAULT 'participant',
    "status" TEXT NOT NULL DEFAULT 'invited',
    "joinedAt" TIMESTAMP(3),
    "leftAt" TIMESTAMP(3),

    CONSTRAINT "MeetingParticipant_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MeetingChatMessage" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "meetingId" TEXT NOT NULL,
    "senderUserId" TEXT,
    "senderName" TEXT NOT NULL,
    "kind" TEXT NOT NULL DEFAULT 'chat',
    "body" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MeetingChatMessage_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MeetingRecording" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "meetingId" TEXT NOT NULL,
    "startedAt" TIMESTAMP(3) NOT NULL,
    "endedAt" TIMESTAMP(3),
    "status" TEXT NOT NULL DEFAULT 'unavailable',
    "fileUrl" TEXT,
    "fileRecordId" TEXT,

    CONSTRAINT "MeetingRecording_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "BackupRecord" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "kind" TEXT NOT NULL DEFAULT 'manual',
    "format" TEXT NOT NULL DEFAULT 'json',
    "sizeBytes" INTEGER NOT NULL DEFAULT 0,
    "path" TEXT NOT NULL,
    "tableCounts" TEXT,
    "createdById" TEXT,
    "createdByName" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "BackupRecord_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Organization_slug_key" ON "Organization"("slug");

-- CreateIndex
CREATE UNIQUE INDEX "Organization_customDomain_key" ON "Organization"("customDomain");

-- CreateIndex
CREATE INDEX "Campus_orgId_idx" ON "Campus"("orgId");

-- CreateIndex
CREATE UNIQUE INDEX "User_email_key" ON "User"("email");

-- CreateIndex
CREATE INDEX "AuthToken_tokenHash_purpose_idx" ON "AuthToken"("tokenHash", "purpose");

-- CreateIndex
CREATE INDEX "AuthToken_userId_purpose_idx" ON "AuthToken"("userId", "purpose");

-- CreateIndex
CREATE INDEX "Membership_orgId_idx" ON "Membership"("orgId");

-- CreateIndex
CREATE INDEX "Membership_personId_idx" ON "Membership"("personId");

-- CreateIndex
CREATE UNIQUE INDEX "Membership_orgId_userId_key" ON "Membership"("orgId", "userId");

-- CreateIndex
CREATE INDEX "Session_userId_idx" ON "Session"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "Role_orgId_key_key" ON "Role"("orgId", "key");

-- CreateIndex
CREATE INDEX "RoleAssignment_orgId_membershipId_idx" ON "RoleAssignment"("orgId", "membershipId");

-- CreateIndex
CREATE INDEX "Person_orgId_idx" ON "Person"("orgId");

-- CreateIndex
CREATE INDEX "Person_orgId_lastName_idx" ON "Person"("orgId", "lastName");

-- CreateIndex
CREATE INDEX "Person_orgId_email_idx" ON "Person"("orgId", "email");

-- CreateIndex
CREATE INDEX "Person_orgId_phone_idx" ON "Person"("orgId", "phone");

-- CreateIndex
CREATE INDEX "Person_orgId_firstName_idx" ON "Person"("orgId", "firstName");

-- CreateIndex
CREATE INDEX "Person_orgId_preferredName_idx" ON "Person"("orgId", "preferredName");

-- CreateIndex
CREATE INDEX "Person_orgId_phoneE164_idx" ON "Person"("orgId", "phoneE164");

-- CreateIndex
CREATE INDEX "Person_orgId_lifecycleStage_status_idx" ON "Person"("orgId", "lifecycleStage", "status");

-- CreateIndex
CREATE INDEX "Person_orgId_lastAttendedAt_idx" ON "Person"("orgId", "lastAttendedAt");

-- CreateIndex
CREATE INDEX "Household_orgId_idx" ON "Household"("orgId");

-- CreateIndex
CREATE UNIQUE INDEX "HouseholdMember_householdId_personId_key" ON "HouseholdMember"("householdId", "personId");

-- CreateIndex
CREATE INDEX "PersonRelationship_orgId_fromPersonId_idx" ON "PersonRelationship"("orgId", "fromPersonId");

-- CreateIndex
CREATE INDEX "PersonRelationship_orgId_toPersonId_idx" ON "PersonRelationship"("orgId", "toPersonId");

-- CreateIndex
CREATE UNIQUE INDEX "CustomFieldDefinition_orgId_entity_key_key" ON "CustomFieldDefinition"("orgId", "entity", "key");

-- CreateIndex
CREATE INDEX "StageHistory_orgId_personId_idx" ON "StageHistory"("orgId", "personId");

-- CreateIndex
CREATE INDEX "PersonMilestone_orgId_personId_idx" ON "PersonMilestone"("orgId", "personId");

-- CreateIndex
CREATE INDEX "PersonNote_orgId_personId_idx" ON "PersonNote"("orgId", "personId");

-- CreateIndex
CREATE INDEX "PersonNote_orgId_authorId_idx" ON "PersonNote"("orgId", "authorId");

-- CreateIndex
CREATE INDEX "PersonConsent_orgId_personId_idx" ON "PersonConsent"("orgId", "personId");

-- CreateIndex
CREATE UNIQUE INDEX "Tag_orgId_name_key" ON "Tag"("orgId", "name");

-- CreateIndex
CREATE INDEX "SavedView_orgId_scope_idx" ON "SavedView"("orgId", "scope");

-- CreateIndex
CREATE INDEX "SavedView_orgId_ownerId_idx" ON "SavedView"("orgId", "ownerId");

-- CreateIndex
CREATE INDEX "Group_orgId_idx" ON "Group"("orgId");

-- CreateIndex
CREATE INDEX "GroupMember_orgId_idx" ON "GroupMember"("orgId");

-- CreateIndex
CREATE UNIQUE INDEX "GroupMember_groupId_personId_key" ON "GroupMember"("groupId", "personId");

-- CreateIndex
CREATE INDEX "JoinRequest_orgId_idx" ON "JoinRequest"("orgId");

-- CreateIndex
CREATE INDEX "Service_orgId_idx" ON "Service"("orgId");

-- CreateIndex
CREATE UNIQUE INDEX "Event_publicToken_key" ON "Event"("publicToken");

-- CreateIndex
CREATE INDEX "Event_orgId_startsAt_idx" ON "Event"("orgId", "startsAt");

-- CreateIndex
CREATE UNIQUE INDEX "Event_orgId_name_startsAt_key" ON "Event"("orgId", "name", "startsAt");

-- CreateIndex
CREATE UNIQUE INDEX "CheckinSession_kioskToken_key" ON "CheckinSession"("kioskToken");

-- CreateIndex
CREATE INDEX "CheckinSession_orgId_idx" ON "CheckinSession"("orgId");

-- CreateIndex
CREATE INDEX "AttendanceRecord_orgId_eventId_idx" ON "AttendanceRecord"("orgId", "eventId");

-- CreateIndex
CREATE UNIQUE INDEX "AttendanceRecord_personId_eventId_key" ON "AttendanceRecord"("personId", "eventId");

-- CreateIndex
CREATE UNIQUE INDEX "AttendanceRecord_orgId_clientRef_key" ON "AttendanceRecord"("orgId", "clientRef");

-- CreateIndex
CREATE INDEX "Fund_orgId_idx" ON "Fund"("orgId");

-- CreateIndex
CREATE UNIQUE INDEX "Donation_reversalOfId_key" ON "Donation"("reversalOfId");

-- CreateIndex
CREATE UNIQUE INDEX "Donation_idempotencyKey_key" ON "Donation"("idempotencyKey");

-- CreateIndex
CREATE INDEX "Donation_orgId_receivedOn_idx" ON "Donation"("orgId", "receivedOn");

-- CreateIndex
CREATE INDEX "Donation_orgId_personId_idx" ON "Donation"("orgId", "personId");

-- CreateIndex
CREATE INDEX "Donation_orgId_batchId_idx" ON "Donation"("orgId", "batchId");

-- CreateIndex
CREATE INDEX "DonationSplit_orgId_idx" ON "DonationSplit"("orgId");

-- CreateIndex
CREATE INDEX "Pledge_orgId_idx" ON "Pledge"("orgId");

-- CreateIndex
CREATE INDEX "PaymentMethod_orgId_personId_idx" ON "PaymentMethod"("orgId", "personId");

-- CreateIndex
CREATE UNIQUE INDEX "OnlinePayment_providerIntentId_key" ON "OnlinePayment"("providerIntentId");

-- CreateIndex
CREATE UNIQUE INDEX "OnlinePayment_idempotencyKey_key" ON "OnlinePayment"("idempotencyKey");

-- CreateIndex
CREATE INDEX "OnlinePayment_orgId_personId_idx" ON "OnlinePayment"("orgId", "personId");

-- CreateIndex
CREATE INDEX "RecurringGift_orgId_idx" ON "RecurringGift"("orgId");

-- CreateIndex
CREATE INDEX "Batch_orgId_idx" ON "Batch"("orgId");

-- CreateIndex
CREATE INDEX "GivingStatement_orgId_idx" ON "GivingStatement"("orgId");

-- CreateIndex
CREATE UNIQUE INDEX "GivingStatement_orgId_personId_taxYear_kind_key" ON "GivingStatement"("orgId", "personId", "taxYear", "kind");

-- CreateIndex
CREATE INDEX "GivingCommitment_orgId_personId_idx" ON "GivingCommitment"("orgId", "personId");

-- CreateIndex
CREATE INDEX "Message_orgId_idx" ON "Message"("orgId");

-- CreateIndex
CREATE INDEX "MessageRecipient_orgId_messageId_idx" ON "MessageRecipient"("orgId", "messageId");

-- CreateIndex
CREATE INDEX "CommunicationPreference_orgId_idx" ON "CommunicationPreference"("orgId");

-- CreateIndex
CREATE UNIQUE INDEX "CommunicationPreference_personId_channel_category_key" ON "CommunicationPreference"("personId", "channel", "category");

-- CreateIndex
CREATE INDEX "VolunteerRole_orgId_idx" ON "VolunteerRole"("orgId");

-- CreateIndex
CREATE UNIQUE INDEX "Assignment_responseToken_key" ON "Assignment"("responseToken");

-- CreateIndex
CREATE INDEX "Assignment_orgId_eventId_idx" ON "Assignment"("orgId", "eventId");

-- CreateIndex
CREATE UNIQUE INDEX "Assignment_eventId_volunteerRoleId_personId_key" ON "Assignment"("eventId", "volunteerRoleId", "personId");

-- CreateIndex
CREATE INDEX "BlockoutDate_orgId_idx" ON "BlockoutDate"("orgId");

-- CreateIndex
CREATE INDEX "CareCase_orgId_status_idx" ON "CareCase"("orgId", "status");

-- CreateIndex
CREATE INDEX "CareNote_orgId_careCaseId_idx" ON "CareNote"("orgId", "careCaseId");

-- CreateIndex
CREATE INDEX "PrayerRequest_orgId_idx" ON "PrayerRequest"("orgId");

-- CreateIndex
CREATE UNIQUE INDEX "Workflow_orgId_triggerType_key" ON "Workflow"("orgId", "triggerType");

-- CreateIndex
CREATE UNIQUE INDEX "WorkflowRun_idempotencyKey_key" ON "WorkflowRun"("idempotencyKey");

-- CreateIndex
CREATE INDEX "WorkflowRun_orgId_workflowId_idx" ON "WorkflowRun"("orgId", "workflowId");

-- CreateIndex
CREATE INDEX "AuditLog_orgId_createdAt_idx" ON "AuditLog"("orgId", "createdAt");

-- CreateIndex
CREATE INDEX "RateLimitHit_key_createdAt_idx" ON "RateLimitHit"("key", "createdAt");

-- CreateIndex
CREATE INDEX "RateLimitHit_createdAt_idx" ON "RateLimitHit"("createdAt");

-- CreateIndex
CREATE INDEX "ImportJob_orgId_idx" ON "ImportJob"("orgId");

-- CreateIndex
CREATE INDEX "ImportJob_orgId_importBatchId_idx" ON "ImportJob"("orgId", "importBatchId");

-- CreateIndex
CREATE INDEX "ImportRow_orgId_jobId_idx" ON "ImportRow"("orgId", "jobId");

-- CreateIndex
CREATE INDEX "ImportRow_orgId_status_idx" ON "ImportRow"("orgId", "status");

-- CreateIndex
CREATE INDEX "ImportMappingTemplate_orgId_idx" ON "ImportMappingTemplate"("orgId");

-- CreateIndex
CREATE INDEX "PersonExportLog_orgId_idx" ON "PersonExportLog"("orgId");

-- CreateIndex
CREATE INDEX "PersonExportLog_orgId_createdAt_idx" ON "PersonExportLog"("orgId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "PublicForm_slug_key" ON "PublicForm"("slug");

-- CreateIndex
CREATE INDEX "PublicForm_orgId_idx" ON "PublicForm"("orgId");

-- CreateIndex
CREATE INDEX "PublicFormSubmission_orgId_formId_idx" ON "PublicFormSubmission"("orgId", "formId");

-- CreateIndex
CREATE INDEX "PublicFormSubmission_orgId_status_idx" ON "PublicFormSubmission"("orgId", "status");

-- CreateIndex
CREATE INDEX "FileRecord_orgId_idx" ON "FileRecord"("orgId");

-- CreateIndex
CREATE UNIQUE INDEX "PartnerUser_email_key" ON "PartnerUser"("email");

-- CreateIndex
CREATE INDEX "PartnerSession_partnerUserId_idx" ON "PartnerSession"("partnerUserId");

-- CreateIndex
CREATE UNIQUE INDEX "License_orgId_key" ON "License"("orgId");

-- CreateIndex
CREATE UNIQUE INDEX "License_key_key" ON "License"("key");

-- CreateIndex
CREATE INDEX "License_status_idx" ON "License"("status");

-- CreateIndex
CREATE INDEX "LicenseEvent_licenseId_idx" ON "LicenseEvent"("licenseId");

-- CreateIndex
CREATE INDEX "LicenseEvent_orgId_idx" ON "LicenseEvent"("orgId");

-- CreateIndex
CREATE INDEX "IdempotencyRecord_expiresAt_idx" ON "IdempotencyRecord"("expiresAt");

-- CreateIndex
CREATE UNIQUE INDEX "ChatConversation_directKey_key" ON "ChatConversation"("directKey");

-- CreateIndex
CREATE INDEX "ChatConversation_orgId_type_idx" ON "ChatConversation"("orgId", "type");

-- CreateIndex
CREATE INDEX "ChatConversation_orgId_updatedAt_idx" ON "ChatConversation"("orgId", "updatedAt");

-- CreateIndex
CREATE UNIQUE INDEX "ChatConversation_orgId_groupId_key" ON "ChatConversation"("orgId", "groupId");

-- CreateIndex
CREATE INDEX "ChatParticipant_orgId_personId_idx" ON "ChatParticipant"("orgId", "personId");

-- CreateIndex
CREATE UNIQUE INDEX "ChatParticipant_conversationId_personId_key" ON "ChatParticipant"("conversationId", "personId");

-- CreateIndex
CREATE INDEX "ChatMessage_orgId_conversationId_createdAt_idx" ON "ChatMessage"("orgId", "conversationId", "createdAt");

-- CreateIndex
CREATE INDEX "Notification_orgId_userId_readAt_createdAt_idx" ON "Notification"("orgId", "userId", "readAt", "createdAt");

-- CreateIndex
CREATE INDEX "Notification_userId_entityType_entityId_idx" ON "Notification"("userId", "entityType", "entityId");

-- CreateIndex
CREATE INDEX "Account_orgId_idx" ON "Account"("orgId");

-- CreateIndex
CREATE UNIQUE INDEX "Account_orgId_code_key" ON "Account"("orgId", "code");

-- CreateIndex
CREATE UNIQUE INDEX "JournalEntry_reversedByEntryId_key" ON "JournalEntry"("reversedByEntryId");

-- CreateIndex
CREATE INDEX "JournalEntry_orgId_entryDate_idx" ON "JournalEntry"("orgId", "entryDate");

-- CreateIndex
CREATE UNIQUE INDEX "JournalEntry_orgId_sourceType_sourceId_key" ON "JournalEntry"("orgId", "sourceType", "sourceId");

-- CreateIndex
CREATE UNIQUE INDEX "JournalEntry_orgId_reference_key" ON "JournalEntry"("orgId", "reference");

-- CreateIndex
CREATE INDEX "JournalLine_journalEntryId_idx" ON "JournalLine"("journalEntryId");

-- CreateIndex
CREATE INDEX "JournalLine_orgId_accountId_idx" ON "JournalLine"("orgId", "accountId");

-- CreateIndex
CREATE INDEX "Vendor_orgId_idx" ON "Vendor"("orgId");

-- CreateIndex
CREATE INDEX "Bill_orgId_status_idx" ON "Bill"("orgId", "status");

-- CreateIndex
CREATE INDEX "BillLine_billId_idx" ON "BillLine"("billId");

-- CreateIndex
CREATE INDEX "BillPayment_billId_idx" ON "BillPayment"("billId");

-- CreateIndex
CREATE INDEX "BankAccount_orgId_idx" ON "BankAccount"("orgId");

-- CreateIndex
CREATE INDEX "BankTransaction_orgId_idx" ON "BankTransaction"("orgId");

-- CreateIndex
CREATE UNIQUE INDEX "BankTransaction_bankAccountId_postedDate_description_amount_key" ON "BankTransaction"("bankAccountId", "postedDate", "description", "amountCents");

-- CreateIndex
CREATE INDEX "Budget_orgId_idx" ON "Budget"("orgId");

-- CreateIndex
CREATE UNIQUE INDEX "Budget_orgId_fiscalYear_accountId_fundId_key" ON "Budget"("orgId", "fiscalYear", "accountId", "fundId");

-- CreateIndex
CREATE INDEX "AiConversation_userId_orgId_status_idx" ON "AiConversation"("userId", "orgId", "status");

-- CreateIndex
CREATE INDEX "AiConversation_orgId_idx" ON "AiConversation"("orgId");

-- CreateIndex
CREATE INDEX "AiMessage_conversationId_createdAt_idx" ON "AiMessage"("conversationId", "createdAt");

-- CreateIndex
CREATE INDEX "AiToolAuditLog_orgId_executedAt_idx" ON "AiToolAuditLog"("orgId", "executedAt");

-- CreateIndex
CREATE INDEX "AiToolAuditLog_userId_idx" ON "AiToolAuditLog"("userId");

-- CreateIndex
CREATE INDEX "AiToolAuditLog_conversationId_idx" ON "AiToolAuditLog"("conversationId");

-- CreateIndex
CREATE INDEX "AiCrisisFlag_orgId_reviewedAt_idx" ON "AiCrisisFlag"("orgId", "reviewedAt");

-- CreateIndex
CREATE INDEX "AiCrisisFlag_conversationId_idx" ON "AiCrisisFlag"("conversationId");

-- CreateIndex
CREATE INDEX "ChurchTrustee_orgId_idx" ON "ChurchTrustee"("orgId");

-- CreateIndex
CREATE UNIQUE INDEX "SubdomainRegistry_orgId_key" ON "SubdomainRegistry"("orgId");

-- CreateIndex
CREATE INDEX "SubdomainRegistry_orgId_idx" ON "SubdomainRegistry"("orgId");

-- CreateIndex
CREATE INDEX "TenantOnboardingAudit_orgId_performedAt_idx" ON "TenantOnboardingAudit"("orgId", "performedAt");

-- CreateIndex
CREATE UNIQUE INDEX "WhatsAppAccount_phoneNumberId_key" ON "WhatsAppAccount"("phoneNumberId");

-- CreateIndex
CREATE INDEX "WhatsAppAccount_orgId_idx" ON "WhatsAppAccount"("orgId");

-- CreateIndex
CREATE INDEX "WhatsAppContact_orgId_idx" ON "WhatsAppContact"("orgId");

-- CreateIndex
CREATE UNIQUE INDEX "WhatsAppContact_orgId_phoneNumber_key" ON "WhatsAppContact"("orgId", "phoneNumber");

-- CreateIndex
CREATE INDEX "WhatsAppMessage_orgId_contactId_createdAt_idx" ON "WhatsAppMessage"("orgId", "contactId", "createdAt");

-- CreateIndex
CREATE INDEX "WhatsAppMessage_orgId_createdAt_idx" ON "WhatsAppMessage"("orgId", "createdAt");

-- CreateIndex
CREATE INDEX "WhatsAppTemplate_orgId_idx" ON "WhatsAppTemplate"("orgId");

-- CreateIndex
CREATE UNIQUE INDEX "WhatsAppTemplate_orgId_name_key" ON "WhatsAppTemplate"("orgId", "name");

-- CreateIndex
CREATE INDEX "WhatsAppBroadcast_orgId_idx" ON "WhatsAppBroadcast"("orgId");

-- CreateIndex
CREATE INDEX "WhatsAppFlow_orgId_idx" ON "WhatsAppFlow"("orgId");

-- CreateIndex
CREATE INDEX "WhatsAppFlowRun_orgId_status_idx" ON "WhatsAppFlowRun"("orgId", "status");

-- CreateIndex
CREATE INDEX "WhatsAppFlowRun_contactId_status_idx" ON "WhatsAppFlowRun"("contactId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "WhatsAppGivingLink_tokenHash_key" ON "WhatsAppGivingLink"("tokenHash");

-- CreateIndex
CREATE INDEX "WhatsAppGivingLink_orgId_idx" ON "WhatsAppGivingLink"("orgId");

-- CreateIndex
CREATE INDEX "PipelineStage_orgId_sortOrder_idx" ON "PipelineStage"("orgId", "sortOrder");

-- CreateIndex
CREATE UNIQUE INDEX "PersonPipelinePosition_personId_key" ON "PersonPipelinePosition"("personId");

-- CreateIndex
CREATE INDEX "PersonPipelinePosition_orgId_pipelineStageId_idx" ON "PersonPipelinePosition"("orgId", "pipelineStageId");

-- CreateIndex
CREATE INDEX "FollowUpSequence_orgId_idx" ON "FollowUpSequence"("orgId");

-- CreateIndex
CREATE INDEX "FollowUpStep_sequenceId_dayOffset_idx" ON "FollowUpStep"("sequenceId", "dayOffset");

-- CreateIndex
CREATE INDEX "FollowUpTask_orgId_status_dueDate_idx" ON "FollowUpTask"("orgId", "status", "dueDate");

-- CreateIndex
CREATE INDEX "FollowUpTask_orgId_assignedToMembershipId_status_idx" ON "FollowUpTask"("orgId", "assignedToMembershipId", "status");

-- CreateIndex
CREATE INDEX "ConnectionNote_orgId_personId_createdAt_idx" ON "ConnectionNote"("orgId", "personId", "createdAt");

-- CreateIndex
CREATE INDEX "FollowUpExecution_orgId_executedAt_idx" ON "FollowUpExecution"("orgId", "executedAt");

-- CreateIndex
CREATE UNIQUE INDEX "FollowUpExecution_positionId_stepId_key" ON "FollowUpExecution"("positionId", "stepId");

-- CreateIndex
CREATE INDEX "SermonSeries_orgId_idx" ON "SermonSeries"("orgId");

-- CreateIndex
CREATE INDEX "Sermon_orgId_targetDate_idx" ON "Sermon"("orgId", "targetDate");

-- CreateIndex
CREATE INDEX "Sermon_orgId_seriesId_idx" ON "Sermon"("orgId", "seriesId");

-- CreateIndex
CREATE INDEX "SermonDraft_orgId_idx" ON "SermonDraft"("orgId");

-- CreateIndex
CREATE UNIQUE INDEX "SermonDraft_sermonId_versionNumber_key" ON "SermonDraft"("sermonId", "versionNumber");

-- CreateIndex
CREATE INDEX "WorshipSong_orgId_idx" ON "WorshipSong"("orgId");

-- CreateIndex
CREATE INDEX "SermonSongSuggestion_orgId_sermonId_idx" ON "SermonSongSuggestion"("orgId", "sermonId");

-- CreateIndex
CREATE UNIQUE INDEX "SermonSongSuggestion_sermonId_songId_key" ON "SermonSongSuggestion"("sermonId", "songId");

-- CreateIndex
CREATE UNIQUE INDEX "RiskScoringRule_orgId_signalType_key" ON "RiskScoringRule"("orgId", "signalType");

-- CreateIndex
CREATE INDEX "MemberRiskFlag_orgId_status_riskLevel_idx" ON "MemberRiskFlag"("orgId", "status", "riskLevel");

-- CreateIndex
CREATE INDEX "MemberRiskFlag_orgId_personId_idx" ON "MemberRiskFlag"("orgId", "personId");

-- CreateIndex
CREATE UNIQUE INDEX "MemberRiskFlag_orgId_personId_key" ON "MemberRiskFlag"("orgId", "personId");

-- CreateIndex
CREATE INDEX "RiskFlagHistory_orgId_personId_createdAt_idx" ON "RiskFlagHistory"("orgId", "personId", "createdAt");

-- CreateIndex
CREATE INDEX "ServingConfig_orgId_status_idx" ON "ServingConfig"("orgId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "ServingConfig_orgId_personId_key" ON "ServingConfig"("orgId", "personId");

-- CreateIndex
CREATE INDEX "ReportTemplate_orgId_idx" ON "ReportTemplate"("orgId");

-- CreateIndex
CREATE INDEX "ReportGeneration_orgId_generatedAt_idx" ON "ReportGeneration"("orgId", "generatedAt");

-- CreateIndex
CREATE INDEX "PaymentVoucher_orgId_status_idx" ON "PaymentVoucher"("orgId", "status");

-- CreateIndex
CREATE INDEX "PaymentVoucher_orgId_idx" ON "PaymentVoucher"("orgId");

-- CreateIndex
CREATE UNIQUE INDEX "PaymentVoucher_orgId_voucherNumber_key" ON "PaymentVoucher"("orgId", "voucherNumber");

-- CreateIndex
CREATE INDEX "RemittanceDestination_orgId_idx" ON "RemittanceDestination"("orgId");

-- CreateIndex
CREATE INDEX "RemittanceRule_orgId_idx" ON "RemittanceRule"("orgId");

-- CreateIndex
CREATE INDEX "RemittanceRule_orgId_destinationId_idx" ON "RemittanceRule"("orgId", "destinationId");

-- CreateIndex
CREATE INDEX "RemittanceSchedule_orgId_idx" ON "RemittanceSchedule"("orgId");

-- CreateIndex
CREATE UNIQUE INDEX "RemittanceSchedule_orgId_periodMonth_destinationId_key" ON "RemittanceSchedule"("orgId", "periodMonth", "destinationId");

-- CreateIndex
CREATE INDEX "OtherReceipt_orgId_idx" ON "OtherReceipt"("orgId");

-- CreateIndex
CREATE UNIQUE INDEX "OtherReceipt_orgId_receiptNumber_key" ON "OtherReceipt"("orgId", "receiptNumber");

-- CreateIndex
CREATE INDEX "CashDeposit_orgId_idx" ON "CashDeposit"("orgId");

-- CreateIndex
CREATE INDEX "PettyCashDisbursement_orgId_idx" ON "PettyCashDisbursement"("orgId");

-- CreateIndex
CREATE INDEX "PettyCashReplenish_orgId_idx" ON "PettyCashReplenish"("orgId");

-- CreateIndex
CREATE INDEX "StipendBatch_orgId_idx" ON "StipendBatch"("orgId");

-- CreateIndex
CREATE INDEX "StipendLine_batchId_idx" ON "StipendLine"("batchId");

-- CreateIndex
CREATE INDEX "StaffPayProfile_orgId_category_idx" ON "StaffPayProfile"("orgId", "category");

-- CreateIndex
CREATE INDEX "StaffPayProfile_orgId_idx" ON "StaffPayProfile"("orgId");

-- CreateIndex
CREATE INDEX "PayrollRun_orgId_status_idx" ON "PayrollRun"("orgId", "status");

-- CreateIndex
CREATE INDEX "PayrollRun_orgId_idx" ON "PayrollRun"("orgId");

-- CreateIndex
CREATE UNIQUE INDEX "PayrollRun_orgId_periodMonth_kind_key" ON "PayrollRun"("orgId", "periodMonth", "kind");

-- CreateIndex
CREATE INDEX "PayrollLine_runId_idx" ON "PayrollLine"("runId");

-- CreateIndex
CREATE INDEX "PayrollLine_orgId_idx" ON "PayrollLine"("orgId");

-- CreateIndex
CREATE INDEX "Asset_orgId_idx" ON "Asset"("orgId");

-- CreateIndex
CREATE INDEX "Asset_orgId_category_idx" ON "Asset"("orgId", "category");

-- CreateIndex
CREATE INDEX "Asset_orgId_status_idx" ON "Asset"("orgId", "status");

-- CreateIndex
CREATE INDEX "AssetMaintenanceLog_orgId_assetId_idx" ON "AssetMaintenanceLog"("orgId", "assetId");

-- CreateIndex
CREATE INDEX "AssetBooking_orgId_assetId_idx" ON "AssetBooking"("orgId", "assetId");

-- CreateIndex
CREATE INDEX "AssetBooking_orgId_status_idx" ON "AssetBooking"("orgId", "status");

-- CreateIndex
CREATE INDEX "Folder_orgId_parentId_idx" ON "Folder"("orgId", "parentId");

-- CreateIndex
CREATE INDEX "Folder_orgId_deletedAt_idx" ON "Folder"("orgId", "deletedAt");

-- CreateIndex
CREATE INDEX "Document_orgId_deletedAt_idx" ON "Document"("orgId", "deletedAt");

-- CreateIndex
CREATE INDEX "Document_orgId_status_idx" ON "Document"("orgId", "status");

-- CreateIndex
CREATE INDEX "Document_orgId_category_idx" ON "Document"("orgId", "category");

-- CreateIndex
CREATE INDEX "Document_orgId_accessLevel_idx" ON "Document"("orgId", "accessLevel");

-- CreateIndex
CREATE INDEX "Document_orgId_folderId_idx" ON "Document"("orgId", "folderId");

-- CreateIndex
CREATE INDEX "Document_orgId_ownerId_idx" ON "Document"("orgId", "ownerId");

-- CreateIndex
CREATE INDEX "Document_orgId_checksum_idx" ON "Document"("orgId", "checksum");

-- CreateIndex
CREATE INDEX "Document_orgId_updatedAt_idx" ON "Document"("orgId", "updatedAt");

-- CreateIndex
CREATE INDEX "DocumentVersion_orgId_documentId_idx" ON "DocumentVersion"("orgId", "documentId");

-- CreateIndex
CREATE INDEX "DocumentVersion_orgId_checksum_idx" ON "DocumentVersion"("orgId", "checksum");

-- CreateIndex
CREATE UNIQUE INDEX "DocumentVersion_documentId_version_key" ON "DocumentVersion"("documentId", "version");

-- CreateIndex
CREATE INDEX "DocumentTag_tagId_idx" ON "DocumentTag"("tagId");

-- CreateIndex
CREATE INDEX "DocumentAcl_orgId_documentId_idx" ON "DocumentAcl"("orgId", "documentId");

-- CreateIndex
CREATE INDEX "DocumentAcl_orgId_subjectType_subjectId_idx" ON "DocumentAcl"("orgId", "subjectType", "subjectId");

-- CreateIndex
CREATE UNIQUE INDEX "ShareLink_token_key" ON "ShareLink"("token");

-- CreateIndex
CREATE INDEX "ShareLink_orgId_documentId_idx" ON "ShareLink"("orgId", "documentId");

-- CreateIndex
CREATE INDEX "DocumentComment_orgId_documentId_idx" ON "DocumentComment"("orgId", "documentId");

-- CreateIndex
CREATE INDEX "DocumentFavorite_membershipId_idx" ON "DocumentFavorite"("membershipId");

-- CreateIndex
CREATE INDEX "DocumentView_orgId_membershipId_viewedAt_idx" ON "DocumentView"("orgId", "membershipId", "viewedAt");

-- CreateIndex
CREATE INDEX "DocumentView_orgId_documentId_viewedAt_idx" ON "DocumentView"("orgId", "documentId", "viewedAt");

-- CreateIndex
CREATE UNIQUE INDEX "DocumentSettings_orgId_key" ON "DocumentSettings"("orgId");

-- CreateIndex
CREATE INDEX "DocumentSettings_orgId_idx" ON "DocumentSettings"("orgId");

-- CreateIndex
CREATE INDEX "EventTicketType_orgId_eventId_idx" ON "EventTicketType"("orgId", "eventId");

-- CreateIndex
CREATE UNIQUE INDEX "EventRegistration_qrToken_key" ON "EventRegistration"("qrToken");

-- CreateIndex
CREATE INDEX "EventRegistration_orgId_eventId_idx" ON "EventRegistration"("orgId", "eventId");

-- CreateIndex
CREATE INDEX "EventRegistration_eventId_status_idx" ON "EventRegistration"("eventId", "status");

-- CreateIndex
CREATE INDEX "EventRegistration_orgId_personId_idx" ON "EventRegistration"("orgId", "personId");

-- CreateIndex
CREATE INDEX "EventProgramItem_orgId_eventId_startsAt_idx" ON "EventProgramItem"("orgId", "eventId", "startsAt");

-- CreateIndex
CREATE UNIQUE INDEX "PushSubscription_endpoint_key" ON "PushSubscription"("endpoint");

-- CreateIndex
CREATE INDEX "PushSubscription_orgId_userId_idx" ON "PushSubscription"("orgId", "userId");

-- CreateIndex
CREATE INDEX "SmsCreditLedger_orgId_createdAt_idx" ON "SmsCreditLedger"("orgId", "createdAt");

-- CreateIndex
CREATE INDEX "Meeting_orgId_scheduledAt_idx" ON "Meeting"("orgId", "scheduledAt");

-- CreateIndex
CREATE INDEX "Meeting_orgId_status_idx" ON "Meeting"("orgId", "status");

-- CreateIndex
CREATE INDEX "Meeting_groupId_idx" ON "Meeting"("groupId");

-- CreateIndex
CREATE INDEX "MeetingParticipant_meetingId_idx" ON "MeetingParticipant"("meetingId");

-- CreateIndex
CREATE INDEX "MeetingParticipant_orgId_userId_idx" ON "MeetingParticipant"("orgId", "userId");

-- CreateIndex
CREATE INDEX "MeetingParticipant_personId_idx" ON "MeetingParticipant"("personId");

-- CreateIndex
CREATE INDEX "MeetingChatMessage_meetingId_createdAt_idx" ON "MeetingChatMessage"("meetingId", "createdAt");

-- CreateIndex
CREATE INDEX "MeetingRecording_meetingId_idx" ON "MeetingRecording"("meetingId");

-- CreateIndex
CREATE INDEX "BackupRecord_orgId_createdAt_idx" ON "BackupRecord"("orgId", "createdAt");

-- AddForeignKey
ALTER TABLE "Campus" ADD CONSTRAINT "Campus_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AuthToken" ADD CONSTRAINT "AuthToken_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Membership" ADD CONSTRAINT "Membership_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Membership" ADD CONSTRAINT "Membership_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Membership" ADD CONSTRAINT "Membership_personId_fkey" FOREIGN KEY ("personId") REFERENCES "Person"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Session" ADD CONSTRAINT "Session_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Session" ADD CONSTRAINT "Session_membershipId_fkey" FOREIGN KEY ("membershipId") REFERENCES "Membership"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Role" ADD CONSTRAINT "Role_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RolePermission" ADD CONSTRAINT "RolePermission_roleId_fkey" FOREIGN KEY ("roleId") REFERENCES "Role"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RoleAssignment" ADD CONSTRAINT "RoleAssignment_membershipId_fkey" FOREIGN KEY ("membershipId") REFERENCES "Membership"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RoleAssignment" ADD CONSTRAINT "RoleAssignment_roleId_fkey" FOREIGN KEY ("roleId") REFERENCES "Role"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Person" ADD CONSTRAINT "Person_mergedIntoId_fkey" FOREIGN KEY ("mergedIntoId") REFERENCES "Person"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Person" ADD CONSTRAINT "Person_invitedByPersonId_fkey" FOREIGN KEY ("invitedByPersonId") REFERENCES "Person"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Person" ADD CONSTRAINT "Person_assignedShepherdId_fkey" FOREIGN KEY ("assignedShepherdId") REFERENCES "Person"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HouseholdMember" ADD CONSTRAINT "HouseholdMember_householdId_fkey" FOREIGN KEY ("householdId") REFERENCES "Household"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HouseholdMember" ADD CONSTRAINT "HouseholdMember_personId_fkey" FOREIGN KEY ("personId") REFERENCES "Person"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PersonRelationship" ADD CONSTRAINT "PersonRelationship_fromPersonId_fkey" FOREIGN KEY ("fromPersonId") REFERENCES "Person"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PersonRelationship" ADD CONSTRAINT "PersonRelationship_toPersonId_fkey" FOREIGN KEY ("toPersonId") REFERENCES "Person"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CustomFieldDefinition" ADD CONSTRAINT "CustomFieldDefinition_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StageHistory" ADD CONSTRAINT "StageHistory_personId_fkey" FOREIGN KEY ("personId") REFERENCES "Person"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PersonMilestone" ADD CONSTRAINT "PersonMilestone_personId_fkey" FOREIGN KEY ("personId") REFERENCES "Person"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PersonNote" ADD CONSTRAINT "PersonNote_personId_fkey" FOREIGN KEY ("personId") REFERENCES "Person"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PersonConsent" ADD CONSTRAINT "PersonConsent_personId_fkey" FOREIGN KEY ("personId") REFERENCES "Person"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Tag" ADD CONSTRAINT "Tag_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PersonTag" ADD CONSTRAINT "PersonTag_tagId_fkey" FOREIGN KEY ("tagId") REFERENCES "Tag"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PersonTag" ADD CONSTRAINT "PersonTag_personId_fkey" FOREIGN KEY ("personId") REFERENCES "Person"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SavedView" ADD CONSTRAINT "SavedView_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SavedView" ADD CONSTRAINT "SavedView_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GroupMember" ADD CONSTRAINT "GroupMember_groupId_fkey" FOREIGN KEY ("groupId") REFERENCES "Group"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GroupMember" ADD CONSTRAINT "GroupMember_personId_fkey" FOREIGN KEY ("personId") REFERENCES "Person"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "JoinRequest" ADD CONSTRAINT "JoinRequest_groupId_fkey" FOREIGN KEY ("groupId") REFERENCES "Group"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Event" ADD CONSTRAINT "Event_serviceId_fkey" FOREIGN KEY ("serviceId") REFERENCES "Service"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CheckinSession" ADD CONSTRAINT "CheckinSession_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "Event"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AttendanceRecord" ADD CONSTRAINT "AttendanceRecord_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "Event"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AttendanceRecord" ADD CONSTRAINT "AttendanceRecord_personId_fkey" FOREIGN KEY ("personId") REFERENCES "Person"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Donation" ADD CONSTRAINT "Donation_reversalOfId_fkey" FOREIGN KEY ("reversalOfId") REFERENCES "Donation"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Donation" ADD CONSTRAINT "Donation_personId_fkey" FOREIGN KEY ("personId") REFERENCES "Person"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DonationSplit" ADD CONSTRAINT "DonationSplit_donationId_fkey" FOREIGN KEY ("donationId") REFERENCES "Donation"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DonationSplit" ADD CONSTRAINT "DonationSplit_fundId_fkey" FOREIGN KEY ("fundId") REFERENCES "Fund"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Pledge" ADD CONSTRAINT "Pledge_personId_fkey" FOREIGN KEY ("personId") REFERENCES "Person"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MessageRecipient" ADD CONSTRAINT "MessageRecipient_messageId_fkey" FOREIGN KEY ("messageId") REFERENCES "Message"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CommunicationPreference" ADD CONSTRAINT "CommunicationPreference_personId_fkey" FOREIGN KEY ("personId") REFERENCES "Person"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Assignment" ADD CONSTRAINT "Assignment_volunteerRoleId_fkey" FOREIGN KEY ("volunteerRoleId") REFERENCES "VolunteerRole"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Assignment" ADD CONSTRAINT "Assignment_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "Event"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Assignment" ADD CONSTRAINT "Assignment_personId_fkey" FOREIGN KEY ("personId") REFERENCES "Person"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CareCase" ADD CONSTRAINT "CareCase_personId_fkey" FOREIGN KEY ("personId") REFERENCES "Person"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CareNote" ADD CONSTRAINT "CareNote_careCaseId_fkey" FOREIGN KEY ("careCaseId") REFERENCES "CareCase"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PrayerRequest" ADD CONSTRAINT "PrayerRequest_personId_fkey" FOREIGN KEY ("personId") REFERENCES "Person"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Workflow" ADD CONSTRAINT "Workflow_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WorkflowRun" ADD CONSTRAINT "WorkflowRun_workflowId_fkey" FOREIGN KEY ("workflowId") REFERENCES "Workflow"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PartnerSession" ADD CONSTRAINT "PartnerSession_partnerUserId_fkey" FOREIGN KEY ("partnerUserId") REFERENCES "PartnerUser"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "License" ADD CONSTRAINT "License_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ChatConversation" ADD CONSTRAINT "ChatConversation_groupId_fkey" FOREIGN KEY ("groupId") REFERENCES "Group"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ChatParticipant" ADD CONSTRAINT "ChatParticipant_conversationId_fkey" FOREIGN KEY ("conversationId") REFERENCES "ChatConversation"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ChatParticipant" ADD CONSTRAINT "ChatParticipant_personId_fkey" FOREIGN KEY ("personId") REFERENCES "Person"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ChatMessage" ADD CONSTRAINT "ChatMessage_conversationId_fkey" FOREIGN KEY ("conversationId") REFERENCES "ChatConversation"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ChatMessage" ADD CONSTRAINT "ChatMessage_replyToId_fkey" FOREIGN KEY ("replyToId") REFERENCES "ChatMessage"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "JournalLine" ADD CONSTRAINT "JournalLine_journalEntryId_fkey" FOREIGN KEY ("journalEntryId") REFERENCES "JournalEntry"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Bill" ADD CONSTRAINT "Bill_vendorId_fkey" FOREIGN KEY ("vendorId") REFERENCES "Vendor"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BillLine" ADD CONSTRAINT "BillLine_billId_fkey" FOREIGN KEY ("billId") REFERENCES "Bill"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BillPayment" ADD CONSTRAINT "BillPayment_billId_fkey" FOREIGN KEY ("billId") REFERENCES "Bill"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AiMessage" ADD CONSTRAINT "AiMessage_conversationId_fkey" FOREIGN KEY ("conversationId") REFERENCES "AiConversation"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ChurchTrustee" ADD CONSTRAINT "ChurchTrustee_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SubdomainRegistry" ADD CONSTRAINT "SubdomainRegistry_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TenantOnboardingAudit" ADD CONSTRAINT "TenantOnboardingAudit_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Sermon" ADD CONSTRAINT "Sermon_seriesId_fkey" FOREIGN KEY ("seriesId") REFERENCES "SermonSeries"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SermonDraft" ADD CONSTRAINT "SermonDraft_sermonId_fkey" FOREIGN KEY ("sermonId") REFERENCES "Sermon"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SermonSongSuggestion" ADD CONSTRAINT "SermonSongSuggestion_sermonId_fkey" FOREIGN KEY ("sermonId") REFERENCES "Sermon"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SermonSongSuggestion" ADD CONSTRAINT "SermonSongSuggestion_songId_fkey" FOREIGN KEY ("songId") REFERENCES "WorshipSong"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RemittanceRule" ADD CONSTRAINT "RemittanceRule_destinationId_fkey" FOREIGN KEY ("destinationId") REFERENCES "RemittanceDestination"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RemittanceSchedule" ADD CONSTRAINT "RemittanceSchedule_destinationId_fkey" FOREIGN KEY ("destinationId") REFERENCES "RemittanceDestination"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StipendLine" ADD CONSTRAINT "StipendLine_batchId_fkey" FOREIGN KEY ("batchId") REFERENCES "StipendBatch"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PayrollLine" ADD CONSTRAINT "PayrollLine_runId_fkey" FOREIGN KEY ("runId") REFERENCES "PayrollRun"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AssetMaintenanceLog" ADD CONSTRAINT "AssetMaintenanceLog_assetId_fkey" FOREIGN KEY ("assetId") REFERENCES "Asset"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AssetBooking" ADD CONSTRAINT "AssetBooking_assetId_fkey" FOREIGN KEY ("assetId") REFERENCES "Asset"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Folder" ADD CONSTRAINT "Folder_parentId_fkey" FOREIGN KEY ("parentId") REFERENCES "Folder"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Document" ADD CONSTRAINT "Document_folderId_fkey" FOREIGN KEY ("folderId") REFERENCES "Folder"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DocumentVersion" ADD CONSTRAINT "DocumentVersion_documentId_fkey" FOREIGN KEY ("documentId") REFERENCES "Document"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DocumentTag" ADD CONSTRAINT "DocumentTag_documentId_fkey" FOREIGN KEY ("documentId") REFERENCES "Document"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DocumentTag" ADD CONSTRAINT "DocumentTag_tagId_fkey" FOREIGN KEY ("tagId") REFERENCES "Tag"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DocumentAcl" ADD CONSTRAINT "DocumentAcl_documentId_fkey" FOREIGN KEY ("documentId") REFERENCES "Document"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ShareLink" ADD CONSTRAINT "ShareLink_documentId_fkey" FOREIGN KEY ("documentId") REFERENCES "Document"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DocumentComment" ADD CONSTRAINT "DocumentComment_documentId_fkey" FOREIGN KEY ("documentId") REFERENCES "Document"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DocumentFavorite" ADD CONSTRAINT "DocumentFavorite_documentId_fkey" FOREIGN KEY ("documentId") REFERENCES "Document"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DocumentView" ADD CONSTRAINT "DocumentView_documentId_fkey" FOREIGN KEY ("documentId") REFERENCES "Document"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EventTicketType" ADD CONSTRAINT "EventTicketType_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "Event"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EventRegistration" ADD CONSTRAINT "EventRegistration_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "Event"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EventRegistration" ADD CONSTRAINT "EventRegistration_ticketTypeId_fkey" FOREIGN KEY ("ticketTypeId") REFERENCES "EventTicketType"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EventRegistration" ADD CONSTRAINT "EventRegistration_personId_fkey" FOREIGN KEY ("personId") REFERENCES "Person"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EventProgramItem" ADD CONSTRAINT "EventProgramItem_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "Event"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MeetingParticipant" ADD CONSTRAINT "MeetingParticipant_meetingId_fkey" FOREIGN KEY ("meetingId") REFERENCES "Meeting"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MeetingChatMessage" ADD CONSTRAINT "MeetingChatMessage_meetingId_fkey" FOREIGN KEY ("meetingId") REFERENCES "Meeting"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MeetingRecording" ADD CONSTRAINT "MeetingRecording_meetingId_fkey" FOREIGN KEY ("meetingId") REFERENCES "Meeting"("id") ON DELETE CASCADE ON UPDATE CASCADE;

