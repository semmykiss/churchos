# Comms campaigns

Administration staff with `comms.view` and any send permission get a
**Campaigns** tab in Communications: reusable templates, a personalised
composer, tracked links, open/click analytics and one-click unsubscribe.

## Templates

- Stored per church in an org-scoped `ServerSetting` row (no migration needed);
  up to 50 templates. Creating and deleting are audited.
- Supported tokens: `{{firstName}}`, `{{lastName}}`, `{{fullName}}`,
  `{{church}}`, `{{unsubscribe}}`, plus any `https://…` link in the body.
- **Preview for a person** renders a chosen contact's real values — or a
  clearly-labelled sample recipient — before sending.

## Sending

- A campaign resolves its audience through the **same consent-aware resolver**
  as New Message: opted-in for the template's category, not do-not-contact,
  addressable on the chosen channel, and narrowed by stage if selected.
- Each campaign becomes a normal `Message` (`templateKey = "campaign:<id>"`)
  with normal recipient rows. Delivery uses the configured SMTP/SMS provider
  when active; otherwise the same honest simulation as New Message.
- Bodies are rendered **per recipient** at send time. Email includes a tracked
  link for every URL, a 1×1 open pixel, and a per-recipient unsubscribe link.
- Sends are capped at 500 recipients per campaign and fully audited.

## Analytics & privacy

- `GET /campaigns/stats` returns delivery from the recipient ledger plus
  unique openers, clickers and opt-outs from the engagement event log.
- Tracking tokens are HMAC-signed and carry the org, message and recipient;
  tampered links are rejected. Public endpoints: `GET /t/:token` (click →
  302 redirect), `GET /o/:token` (transparent pixel), `GET /u/:token`
  (opt out + confirmation page).
- Unsubscribing writes `optedIn: false` to the (channel, category) consent
  preference with source `campaign_unsubscribe`, so the change is part of the
  same append-only consent story the rest of the app uses.
- Templates and engagement events are org-scoped by key; no cross-tenant read
  or write is possible.
