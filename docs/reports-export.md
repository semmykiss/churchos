# Report export & email delivery

The Reports module header has two actions on every data tab (Attendance, Giving,
Groups, Volunteers, New people, Data health):

- **Export Excel** — downloads an `.xlsx` workbook built from the same report
  service the on-screen tab uses, so the numbers cannot disagree.
- **Email report** — sends that workbook as an attachment to any email address;
  the recipient needs no ChurchOS account.

## Workbook layout

- **Summary** sheet: church name, report name, generation timestamp, and every
  scalar metric from the report.
- One sheet per data table in the report (e.g. weekly attendance series, fund
  breakdown, groups, volunteers), with a styled header row, frozen top row and
  an autofilter. New report fields are picked up automatically — there is no
  per-report column mapping to maintain.
- Rows are capped at 5,000 per sheet. A compact CSV of the first table is also
  available at `GET /api/v1/reports/export/<kind>?format=csv`.

## Email delivery

- Requires the church's SMTP integration (Administration → Integrations). If it
  isn't configured, the UI explains what to set up instead of failing silently.
- Every send is audited as `report.deliver` (or `report.deliver.failed`) with the
  recipient and report kind; no report data is stored in the audit entry.
- Endpoints: `GET reports/export/:kind` and `POST reports/deliver` (both require
  `reports.view`; server recomputes the data from the user's own permissions).
