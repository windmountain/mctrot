import assert from "node:assert/strict";
import { test } from "node:test";
import { auth, setup } from "./helpers.ts";

const post = (app: Awaited<ReturnType<typeof setup>>["app"], url: string, payload?: object) =>
  app.inject({ method: "POST", url, headers: auth, ...(payload ? { payload } : {}) });

test("attempts: start, start again (same one), stop, stop again (409)", async () => {
  const { app } = await setup();
  const first = await post(app, "/attempts/start");
  assert.equal(first.statusCode, 201);
  const again = await post(app, "/attempts/start");
  assert.equal(again.statusCode, 200);
  assert.equal(again.json().id, first.json().id);
  const stop = await post(app, "/attempts/stop");
  assert.equal(stop.statusCode, 200);
  assert.ok(stop.json().endedAt >= stop.json().startedAt);
  assert.equal((await post(app, "/attempts/stop")).statusCode, 409);
});

test("attempts need the token", async () => {
  const { app } = await setup();
  for (const url of ["/attempts/start", "/attempts/stop"]) {
    assert.equal((await app.inject({ method: "POST", url })).statusCode, 401, url);
  }
});
