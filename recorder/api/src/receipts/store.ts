// Taking in a receipt email, whichever way it arrived (Mailgun's webhook,
// src/receipts/routes.ts, or by hand, src/receipts/import.ts).
import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Db } from "../db.ts";
import { parseReceiptEmail, type Receipt } from "./parse.ts";
import { type Resolver, verifyFromMcDonalds } from "./verify.ts";

export type IngestDeps = {
  db: Db;
  // Where raw emails are kept (on the box: /var/lib/mctrot/receipts).
  dir: string;
  // DNS for the DKIM check; tests answer with their own key.
  resolver?: Resolver;
  now?: number;
};

export type Ingested =
  | { result: "stored"; id: string; status: "parsed" | "failed"; error?: string }
  | { result: "duplicate"; id: string }
  // Not stored at all: not from McDonald's, or from McDonald's but not a
  // receipt (sign-in codes, offers). Nothing of these is kept.
  | { result: "refused"; reason: string }
  | { result: "ignored"; reason: string }
  // Couldn't tell yet (DNS trouble): try again later.
  | { result: "retry"; reason: string };

export async function ingestReceipt(deps: IngestDeps, raw: Buffer, recipient: string): Promise<Ingested> {
  const { db } = deps;
  const verdict = await verifyFromMcDonalds(raw, deps.resolver);
  if (!verdict.ok) {
    return verdict.retry ? { result: "retry", reason: verdict.reason } : { result: "refused", reason: verdict.reason };
  }

  const parsed = await parseReceiptEmail(raw);
  if (!parsed.ok && parsed.error === "not a mobile order receipt") return { result: "ignored", reason: parsed.error };
  const id = parsed.ok ? parsed.receipt.messageId : messageIdOf(raw);
  if (!id) return { result: "ignored", reason: "no Message-ID" };
  if (db.prepare("select 1 from receipts where id = ?").get(id)) return { result: "duplicate", id };

  mkdirSync(deps.dir, { recursive: true, mode: 0o750 });
  const rawPath = join(deps.dir, `${createHash("sha256").update(id).digest("hex").slice(0, 32)}.eml`);
  writeFileSync(rawPath, raw, { mode: 0o640 });
  const now = deps.now ?? Date.now();

  db.transaction(() => {
    if (parsed.ok) insertParsed(db, parsed.receipt, recipient, rawPath, now);
    else {
      db.prepare(
        `insert into receipts (id, recipient, sent_at, received_at, status, error, raw_path)
         values (?, ?, ?, ?, 'failed', ?, ?)`,
      ).run(id, recipient, dateOf(raw) ?? now, now, parsed.error, rawPath);
    }
  })();
  return parsed.ok ? { result: "stored", id, status: "parsed" } : { result: "stored", id, status: "failed", error: parsed.error };
}

// A receipt already read, and trusted: ingestReceipt's last step, and how a
// rehearsal (tools/rehearse-walk.ts) puts in made-up ones.
export function insertParsed(db: Db, r: Receipt, recipient: string, rawPath: string, now: number) {
  db.prepare(
    `insert into receipts (id, recipient, sent_at, received_at, status, store_name, store_street,
       store_phone, merchant_id, subtotal_cents, tax_cents, total_cents, raw_path)
     values (?, ?, ?, ?, 'parsed', ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    r.messageId,
    recipient,
    r.sentAt,
    now,
    r.store.name,
    r.store.street,
    r.store.phone,
    r.store.merchantId,
    r.subtotalCents,
    r.taxCents,
    r.totalCents,
    rawPath,
  );
  const item = db.prepare(
    "insert into receipt_items (receipt_id, line, name, qty, price_cents, notes) values (?, ?, ?, ?, ?, ?)",
  );
  r.items.forEach((it, line) => item.run(r.messageId, line, it.name, it.qty, it.priceCents, JSON.stringify(it.notes)));
}

// For a receipt the parser couldn't read: enough of the headers to file it.
function header(raw: Buffer, name: string): string | undefined {
  const head = raw.toString("latin1").split(/\r?\n\r?\n/, 1)[0] ?? "";
  const m = head.match(new RegExp(`^${name}:[ \\t]*(.*(?:\\r?\\n[ \\t].*)*)`, "im"));
  return m?.[1]?.replace(/\r?\n[ \t]+/g, " ").trim();
}
const messageIdOf = (raw: Buffer) => header(raw, "Message-ID");
function dateOf(raw: Buffer): number | undefined {
  const t = Date.parse(header(raw, "Date") ?? "");
  return Number.isNaN(t) ? undefined : t;
}

export type StoredReceipt = {
  id: string;
  recipient: string;
  sentAt: number;
  status: "parsed" | "failed";
  error: string | null;
  store: { name: string | null; street: string | null; phone: string | null; merchantId: string | null };
  items: { name: string; qty: number; priceCents: number; notes: string[] }[];
  subtotalCents: number | null;
  taxCents: number | null;
  totalCents: number | null;
};

type ReceiptRow = {
  id: string;
  recipient: string;
  sent_at: number;
  status: "parsed" | "failed";
  error: string | null;
  store_name: string | null;
  store_street: string | null;
  store_phone: string | null;
  merchant_id: string | null;
  subtotal_cents: number | null;
  tax_cents: number | null;
  total_cents: number | null;
};

// Receipts sent between two times, oldest first.
export function receiptsBetween(db: Db, from: number, to: number): StoredReceipt[] {
  const rows = db
    .prepare("select * from receipts where sent_at >= ? and sent_at <= ? order by sent_at")
    .all(from, to) as ReceiptRow[];
  const items = db.prepare(
    "select name, qty, price_cents as priceCents, notes from receipt_items where receipt_id = ? order by line",
  );
  return rows.map((r) => ({
    id: r.id,
    recipient: r.recipient,
    sentAt: r.sent_at,
    status: r.status,
    error: r.error,
    store: { name: r.store_name, street: r.store_street, phone: r.store_phone, merchantId: r.merchant_id },
    items: (items.all(r.id) as { name: string; qty: number; priceCents: number; notes: string }[]).map((i) => ({
      ...i,
      notes: JSON.parse(i.notes) as string[],
    })),
    subtotalCents: r.subtotal_cents,
    taxCents: r.tax_cents,
    totalCents: r.total_cents,
  }));
}
