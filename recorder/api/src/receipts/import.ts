// Taking in a receipt email by hand, for one Mailgun's webhook missed
// (the recorder was down longer than Mailgun retries). Use the copy that
// was forwarded to the McTrotter, saved as .eml, unchanged: it still has to
// carry McDonald's signature.
//
//   MCTROT_DB=... MCTROT_RECEIPTS_DIR=... node src/receipts/import.ts <file.eml> <recipient>
//
// On the box: mctrot-receipt-import (host/api.nix).
import { readFileSync } from "node:fs";
import { openDb } from "../db.ts";
import { ingestReceipt } from "./store.ts";

const [file, recipient] = process.argv.slice(2);
if (!file || !recipient) {
  console.error("usage: import.ts <file.eml> <recipient, e.g. mcd-zach-rose@mctrot.nyc>");
  process.exit(2);
}
// "never": a schema mismatch must not wipe the database from here.
const { db } = openDb(process.env.MCTROT_DB ?? "dev.sqlite", "never");
const result = await ingestReceipt(
  { db, dir: process.env.MCTROT_RECEIPTS_DIR ?? "receipts" },
  readFileSync(file),
  recipient.toLowerCase(),
);
db.close();
console.log(JSON.stringify(result));
process.exit(result.result === "stored" || result.result === "duplicate" ? 0 : 1);
