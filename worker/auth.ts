const SESSION_COOKIE_NAME = "cadence_session";
const SESSION_MAX_AGE_SECONDS = 60 * 60 * 24 * 30;
const encoder = new TextEncoder();

export async function verifyPassword(candidate: unknown, expected: string): Promise<boolean> {
  if (typeof candidate !== "string" || candidate.length > 1024) return false;
  const [candidateHash, expectedHash] = await Promise.all([
    digest(candidate),
    digest(expected),
  ]);
  return constantTimeEqual(candidateHash, expectedHash);
}

export async function hasValidSession(
  cookieHeader: string | null,
  secret: string,
  now = Date.now(),
): Promise<boolean> {
  const token = getCookie(cookieHeader, SESSION_COOKIE_NAME);
  if (!token) return false;

  const parts = token.split(".");
  if (parts.length !== 3) return false;
  const issuedAtText = parts[0];
  const nonce = parts[1];
  const signature = parts[2];
  if (!/^\d+$/.test(issuedAtText) || !/^[A-Za-z0-9_-]{22}$/.test(nonce) || !/^[A-Za-z0-9_-]{43}$/.test(signature)) {
    return false;
  }

  const issuedAt = Number(issuedAtText);
  const nowSeconds = Math.floor(now / 1000);
  if (!Number.isSafeInteger(issuedAt) || issuedAt > nowSeconds + 60 || nowSeconds - issuedAt > SESSION_MAX_AGE_SECONDS) {
    return false;
  }

  const payload = issuedAtText + "." + nonce;
  const expectedSignature = await sign(payload, secret);
  return constantTimeEqual(fromBase64Url(signature), fromBase64Url(expectedSignature));
}

export async function createSessionCookie(secret: string, secure: boolean, now = Date.now()): Promise<string> {
  const issuedAt = Math.floor(now / 1000);
  const nonceBytes = new Uint8Array(16);
  crypto.getRandomValues(nonceBytes);
  const nonce = toBase64Url(nonceBytes);
  const payload = String(issuedAt) + "." + nonce;
  const signature = await sign(payload, secret);
  const secureAttribute = secure ? "; Secure" : "";
  return SESSION_COOKIE_NAME + "=" + payload + "." + signature
    + "; Path=/; HttpOnly; SameSite=Strict; Max-Age="
    + SESSION_MAX_AGE_SECONDS + secureAttribute;
}

export function clearSessionCookie(secure: boolean): string {
  const secureAttribute = secure ? "; Secure" : "";
  return SESSION_COOKIE_NAME + "=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0;"
    + " Expires=Thu, 01 Jan 1970 00:00:00 GMT" + secureAttribute;
}

export function getSessionSecret(env: { SESSION_SECRET?: string; APP_PASSWORD?: string }): string {
  return env.SESSION_SECRET ?? env.APP_PASSWORD ?? "development-only-session-secret";
}

async function digest(value: string): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(value)));
}

async function sign(value: string, secret: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  return toBase64Url(new Uint8Array(await crypto.subtle.sign("HMAC", key, encoder.encode(value))));
}

function getCookie(header: string | null, name: string): string | undefined {
  if (!header) return undefined;
  let value: string | undefined;
  for (const part of header.split(";")) {
    const separator = part.indexOf("=");
    if (separator < 0 || part.slice(0, separator).trim() !== name) continue;
    if (value !== undefined) return undefined;
    value = part.slice(separator + 1).trim();
  }
  return value;
}

function constantTimeEqual(left: Uint8Array, right: Uint8Array): boolean {
  if (left.length !== right.length) return false;
  let difference = 0;
  for (let index = 0; index < left.length; index += 1) difference |= left[index] ^ right[index];
  return difference === 0;
}

function toBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function fromBase64Url(value: string): Uint8Array {
  const padded = value.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (value.length % 4)) % 4);
  const binary = atob(padded);
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}
