import assert from "node:assert/strict";
import { test } from "node:test";
import { auth, ORIGIN, setup, SITE, TOKEN } from "./helpers.ts";

const HOUR = 3_600_000;
const COVERED = ["/live", "/walk", "/guests/feed"];

test("before the curtain rises, the public gets no data", async () => {
  const { app } = await setup({ ingestToken: TOKEN, curtain: Date.now() + HOUR });
  for (const url of [...COVERED, "/live?x=1", "/%6Cive"]) {
    const res = await app.inject({ url, headers: { origin: SITE } });
    assert.equal(res.statusCode, 403, url);
    assert.deepEqual(Object.keys(res.json()).sort(), ["error", "opens"], url);
  }
  const forged = await app.inject({ url: "/live", cookies: { mctrot_session: String(Date.now() + HOUR) } });
  assert.equal(forged.statusCode, 403, "an unsigned cookie");
  assert.equal((await app.inject({ url: "/health" })).statusCode, 200, "the rest still answers");
});

test("before the curtain rises, my signed-in browser and the token get it", async () => {
  const { app } = await setup({ ingestToken: TOKEN, curtain: Date.now() + HOUR });
  const signIn = await app.inject({ method: "POST", url: "/auth/token", headers: { origin: ORIGIN }, payload: { token: TOKEN } });
  const cookies = { mctrot_session: signIn.cookies.find((c) => c.name === "mctrot_session")!.value };
  for (const url of COVERED) {
    const res = await app.inject({ url, cookies, headers: { origin: SITE } });
    assert.equal(res.statusCode, 200, url);
    // What a browser needs to let the site's page read it.
    assert.equal(res.headers["access-control-allow-origin"], SITE, url);
    assert.equal(res.headers["access-control-allow-credentials"], "true", url);
    assert.equal((await app.inject({ url, headers: auth })).statusCode, 200, url);
  }
});

test("once the curtain is up, or without one, it's public to any origin", async () => {
  for (const curtain of [Date.now() - 1, undefined]) {
    const { app } = await setup({ ingestToken: TOKEN, curtain });
    for (const url of COVERED) assert.equal((await app.inject({ url })).statusCode, 200, url);
    const elsewhere = await app.inject({ url: "/live", headers: { origin: "https://elsewhere.example" } });
    assert.equal(elsewhere.headers["access-control-allow-origin"], "*");
    assert.equal(elsewhere.headers["access-control-allow-credentials"], undefined);
  }
});
