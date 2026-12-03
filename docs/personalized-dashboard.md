# Personal dashboards

The "This Week" dashboard opens with a **Your dashboard** KPI strip that each
user can arrange. Layout and range are saved in `User.preferences.dashboard`
via the existing additive `POST /users/me/preferences` endpoint — theme and
People CRM preferences are never overwritten.

## What can be saved

- **Widgets** (show/hide + up/down order): Attendance, Giving MTD,
  First-time guests, Open care cases, New people, Trends.
- **Range** for the Trends widget: last 7 / 30 / 90 days. The range maps to
  the existing Attendance, Giving and New People report endpoints.
- Defaults: Attendance, Giving MTD, First-time guests, Open care cases / 30d.

Every KPI card is a drill-through button into the module behind it (Reports,
Giving, People, Care). The Trends widget shows compact bars plus the latest
value and a link to the full Reports module.

## Safety

- The saved widget keys and range values are allowlisted server-side; invalid
  payloads are rejected rather than silently stored.
- Personalization never changes what data a user may see: the underlying
  report is still fetched with their own `reports.view` permission, and each
  trend endpoint re-checks the same permission.
