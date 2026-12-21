import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { isMailgunStorageUrl, signatureValid } from "../src/receipts/mailgun.ts";
import { receiptsBetween } from "../src/receipts/store.ts";
import { setup } from "./helpers.ts";
import { direct, MAILGUN_API_KEY, notifyForm, signed, STORAGE, WEBHOOK_KEY } from "./receipt-helpers.ts";

const RECIPIENT = "mcd-zach-rose@mctrot.nyc";
const form = { "content-type": "application/x-www-form-urlencoded" };
const DEC_18 = Date.parse("2026-12-18T00:00:00Z");
const DEC_19 = Date.parse("2026-12-19T00:00:00Z");

// Mailgun has stored `mime` and calls the webhook about it.
async function deliver(s: Awaited<ReturnType<typeof setup>>, mime: string, key = "k1", fields = {}) {
  const url = `${STORAGE}/${key}`;
  s.mailgun.stored.set(url, mime);
  return s.app.inject({
    method: "POST",
    url: "/receipts/mailgun",
    headers: form,
    payload: notifyForm({ recipient: RECIPIENT, "message-url": url, ...fields }),
  });
}

test("stores a receipt McDonald's signed, downloaded with the API key", async () => {
  const s = await setup();
  const res = await deliver(s, await signed(direct()));
  assert.equal(res.statusCode, 200, res.body);
  assert.equal(res.json().result, "stored");
  assert.equal(res.json().status, "parsed");

  const [request] = s.mailgun.requests;
  assert.equal(request?.headers.get("accept"), "message/rfc2822");
  assert.equal(request?.headers.get("authorization"), `Basic ${Buffer.from(`api:${MAILGUN_API_KEY}`).toString("base64")}`);

  const [receipt, ...more] = receiptsBetween(s.db, DEC_18, DEC_19);
  assert.equal(more.length, 0);
  assert.equal(receipt?.recipient, RECIPIENT);
  assert.equal(receipt?.totalCents, 759);
  assert.deepEqual(
    receipt?.items.map((i) => i.name),
    ["Apple Slices", "Small French Fries", "Large Diet Coke®"],
  );
  // The raw email is kept on the box, nothing about payment in the table.
  const path = s.db.prepare("select raw_path from receipts").pluck().get() as string;
  assert.ok(path.startsWith(s.receiptsDir) && existsSync(path));
  assert.match(readFileSync(path, "latin1"), /DKIM-Signature/);
});

test("takes the same email once", async () => {
  const s = await setup();
  const mime = await signed(direct());
  assert.equal((await deliver(s, mime, "k1")).json().result, "stored");
  assert.equal((await deliver(s, mime, "k2")).json().result, "duplicate");
  assert.equal(receiptsBetween(s.db, DEC_18, DEC_19).length, 1);
});

test("refuses, and forgets, an email McDonald's didn't sign", async () => {
  const s = await setup();
  const res = await deliver(s, direct());
  assert.equal(res.statusCode, 200); // so Mailgun stops trying
  assert.deepEqual(res.json(), { result: "refused", reason: "no us.mcdonalds.com signature" });
  assert.equal(s.db.prepare("select count(*) from receipts").pluck().get(), 0);
});

test("ignores, and forgets, McDonald's email that isn't a receipt", async () => {
  const s = await setup();
  const code = [
    "From: McDonald's <DoNotReply_US@us.mcdonalds.com>",
    "To: mcd-zach-rose@mctrot.nyc",
    "Subject: Your verification code",
    "Message-ID: <code-1@us.mcdonalds.com>",
    "Date: Fri, 18 Dec 2026 20:00:00 +0000",
    "Content-Type: text/html; charset=utf-8",
    "",
    "<p>Your code is 123456</p>",
    "",
  ].join("\r\n");
  const res = await deliver(s, await signed(code));
  assert.deepEqual(res.json(), { result: "ignored", reason: "not a mobile order receipt" });
  assert.equal(s.db.prepare("select count(*) from receipts").pluck().get(), 0);
});

test("keeps a signed receipt it couldn't read, with why", async () => {
  const s = await setup();
  const res = await deliver(s, await signed(direct().replace("$1.49", "$1.59")));
  assert.equal(res.json().status, "failed");
  const [receipt] = receiptsBetween(s.db, DEC_18, DEC_19);
  assert.equal(receipt?.status, "failed");
  assert.equal(receipt?.error, "items add up to 707¢, subtotal says 697¢");
  assert.deepEqual(receipt?.items, []);
});

test("refuses a call that isn't Mailgun's", async () => {
  const s = await setup();
  s.mailgun.stored.set(`${STORAGE}/k1`, await signed(direct()));
  const fields = { recipient: RECIPIENT, "message-url": `${STORAGE}/k1` };
  const post = (payload: string) =>
    s.app.inject({ method: "POST", url: "/receipts/mailgun", headers: form, payload });

  assert.equal((await post(notifyForm(fields, { key: "wrong key" }))).statusCode, 401);
  const old = Math.floor(Date.now() / 1000) - 3600;
  assert.equal((await post(notifyForm(fields, { timestamp: old }))).statusCode, 401);
  assert.equal((await post(new URLSearchParams(fields).toString())).statusCode, 401);
  // A replayed call, even a genuine one, counts once.
  const once = notifyForm(fields);
  assert.equal((await post(once)).statusCode, 200);
  assert.equal((await post(once)).statusCode, 401);
  // Nothing was downloaded for the bad ones.
  assert.equal(s.mailgun.requests.length, 1);
});

test("never sends the API key anywhere but Mailgun", async () => {
  const s = await setup();
  for (const url of [
    "https://evil.example/v3/domains/mctrot.nyc/messages/k1",
    "https://api.eu.mailgun.net.evil.example/v3/x",
    "http://storage-europe-west1.api.eu.mailgun.net/v3/x",
    "https://user@api.eu.mailgun.net/v3/x",
  ]) {
    const res = await s.app.inject({
      method: "POST",
      url: "/receipts/mailgun",
      headers: form,
      payload: notifyForm({ recipient: RECIPIENT, "message-url": url }),
    });
    assert.equal(res.statusCode, 400, url);
  }
  assert.equal(s.mailgun.requests.length, 0);
});

test("asks Mailgun to try again when the download fails", async () => {
  const s = await setup();
  const res = await s.app.inject({
    method: "POST",
    url: "/receipts/mailgun",
    headers: form,
    payload: notifyForm({ recipient: RECIPIENT, "message-url": `${STORAGE}/missing` }),
  });
  assert.equal(res.statusCode, 503);
});

test("takes multipart form data too", async () => {
  const s = await setup();
  s.mailgun.stored.set(`${STORAGE}/k1`, await signed(direct()));
  const body = new FormData();
  for (const [k, v] of new URLSearchParams(notifyForm({ recipient: RECIPIENT, "message-url": `${STORAGE}/k1` }))) {
    body.append(k, v);
  }
  const req = new Request("http://x/", { method: "POST", body });
  const res = await s.app.inject({
    method: "POST",
    url: "/receipts/mailgun",
    headers: { "content-type": req.headers.get("content-type")! },
    payload: Buffer.from(await req.arrayBuffer()),
  });
  assert.equal(res.statusCode, 200, res.body);
  assert.equal(res.json().result, "stored");
});

test("signature check: Mailgun's documented scheme", () => {
  const now = Date.now();
  const params = new URLSearchParams(notifyForm({}, { timestamp: Math.floor(now / 1000), token: "a".repeat(50) }));
  const s = { timestamp: params.get("timestamp")!, token: params.get("token")!, signature: params.get("signature")! };
  assert.ok(signatureValid(WEBHOOK_KEY, s, now));
  assert.ok(!signatureValid("other", s, now));
  assert.ok(!signatureValid(WEBHOOK_KEY, { ...s, token: "b".repeat(50) }, now));
  assert.ok(!signatureValid(WEBHOOK_KEY, { ...s, signature: "zz" }, now));
});

test("storage URLs: Mailgun's hosts only", () => {
  assert.ok(isMailgunStorageUrl(`${STORAGE}/k1`));
  assert.ok(isMailgunStorageUrl("https://api.eu.mailgun.net/v3/domains/mctrot.nyc/messages/k1"));
  assert.ok(isMailgunStorageUrl("https://storage-us-east4.api.mailgun.net/v3/domains/mctrot.nyc/messages/k1"));
  assert.ok(!isMailgunStorageUrl("https://api.eu.mailgun.net:8443/v3/x"));
  assert.ok(!isMailgunStorageUrl("https://mailgun.net/v3/x"));
  assert.ok(!isMailgunStorageUrl("not a url"));
});
