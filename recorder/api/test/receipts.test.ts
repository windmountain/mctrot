import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { dkimSign } from "mailauth";
import { parseReceiptEmail } from "../src/receipts/parse.ts";
import { MCDONALDS_DOMAIN, verifyFromMcDonalds, type Resolver } from "../src/receipts/verify.ts";

// A real mobile order receipt, with the card's last four and the email
// addresses changed. It came through Apple's Hide My Email relay.
const RELAYED = readFileSync(new URL("./fixtures/receipts/Thanks for placing a mobile order!.eml", import.meta.url), "latin1");

test("reads the store, items and totals from a mobile order receipt", async () => {
  const parsed = await parseReceiptEmail(RELAYED);
  assert.ok(parsed.ok, parsed.ok ? "" : parsed.error);
  assert.deepEqual(parsed.receipt, {
    messageId: "<010001a28ae8dbf8-5adab567-4afe-4222-8c74-c304a7b574ef-000000@email.amazonses.com>",
    sentAt: Date.parse("2026-12-18T20:47:26Z"),
    store: { name: "NYC-4040 BROADWY", street: "4040 BROADWAY & 170", phone: "2129239582", merchantId: "MCD-US-3095" },
    items: [
      { name: "Apple Slices", qty: 1, priceCents: 149, notes: [] },
      { name: "Small French Fries", qty: 1, priceCents: 299, notes: [] },
      { name: "Large Diet Coke®", qty: 1, priceCents: 249, notes: [] },
    ],
    subtotalCents: 697,
    taxCents: 62,
    totalCents: 759,
  });
});

test("never reads the payment details", async () => {
  const parsed = await parseReceiptEmail(RELAYED);
  assert.ok(parsed.ok);
  const json = JSON.stringify(parsed.receipt);
  for (const secret of ["9999", "Visa", "NNXWHLRNCGRDVR69", "Authorization", "Zach"]) {
    assert.ok(!json.includes(secret), `receipt includes ${secret}`);
  }
});

test("refuses a receipt that doesn't add up", async () => {
  const parsed = await parseReceiptEmail(RELAYED.replace("$1.49", "$1.59"));
  assert.deepEqual(parsed, { ok: false, error: "items add up to 707¢, subtotal says 697¢" });
});

test("refuses an email that isn't a receipt", async () => {
  const mail = "From: a@example.com\r\nSubject: Your sign-in code\r\nContent-Type: text/html\r\n\r\n<p>123456</p>\r\n";
  assert.deepEqual(await parseReceiptEmail(mail), { ok: false, error: "not a mobile order receipt" });
});

// --- Is it from McDonald's? Our own key stands in for theirs.

const SELECTOR = "test";

function keyPair() {
  const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  return {
    privateKey: privateKey.export({ type: "pkcs8", format: "pem" }) as string,
    record: `v=DKIM1; k=rsa; p=${publicKey.export({ type: "spki", format: "der" }).toString("base64")}`,
  };
}
const MCD = keyPair();
const OTHER = keyPair();

// DNS that knows one key: McDonald's test selector.
const resolver: Resolver = async (name, rrtype) => {
  if (rrtype === "TXT" && name === `${SELECTOR}._domainkey.${MCDONALDS_DOMAIN}`) return [[MCD.record]];
  throw Object.assign(new Error(`no ${rrtype} for ${name}`), { code: "ENOTFOUND" });
};

// The receipt as it would arrive at mcd-<slug>@mctrot.nyc without Apple's
// relay: McDonald's own From, none of the relay's headers.
function direct(from = "McDonald's Account Services <DoNotReply_US@us.mcdonalds.com>"): string {
  const split = RELAYED.indexOf("\r\n\r\n");
  const head = RELAYED.slice(0, split);
  const body = RELAYED.slice(split + 4);
  const keep = ["Date", "Subject", "Message-ID", "MIME-Version", "Content-Type", "Content-Transfer-Encoding"];
  const kept = head
    .split(/\r\n(?![ \t])/)
    .filter((h) => keep.some((k) => h.toLowerCase().startsWith(`${k.toLowerCase()}:`)));
  return [`From: ${from}`, "To: mcd-zach-rose@mctrot.nyc", ...kept].join("\r\n") + "\r\n\r\n" + body;
}

async function signed(message: string, domain = MCDONALDS_DOMAIN, privateKey = MCD.privateKey): Promise<string> {
  const { signatures, errors } = await dkimSign(message, {
    canonicalization: "relaxed/simple",
    signatureData: [{ signingDomain: domain, selector: SELECTOR, privateKey }],
  });
  assert.deepEqual(errors, []);
  return signatures + message;
}

test("accepts a receipt McDonald's signed", async () => {
  const mail = await signed(direct());
  assert.deepEqual(await verifyFromMcDonalds(mail, resolver), { ok: true, selector: SELECTOR });
  assert.ok((await parseReceiptEmail(mail)).ok);
});

test("refuses a receipt changed after signing", async () => {
  // mailauth calls a body that no longer matches its hash "neutral".
  const mail = (await signed(direct())).replace("$1.49", "$0.01");
  assert.deepEqual(await verifyFromMcDonalds(mail, resolver), {
    ok: false,
    reason: `${MCDONALDS_DOMAIN} signature: neutral`,
  });
});

test("refuses a receipt signed with someone else's key", async () => {
  const mail = await signed(direct(), MCDONALDS_DOMAIN, OTHER.privateKey);
  assert.equal((await verifyFromMcDonalds(mail, resolver)).ok, false);
});

test("refuses a receipt signed by another domain", async () => {
  const mail = await signed(direct(), "example.com", OTHER.privateKey);
  assert.deepEqual(await verifyFromMcDonalds(mail, resolver), { ok: false, reason: `no ${MCDONALDS_DOMAIN} signature` });
});

test("refuses an unsigned receipt", async () => {
  assert.deepEqual(await verifyFromMcDonalds(direct(), resolver), { ok: false, reason: `no ${MCDONALDS_DOMAIN} signature` });
});

test("refuses a signed email whose From isn't McDonald's", async () => {
  const mail = await signed(direct("Someone <someone@example.com>"));
  assert.deepEqual(await verifyFromMcDonalds(mail, resolver), { ok: false, reason: "From is example.com" });
});

test("refuses a receipt that came through Apple's Hide My Email", async () => {
  assert.deepEqual(await verifyFromMcDonalds(RELAYED, resolver), {
    ok: false,
    reason: "From is privaterelay.appleid.com",
  });
});
