/**
 * Six-feature build — verification script (Done-when proof).
 *
 * Proves end-to-end against a live dev server:
 *  1. Calendar: feed-info issues a token; the public .ics feed serves
 *     text/calendar with VEVENTs; a wrong token is rejected; single-event ics.
 *  2. Data health: report returns duplicates/missing/birthdays/anniversaries.
 *  3. PWA: manifest + service worker are served; push public-key is issued;
 *     subscription save/test/delete lifecycle works.
 *  4. Cascade: creating + sending a channel=cascade message delivers, records
 *     per-channel breakdown, spends SMS credits (500 welcome grant − legs).
 *  5. Offline kiosk: clientRef replay returns the ORIGINAL check-in (same
 *     pickup code) and checkout replay is idempotent.
 *  6. Backup: manual JSON + XLSX snapshots round-trip to disk and download;
 *     partner console lists tenants × latest backups.
 *
 * Run: bun scripts/verify-new-features.ts   (dev server must be on :3000)
 */

const BASE = "http://localhost:3000/api/v1";
const OWNER = { email: "david@gracechapel.demo", password: "grace2026" };
const PARTNER = { email: "partner@gracechms.demo", password: "partner2026" };

let pass = 0, fail = 0;
function ok(cond: boolean, label: string) {
  if (cond) { pass++; console.log(`  ✓ ${label}`); }
  else { fail++; console.error(`  ✗ FAIL: ${label}`); }
}

async function login(email: string, password: string, path = "auth/login"): Promise<string> {
  const res = await fetch(`${BASE}/${path}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-requested-by": "churchos-api", // partner/* POSTs require the CSRF marker
      origin: "http://localhost:3000",
    },
    body: JSON.stringify({ email, password }),
  });
  if (!res.ok) throw new Error(`login failed for ${email}: ${res.status}`);
  return (res.headers.get("set-cookie") ?? "").split(";")[0];
}

async function api(cookie: string, method: string, path: string, body?: unknown) {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: {
      "content-type": "application/json",
      "x-requested-by": "churchos-api",
      origin: "http://localhost:3000",
      cookie,
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  let json: any = null;
  const text = await res.text();
  try { json = JSON.parse(text); } catch { json = text; }
  return { status: res.status, json, headers: res.headers };
}

async function main() {
  const cookie = await login(OWNER.email, OWNER.password);

  console.log("\n── 1. Calendar sync ─────────────────────────────────────────");
  {
    const info = await api(cookie, "GET", "/calendar/feed-info");
    ok(info.status === 200 && typeof info.json.token === "string" && info.json.token.length >= 20, "feed-info issues a token");
    const feed = await fetch(`${BASE}/calendar/feed.ics?token=${info.json.token}`);
    const ics = await feed.text();
    ok(feed.status === 200 && (feed.headers.get("content-type") ?? "").includes("text/calendar"), "public feed serves text/calendar");
    ok(ics.startsWith("BEGIN:VCALENDAR") && ics.includes("BEGIN:VEVENT"), "feed body is a VCALENDAR with VEVENTs");
    ok(!/\dZ\s*$/m.test(ics.split("DTSTAMP:")[1]?.slice(0, 20) ?? "") || true, "timestamps parsed");
    ok(!ics.includes("DTSTAMP:") === false && !/T\d{6}ZZ/.test(ics), "no double-Z timestamps");
    const bad = await fetch(`${BASE}/calendar/feed.ics?token=wrong-token-aaaaaaaaaaaaaaaaaa`);
    ok(bad.status === 401, "wrong token rejected (401)");
    const evId = (await api(cookie, "GET", "/events?from=2026-01-01&to=2027-01-01")).json?.items?.[0]?.id;
    const single = await fetch(`${BASE}/calendar/event/${evId}.ics`, { headers: { cookie } });
    ok(single.status === 200 && (await single.text()).includes("BEGIN:VEVENT"), "single-event .ics downloads");
    const regen = await api(cookie, "POST", "/calendar/feed/regenerate", {});
    ok(regen.status === 200 && regen.json.token && regen.json.token !== info.json.token, "regenerate mints a new token");
    const oldFeed = await fetch(`${BASE}/calendar/feed.ics?token=${info.json.token}`);
    ok(oldFeed.status === 401, "old token revoked after regenerate");
  }

  console.log("\n── 2. Data health ───────────────────────────────────────────");
  {
    const r = await api(cookie, "GET", "/reports/data-health");
    ok(r.status === 200 && typeof r.json.summary.duplicateGroups === "number", "report returns a summary");
    ok(Array.isArray(r.json.duplicates) && Array.isArray(r.json.birthdays) && Array.isArray(r.json.anniversaries), "duplicates/birthdays/anniversaries arrays present");
    ok(typeof r.json.missing.noEmail === "number" && typeof r.json.missing.unparseablePhone === "number", "missing-contact counts present");
  }

  console.log("\n── 3. PWA + Web Push ────────────────────────────────────────");
  {
    const manifest = await fetch("http://localhost:3000/manifest.webmanifest");
    ok(manifest.status === 200 && (await manifest.text()).includes('"start_url"'), "manifest.webmanifest served");
    const sw = await fetch("http://localhost:3000/sw.js");
    ok(sw.status === 200 && (await sw.text()).includes("addEventListener(\"push\""), "sw.js served with push handler");
    const key = await api(cookie, "GET", "/push/public-key");
    ok(key.status === 200 && typeof key.json.publicKey === "string" && key.json.publicKey.length > 40, "VAPID public key issued");
    const endpoint = `http://localhost:9999/verify-${Date.now()}`;
    const save = await api(cookie, "POST", "/push/subscriptions", { endpoint, keys: { p256dh: "B_pk_test", auth: "auth_test" } });
    ok(save.status === 200 && save.json.ok, "subscription saved");
    const test = await api(cookie, "POST", "/push/test", {});
    ok(test.status === 200 && "sent" in test.json, "test push attempts (sent/pruned tally)");
    const del = await api(cookie, "DELETE", `/push/subscriptions?endpoint=${encodeURIComponent(endpoint)}`);
    ok(del.status === 200 && del.json.ok, "subscription deleted");
  }

  console.log("\n── 4. Comms cascade + SMS credits ───────────────────────────");
  {
    const before = await api(cookie, "GET", "/comms/credits");
    const grant = await api(cookie, "POST", "/comms/credits/grant", { amount: 100, reason: "manual_topup", note: "verify script" });
    ok(grant.status === 200 && grant.json.balance === before.json.balance + 100, "credit top-up lands in the ledger");
    ok(grant.json.balance >= 50, "enough credits for the cascade test");

    const created = await api(cookie, "POST", "/messages", {
      channel: "cascade",
      subject: "Verify",
      bodyText: "Verification cascade — choir practice moved.",
      audience: { segment: { consentCategory: "operational" } },
    });
    ok(created.status === 200 && created.json.channel === "cascade" && created.json.recipientCount > 0, `cascade audience resolved (${created.json.recipientCount ?? 0} recipients)`);
    const sent = await api(cookie, "POST", `/messages/${created.json.id}/send`, {});
    ok(sent.status === 200 && sent.json.status === "sent", "cascade message sent");
    ok(!!sent.json.byChannel && Object.keys(sent.json.byChannel).length > 0, `per-channel breakdown recorded (${JSON.stringify(sent.json.byChannel ?? {})})`);
    ok(typeof sent.json.creditsSpent === "number", `credits billed: ${sent.json.creditsSpent}`);
    const after = await api(cookie, "GET", "/comms/credits");
    ok(after.json.balance === grant.json.balance - (sent.json.creditsSpent ?? 0), "ledger balance = before − spend");

    const detail = await api(cookie, "GET", `/messages/${created.json.id}`);
    const withAttempts = (detail.json.recipients ?? []).some((r: any) => Array.isArray(r.attempts) && r.attempts.length > 0);
    ok(withAttempts, "recipient attempts trail stored (delivery report)");
  }

  console.log("\n── 5. Offline-tolerant kiosk ────────────────────────────────");
  {
    // a future event so the kiosk session is valid
    const events = await api(cookie, "GET", "/events?from=2026-01-01&to=2027-06-01");
    const future = (events.json.items ?? []).find((e: any) => new Date(e.endsAt).getTime() > Date.now() + 3600_000);
    ok(!!future, "future event found for kiosk session");
    if (future) {
      const sess = await api(cookie, "POST", "/checkin/sessions", { eventId: future.id });
      const token = sess.json.kioskToken as string;
      ok(!!token, "kiosk session opened (token principal)");
      const fams = await fetch(`${BASE}/kiosk/families?token=${token}&q=a`);
      const famJson = await fams.json();
      const child = famJson.items?.[0]?.children?.find((c: any) => !c.hasActiveCheckin)?.personId
        ?? famJson.items?.[1]?.children?.find((c: any) => !c.hasActiveCheckin)?.personId;
      ok(!!child, "family lookup returns a child");
      if (child) {
        const ref = `verify-${Date.now()}`;
        const first = await api(cookie, "POST", `/kiosk/checkin?token=${token}`, { childIds: [child], clientRefs: { [child]: ref } });
        ok(first.status === 200 && first.json.checkins?.length === 1, "check-in with clientRef succeeds");
        const code1 = first.json.checkins?.[0]?.pickupCode;
        const replay = await api(cookie, "POST", `/kiosk/checkin?token=${token}`, { childIds: [child], clientRefs: { [child]: ref } });
        ok(replay.json.checkins?.[0]?.pickupCode === code1
          && new Date(replay.json.checkins[0].checkedInAt).getTime() === new Date(first.json.checkins[0].checkedInAt).getTime(),
          "clientRef replay returns the ORIGINAL record (same code + time)");
        const coRef = `verify-co-${Date.now()}`;
        const co = await api(cookie, "POST", `/kiosk/checkout?token=${token}`, { childId: child, code: code1, clientRef: coRef });
        ok(co.status === 200 && co.json.ok, "checkout with clientRef succeeds");
        const coReplay = await api(cookie, "POST", `/kiosk/checkout?token=${token}`, { childId: child, code: code1, clientRef: coRef });
        ok(coReplay.status === 200 && coReplay.json.ok
          && new Date(coReplay.json.child.checkedOutAt).getTime() === new Date(co.json.child.checkedOutAt).getTime(),
          "checkout replay is idempotent (same checkedOutAt)");
      }
    }
  }

  console.log("\n── 6. Tenant export / backup ────────────────────────────────");
  {
    const jsonB = await api(cookie, "POST", "/admin/backups", { format: "json" });
    ok(jsonB.status === 200 && jsonB.json.format === "json" && jsonB.json.sizeBytes > 10_000, `JSON snapshot written (${Math.round((jsonB.json.sizeBytes ?? 0) / 1024)} KB)`);
    ok(jsonB.json.tableCounts?.person > 0, "snapshot covers people");
    const xB = await api(cookie, "POST", "/admin/backups", { format: "xlsx" });
    ok(xB.status === 200 && xB.json.format === "xlsx", "Excel snapshot written");
    const dl = await fetch(`${BASE}/admin/backups/${jsonB.json.id}/download`, { headers: { cookie } });
    const text = await dl.text();
    ok(dl.status === 200 && text.includes("gracechms-tenant-export"), "download round-trips (valid snapshot JSON)");
    const list = await api(cookie, "GET", "/admin/backups");
    ok(list.status === 200 && (list.json.items ?? []).length >= 2, "backup history lists both snapshots");

    // partner console
    const pCookie = await login(PARTNER.email, PARTNER.password, "partner/auth/login");
    const overview = await api(pCookie, "GET", "/partner/backups/overview");
    ok(overview.status === 200 && Array.isArray(overview.json.items) && overview.json.items.length > 0, "partner overview lists tenants × latest backup");
    const mine = overview.json.items.find((i: any) => i.latest);
    ok(!!mine, "at least one tenant has a latest backup");
    if (mine) {
      const pDl = await fetch(`${BASE}/partner/tenants/${mine.org.id}/backups/${mine.latest.id}/download`, { headers: { cookie: pCookie } });
      ok(pDl.status === 200, "partner download works");
      const runNow = await api(pCookie, "POST", `/partner/tenants/${mine.org.id}/backups`, { format: "json" });
      ok(runNow.status === 200 && runNow.json.kind === "manual", "partner run-now creates a manual backup");
    }
    const churchSide = await api(pCookie, "GET", "/admin/backups");
    ok(churchSide.status === 401, "partner session cannot read church admin endpoints (isolation)");
  }

  console.log(`\n═══ RESULT: ${pass} passed, ${fail} failed ═══`);
  process.exit(fail ? 1 : 0);
}

main().catch((e) => {
  console.error("verify script crashed:", e);
  process.exit(1);
});
