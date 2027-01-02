/** Minimal TOTP (RFC 6238) + HOTP (RFC 4226), no dependencies. */

const B32_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

export function base32Encode(bytes: Uint8Array): string {
  let bits = 0;
  let value = 0;
  let out = "";
  for (const b of bytes) {
    value = (value << 8) | b;
    bits += 8;
    while (bits >= 5) {
      out += B32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += B32_ALPHABET[(value << (5 - bits)) & 31];
  return out;
}

export function base32Decode(input: string): Uint8Array {
  const clean = input.toUpperCase().replace(/=+$/, "").replace(/\s+/g, "");
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const ch of clean) {
    const idx = B32_ALPHABET.indexOf(ch);
    if (idx < 0) throw new Error("base32 inválido");
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return new Uint8Array(out);
}

export function generateTotpSecret(): string {
  return base32Encode(crypto.getRandomValues(new Uint8Array(20)));
}

async function hmacSha1(key: Uint8Array, msg: Uint8Array): Promise<Uint8Array> {
  const cryptoKey = await crypto.subtle.importKey("raw", key as BufferSource, { name: "HMAC", hash: "SHA-1" }, false, ["sign"]);
  return new Uint8Array(await crypto.subtle.sign("HMAC", cryptoKey, msg as BufferSource));
}

export async function hotp(secretBytes: Uint8Array, counter: number, digits = 6): Promise<string> {
  const msg = new Uint8Array(8);
  new DataView(msg.buffer).setUint32(4, counter >>> 0);
  // High 32 bits for counters > 2^32 (never in practice, kept correct).
  new DataView(msg.buffer).setUint32(0, Math.floor(counter / 2 ** 32));
  const hash = await hmacSha1(secretBytes, msg);
  const offset = hash[hash.length - 1] & 0x0f;
  const binary =
    ((hash[offset] & 0x7f) << 24) | ((hash[offset + 1] & 0xff) << 16) | ((hash[offset + 2] & 0xff) << 8) | (hash[offset + 3] & 0xff);
  return String(binary % 10 ** digits).padStart(digits, "0");
}

export async function totpAt(secretBase32: string, atMs: number, digits = 6): Promise<string> {
  return hotp(base32Decode(secretBase32), Math.floor(atMs / 30_000), digits);
}

/** Returns the matched counter (±1 tolerance) or null — callers persist it
 *  to reject replays of the same code within its validity window. */
export async function matchTotpCounter(secretBase32: string, code: string, atMs = Date.now()): Promise<number | null> {
  const clean = code.replace(/\s+/g, "");
  if (!/^\d{6}$/.test(clean)) return null;
  const secret = base32Decode(secretBase32);
  const counter = Math.floor(atMs / 30_000);
  for (const delta of [-1, 0, 1]) {
    if ((await hotp(secret, counter + delta)) === clean) return counter + delta;
  }
  return null;
}

/** Verifies a code with ±1 time-step tolerance (clock skew). */
export async function verifyTotp(secretBase32: string, code: string, atMs = Date.now()): Promise<boolean> {
  return (await matchTotpCounter(secretBase32, code, atMs)) !== null;
}

export function otpauthUri(secretBase32: string, account: string, issuer = "Pingtron"): string {
  const label = encodeURIComponent(`${issuer}:${account}`);
  return `otpauth://totp/${label}?secret=${secretBase32}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=6&period=30`;
}

/** Backup codes: 8 chars groups of 4, unambiguous alphabet. */
const BACKUP_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
export function generateBackupCodes(count = 8): string[] {
  const codes: string[] = [];
  for (let i = 0; i < count; i++) {
    const bytes = crypto.getRandomValues(new Uint8Array(8));
    let s = "";
    for (const b of bytes) s += BACKUP_ALPHABET[b % BACKUP_ALPHABET.length];
    codes.push(`${s.slice(0, 4)}-${s.slice(4)}`);
  }
  return codes;
}

/** Normalizes a user-typed backup code for hashing comparison. */
export function normalizeBackupCode(code: string): string {
  return code.toUpperCase().replace(/[^A-Z0-9]/g, "");
}
