import assert from "node:assert/strict";
import { test } from "node:test";
import { parseReceiptEmail } from "../src/receipts/parse.ts";
import { MCDONALDS_DOMAIN, verifyFromMcDonalds } from "../src/receipts/verify.ts";
import { direct, OTHER, RELAYED, resolver, SELECTOR, signed } from "./receipt-helpers.ts";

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

// --- Is it from McDonald's? Our own key stands in for theirs (receipt-helpers.ts).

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
