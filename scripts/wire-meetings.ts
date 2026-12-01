/* One-off: wire the Meetings module into registry + admin matrix icons + bell. */
import fs from "fs";

function patch(path: string, fn: (s: string) => string, checks: string[]) {
  let s = fs.readFileSync(path, "utf8");
  s = fn(s);
  const missing = checks.filter((c) => !s.includes(c));
  if (missing.length) {
    console.error(`${path}: FAILED to add — ${missing.join(", ")}`);
    process.exitCode = 1;
  } else {
    console.log(`${path}: ok`);
  }
  fs.writeFileSync(path, s, "utf8");
}

// 1) module registry — import + entry
patch(
  "src/components/app/module-registry.tsx",
  (s) =>
    s
      .replace(
        'import AssetsModule from "@/components/app/modules/assets-module";',
        'import AssetsModule from "@/components/app/modules/assets-module";\nimport MeetingsModule from "@/components/app/modules/meetings-module";',
      )
      .replace(
        /(\{ key: "assets", label: "Assets & Facilities"[^\n]*\n)/,
        '$1    { key: "meetings", label: "Meetings", icon: Video, permission: "meetings.view", component: MeetingsModule, group: "ministry" },\n',
      )
      .replace("import {\n", "import {\n  Video,\n"),
  ["MeetingsModule", 'key: "meetings"', "Video"],
);

// 2) admin matrix icons (only if the map exists)
const admin = fs.readFileSync("src/components/app/modules/admin-module.tsx", "utf8");
if (/const MATRIX_ICONS[^;]*\{/.test(admin)) {
  patch(
    "src/components/app/modules/admin-module.tsx",
    (s) => s.replace(/(const MATRIX_ICONS[^;]*?)(\n\};)/, '$1  meetings: Video,\n$2').replace("import {\n", "import {\n  Video,\n"),
    ["meetings: Video"],
  );
} else {
  console.log("admin-module: MATRIX_ICONS not present — skipped");
}

// 3) notification bell icons
const bell = fs.readFileSync("src/components/app/notifications/notification-bell.tsx", "utf8");
if (/const MODULE_ICON[^;]*\{/.test(bell)) {
  patch(
    "src/components/app/notifications/notification-bell.tsx",
    (s) => s.replace(/(const MODULE_ICON[^;]*?)(\n\};)/, '$1  meetings: Video,\n$2').replace("import {\n", "import {\n  Video,\n"),
    ["meetings: Video"],
  );
} else {
  console.log("notification-bell: MODULE_ICON not present — skipped");
}
