# Public pages (no sign-in required)

ChurchOS serves three public surfaces. All of them resolve the church from a
server-side key in the URL (org slug, event row, or meeting row) — a visitor can
never supply an `orgId` or read another tenant's data.

| Page | URL | Use |
|---|---|---|
| Giving | `/g/<church-slug>` | Branded donation page with amount chips, funds, frequency, method, donor details, and a thank-you receipt |
| Event RSVP | `/e/<event-id>` | Event registration with ticket selection, seat limits, waiting list, and a QR ticket at the door |
| Meeting join | `/join/<meeting-id>` | Guest video join + waiting room (see `meetings-module.md`) |

## Giving

- **Get the link:** Administration users with `giving.view.all` see **Copy giving link**
  at the top of the Giving module. It copies `/g/<slug>` with your app origin.
- **Funds:** only active funds are offered, ordered by their configured sort order.
- **Gate:** online giving follows the same KYC/verification gate as the member
  portal. If a church is not verified (or has disabled public giving), the page
  shows a friendly explanation instead of a form.
- **Ledger:** public gifts are recorded as `pending` + `pending_verification`,
  with a DonationSplit for the chosen fund. Nothing is posted to the GL until
  the accountant approves it — the same two-person control as every other gift.
- **Donor contact:** an existing member is matched by email/phone; otherwise a
  minimal Person record (status `active`, stage `guest`) is created so the church
  gains a contact. Both writes are audited with a system actor labelled by donor.
- **Payments:** no card data is collected on the page. In builds without Stripe
  keys the page says explicitly that it is in demo mode and nothing is charged.

## Event RSVP

1. Open the event in **Events → Registration** and enable registration (and
   optionally set a capacity, deadline, note and ticket types).
2. Share `/e/<event-id>` from the browser address bar or the meeting invitation.
3. Guests pick a ticket type and number of seats. Capacity and the FIFO
   waiting list use the **same** logic as staff registrations, so the two views
   never disagree. A paid ticket starts as `pending_payment` and is confirmed
   by the church office; free tickets confirm immediately.
4. The confirmation screen renders the guest's QR ticket (from the existing
   `chms-event:` token format), which the door kiosk scans.

## Safety

- Both POST endpoints are rate-limited per IP (8 requests/minute) and carry a
  hidden honeypot field; bots get a silent fake success.
- Amounts, emails, phones, names, quantities and ticket types are revalidated
  server-side. The browser never decides a price or a ledger status.
- Suspended, archived, or deleted churches cannot serve or accept either form.
- Public ticket lookup (`GET /public/tickets/:token`) returns only the event
  name/time/venue, seat count, status, and check-in state — never attendee lists.
