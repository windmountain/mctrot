// Mailgun's side of receiving receipts. A Route stores the email and calls
// POST /receipts/mailgun with where it's stored (store(notify=...)); we
// check the call is Mailgun's, then download the email ourselves.
//
// Mailgun signs the call: signature = hex HMAC-SHA256 of timestamp + token,
// keyed with the account's HTTP webhook signing key (not the API key).
// https://documentation.mailgun.com/docs/mailgun/user-manual/webhooks/securing-webhooks
import { createHmac, timingSafeEqual } from "node:crypto";

// A call older (or newer) than this is refused, so a captured one can't be
// replayed later. Tokens seen within it are remembered for the same reason.
export const MAX_SKEW_MS = 5 * 60_000;

export type Signed = { timestamp: string; token: string; signature: string };

export function signatureValid(key: string, s: Signed, now = Date.now()): boolean {
  if (!/^\d+$/.test(s.timestamp) || !/^[0-9a-f]{64}$/i.test(s.signature) || s.token.length < 10) return false;
  if (Math.abs(now - Number(s.timestamp) * 1000) > MAX_SKEW_MS) return false;
  const expected = createHmac("sha256", key).update(s.timestamp + s.token).digest();
  return timingSafeEqual(expected, Buffer.from(s.signature, "hex"));
}

// Tokens of calls already taken, until they'd be too old anyway. Kept in
// memory: after a restart a repeat is still harmless, since receipts are
// stored once per Message-ID.
export class SeenTokens {
  private seen = new Map<string, number>();
  // true the first time a token is seen.
  first(token: string, now = Date.now()): boolean {
    for (const [t, at] of this.seen) if (now - at > 2 * MAX_SKEW_MS) this.seen.delete(t);
    if (this.seen.has(token)) return false;
    this.seen.set(token, now);
    return true;
  }
}

// The stored email is fetched with our API key, so only ever from
// Mailgun's own API hosts: a forged message-url must not get the key.
// Stored messages live on regional hosts like
// storage-europe-west1.api.eu.mailgun.net.
export function isMailgunStorageUrl(url: string): boolean {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  return (
    u.protocol === "https:" &&
    u.port === "" &&
    u.username === "" &&
    /^(storage-[a-z0-9-]+\.)?api\.(eu\.)?mailgun\.net$/.test(u.hostname) &&
    u.pathname.startsWith("/v3/")
  );
}

export const MAX_EMAIL_BYTES = 2_000_000;

// The raw email (MIME) of a stored message.
export async function fetchStored(url: string, apiKey: string, fetchFn: typeof fetch = fetch): Promise<Buffer> {
  if (!isMailgunStorageUrl(url)) throw new Error("not a Mailgun storage URL");
  const res = await fetchFn(url, {
    headers: {
      authorization: `Basic ${Buffer.from(`api:${apiKey}`).toString("base64")}`,
      accept: "message/rfc2822",
    },
    redirect: "error",
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) throw new Error(`Mailgun storage said ${res.status}`);
  const text = await res.text();
  if (text.length > MAX_EMAIL_BYTES * 2) throw new Error("stored message too big");
  const mime = (JSON.parse(text) as { "body-mime"?: unknown })["body-mime"];
  if (typeof mime !== "string") throw new Error("no body-mime in Mailgun's answer");
  if (mime.length > MAX_EMAIL_BYTES) throw new Error("email too big");
  return Buffer.from(mime, "utf8");
}
