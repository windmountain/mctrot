// Reading a McDonald's app receipt email: which store, what was bought,
// and what it cost. Written against the real email in
// test/fixtures/receipts/ ("Thanks for placing a mobile order!"), which is
// a single HTML part. Payment details (card type, last four, authorization)
// are never read out of it, so they can't end up in the database or on
// /live.
import PostalMime from "postal-mime";

export const RECEIPT_SUBJECT = "Thanks for placing a mobile order!";

export type ReceiptItem = {
  name: string;
  qty: number;
  priceCents: number; // the line's price as printed, for all of qty
  // Rows under an item that aren't items themselves. The one real receipt
  // so far has none, so this is a guess at how changes like "No Pickles"
  // would show.
  notes: string[];
};

export type Receipt = {
  messageId: string;
  sentAt: number; // ms since epoch, from the Date header
  store: {
    name: string; // e.g. "NYC-4040 BROADWY"
    street: string; // e.g. "4040 BROADWAY & 170"
    phone: string | null; // digits only
    merchantId: string | null; // e.g. "MCD-US-3095"
  };
  items: ReceiptItem[];
  subtotalCents: number;
  taxCents: number;
  totalCents: number;
};

export type Parsed = { ok: true; receipt: Receipt } | { ok: false; error: string };

export async function parseReceiptEmail(raw: Buffer | string): Promise<Parsed> {
  const mail = await PostalMime.parse(raw);
  if (!mail.html) return { ok: false, error: "no HTML part" };
  const lines = textLines(mail.html);
  if (mail.subject !== RECEIPT_SUBJECT && !lines.includes("Mobile Order Receipt")) {
    return { ok: false, error: "not a mobile order receipt" };
  }
  if (!mail.messageId) return { ok: false, error: "no Message-ID" };
  const sentAt = mail.date ? Date.parse(mail.date) : NaN;
  if (Number.isNaN(sentAt)) return { ok: false, error: "no usable Date header" };
  try {
    return { ok: true, receipt: { messageId: mail.messageId, sentAt, ...readBody(mail.html, lines) } };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

function readBody(html: string, lines: string[]): Omit<Receipt, "messageId" | "sentAt"> {
  // The store block follows the order's time ("03:47:22 PM") and ends at
  // its phone number.
  const timeAt = lines.findIndex((l) => /^\d{1,2}:\d{2}:\d{2} [AP]M$/.test(l));
  if (timeAt < 0) throw new Error("no order time");
  const name = lines[timeAt + 1];
  const street = lines[timeAt + 2];
  if (!name || !street) throw new Error("no store");
  const phoneLine = lines.slice(timeAt + 1, timeAt + 12).find((l) => /^\d{3}-\d{3}-\d{4}$/.test(l));
  const merchantAt = lines.indexOf("Merchant ID:");
  const merchantId = merchantAt >= 0 ? (lines[merchantAt + 1] ?? null) : null;

  const items = readItems(html);
  if (items.length === 0) throw new Error("no items");
  const subtotalCents = moneyAfter(lines, "Subtotal");
  const taxCents = moneyAfter(lines, "Tax Amount");
  const totalCents = moneyAfter(lines, "Total");

  // A receipt that doesn't add up was misread: better to fail loudly than
  // to put wrong numbers on /live.
  const sum = items.reduce((s, i) => s + i.priceCents, 0);
  if (sum !== subtotalCents) throw new Error(`items add up to ${sum}¢, subtotal says ${subtotalCents}¢`);
  if (subtotalCents + taxCents !== totalCents) {
    throw new Error(`subtotal ${subtotalCents}¢ + tax ${taxCents}¢ isn't total ${totalCents}¢`);
  }

  return {
    store: { name, street, phone: phoneLine ? phoneLine.replace(/\D/g, "") : null, merchantId },
    items,
    subtotalCents,
    taxCents,
    totalCents,
  };
}

// The items are rows of <table id="products">: name, "Qty 1", "$1.49".
function readItems(html: string): ReceiptItem[] {
  const start = html.indexOf('id="products"');
  if (start < 0) throw new Error("no products table");
  const end = html.indexOf("</table>", start);
  const table = html.slice(start, end < 0 ? undefined : end);
  const items: ReceiptItem[] = [];
  for (const row of table.split(/<tr\b/i).slice(1)) {
    const cells = [...row.matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/gi)].map((m) => clean(m[1] ?? ""));
    const text = cells.filter((c) => c !== "");
    if (text.length === 0) continue; // the grey rule between items
    if (text[0] === "Subtotal") break; // the totals share the table
    const qty = text[1]?.match(/^Qty (\d+)$/);
    const price = text[2] === undefined ? null : cents(text[2]);
    if (text.length === 3 && qty && price !== null) {
      items.push({ name: text[0]!, qty: Number(qty[1]), priceCents: price, notes: [] });
    } else {
      const last = items.at(-1);
      if (!last) throw new Error(`unexpected first row: ${text.join(" | ")}`);
      last.notes.push(text.join(" "));
    }
  }
  return items;
}

// The first dollar amount after a label. The receipt prints some amounts
// as "$" and "6.97" in separate cells, and plain numbers that aren't money
// (the tax rate, the base for tax) without a "$", so the "$" is required.
function moneyAfter(lines: string[], label: string): number {
  const at = lines.indexOf(label);
  if (at < 0) throw new Error(`no ${label}`);
  for (let i = at + 1; i < lines.length; i++) {
    const line = lines[i]!;
    const joined = line === "$" ? `$${lines[i + 1] ?? ""}` : line;
    const amount = joined.startsWith("$") ? cents(joined) : null;
    if (amount !== null) return amount;
  }
  throw new Error(`no amount after ${label}`);
}

function cents(s: string): number | null {
  const m = s.match(/^\$\s*(\d{1,4})\.(\d{2})$/);
  return m ? Number(m[1]) * 100 + Number(m[2]) : null;
}

// The HTML's visible text, one cell or block per line.
export function textLines(html: string): string[] {
  const body = html
    .replace(/<(style|script|head)\b[\s\S]*?<\/\1>/gi, "")
    .replace(/<br\b[^>]*>|<\/(td|th|tr|p|div|h\d|li|table)>/gi, "\n");
  return body
    .split("\n")
    .map(clean)
    .filter((l) => l !== "");
}

// One cell's text: tags gone, entities decoded, whitespace collapsed.
// Email preheaders pad with zero-width non-joiners; those go too.
function clean(fragment: string): string {
  return decodeEntities(fragment.replace(/<[^>]*>/g, " "))
    .replace(/[\u200b-\u200d\u2060\ufeff]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

const NAMED: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", reg: "®", trade: "™", copy: "©" };

function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, e: string) => {
    if (e[0] === "#") {
      const code = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : whole;
    }
    return NAMED[e.toLowerCase()] ?? whole;
  });
}
