// 진짜 Worker 입구(fetch·scheduled)를 메모리 SQLite 위에서 돌리는 시험 도구 (12/17 점검).
// 그동안 길(route) 단위 테스트가 없어 '구독 갱신 길이 로그인 문 뒤에 있다' 같은 문제가 테스트를 통과했다.
// 바깥으로 나가는 요청은 모두 가짜 fetch 가 받는다 — 아무 데도 보내지 않는다.
import { readFileSync, readdirSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { vi } from "vitest";
import { D1Store } from "../../src/worker/d1store.js";
import { b64u, type PushSubscriptionJson } from "../../src/core/webpush.js";

const MIGRATIONS = new URL("../../migrations/", import.meta.url);

/** D1 흉내: 저장소 코드가 쓰는 prepare·bind·all·run·first·batch 만 */
export function sqliteD1() {
  const db = new DatabaseSync(":memory:");
  for (const f of readdirSync(MIGRATIONS).sort()) {
    try { db.exec(readFileSync(new URL(f, MIGRATIONS), "utf8")); } catch { /* 색인만 더하는 마이그레이션은 달라도 된다 */ }
  }
  let writes = 0;
  const isRead = (sql: string) => /^\s*(SELECT|WITH)\b/i.test(sql);
  const stmt = (sql: string, args: unknown[] = []): unknown => ({
    bind: (...a: unknown[]) => stmt(sql, a),
    all: async () => {
      if (isRead(sql)) return { success: true, results: db.prepare(sql).all(...(args as never[])), meta: { rows_read: 1, rows_written: 0, changes: 0 } };
      writes++;
      const r = db.prepare(sql).run(...(args as never[]));
      return { success: true, results: [], meta: { rows_read: 0, rows_written: 1, changes: Number(r.changes) } };
    },
    first: async () => db.prepare(sql).get(...(args as never[])) ?? null,
    run: async () => {
      writes++;
      const r = db.prepare(sql).run(...(args as never[]));
      return { success: true, results: [], meta: { changes: Number(r.changes), rows_read: 0, rows_written: 1 } };
    },
  });
  const d1 = {
    prepare: (sql: string) => stmt(sql),
    batch: async (list: { run: () => Promise<unknown> }[]) => { const out = []; for (const s of list) out.push(await s.run()); return out; },
  } as unknown as D1Database;
  return { db, d1, writes: () => writes };
}

export const SECRET = "test-operator-secret-0123456789";
export const PAY = { PAYAPP_USERID: "kewshop", PAYAPP_LINKKEY: "LK_test_key", PAYAPP_LINKVAL: "LV_secret_value", PAYAPP_REQUESTKEY: "RK_secret_key" };

/** 브라우저 흉내: 푸시 구독 하나와, 받은 본문(RFC 8291)을 푸는 함수 */
export async function fakeDevice(name: string) {
  const te = new TextEncoder();
  const kp = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
  const pub = new Uint8Array(await crypto.subtle.exportKey("raw", kp.publicKey));
  const auth = crypto.getRandomValues(new Uint8Array(16));
  const sub: PushSubscriptionJson = { endpoint: `https://push.example/send/${name}`, keys: { p256dh: b64u.encode(pub), auth: b64u.encode(auth) } };
  const hkdf = async (salt: Uint8Array, ikm: Uint8Array, info: Uint8Array, len: number) => {
    const k = await crypto.subtle.importKey("raw", ikm as BufferSource, "HKDF", false, ["deriveBits"]);
    return new Uint8Array(await crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt: salt as BufferSource, info: info as BufferSource }, k, len * 8));
  };
  const decrypt = async (body: Uint8Array): Promise<{ title: string; body: string; url?: string; tag?: string }> => {
    const salt = body.slice(0, 16), idlen = body[20], serverPub = body.slice(21, 21 + idlen), cipher = body.slice(21 + idlen);
    const sk = await crypto.subtle.importKey("raw", serverPub as BufferSource, { name: "ECDH", namedCurve: "P-256" }, false, []);
    const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: "ECDH", public: sk }, kp.privateKey, 256));
    const ikm = await hkdf(auth, shared, new Uint8Array([...te.encode("WebPush: info\0"), ...pub, ...serverPub]), 32);
    const cek = await hkdf(salt, ikm, te.encode("Content-Encoding: aes128gcm\0"), 16);
    const nonce = await hkdf(salt, ikm, te.encode("Content-Encoding: nonce\0"), 12);
    const aes = await crypto.subtle.importKey("raw", cek as BufferSource, "AES-GCM", false, ["decrypt"]);
    const plain = new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv: nonce as BufferSource }, aes, cipher as BufferSource));
    return JSON.parse(new TextDecoder().decode(plain.slice(0, -1)));
  };
  return { name, sub, decrypt };
}

export interface NetCall { url: string; method: string; body?: Uint8Array | string }

/** 바깥 요청을 모두 받아 적는 가짜 fetch. 푸시 주소는 201, 나머지는 200 */
export function fakeNet(reply?: (url: string) => Response | undefined) {
  const calls: NetCall[] = [];
  const fn = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const raw = init?.body;
    calls.push({ url, method: init?.method ?? "GET", body: raw instanceof Uint8Array ? raw : typeof raw === "string" ? raw : raw instanceof ArrayBuffer ? new Uint8Array(raw) : undefined });
    const custom = reply?.(url);
    if (custom) return custom;
    if (url.startsWith("https://push.example/")) return new Response(null, { status: 201 });
    return new Response('{"code":200}', { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  return { fn, calls, to: (prefix: string) => calls.filter((c) => c.url.startsWith(prefix)) };
}

/**
 * Worker 하나를 띄운다. 돌려주는 store 는 같은 데이터베이스를 보는 D1Store — 준비 데이터를 넣거나 결과를 읽을 때 쓴다.
 * 바깥 요청은 net 에 쌓인다 (전역 fetch 를 바꿔 둔다 — 테스트가 끝나면 vi.unstubAllGlobals()).
 */
export async function makeWorker(extraEnv: Record<string, unknown> = {}) {
  const net = fakeNet();
  vi.stubGlobal("fetch", net.fn);
  const worker = (await import("../../src/worker/index.js")).default as {
    fetch: (req: Request, env: unknown, ctx: unknown) => Promise<Response>;
    scheduled: (ctrl: unknown, env: unknown, ctx: unknown) => Promise<void>;
  };
  const s = sqliteD1();
  const env: Record<string, unknown> = { DB: s.d1, KEW_SECRET: SECRET, PUBLIC_URL: "https://koreasiren.com", ...PAY, ...extraEnv };
  const pending: Promise<unknown>[] = [];
  const ctx = { waitUntil: (p: Promise<unknown>) => { pending.push(Promise.resolve(p).catch(() => undefined)); } };
  const call = async (method: string, path: string, opts: { body?: unknown; form?: Record<string, string>; auth?: boolean; host?: string; headers?: Record<string, string> } = {}) => {
    const headers: Record<string, string> = { ...(opts.headers ?? {}) };
    let body: string | undefined;
    if (opts.form) { headers["content-type"] = "application/x-www-form-urlencoded"; body = new URLSearchParams(opts.form).toString(); }
    else if (opts.body !== undefined) { headers["content-type"] = "application/json"; body = JSON.stringify(opts.body); }
    if (opts.auth) headers.authorization = `Bearer ${SECRET}`;
    const res = await worker.fetch(new Request(`https://${opts.host ?? "koreasiren.com"}${path}`, { method, headers, body }), env, ctx);
    await Promise.all(pending.splice(0));
    const text = await res.text();
    let parsed: any;
    try { parsed = JSON.parse(text); } catch { parsed = undefined; }
    return { status: res.status, text, json: parsed, headers: res.headers };
  };
  return { worker, env, ctx, call, net, store: new D1Store(s.d1), ...s };
}
