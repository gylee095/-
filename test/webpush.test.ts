// 웹 푸시 (2026-11-04): 암호화를 브라우저 쪽 절차(RFC 8291)로 되풀어 같은 글이 나오는지, VAPID 서명이 공개키로 검증되는지,
// 구독 저장·끝난 구독 정리·sendPush 묶음 발송을 본다.
import { describe, expect, it } from "vitest";
import { addSub, b64u, broadcastWebPush, encryptPayload, generateVapidKeys, loadSubs, removeSub, sendWebPush, vapidAuthorization, type PushSubscriptionJson } from "../src/core/webpush.js";
import { sendPush } from "../src/core/notify.js";
import { MemoryStore } from "../src/core/store.js";

const te = new TextEncoder();
const td = new TextDecoder();

/** 브라우저 흉내: 수신 키 쌍과 auth 를 만들고, 받은 본문을 RFC 8291 대로 푼다 */
async function fakeBrowser() {
  const kp = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
  const pub = new Uint8Array(await crypto.subtle.exportKey("raw", kp.publicKey));
  const auth = crypto.getRandomValues(new Uint8Array(16));
  const sub: PushSubscriptionJson = { endpoint: "https://push.example/send/abc", keys: { p256dh: b64u.encode(pub), auth: b64u.encode(auth) } };
  const hkdf = async (salt: Uint8Array, ikm: Uint8Array, info: Uint8Array, len: number) => {
    const k = await crypto.subtle.importKey("raw", ikm as BufferSource, "HKDF", false, ["deriveBits"]);
    return new Uint8Array(await crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt: salt as BufferSource, info: info as BufferSource }, k, len * 8));
  };
  const decrypt = async (body: Uint8Array) => {
    const salt = body.slice(0, 16);
    const idlen = body[20];
    const serverPub = body.slice(21, 21 + idlen);
    const cipher = body.slice(21 + idlen);
    const sk = await crypto.subtle.importKey("raw", serverPub as BufferSource, { name: "ECDH", namedCurve: "P-256" }, false, []);
    const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: "ECDH", public: sk }, kp.privateKey, 256));
    const info = new Uint8Array([...te.encode("WebPush: info\0"), ...pub, ...serverPub]);
    const ikm = await hkdf(auth, shared, info, 32);
    const cek = await hkdf(salt, ikm, te.encode("Content-Encoding: aes128gcm\0"), 16);
    const nonce = await hkdf(salt, ikm, te.encode("Content-Encoding: nonce\0"), 12);
    const aes = await crypto.subtle.importKey("raw", cek as BufferSource, "AES-GCM", false, ["decrypt"]);
    const plain = new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv: nonce as BufferSource }, aes, cipher as BufferSource));
    expect(plain[plain.length - 1]).toBe(2); // 마지막 레코드 구분자
    return td.decode(plain.slice(0, -1));
  };
  return { sub, decrypt };
}

describe("암호화·서명", () => {
  it("브라우저가 풀면 같은 글이 나온다 (aes128gcm, 헤더 rs=4096·keyid 65바이트)", async () => {
    const b = await fakeBrowser();
    const msg = JSON.stringify({ title: "3단계 위기 (약 15%) 나빠짐", body: "지금 한반도 상황 : …", url: "https://kew.example" });
    const enc = await encryptPayload(b.sub, msg);
    expect(Array.from(enc.slice(16, 20))).toEqual([0, 0, 16, 0]);
    expect(enc[20]).toBe(65);
    expect(await b.decrypt(enc)).toBe(msg);
  });

  it("VAPID 서명은 공개키로 검증되고 aud 는 푸시 서버 주소, 만료는 12시간", async () => {
    const k = await generateVapidKeys();
    const now = Date.UTC(2026, 10, 4, 3, 0);
    const h = await vapidAuthorization({ ...k, subject: "https://kew.example" }, "https://web.push.apple.com/QW1p", now);
    const m = /^vapid t=([^,]+), k=(.+)$/.exec(h)!;
    expect(m[2]).toBe(k.publicKey);
    const [hd, pl, sig] = m[1].split(".");
    const payload = JSON.parse(td.decode(b64u.decode(pl)));
    expect(payload).toEqual({ aud: "https://web.push.apple.com", exp: Math.floor(now / 1000) + 12 * 3600, sub: "https://kew.example" });
    const raw = b64u.decode(k.publicKey);
    const pub = await crypto.subtle.importKey("raw", raw as BufferSource, { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]);
    expect(await crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, pub, b64u.decode(sig) as BufferSource, te.encode(`${hd}.${pl}`))).toBe(true);
  });

  it("보내기: 헤더와 상태 처리 (201 성공, 410 은 끝난 구독)", async () => {
    const b = await fakeBrowser();
    const k = { ...(await generateVapidKeys()), subject: "mailto:x@example.com" };
    const seen: any[] = [];
    const f = (async (u: string, init: any) => { seen.push({ u, h: init.headers }); return new Response("", { status: 201 }); }) as unknown as typeof fetch;
    const r = await sendWebPush(k, b.sub, { title: "t", body: "b" }, f);
    expect(r.ok).toBe(true);
    expect(seen[0].u).toBe(b.sub.endpoint);
    expect(seen[0].h["Content-Encoding"]).toBe("aes128gcm");
    expect(seen[0].h.Authorization).toMatch(/^vapid t=/);
    const gone = await sendWebPush(k, b.sub, { title: "t", body: "b" }, (async () => new Response("gone", { status: 410 })) as unknown as typeof fetch);
    expect(gone).toMatchObject({ ok: false, gone: true, status: 410 });
  });
});

describe("구독 저장과 묶음 발송", () => {
  it("같은 주소는 하나만, 끝난 구독(410)만 지운다 — 일시 오류(500)는 여러 번이어도 남긴다 (11/24)", async () => {
    const store = new MemoryStore();
    const a = await fakeBrowser(), b = await fakeBrowser();
    b.sub.endpoint = "https://push.example/send/def";
    await addSub(store, a.sub, "owner", 1);
    await addSub(store, a.sub, "owner", 2);
    await addSub(store, b.sub, "public", 3);
    expect((await loadSubs(store)).map((s) => s.who)).toEqual(["owner", "public"]);
    const f = (async (u: string) => new Response("", { status: u.endsWith("def") ? 410 : 201 })) as unknown as typeof fetch;
    const r = await broadcastWebPush(store, "https://kew.example", { title: "t", body: "b" }, f);
    expect(r).toMatchObject({ sent: 1, failed: 1, removed: 1, total: 2, skipped: 0 });
    expect((await loadSubs(store)).map((s) => s.endpoint)).toEqual([a.sub.endpoint]);
    const bad = (async () => new Response("", { status: 500 })) as unknown as typeof fetch;
    for (let i = 0; i < 5; i++) await broadcastWebPush(store, "https://kew.example", { title: "t", body: "b" }, bad);
    expect((await loadSubs(store)).map((x) => [x.fails, x.lastStatus])).toEqual([[5, 500]]);
    expect(JSON.parse((await store.getKv("push:last"))!)).toMatchObject({ total: 1, sent: 0, failed: 1, statuses: { "500": 1 } });
    await broadcastWebPush(store, "https://kew.example", { title: "t", body: "b" }, f); // 다시 되면 실패 기록은 지운다
    expect((await loadSubs(store)).map((x) => [x.fails, x.lastStatus])).toEqual([[0, undefined]]);
    // 브라우저가 구독을 바꾸면 옛 주소를 새 주소로 (등급은 그대로)
    const { renewSub } = await import("../src/core/webpush.js");
    expect(await renewSub(store, "https://nope", b.sub, 9)).toBe(false);
    expect(await renewSub(store, a.sub.endpoint, b.sub, 9)).toBe(true);
    expect((await loadSubs(store)).map((x) => [x.endpoint, x.who])).toEqual([[b.sub.endpoint, "owner"]]);
    await removeSub(store, b.sub.endpoint);
    expect(await removeSub(store, "x")).toEqual({ count: 0 });
  });

  it("sendPush 는 Bark 와 함께 웹 푸시 구독자에게도 보낸다; 구독자가 없으면 건너뛴다", async () => {
    const store = new MemoryStore();
    const calls: string[] = [];
    const f = (async (u: string) => { calls.push(u); return new Response("{}", { status: 200 }); }) as unknown as typeof fetch;
    const env = { BARK_KEY: "k", DASHBOARD_URL: "https://kew.example" } as any;
    const r0 = await sendPush(env, { title: "t", body: "b", priority: 3 }, f, store);
    expect(r0.find((x) => x.channel === "webpush")).toBeUndefined(); // 구독자 없음 → 결과에 넣지 않는다 (Bark 실패를 가리지 않게)
    const a = await fakeBrowser();
    await addSub(store, a.sub, "owner", 1);
    const r1 = await sendPush(env, { title: "t", body: "b", priority: 3 }, f, store);
    expect(r1.map((x) => x.channel).sort()).toEqual(["bark", "webpush"]);
    expect(calls).toContain(a.sub.endpoint);
  });

  it("잘못된 구독 정보는 거부", async () => {
    const store = new MemoryStore();
    await expect(addSub(store, { endpoint: "http://x", keys: { p256dh: "a", auth: "b" } }, "public", 1)).rejects.toThrow(/형식/);
  });
});

describe("받는 사람 범위: 테스트·시스템 경고는 절대 공개 구독자에게 가지 않는다 (2026-11-04)", () => {
  async function twoSubs() {
    const store = new MemoryStore();
    const owner = await fakeBrowser(), pub = await fakeBrowser();
    pub.sub.endpoint = "https://push.example/send/public-1";
    await addSub(store, owner.sub, "owner", 1);
    await addSub(store, pub.sub, "public", 2);
    const hit: string[] = [];
    const f = (async (u: string) => { hit.push(u); return new Response("{}", { status: 201 }); }) as unknown as typeof fetch;
    return { store, owner, pub, hit, f };
  }
  it("audience 를 안 적으면(테스트 푸시·시스템 경고) 운영자 구독에만 간다", async () => {
    const { store, owner, pub, hit, f } = await twoSubs();
    await sendPush({ DASHBOARD_URL: "https://kew.example" } as any, { title: "테스트", body: "b", priority: 3 }, f, store);
    expect(hit).toContain(owner.sub.endpoint);
    expect(hit).not.toContain(pub.sub.endpoint);
  });
  it("audience: all 인 실제 알림은 유료(paid)·운영자에게만 — 무료 공개 구독은 받지 않는다 (11/4 무료 없음)", async () => {
    const { store, owner, pub, hit, f } = await twoSubs();
    const paid = await fakeBrowser();
    paid.sub.endpoint = "https://push.example/send/paid-1";
    await addSub(store, paid.sub, "paid", 3);
    await sendPush({ DASHBOARD_URL: "https://kew.example" } as any, { audience: "all", title: "3단계 위기", body: "b", priority: 4 }, f, store);
    expect(hit).toContain(owner.sub.endpoint);
    expect(hit).toContain(paid.sub.endpoint);
    expect(hit).not.toContain(pub.sub.endpoint);
  });
  it("테스트(기본 owner)는 유료 구독자에게도 가지 않는다", async () => {
    const { store, hit, f } = await twoSubs();
    const paid = await fakeBrowser();
    paid.sub.endpoint = "https://push.example/send/paid-2";
    await addSub(store, paid.sub, "paid", 3);
    await sendPush({ DASHBOARD_URL: "https://kew.example" } as any, { title: "🧪 테스트", body: "b", priority: 2 }, f, store);
    expect(hit).not.toContain(paid.sub.endpoint);
  });
  it("유료 등급은 public 재등록으로 내려가지 않는다", async () => {
    const store = new MemoryStore();
    const a = await fakeBrowser();
    await addSub(store, a.sub, "paid", 1);
    expect((await addSub(store, a.sub, "public", 2)).who).toBe("paid");
  });
  it("VAPID 서명은 푸시 서버마다 한 번 (구독자 수만큼 서명하지 않는다 — Workers 10ms CPU)", async () => {
    const store = new MemoryStore();
    const auths = new Set<string>();
    const f = (async (_u: string, init: any) => { auths.add(init.headers.Authorization); return new Response("", { status: 201 }); }) as unknown as typeof fetch;
    for (let i = 0; i < 5; i++) { const b = await fakeBrowser(); b.sub.endpoint = `https://web.push.apple.com/s${i}`; await addSub(store, b.sub, "paid", i); }
    const g = await fakeBrowser(); g.sub.endpoint = "https://fcm.googleapis.com/fcm/send/x"; await addSub(store, g.sub, "paid", 9);
    const r = await broadcastWebPush(store, "https://kew.example", { title: "t", body: "b" }, f, (s) => s.who === "paid");
    expect(r.sent).toBe(6);
    expect(auths.size).toBe(2); // 애플 한 번, 구글 한 번
  });
  it("실제 알림 중 단계 변화만 all 을 쓴다 — 코드 검사", async () => {
    const { readFileSync } = await import("node:fs");
    const src = (p: string) => readFileSync(new URL(`../src/${p}`, import.meta.url), "utf8");
    // 11/5: 고객 알림은 단계 변화만 — 사건 속보·심층 분석은 운영자에게만
    for (const p of ["core/phasealert.ts"]) expect(src(p), p).toMatch(/audience: "all"/);
    for (const p of ["worker/index.ts", "mcp/tools.ts", "core/pipeline.ts", "mcp/tools_deep.ts"]) expect(src(p), p).not.toMatch(/audience: "all"/);
  });
});

describe("같은 기기가 다시 등록하면 운영자로 올라간다 (11/4: 알림 켜기 → 로그인 순서라 public 으로 남았다)", () => {
  it("public → owner 로 올라가고, owner 는 public 으로 내려가지 않는다; 등록 시각은 처음 것", async () => {
    const store = new MemoryStore();
    const a = await fakeBrowser();
    expect((await addSub(store, a.sub, "public", 1)).who).toBe("public");
    expect((await addSub(store, a.sub, "owner", 2)).who).toBe("owner");
    expect((await addSub(store, a.sub, "public", 3)).who).toBe("owner");
    const [s] = await loadSubs(store);
    expect(s).toMatchObject({ who: "owner", at: 1 });
    expect(await loadSubs(store)).toHaveLength(1);
  });
});
