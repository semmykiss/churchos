# Bank feeds & smart reconciliation

Accounting → **Bank Reconciliation** now has three actions on a bank account:

- **Sync feed** — pulls transactions from `BANK_FEED_URL` (bearer
  `BANK_FEED_TOKEN`, `x-org-id` header) and imports them through the existing
  idempotent statement importer. With no URL configured it runs a clearly
  labelled **demo feed** mirrored from the church's own unmatched book entries,
  so the flow is testable without bank credentials.
- **Auto-Match** — applies only high-confidence suggestions.
- **Review matches** — shows every candidate with a confidence score and the
  reasons behind it; each can be accepted individually.

## Matching rules

Candidates must have the **exact same amount** (sign included). Confidence is
built from date proximity (≤2 days, ≤5 days, ≤12 days) and memo/description
token similarity, with a bonus for identical text. ≥80% auto-matches; 50–79%
is offered for review. A journal entry already matched to another bank line is
excluded, so one book entry can never reconcile two bank transactions.

All writes are audited (`bank.feed.sync`, `bank.automatch.smart`); the old
manual CSV/OFX import and one-click bank-charge/interest booking remain.
