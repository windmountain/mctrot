// Receipt emails for tests: the real one (relayed, card digits and
// addresses changed), and the same receipt as it would arrive directly,
// signed with a test key that stands in for McDonald's.
import assert from "node:assert/strict";
import { createHmac, generateKeyPairSync, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { dkimSign } from "mailauth";
import { MCDONALDS_DOMAIN, type Resolver } from "../src/receipts/verify.ts";

export const RELAYED = readFileSync(
  new URL("./fixtures/receipts/Thanks for placing a mobile order!.eml", import.meta.url),
  "latin1",
);

export const SELECTOR = "test";

function keyPair() {
  const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  return {
    privateKey: privateKey.export({ type: "pkcs8", format: "pem" }) as string,
    record: `v=DKIM1; k=rsa; p=${publicKey.export({ type: "spki", format: "der" }).toString("base64")}`,
  };
}
export const MCD = keyPair();
export const OTHER = keyPair();

// DNS that knows one key: McDonald's test selector.
export const resolver: Resolver = async (name, rrtype) => {
  if (rrtype === "TXT" && name === `${SELECTOR}._domainkey.${MCDONALDS_DOMAIN}`) return [[MCD.record]];
  throw Object.assign(new Error(`no ${rrtype} for ${name}`), { code: "ENOTFOUND" });
};

// The receipt as it would arrive at mcd-<slug>@mctrot.nyc without Apple's
// relay: McDonald's own From, none of the relay's headers.
export function direct(
  from = "McDonald's Account Services <DoNotReply_US@us.mcdonalds.com>",
  messageId?: string,
): string {
  const split = RELAYED.indexOf("\r\n\r\n");
  const head = RELAYED.slice(0, split);
  const body = RELAYED.slice(split + 4);
  const keep = ["Date", "Subject", "MIME-Version", "Content-Type", "Content-Transfer-Encoding"];
  const kept = head
    .split(/\r\n(?![ \t])/)
    .filter((h) => keep.some((k) => h.toLowerCase().startsWith(`${k.toLowerCase()}:`)));
  const id = messageId ?? head.match(/^Message-ID: (.*)$/im)?.[1] ?? "<none>";
  return [`From: ${from}`, "To: mcd-zach-rose@mctrot.nyc", `Message-ID: ${id}`, ...kept].join("\r\n") + "\r\n\r\n" + body;
}

export async function signed(message: string, domain = MCDONALDS_DOMAIN, privateKey = MCD.privateKey): Promise<string> {
  const { signatures, errors } = await dkimSign(message, {
    canonicalization: "relaxed/simple",
    signatureData: [{ signingDomain: domain, selector: SELECTOR, privateKey }],
  });
  assert.deepEqual(errors, []);
  return signatures + message;
}

// --- Mailgun, faked ---------------------------------------------------------

export const WEBHOOK_KEY = "test-webhook-signing-key";
export const MAILGUN_API_KEY = "test-mailgun-api-key";
export const STORAGE = "https://storage-europe-west1.api.eu.mailgun.net/v3/domains/mctrot.nyc/messages";

// Stored messages, by URL, that fakeMailgun serves as Mailgun would.
export function fakeMailgun() {
  const stored = new Map<string, string>();
  const requests: { url: string; headers: Headers }[] = [];
  const fetchFn = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    requests.push({ url, headers: new Headers(init?.headers) });
    const mime = stored.get(url);
    if (mime === undefined) return new Response("not found", { status: 404 });
    return Response.json({ "body-mime": mime });
  }) as typeof fetch;
  return { stored, requests, fetch: fetchFn };
}

// What Mailgun's store(notify=...) posts, signed with `key`.
export function notifyForm(
  fields: Record<string, string>,
  { key = WEBHOOK_KEY, timestamp = Math.floor(Date.now() / 1000), token = randomBytes(25).toString("hex") } = {},
) {
  const signature = createHmac("sha256", key).update(`${timestamp}${token}`).digest("hex");
  return new URLSearchParams({ ...fields, timestamp: String(timestamp), token, signature }).toString();
}
