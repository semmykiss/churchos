/**
 * TOTP (RFC 6238) — small dependency-free implementation used for the optional
 * second sign-in factor. Six-digit codes, 30-second steps, SHA-1, ±1 step
 * tolerance for clock drift. Secrets are encrypted at rest by callers.
 */
import { createHmac, randomBytes, timingSafeEqual } from "crypto";

const BASE32_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
const STEP_MS = 30_000;
const DIGITS = 6;

export function generateTotpSecret(): string {
  const bytes = randomBytes(20);
  let bits = 0;
  let value = 0;
  let out = "";
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  return out;
}

function decodeBase32(input: string): Buffer {
  const clean = input.toUpperCase().replace(/=+$|[^A-Z2-7]/g, "");
  let bits = 0;
  let value = 0;
  const bytes: number[] = [];
  for (const char of clean) {
    const idx = BASE32_ALPHABET.indexOf(char);
    if (idx < 0) continue;
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(bytes);
}

function codeAt(secret: string, counter: number): string {
  const buf = Buffer.alloc(8);
  buf.writeBigUInt64BE(BigInt(counter));
  const mac = createHmac("sha1", decodeBase32(secret)).update(buf).digest();
  const offset = mac[mac.length - 1] & 0x0f;
  const binary = ((mac[offset] & 0x7f) << 24) | (mac[offset + 1] << 16) | (mac[offset + 2] << 8) | mac[offset + 3];
  return String(binary % 10 ** DIGITS).padStart(DIGITS, "0");
}

/** Current code — used by the enrollment screen if a manual entry is needed. */
export function totpCode(secret: string, now = Date.now()): string {
  return codeAt(secret, Math.floor(now / STEP_MS));
}

/** Verify a submitted code against the secret, allowing ±1 step of drift. */
export function verifyTotp(secret: string, submitted: string, now = Date.now()): boolean {
  const code = String(submitted ?? "").replace(/\s|-/g, "");
  if (!/^\d{6}$/.test(code)) return false;
  const counter = Math.floor(now / STEP_MS);
  for (const delta of [0, -1, 1]) {
    const expected = codeAt(secret, counter + delta);
    if (timingSafeEqual(Buffer.from(code), Buffer.from(expected))) return true;
  }
  return false;
}

/** otpauth:// URI for authenticator apps (QR or manual entry). */
export function otpauthUri(secret: string, email: string, issuer: string): string {
  const label = encodeURIComponent(`${issuer}:${email}`);
  return `otpauth://totp/${label}?secret=${encodeURIComponent(secret)}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=6&period=30`;
}

/** One-time fallback codes (stored hashed, displayed once at enrollment). */
export function generateRecoveryCodes(count = 8): string[] {
  return Array.from({ length: count }, () => {
    const raw = randomBytes(6).toString("hex").toUpperCase();
    return `${raw.slice(0, 4)}-${raw.slice(4, 8)}-${raw.slice(8)}`;
  });
}

export function hashRecoveryCode(code: string): string {
  return createHmac("sha256", "churchos-2fa-recovery").update(code.replace(/-/g, "").toUpperCase()).digest("hex");
}
