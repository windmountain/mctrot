// The upload page's outbox (post/app.js), run with a pretend page and phone.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

// The server's build runs these from api/ alone, and says where post/ is.
const code = readFileSync(join(process.env.MCTROT_POST_DIR ?? new URL("../../post/", import.meta.url).pathname, "app.js"), "utf8");
const settle = async () => {
  for (let i = 0; i < 60; i++) await new Promise((r) => setImmediate(r));
};

// Anything asked of it is another one of it.
function element(): any {
  const own: Record<string | symbol, unknown> = {};
  const it: any = new Proxy(function () {}, {
    get: (_, k) => (k in own ? own[k] : k === Symbol.toPrimitive ? () => "" : k === Symbol.iterator ? () => [][Symbol.iterator]() : k === "then" ? undefined : it),
    set: (_, k, v) => ((own[k] = v), true),
    apply: () => it,
  });
  return it;
}

function openPage(items: any[]) {
  const store = new Map(items.map((i) => [i.id, i]));
  const sent: any[] = [];
  const timers: { fn: () => void; ms: number }[] = [];
  const phone = { hang: false, hangSend: false };
  const indexedDB = {
    open() {
      const db = {
        transaction() {
          const t: any = {
            objectStore: () => ({
              put: (i: any) => void store.set(i.id, structuredClone(i)),
              delete: (id: string) => void store.delete(id),
              getAll: () => ({ result: [...store.values()].map((i) => structuredClone(i)) }),
            }),
          };
          if (!phone.hang) setImmediate(() => t.oncomplete());
          return t;
        },
      };
      const req: any = { result: db };
      setImmediate(() => req.onsuccess());
      return req;
    },
  };
  const fetch = async (url: string, init?: any) => {
    if (init?.method === "POST") {
      if (phone.hangSend) return new Promise((_, no) => init.signal.addEventListener("abort", () => no(new Error("timed out"))));
      sent.push({ url, ...JSON.parse(init.body) });
    }
    const json = url === "/auth/me" ? { signedIn: true, passkeys: 1 } : url === "/orders" ? { orders: [], stores: [] } : { items: [] };
    return { ok: true, status: 200, json: async () => json };
  };
  const aborts: AbortController[] = [];
  const globals: Record<string, unknown> = {
    window: { SimpleWebAuthnBrowser: {}, tus: {} },
    document: { getElementById: element, createElement: element, addEventListener() {}, visibilityState: "visible", querySelector: element, querySelectorAll: () => [] },
    navigator: {},
    console: { ...console, warn() {} },
    localStorage: { getItem: () => null, setItem() {} },
    indexedDB,
    fetch,
    AbortSignal: { timeout: () => (aborts.push(new AbortController()), aborts.at(-1)!.signal) },
    addEventListener() {},
    setInterval: (fn: () => void, ms: number) => timers.push({ fn, ms }),
    setTimeout: (fn: () => void, ms: number) => timers.push({ fn, ms }),
    clearTimeout: (n: number) => n && (timers[n - 1]!.fn = () => {}),
  };
  new Function(...Object.keys(globals), code)(...Object.values(globals));
  const go = async (ms: number) => {
    for (const t of timers.filter((t) => t.ms === ms)) t.fn();
    await settle();
  };
  return { store, sent, phone, aborts, go };
}

const eaten = (state: string) => ({ id: "a", kind: "answer", orderId: "o", eaten: true, storeName: "ACP", ts: 5, createdAt: 5, state });

test("an answer waiting in the outbox is sent, with the time it was given", async () => {
  const page = openPage([eaten("queued")]);
  await settle();
  assert.deepEqual(page.sent, [{ url: "/answers", orderId: "o", eaten: true, ts: 5 }]);
  assert.equal(page.store.size, 0);
});

test("one cut off while sending is sent when the page is reopened", async () => {
  const page = openPage([eaten("sending")]);
  await settle();
  assert.equal(page.sent.length, 1);
});

test("the outbox carries on after the phone's storage stops answering", async () => {
  const page = openPage([]);
  await settle();
  page.phone.hang = true;
  await page.go(5_000); // the page's own timer: it asks, and hears nothing
  page.phone.hang = false;
  page.store.set("a", eaten("queued"));
  await page.go(5_000); // gives up on that one
  await page.go(5_000);
  assert.equal(page.sent.length, 1);
});

test("a send that's never answered is given up on, and tried again", async () => {
  const page = openPage([eaten("queued")]);
  page.phone.hangSend = true;
  await settle();
  assert.equal(page.aborts.length, 1);
  page.phone.hangSend = false;
  page.aborts[0]!.abort();
  await settle();
  await page.go(5_000);
  assert.equal(page.sent.length, 1);
  assert.equal(page.store.size, 0);
});
