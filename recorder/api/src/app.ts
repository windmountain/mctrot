import { readFileSync } from "node:fs";
import { join } from "node:path";
import cookie from "@fastify/cookie";
import Fastify, { type FastifyInstance } from "fastify";
import { z } from "zod";
import { startAttempt, stopAttempt } from "./attempts.ts";
import { requireToken, same, tokenMatches } from "./auth.ts";
import { type Db, dbStatus } from "./db.ts";
import { live } from "./live.ts";
import type { RadioProgram } from "./radio.ts";
import { deletePost, editPost, sentItems } from "./manage.ts";
import {
  authenticate,
  authenticationOptions,
  passkeyCount,
  registerPasskey,
  registrationOptions,
} from "./passkeys.ts";
import type { RoutePlan } from "./plan.ts";
import { deleteHandOrder, openOrders, orders, recordAnswer, recordHandOrder, storesNearby } from "./orders.ts";
import { lastPoints, OverlandBatch, storePoints } from "./points.ts";
import { postStatuses } from "./jobs.ts";
import { MAX_TEXT, recordTextPost } from "./posts.ts";
import { endSession, hasSession, requireWriter, startSession } from "./session.ts";
import type { Mailer } from "./guests/mail.ts";
import { registerGuests } from "./guests/routes.ts";
import type { Nutrition } from "./receipts/nutrition.ts";
import { type ReceiptDeps, registerReceipts } from "./receipts/routes.ts";
import { registerUploads } from "./uploads.ts";
import { walkSince } from "./walk.ts";

export type AppDeps = {
  db: Db;
  plan: RoutePlan;
  // Git revision of the deployed flake; changes with every deploy.
  version: string;
  startedAt: Date;
  // Overland's access token. Also signs in the upload page the first time,
  // and lets curl post, answer and start attempts.
  ingestToken: string | undefined;
  // Signs the upload page's session cookie; without it, no sign-in.
  sessionSecret: string | undefined;
  // Where the upload page is served from, and the passkeys' domain.
  origin: string;
  rpID: string;
  // The upload page's files (recorder/post/).
  postDir: string;
  // Where finished uploads wait for the worker, and where the media
  // folder is served (e.g. "https://media.mctrot.nyc").
  uploadDir: string;
  mediaUrl: string;
  // The media folder itself, so a deleted post's files go too.
  mediaDir: string;
  // McTrot radio's program, for now playing (src/radio.ts); none: off air.
  radioProgram?: () => RadioProgram | null;
  // Guest accounts (src/guests/), always on. siteOrigin is the public
  // site whose /live calls them (https://mctrot.nyc); mailer sends their
  // sign-in codes.
  guests: { siteOrigin: string; mailer: Mailer };
  // McDonald's receipt emails, from Mailgun (src/receipts/). Without the
  // keys, POST /receipts/mailgun answers 503.
  receipts?: ReceiptDeps;
  // Looks up what's on them (src/receipts/nutrition.ts); none: no calories.
  nutrition?: Nutrition;
  // Until this time (ms since epoch), what the public page shows is only
  // for me: see the curtain, below. Unset: always public.
  curtain?: number;
  // The clock /walk goes by; a rehearsal has its own (tools/rehearse-walk.ts).
  now?: () => number;
  logger?: boolean;
};

// What the curtain covers: the public page's data, and guests' comments
// (which name the posts they're on).
const CURTAINED = new Set(["/live", "/walk", "/guests/feed"]);

// When it happened (ms since epoch or an ISO time; default now), and an id
// from the phone's outbox so a retried upload can't count twice.
const when = z.union([z.number().int(), z.string().refine((s) => !Number.isNaN(Date.parse(s)))]);
const toMs = (t: number | string | undefined) =>
  t === undefined ? Date.now() : typeof t === "number" ? t : Date.parse(t);

const OrderBody = z.object({ id: z.string().min(1).max(100), storeId: z.string(), ts: when.optional() });

// orderId can be a receipt's Message-ID, hence the longer limit. storeId:
// only for an order whose receipt didn't say.
const AnswerBody = z.object({
  orderId: z.string().min(1).max(1000),
  eaten: z.boolean(),
  storeId: z.string().optional(),
  ts: when.optional(),
});

const PostBody = z.object({
  id: z.string().min(1).max(100),
  ts: when.optional(),
  type: z.literal("text"),
  text: z.string().trim().min(1).max(MAX_TEXT),
});

// A text post's new text, or a DoubleTake pair's new order.
const EditBody = z.union([
  z.object({ text: z.string().trim().min(1).max(MAX_TEXT) }).strict(),
  z.object({ order: z.enum(["AB", "BA"]) }).strict(),
]);

// The upload page's files, and the WebAuthn browser library it loads.
const webauthnBrowser = new URL(
  "../node_modules/@simplewebauthn/browser/dist/bundle/index.umd.min.js",
  import.meta.url,
);
const tusBrowser = new URL("../node_modules/tus-js-client/dist/tus.min.js", import.meta.url);
const POST_FILES: Record<string, { file: string | URL; type: string }> = {
  "/post": { file: "index.html", type: "text/html; charset=utf-8" },
  "/post/app.js": { file: "app.js", type: "text/javascript; charset=utf-8" },
  // Guests' comments to approve (src/guests/).
  "/post/comments.js": { file: "comments.js", type: "text/javascript; charset=utf-8" },
  "/post/manifest.webmanifest": { file: "manifest.webmanifest", type: "application/manifest+json" },
  "/post/webauthn.js": { file: webauthnBrowser, type: "text/javascript; charset=utf-8" },
  "/post/tus.js": { file: tusBrowser, type: "text/javascript; charset=utf-8" },
  // Its icons, "McTrot / CTRL" (scripts/render_studio_icons.mjs).
  "/post/icons/favicon.svg": { file: "icons/favicon.svg", type: "image/svg+xml" },
  "/post/icons/favicon.ico": { file: "icons/favicon.ico", type: "image/x-icon" },
  "/post/icons/apple-touch-icon.png": { file: "icons/apple-touch-icon.png", type: "image/png" },
  "/post/icons/icon-192.png": { file: "icons/icon-192.png", type: "image/png" },
  "/post/icons/icon-512.png": { file: "icons/icon-512.png", type: "image/png" },
  // The guest account pages' icons (src/guests/pages.ts): copies of the
  // site's own (website/), since this flake can't reach them.
  "/account/icons/favicon.svg": { file: "account-icons/favicon.svg", type: "image/svg+xml" },
  "/account/icons/favicon.ico": { file: "account-icons/favicon.ico", type: "image/x-icon" },
  "/account/icons/apple-touch-icon.png": { file: "account-icons/apple-touch-icon.png", type: "image/png" },
};

export async function buildApp(deps: AppDeps): Promise<FastifyInstance> {
  const { db, plan, ingestToken } = deps;
  const session = { origin: deps.origin };
  const passkeys = { origin: deps.origin, rpID: deps.rpID };
  const app = Fastify({ logger: deps.logger ?? false });
  // Without a session secret (only ever locally), a random one keeps the
  // cookie plugin and guest accounts working until a restart; the upload
  // page's sign-in refuses anyway (see /auth/token and /auth/login/verify).
  const secret = deps.sessionSecret ?? crypto.randomUUID();
  await app.register(cookie, { secret });

  const writer = (req: Parameters<typeof requireWriter>[2], reply: Parameters<typeof requireWriter>[3]) =>
    requireWriter(ingestToken, session, req, reply);

  // The curtain: until it rises, only my signed-in browser (or the ingest
  // token) gets the public page's data. The page itself shows everyone else
  // a countdown (website/<mctrotter>/<date>/index.html). Before every route,
  // since a hook only covers the routes registered after it.
  app.addHook("onRequest", async (req, reply) => {
    const route = req.routeOptions.url;
    if (route === undefined || !CURTAINED.has(route)) return;
    if (route === "/live" || route === "/walk") {
      // Public data, so any origin may read it. The site's own page may
      // also send my session cookie, which "*" doesn't allow.
      const fromSite = req.headers.origin === deps.guests.siteOrigin;
      reply.header("access-control-allow-origin", fromSite ? deps.guests.siteOrigin : "*");
      if (fromSite) reply.header("access-control-allow-credentials", "true");
      reply.header("vary", "origin");
      reply.header("cache-control", "no-store");
    }
    if (deps.curtain === undefined || Date.now() >= deps.curtain) return;
    if (hasSession(req) || tokenMatches(ingestToken, req)) return;
    return reply.code(403).send({ error: "not yet", opens: new Date(deps.curtain).toISOString() });
  });

  app.get("/", async () => "hello from mctrot\n");

  app.get("/health", async (_req, reply) => {
    const database = dbStatus(db);
    reply.code(database.ok ? 200 : 503);
    return {
      version: deps.version,
      startedAt: deps.startedAt.toISOString(),
      uptimeSeconds: Math.round((Date.now() - deps.startedAt.getTime()) / 1000),
      database,
      stores: plan.stores.length,
      secrets: {
        ingestToken: ingestToken !== undefined,
        sessionSecret: deps.sessionSecret !== undefined,
        mailgunWebhookKey: deps.receipts?.webhookKey !== undefined,
      },
    };
  });

  // Overland's batches. Anything but {"result":"ok"} makes Overland keep
  // the batch and retry, so individual bad points are skipped rather than
  // failing the batch: one odd point must never block the queue.
  app.post("/ingest", async (req, reply) => {
    if (!requireToken(ingestToken, req, reply)) return reply;
    const batch = OverlandBatch.safeParse(req.body);
    if (!batch.success) {
      return reply.code(400).send({ error: "expected {locations: [...]}" });
    }
    const result = storePoints(db, batch.data.locations);
    req.log.info(result, "ingest");
    return { result: "ok" };
  });

  // Starting while one runs returns the running one (a retry is harmless).
  app.post("/attempts/start", async (req, reply) => {
    if (!writer(req, reply)) return reply;
    const { attempt, created } = startAttempt(db);
    reply.code(created ? 201 : 200);
    return attempt;
  });

  app.post("/attempts/stop", async (req, reply) => {
    if (!writer(req, reply)) return reply;
    const stopped = stopAttempt(db);
    if (!stopped) return reply.code(409).send({ error: "no attempt is running" });
    return stopped;
  });

  // --- Orders: eaten, or not (src/orders.ts) ------------------------------

  // The upload page's cards, and the stores to pick from without a receipt.
  app.get("/orders", async (req, reply) => {
    if (!writer(req, reply)) return reply;
    reply.header("cache-control", "no-store");
    const all = orders(db, plan);
    return { orders: openOrders(all), stores: storesNearby(db, plan, all) };
  });

  const inPlan = (storeId: string) => plan.stores.some((s) => s.id === storeId);

  // An order whose receipt didn't come.
  app.post("/orders", async (req, reply) => {
    if (!writer(req, reply)) return reply;
    const body = OrderBody.safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: "expected {id, storeId, ts?: ms or ISO time}" });
    const { id, storeId } = body.data;
    if (!inPlan(storeId)) return reply.code(400).send({ error: `no store ${storeId} in the route plan` });
    const ts = toMs(body.data.ts);
    const recorded = recordHandOrder(db, id, storeId, ts);
    reply.code(recorded ? 201 : 200);
    return { id, storeId, ts, recorded };
  });

  // Eaten, or not. Answering again changes it.
  app.post("/answers", async (req, reply) => {
    if (!writer(req, reply)) return reply;
    const body = AnswerBody.safeParse(req.body);
    if (!body.success) {
      return reply.code(400).send({ error: "expected {orderId, eaten: true or false, storeId?, ts?: ms or ISO time}" });
    }
    const { orderId, eaten, storeId } = body.data;
    if (storeId !== undefined && !inPlan(storeId)) return reply.code(400).send({ error: `no store ${storeId} in the route plan` });
    const ts = toMs(body.data.ts);
    const result = recordAnswer(db, plan, { orderId, eaten, ts, storeId });
    if (result === "no-order") return reply.code(404).send({ error: "no such order" });
    if (result === "no-store") return reply.code(400).send({ error: "which McDonald's? The receipt doesn't say: send storeId" });
    return { orderId, eaten, ts };
  });

  app.post("/posts", async (req, reply) => {
    if (!writer(req, reply)) return reply;
    const body = PostBody.safeParse(req.body);
    if (!body.success) {
      return reply
        .code(400)
        .send({ error: `expected {id, ts?, type: "text", text: 1 to ${MAX_TEXT} characters}` });
    }
    const ts = toMs(body.data.ts);
    const recorded = recordTextPost(db, body.data.id, ts, body.data.text);
    reply.code(recorded ? 201 : 200);
    return { id: body.data.id, ts, recorded };
  });

  // --- Fixing mistakes from the upload page --------------------------------

  // Everything sent, newest first, whatever its status: the page's list of
  // what can be deleted or edited.
  app.get("/sent", async (req, reply) => {
    if (!writer(req, reply)) return reply;
    reply.header("cache-control", "no-store");
    return { items: sentItems(db, plan, deps.mediaUrl) };
  });

  // Deleting is for good: there's no undo.
  app.delete("/orders/:id", async (req, reply) => {
    if (!writer(req, reply)) return reply;
    const { id } = req.params as { id: string };
    if (!deleteHandOrder(db, id)) return reply.code(404).send({ error: "no such order made by hand" });
    return { deleted: id };
  });

  app.delete("/posts/:id", async (req, reply) => {
    if (!writer(req, reply)) return reply;
    const { id } = req.params as { id: string };
    if (!deletePost(db, id, deps.mediaDir)) return reply.code(404).send({ error: "no such post" });
    return { deleted: id };
  });

  app.patch("/posts/:id", async (req, reply) => {
    if (!writer(req, reply)) return reply;
    const { id } = req.params as { id: string };
    const body = EditBody.safeParse(req.body);
    if (!body.success) {
      return reply
        .code(400)
        .send({ error: `expected {text: 1 to ${MAX_TEXT} characters} or {order: "AB" or "BA"}` });
    }
    const result = editPost(db, id, body.data);
    if (result === "missing") return reply.code(404).send({ error: "no such post" });
    if (result === "wrong-type") {
      return reply
        .code(400)
        .send({ error: "text is for text posts, and order for DoubleTake pairs; nothing else can be edited" });
    }
    return { id, ...body.data };
  });

  // The live 3D walk, 20 minutes behind (src/walk.ts): all of it, or what's
  // new after a time (ms).
  app.get("/walk", async (req) => {
    const after = Number((req.query as { after?: string }).after ?? 0);
    return walkSince(db, plan, Number.isFinite(after) ? after : 0, (deps.now ?? Date.now)(), deps.nutrition);
  });

  registerUploads(app, db, deps.uploadDir, writer);

  // Receipts from the McDonald's app, via Mailgun (src/receipts/).
  await registerReceipts(app, db, deps.receipts ?? { webhookKey: undefined, apiKey: undefined, dir: "receipts" });

  // Guests who like and comment (src/guests/). The session secret also
  // hashes their sign-in codes.
  await registerGuests(app, {
    db,
    secret,
    apiOrigin: deps.origin,
    siteOrigin: deps.guests.siteOrigin,
    mailer: deps.guests.mailer,
    writer,
  });

  // Where uploaded posts are: "processing" until the worker is done. The
  // upload page polls this for what's in its outbox.
  app.get("/posts/status", async (req, reply) => {
    if (!writer(req, reply)) return reply;
    const ids = String((req.query as { ids?: string }).ids ?? "")
      .split(",")
      .filter(Boolean)
      .slice(0, 100);
    return postStatuses(db, ids);
  });

  // --- Signing in to the upload page --------------------------------------

  app.get("/auth/me", async (req) => ({
    signedIn: hasSession(req),
    passkeys: passkeyCount(db),
    canSignIn: deps.sessionSecret !== undefined,
  }));

  // The first time (or if Face ID fails): the ingest token, typed into the
  // page, starts a session.
  app.post("/auth/token", async (req, reply) => {
    if (deps.sessionSecret === undefined) return reply.code(503).send({ error: "no session secret" });
    const token = (req.body as { token?: unknown } | undefined)?.token;
    if (typeof token !== "string" || ingestToken === undefined || !same(token.trim(), ingestToken)) {
      return reply.code(401).send({ error: "wrong token" });
    }
    startSession(reply, session);
    return { signedIn: true };
  });

  app.post("/auth/register/options", async (req, reply) => {
    if (!writer(req, reply)) return reply;
    return registrationOptions(db, passkeys);
  });

  app.post("/auth/register/verify", async (req, reply) => {
    if (!writer(req, reply)) return reply;
    const body = req.body as { flowId?: unknown; response?: unknown } | undefined;
    const ok = await registerPasskey(db, passkeys, body?.flowId, body?.response as never);
    if (!ok) return reply.code(400).send({ error: "couldn't verify that passkey" });
    return { registered: true, passkeys: passkeyCount(db) };
  });

  app.post("/auth/login/options", async (_req, reply) => {
    if (passkeyCount(db) === 0) return reply.code(409).send({ error: "no passkey registered yet" });
    return authenticationOptions(db, passkeys);
  });

  app.post("/auth/login/verify", async (req, reply) => {
    if (deps.sessionSecret === undefined) return reply.code(503).send({ error: "no session secret" });
    const body = req.body as { flowId?: unknown; response?: unknown } | undefined;
    const ok = await authenticate(db, passkeys, body?.flowId, body?.response as never);
    if (!ok) return reply.code(401).send({ error: "couldn't verify that passkey" });
    startSession(reply, session);
    return { signedIn: true };
  });

  app.post("/auth/signout", async (_req, reply) => {
    endSession(reply);
    return { signedIn: false };
  });

  // --- The upload page ------------------------------------------------------

  // Thumbnails in the page's Sent list come from the media host.
  const mediaOrigin = new URL(deps.mediaUrl).origin;
  for (const [path, { file, type }] of Object.entries(POST_FILES)) {
    app.get(path, async (_req, reply) => {
      const body = readFileSync(typeof file === "string" ? join(deps.postDir, file) : file);
      reply.header("content-type", type);
      reply.header("cache-control", "no-cache");
      // Only this origin's own scripts and requests; no third parties.
      reply.header(
        "content-security-policy",
        `default-src 'self'; img-src 'self' data: blob: ${mediaOrigin}; media-src 'self' blob:; style-src 'self' 'unsafe-inline'`,
      );
      return body;
    });
  }

  // --- Public and debug ------------------------------------------------------

  // The public page's one call (website/live.html, on another origin).
  // Its headers, and who may read it before the curtain rises, are above.
  app.get("/live", async () => live(db, plan, deps.mediaUrl, Date.now(), deps.radioProgram?.() ?? null, deps.nutrition));

  // The latest stored points, newest first. Token-protected: it's my
  // location, whether or not an attempt is running.
  app.get("/debug/points", async (req, reply) => {
    if (!requireToken(ingestToken, req, reply)) return reply;
    const last = Number((req.query as { last?: string }).last ?? 10);
    const n = Number.isInteger(last) ? Math.min(Math.max(last, 1), 1000) : 10;
    return lastPoints(db, n);
  });

  return app;
}
