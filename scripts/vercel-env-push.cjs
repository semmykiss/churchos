/**
 * Push production environment variables to Vercel WITHOUT printing values.
 *
 * Run after `vercel link` (and after `vercel login` / VERCEL_TOKEN is valid):
 *   node scripts/vercel-env-push.cjs --app-url https://your-deployment.vercel.app
 *
 * DATABASE_URL is deliberately NOT pushed from local .env (it is SQLite here).
 * Set it separately to the pooled Postgres connection string:
 *   vercel env add DATABASE_URL production --force --sensitive
 *
 * Generated signing/encryption secrets are cached in .vercel-secrets.local.json
 * (gitignored) so re-runs keep the same values.
 */
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { execFileSync } = require("child_process");

const root = path.resolve(__dirname, "..");
const appUrlArg = process.argv.indexOf("--app-url");
const appUrl = appUrlArg >= 0 ? process.argv[appUrlArg + 1] : null;

if (!fs.existsSync(path.join(root, ".vercel", "project.json"))) {
  console.error("Not linked to a Vercel project. Run `vercel link` first.");
  process.exit(1);
}

function parseEnv(file) {
  const out = {};
  if (!fs.existsSync(file)) return out;
  for (const line of fs.readFileSync(file, "utf8").split(/\r?\n/)) {
    const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
    if (!m) continue;
    out[m[1]] = m[2].replace(/^"|"$/g, "");
  }
  return out;
}

const local = parseEnv(path.join(root, ".env"));
const secretFile = path.join(root, ".vercel-secrets.local.json");
const generated = fs.existsSync(secretFile) ? JSON.parse(fs.readFileSync(secretFile, "utf8")) : {};
let changed = false;
const gen = (key, make) => {
  if (!generated[key]) { generated[key] = make(); changed = true; }
  return generated[key];
};

const randomHex = (bytes) => crypto.randomBytes(bytes).toString("hex");
const values = {
  ...local,
  APP_URL: appUrl || local.APP_URL || "",
  NEXT_PUBLIC_APP_URL: appUrl || local.NEXT_PUBLIC_APP_URL || "",
  AUTH_SECRET: gen("AUTH_SECRET", () => randomHex(32)),
  CHMS_ENCRYPTION_KEY: gen("CHMS_ENCRYPTION_KEY", () => crypto.randomBytes(32).toString("base64")),
  FILE_SIGNING_SECRET: gen("FILE_SIGNING_SECRET", () => randomHex(32)),
  CAMPAIGN_TOKEN_SECRET: gen("CAMPAIGN_TOKEN_SECRET", () => randomHex(32)),
  CRON_SECRET: gen("CRON_SECRET", () => randomHex(24)),
};
if (changed) fs.writeFileSync(secretFile, JSON.stringify(generated, null, 2) + "\n", { mode: 0o600 });

const sensitive = [
  "LIVEKIT_API_KEY", "LIVEKIT_API_SECRET", "SHEPHERD_AI_API_KEY",
  "AUTH_SECRET", "CHMS_ENCRYPTION_KEY", "FILE_SIGNING_SECRET",
  "CAMPAIGN_TOKEN_SECRET", "CRON_SECRET",
];
const required = [
  "LIVEKIT_URL", "LIVEKIT_API_KEY", "LIVEKIT_API_SECRET",
  "SHEPHERD_AI_BASE_URL", "SHEPHERD_AI_API_KEY", "SHEPHERD_AI_MODEL",
  "AUTH_SECRET", "CHMS_ENCRYPTION_KEY", "FILE_SIGNING_SECRET",
  "CAMPAIGN_TOKEN_SECRET", "CRON_SECRET", "APP_URL", "NEXT_PUBLIC_APP_URL",
];
const missing = required.filter((k) => !values[k]);
if (missing.length) {
  console.error("Missing values (set in .env or pass --app-url): " + missing.join(", "));
  process.exit(1);
}

for (const key of required) {
  const args = ["env", "add", key, "production", "--force"];
  args.push(sensitive.includes(key) ? "--sensitive" : "--type", ...(sensitive.includes(key) ? [] : ["config"]));
  try {
    execFileSync("vercel", args, { cwd: root, input: String(values[key]), stdio: ["pipe", "ignore", "pipe"] });
    console.log(`pushed ${key}`);
  } catch (err) {
    const stderr = err.stderr ? String(err.stderr).split("\n").slice(0, 3).join(" ") : "unknown error";
    console.error(`failed ${key}: ${stderr}`);
    process.exitCode = 1;
  }
}
