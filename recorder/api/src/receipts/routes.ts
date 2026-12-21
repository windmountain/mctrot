// POST /receipts/mailgun: Mailgun's Route calls this when a receipt email
// to mcd-<slug>@mctrot.nyc has been stored (store(notify=...)).
//
// Answers: 200 once the email is dealt with, including when it's refused
// or isn't a receipt, so Mailgun stops; 401 for a call that isn't
// Mailgun's; 400 when the call lacks what we need (Mailgun retries, and
// the log says what was missing); 503 when it's worth trying again later.
import type { FastifyInstance } from "fastify";
import type { Db } from "../db.ts";
import { fetchStored, isMailgunStorageUrl, SeenTokens, signatureValid } from "./mailgun.ts";
import { ingestReceipt } from "./store.ts";
import type { Resolver } from "./verify.ts";

export type ReceiptDeps = {
  // Mailgun's HTTP webhook signing key; without it, the route refuses.
  webhookKey: string | undefined;
  // Mailgun's API key, to download the stored email.
  apiKey: string | undefined;
  // Where raw emails are kept.
  dir: string;
  resolver?: Resolver;
  fetch?: typeof fetch;
};

const BODY_LIMIT = 4_000_000; // Mailgun may include the parsed message too

export async function registerReceipts(app: FastifyInstance, db: Db, deps: ReceiptDeps) {
  const seen = new SeenTokens();

  await app.register(async (scope) => {
    // Mailgun posts form data, as multipart or urlencoded: let the web
    // platform's FormData read either. Only in this scope.
    for (const type of ["multipart/form-data", "application/x-www-form-urlencoded"]) {
      scope.addContentTypeParser(type, { parseAs: "buffer", bodyLimit: BODY_LIMIT }, (req, body, done) => {
        new Response(new Uint8Array(body as Buffer), { headers: { "content-type": String(req.headers["content-type"]) } })
          .formData()
          .then(
            (form) => done(null, form),
            (err: Error) => done(Object.assign(err, { statusCode: 400 })),
          );
      });
    }

    scope.post("/receipts/mailgun", async (req, reply) => {
      if (!deps.webhookKey || !deps.apiKey) {
        return reply.code(503).send({ error: "receipts aren't set up on this server" });
      }
      const form = req.body instanceof FormData ? req.body : new FormData();
      const field = (name: string) => {
        const v = form.get(name);
        return typeof v === "string" ? v : "";
      };

      const signed = { timestamp: field("timestamp"), token: field("token"), signature: field("signature") };
      if (!signatureValid(deps.webhookKey, signed) || !seen.first(signed.token)) {
        req.log.warn("receipts: a call that isn't Mailgun's (bad, old or repeated signature)");
        return reply.code(401).send({ error: "bad signature" });
      }

      const url = field("message-url");
      const recipient = field("recipient").toLowerCase();
      if (!url || !recipient) {
        req.log.warn({ fields: [...new Set(form.keys())] }, "receipts: no message-url or recipient");
        return reply.code(400).send({ error: "expected message-url and recipient" });
      }
      if (!isMailgunStorageUrl(url)) {
        req.log.warn({ url }, "receipts: message-url isn't Mailgun's storage");
        return reply.code(400).send({ error: "message-url isn't Mailgun's" });
      }

      let raw: Buffer;
      try {
        raw = await fetchStored(url, deps.apiKey, deps.fetch);
      } catch (err) {
        req.log.warn({ err }, "receipts: couldn't download the stored email");
        return reply.code(503).send({ error: "couldn't download the email; try again" });
      }

      const result = await ingestReceipt({ db, dir: deps.dir, resolver: deps.resolver }, raw, recipient);
      req.log.info({ recipient, ...result }, "receipts");
      if (result.result === "retry") return reply.code(503).send(result);
      return result;
    });
  });
}
