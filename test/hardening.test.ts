// 2026-12-17 전체 점검에서 나온 '확실하고 급한' 문제들의 되풀이 방지 테스트.
// 진짜 Worker 입구를 메모리 데이터베이스 위에서 돌린다 (test/helpers/worker.ts) — 길(route) 순서·로그인 문·시험 서버 차단처럼
// 함수 단위 테스트로는 보이지 않던 것들을 본다.
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MemoryStore } from "../src/core/store.js";
import { FRESH_UNPAID_MAX, createOrder, handlePayAppNotice, loadOrders, markOwn, ordersToKeep, paidOrderByCode, payAppConfig, type Order } from "../src/core/billing.js";
import { addSub, loadSubs } from "../src/core/webpush.js";
import { postWithRetry, sendPush } from "../src/core/notify.js";
import { APPROVALS_KEY, loadApprovals, type Approval } from "../src/core/phasealert.js";
import { attachStartReport } from "../src/core/billing.js";
import { snapshotForPurchase, saveCurrent } from "../src/core/reports.js";
import { isReadSql } from "../src/worker/readonly.js";
import { stagingBlocks } from "../src/worker/index.js";
import { PAY, fakeDevice, fakeNet, makeWorker } from "./helpers/worker.js";

afterEach(() => vi.unstubAllGlobals());

const cfg = payAppConfig(PAY)!;
const T0 = Date.UTC(2026, 11, 17, 3, 0, 0);
const paidForm = (orderId: string, mulNo = "9001") => ({ userid: cfg.userid, linkkey: cfg.linkkey, linkval: cfg.linkval, var1: orderId, price: "4900", pay_state: "4", mul_no: mulNo });

/** 결제까지 끝난 주문 하나 */
async function paidOrder(store: Parameters<typeof createOrder>[0], now = T0, mulNo = "9001"): Promise<Order> {
  const o = await createOrder(store, now);
  const r = await handlePayAppNotice(store, cfg, paidForm(o.orderId, mulNo), now + 1000);
  expect(r.reply).toBe("SUCCESS");
  return (await loadOrders(store)).find((x) => x.orderId === o.orderId)!;
}

describe("시험 서버는 진짜 손님에게 아무것도 보낼 수 없다 (본 서버 데이터베이스를 읽기 때문에 구독 목록·승인 대기가 그대로 보인다)", () => {
  it("sendPush 는 시험 서버에서 어떤 채널로도 내보내지 않는다 — 손님용(all)도 운영자용도", async () => {
    const store = new MemoryStore();
    const dev = await fakeDevice("customer-1");
    await addSub(store, dev.sub, "paid", T0);
    const net = fakeNet();
    for (const audience of ["all", "owner"] as const) {
      const res = await sendPush({ STAGING: "1", BARK_KEY: "k", NTFY_TOPIC: "t", DASHBOARD_URL: "https://staging.koreasiren.com" }, { audience, title: "3단계 위기", body: "b", priority: 4 }, net.fn, store);
      expect(res).toEqual([{ channel: "staging", ok: false, error: expect.stringContaining("시험 서버") }]);
    }
    expect(net.calls).toHaveLength(0);
  });

  it("시험 서버에서 [손님에게 보내기]를 눌러도 403 이고 손님 기기로 나가는 요청이 0건이다", async () => {
    const w = await makeWorker({ STAGING: "1" });
    const dev = await fakeDevice("customer-1");
    await addSub(w.store, dev.sub, "paid", T0);
    const ap: Approval = { id: "ap_test1", at: T0, title: "3단계 위기 25% 나빠짐 · 2단계 긴장에서", body: "본문", priority: 4, eventId: "phase:3", status: "pending" };
    await w.store.setKv(APPROVALS_KEY, JSON.stringify([ap]));
    w.net.calls.length = 0;
    for (const [method, path, body] of [
      ["POST", "/api/ops/approvals", { id: "ap_test1", send: true }],
      ["POST", "/api/ops/test-alert?force=1", {}],
      ["POST", "/api/ops/phase-correction", { send: true, title: "t", body: "b" }],
      ["POST", "/api/test-push", {}],
      ["POST", "/api/billing/refund", { orderId: "x" }],
      ["POST", "/api/billing/activate", { code: "AAAA-BBBB-CCCC", subscription: dev.sub }],
      ["POST", "/api/run", {}],
    ] as const) {
      const r = await w.call(method, path, { auth: true, body });
      expect(r.status, path).toBe(403);
      expect(r.json.error, path).toBe("staging_readonly");
    }
    expect(w.net.calls).toHaveLength(0);
    expect((await loadApprovals(w.store))[0].status).toBe("pending");
  });

  it("읽기 요청과 분석관 연결(/mcp)은 시험 서버에서도 막지 않는다", () => {
    expect(stagingBlocks("GET", "/api/state")).toBe(false);
    expect(stagingBlocks("HEAD", "/ops")).toBe(false);
    expect(stagingBlocks("POST", "/mcp/secret")).toBe(false);
    expect(stagingBlocks("POST", "/api/ops/approvals")).toBe(true);
    expect(stagingBlocks("DELETE", "/api/anything")).toBe(true);
  });

  it("읽기 전용 저장소: 읽기로 시작하는 쓰기(WITH … DELETE)도 버리고, 저장소 코드의 모든 읽기 문은 그대로 통과한다", () => {
    expect(isReadSql("WITH x AS (SELECT 1) DELETE FROM kv")).toBe(false);
    expect(isReadSql("SELECT v FROM kv WHERE k = ?")).toBe(true);
    expect(isReadSql("  select 1; DROP TABLE kv")).toBe(false);
    expect(isReadSql("INSERT OR REPLACE INTO kv (k, v) VALUES (?, ?)")).toBe(false);
    const src = readFileSync(new URL("../src/worker/d1store.ts", import.meta.url), "utf8");
    const reads = [...src.matchAll(/prepare\(\s*(["'`])((?:SELECT|WITH)\b[\s\S]*?)\1/g)].map((m) => m[2]);
    expect(reads.length).toBeGreaterThan(8);
    for (const sql of reads) expect(isReadSql(sql), sql.slice(0, 80)).toBe(true);
  });
});

describe("구독 갱신 길은 손님 폰이 쓸 수 있어야 한다 (11/24 에 넣은 장치가 로그인 문 뒤에 있어 한 번도 동작하지 않았다)", () => {
  it("로그인 없이: 옛 주소를 알면 새 주소로 바뀌고(등급 유지·주문의 기기 목록도), 모르는 주소면 아무것도 바뀌지 않는다", async () => {
    const w = await makeWorker();
    const o = await paidOrder(w.store);
    const oldDev = await fakeDevice("old"), newDev = await fakeDevice("new");
    const act = await w.call("POST", "/api/billing/activate", { body: { code: o.code, subscription: oldDev.sub, quiet: true } });
    expect(act.status).toBe(200);
    const r = await w.call("POST", "/api/push/renew", { body: { old: oldDev.sub.endpoint, subscription: newDev.sub } });
    expect(r.status).toBe(200);
    expect(r.json).toEqual({ ok: true });
    const subs = await loadSubs(w.store);
    expect(subs.map((s) => [s.endpoint, s.who])).toEqual([[newDev.sub.endpoint, "paid"]]);
    expect((await loadOrders(w.store)).find((x) => x.orderId === o.orderId)!.devices).toEqual([newDev.sub.endpoint]);
    const stranger = await fakeDevice("stranger");
    const no = await w.call("POST", "/api/push/renew", { body: { old: "https://push.example/send/unknown", subscription: stranger.sub } });
    expect(no.json).toEqual({ ok: false });
    expect((await loadSubs(w.store)).map((s) => s.endpoint)).toEqual([newDev.sub.endpoint]);
  });

  it("길 규칙: 서비스 워커가 부르는 주소는 모두 운영자 로그인 문보다 앞에 있다", () => {
    const sw = readFileSync(new URL("../src/worker/pwa.ts", import.meta.url), "utf8");
    const idx = readFileSync(new URL("../src/worker/index.ts", import.meta.url), "utf8");
    const gate = idx.indexOf('if (!authed) return json({ error: "unauthorized" }, 401);');
    expect(gate).toBeGreaterThan(0);
    const start = sw.indexOf("SERVICE_WORKER_JS");
    const called = [...sw.slice(start).matchAll(/fetch\("(\/api\/[a-z/-]+)"/g)].map((m) => m[1]);
    expect(called).toContain("/api/push/renew");
    for (const path of new Set(called)) {
      const at = idx.indexOf(`url.pathname === "${path}"`);
      expect(at, path).toBeGreaterThan(0);
      expect(at, `${path} 는 로그인 문 앞에 있어야 한다`).toBeLessThan(gate);
    }
  });
});

describe("결제한 주문은 어떤 경우에도 밀려나지 않는다 (전에는 '최근 5,000건'만 남겨, 로그인 없이 만드는 미결제 주문으로 밀어낼 수 있었다)", () => {
  it("미결제 주문 6,000건이 쏟아져도 결제한 손님의 코드는 그대로이고, 미결제 주문은 정해 둔 수만 남는다", async () => {
    const store = new MemoryStore();
    const paid = await paidOrder(store);
    // 저장 규칙만 본다 (6,000번을 실제로 저장하면 느리다): 같은 규칙을 큰 목록에 한 번에 적용
    const flood: Order[] = Array.from({ length: 6000 }, (_, i) => ({ orderId: `kew_flood_${i}`, claim: "c", amount: 4900, status: "created", createdAt: T0 + 2000 + i, devices: [] }));
    const kept = ordersToKeep([...(await loadOrders(store)), ...flood], T0 + 10_000);
    expect(kept.find((o) => o.orderId === paid.orderId)?.code).toBe(paid.code);
    expect(kept.filter((o) => o.status === "created")).toHaveLength(FRESH_UNPAID_MAX);
    expect(kept.filter((o) => o.status === "created").at(-1)!.orderId).toBe("kew_flood_5999"); // 가장 새 것이 남는다
    // 실제 저장 길로도: 400건을 만든 뒤에도 코드가 유효하다
    for (let i = 0; i < 400; i++) await createOrder(store, T0 + 20_000 + i);
    expect((await paidOrderByCode(store, paid.code!))?.orderId).toBe(paid.orderId);
    expect((await loadOrders(store)).filter((o) => o.status === "created").length).toBeLessThanOrEqual(FRESH_UNPAID_MAX);
  });

  it("환불·취소된 주문도 남는다 (환불 기록과 매출 합계의 근거)", () => {
    const orders: Order[] = [
      { orderId: "a", claim: "c", amount: 4900, status: "refunded", createdAt: 1, devices: [] },
      { orderId: "b", claim: "c", amount: 4900, status: "failed", createdAt: 2, devices: [] },
      { orderId: "c", claim: "c", amount: 4900, status: "created", createdAt: 3, devices: [] }, // 하루 넘은 미결제 — 버린다
    ];
    expect(ordersToKeep(orders, 3 + 25 * 3600_000).map((o) => o.orderId)).toEqual(["a", "b"]);
  });

  it("결제 링크를 받은 주문(번호 있음)은 다음 날 결제해도 코드가 나온다", async () => {
    const store = new MemoryStore();
    const o = await createOrder(store, T0);
    const req = await handlePayAppNotice(store, cfg, { ...paidForm(o.orderId, "7001"), pay_state: "1" }, T0 + 5000);
    expect(req).toMatchObject({ reply: "SUCCESS", action: "requested" });
    await createOrder(store, T0 + 26 * 3600_000); // 다음 날 다른 사람이 주문을 만들며 목록이 다시 저장된다
    const paid = await handlePayAppNotice(store, cfg, paidForm(o.orderId, "7001"), T0 + 26 * 3600_000 + 1000);
    expect(paid).toMatchObject({ reply: "SUCCESS", action: "paid" });
    expect((paid as { order: Order }).order.code).toMatch(/^[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$/);
  });
});

describe("테스트 알림은 그냥은 손님에게 나가지 않는다", () => {
  it("운영자 본인 결제 1 + 실제 손님 1: 부르면 승인 요청만 생기고 손님 기기로 나간 요청은 0건 (force 를 붙여도 같다)", async () => {
    const w = await makeWorker();
    const own = await paidOrder(w.store, T0, "1");
    await markOwn(w.store, { orderId: own.orderId }, true, T0 + 2000);
    const real = await paidOrder(w.store, T0 + 3000, "2");
    const dev = await fakeDevice("customer-1");
    expect((await w.call("POST", "/api/billing/activate", { body: { code: real.code, subscription: dev.sub, quiet: true } })).status).toBe(200);
    w.net.calls.length = 0;
    for (const path of ["/api/ops/test-alert", "/api/ops/test-alert?force=1"]) {
      const r = await w.call("POST", path, { auth: true, body: {} });
      expect(r.status).toBe(200);
      expect(r.json).toMatchObject({ requested: true, sentToCustomers: false });
    }
    expect(w.net.to("https://push.example/")).toHaveLength(0);
    expect((await loadApprovals(w.store)).map((a) => a.status)).toEqual(["pending", "pending"]);
  });
});

describe("알림 묶음(tag)이 기기까지 전달된다 (전에는 모두 'kew' 로 나가, 테스트·운영자 알림이 읽지 않은 실제 알림을 잠금화면에서 덮어썼다)", () => {
  it("테스트는 kew-test, 묶음을 정하지 않은 알림은 kew — 손님 기기가 받는 값으로 확인", async () => {
    const store = new MemoryStore();
    const dev = await fakeDevice("customer-1");
    await addSub(store, dev.sub, "paid", T0);
    const net = fakeNet();
    await sendPush({ DASHBOARD_URL: "https://koreasiren.com" }, { audience: "all", title: "🧪 테스트", body: "b", priority: 2, tag: "kew-test" }, net.fn, store);
    await sendPush({ DASHBOARD_URL: "https://koreasiren.com" }, { audience: "all", title: "3단계 위기", body: "b", priority: 4 }, net.fn, store);
    const got = await Promise.all(net.to(dev.sub.endpoint).map((c) => dev.decrypt(c.body as Uint8Array)));
    expect(got.map((g) => g.tag)).toEqual(["kew-test", "kew"]);
  });
});

describe("답하지 않는 채널에 매달리지 않는다", () => {
  it("푸시 채널 요청에는 시간 제한이 붙는다", async () => {
    let seen: AbortSignal | null | undefined;
    const f = (async (_u: unknown, init?: RequestInit) => { seen = init?.signal; return new Response("ok"); }) as typeof fetch;
    await postWithRetry(f, "https://api.day.app/push", { method: "POST", body: "{}" });
    expect(seen).toBeInstanceOf(AbortSignal);
  });
});

describe("리포트 화면: 기사 제목에 $' 같은 글자가 있어도 화면이 깨지지 않는다", () => {
  it("얼린 상태에 $' · $` · $& · $$ 가 있어도 끼워 넣은 상태가 그대로 읽힌다", async () => {
    const w = await makeWorker();
    const o = await paidOrder(w.store);
    const risk = { phase: 2, phaseLabel: "긴장", headline: "h", clash30d: { low: 1, high: 5, point: 3 }, war30d: { low: 0, high: 1, point: 0.5 }, usual: { clash: 3, war: 0.5 }, phaseReasons: [], tripwires: [] };
    await saveCurrent(w.store, risk as never, T0);
    const tricky = "관세 $1 trillion$' 합의 $` 뒤 $& 그리고 $$ </script>";
    const first = await snapshotForPurchase(w.store, T0 + 5000, { events: [{ title: tricky }], note: tricky });
    expect(first).toBeTruthy();
    await attachStartReport(w.store, o.orderId, first!.id, T0 + 6000);
    const page = await w.call("GET", `/r/${first!.id}?code=${o.code}`);
    expect(page.status).toBe(200);
    const m = /window\.__KEW_STATE__=(.*?);<\/script>/s.exec(page.text);
    expect(m).toBeTruthy();
    const state = JSON.parse(m![1]);
    expect(state.note).toBe(tricky);
    expect(state.events[0].title).toBe(tricky);
    expect(page.text.split("window.__KEW_STATE__=").length).toBe(2); // 상태가 한 번만 들어간다 (나머지 화면이 복제돼 끼어들지 않는다)
  });
});

describe("알림함: 서버가 잠깐 답하지 못했다고 결제 코드를 지우지 않는다", () => {
  it("틀린 코드에만 invalid 표시가 오고, 화면은 그 표시가 있을 때만 저장된 코드를 지운다", async () => {
    const w = await makeWorker();
    const r = await w.call("GET", "/api/me?code=AAAA-BBBB-CCCC");
    expect(r.status).toBe(404);
    expect(r.json.invalid).toBe(true);
    const me = readFileSync(new URL("../src/worker/me.ts", import.meta.url), "utf8");
    const removals = [...me.matchAll(/localStorage\.removeItem\("kew_code"\)/g)].length;
    expect(me).toContain("if(r.status===404&&me.invalid){");
    // /api/me 응답 처리에서 조건 없이 지우던 줄이 없어야 한다
    expect(me).not.toContain('if(!r.ok){try{localStorage.removeItem("kew_code")}');
    expect(removals).toBeGreaterThan(0);
  });
});

describe("저장소 한도가 빠듯해도 단계 판정과 손님 알림 판단은 멈추지 않는다", () => {
  it("5분 판정 블록의 입구가 한도 여유(tight)에 묶여 있지 않다", () => {
    const idx = readFileSync(new URL("../src/worker/index.ts", import.meta.url), "utf8");
    expect(idx).toMatch(/if \(ctrl\.cron === "\*\/5 \* \* \* \*"\) \{/);
    expect(idx).not.toMatch(/ctrl\.cron === "\*\/5 \* \* \* \*" && !tight/);
  });
});

describe("결제: 결제 하나로 코드 하나, 평소와 다른 통보는 받되 운영자에게 알린다", () => {
  const hashedForm = async (orderId: string, mulNo: string, at: number, over: Record<string, string> = {}) => {
    const { payAppHash, payAppTime } = await import("../src/core/billing.js");
    const responsedate = payAppTime(at);
    return { ...paidForm(orderId, mulNo), responsedate, hash: await payAppHash(cfg.userid, responsedate, cfg.requestkey), ...over };
  };

  it("진짜 결제 통보 하나를 주문번호만 바꿔 다시 보내도 코드는 하나뿐이다 (결제번호는 한 주문에만 쓰인다)", async () => {
    const store = new MemoryStore();
    const a = await paidOrder(store, T0, "5001");
    const b = await createOrder(store, T0 + 5000);
    const again = await handlePayAppNotice(store, cfg, paidForm(b.orderId, "5001"), T0 + 6000);
    expect(again).toMatchObject({ reply: "FAIL", reason: "이미 다른 주문에 쓰인 결제번호" });
    const orders = await loadOrders(store);
    expect(orders.find((o) => o.orderId === b.orderId)).toMatchObject({ status: "created" });
    expect(orders.filter((o) => o.code)).toHaveLength(1);
    // 같은 주문의 같은 통보가 다시 오는 것(페이앱의 재전송)은 그대로 받는다 — 코드는 그대로
    const same = await handlePayAppNotice(store, cfg, paidForm(a.orderId, "5001"), T0 + 7000);
    expect(same).toMatchObject({ reply: "SUCCESS", action: "already" });
    expect((same as { order: Order }).order.code).toBe(a.code);
  });

  it("통보의 생김새를 쌓아 둔다: 상태별로 몇 번·해시가 있었는지·어떤 칸이 왔는지 (값은 남기지 않는다)", async () => {
    const { NOTICE_SHAPE_KEY, loadNoticeShape } = await import("../src/core/billing.js");
    const store = new MemoryStore();
    const o = await createOrder(store, T0);
    await handlePayAppNotice(store, cfg, { ...paidForm(o.orderId, "6001"), pay_state: "1" }, T0 + 1000, { from: "AS4766" });
    await handlePayAppNotice(store, cfg, await hashedForm(o.orderId, "6001", T0 + 2000), T0 + 2000, { from: "AS4766" });
    const shape = await loadNoticeShape(store);
    expect(shape.states["1"]).toMatchObject({ n: 1, hashed: 0 });
    expect(shape.states["4"]).toMatchObject({ n: 1, hashed: 1 });
    expect(shape.states["4"].fields).toContain("hash");
    expect(shape.from).toEqual({ AS4766: 1 }); // 보낸 곳은 돈이 오간 통보만 센다
    const raw = (await store.getKv(NOTICE_SHAPE_KEY))!;
    for (const secret of [cfg.linkkey, cfg.linkval, cfg.requestkey]) expect(raw).not.toContain(secret);
    // 거절된 통보는 쌓지 않는다 (꾸며 낸 통보로 '평소'를 바꿀 수 없게)
    await handlePayAppNotice(store, cfg, { ...paidForm("kew_none", "1"), linkval: "wrong" }, T0 + 3000, { from: "AS1" });
    expect((await loadNoticeShape(store)).from).toEqual({ AS4766: 1 });
  });

  it("늘 해시가 오다가 해시 없는 결제완료가 오면: 받는다(결제를 막지 않는다) + 평소와 다르다고 알려 준다. 처음 보는 곳에서 와도 같다", async () => {
    const store = new MemoryStore();
    for (let i = 0; i < 3; i++) {
      const o = await createOrder(store, T0 + i * 10_000);
      const r = await handlePayAppNotice(store, cfg, await hashedForm(o.orderId, `70${i}`, T0 + i * 10_000 + 1000), T0 + i * 10_000 + 1000, { from: "AS4766" });
      expect(r).toMatchObject({ reply: "SUCCESS", action: "paid" });
      expect((r as { unusual?: string }).unusual).toBeUndefined();
    }
    const bare = await createOrder(store, T0 + 60_000);
    const r1 = await handlePayAppNotice(store, cfg, paidForm(bare.orderId, "801"), T0 + 61_000, { from: "AS4766" });
    expect(r1).toMatchObject({ reply: "SUCCESS", action: "paid", unusual: "지금까지는 해시가 늘 있었는데 이번에는 없어요" });
    expect((r1 as { order: Order }).order.code).toBeTruthy();
    // 해시 없는 통보가 한 번 온 뒤에는 '늘 있었다'가 아니다 — 같은 까닭으로 계속 울리지 않는다. 처음 보는 곳이면 그것을 알린다
    const other = await createOrder(store, T0 + 70_000);
    const r2 = await handlePayAppNotice(store, cfg, paidForm(other.orderId, "802"), T0 + 71_000, { from: "AS9999" });
    expect(r2).toMatchObject({ reply: "SUCCESS", action: "paid", unusual: "처음 보는 곳에서 온 통보예요" });
  });

  it("잠금(PAYAPP_REQUIRE_HASH): 켜면 해시 없는 결제완료·취소는 거절하고, 요청 단계(결제 전)는 그대로 받는다", async () => {
    const store = new MemoryStore();
    const o = await createOrder(store, T0);
    expect(await handlePayAppNotice(store, cfg, { ...paidForm(o.orderId, "901"), pay_state: "1" }, T0 + 1000, { requireHash: true })).toMatchObject({ reply: "SUCCESS", action: "requested" });
    expect(await handlePayAppNotice(store, cfg, paidForm(o.orderId, "901"), T0 + 2000, { requireHash: true })).toMatchObject({ reply: "FAIL", reason: "결제완료·취소 통보에 해시가 없음" });
    expect(await handlePayAppNotice(store, cfg, await hashedForm(o.orderId, "901", T0 + 3000), T0 + 3000, { requireHash: true })).toMatchObject({ reply: "SUCCESS", action: "paid" });
  });

  it("운영자 길: 평소와 다른 결제완료 통보가 오면 운영자에게만 '확인해 주세요' 알림이 간다", async () => {
    const w = await makeWorker({ BARK_KEY: "k" });
    const { NOTICE_SHAPE_KEY } = await import("../src/core/billing.js");
    await w.store.setKv(NOTICE_SHAPE_KEY, JSON.stringify({ states: { "4": { n: 5, hashed: 5, at: T0, fields: [] } }, from: {} }));
    const o = await createOrder(w.store, Date.now());
    w.net.calls.length = 0;
    const r = await w.call("POST", "/api/billing/payapp-notify", { form: paidForm(o.orderId, "9100") });
    expect(r.text).toBe("SUCCESS");
    const titles = w.net.to("https://api.day.app/").map((c) => JSON.parse(c.body as string).title as string);
    expect(titles.some((t) => t.includes("평소와 다른 결제 통보"))).toBe(true);
    expect(titles.every((t) => t.startsWith("👤 나에게만"))).toBe(true);
  });
});

describe("같은 순간에 두 요청이 같은 목록을 고쳐도 한쪽이 사라지지 않는다 (전에는 '읽고 → 고치고 → 통째로 쓰기'라 나중 것이 앞의 것을 덮었다)", () => {
  it("결제 통보 두 건이 동시에 와도 두 주문 모두 결제됨으로 남고 코드가 둘 다 나온다", async () => {
    const store = new MemoryStore();
    const a = await createOrder(store, T0), b = await createOrder(store, T0 + 1);
    const [ra, rb] = await Promise.all([
      handlePayAppNotice(store, cfg, paidForm(a.orderId, "3001"), T0 + 1000),
      handlePayAppNotice(store, cfg, paidForm(b.orderId, "3002"), T0 + 1000),
    ]);
    expect(ra).toMatchObject({ reply: "SUCCESS", action: "paid" });
    expect(rb).toMatchObject({ reply: "SUCCESS", action: "paid" });
    const orders = await loadOrders(store);
    expect(orders.filter((o) => o.status === "paid").map((o) => o.orderId).sort()).toEqual([a.orderId, b.orderId].sort());
    expect(new Set(orders.map((o) => o.code)).size).toBe(2);
  });

  it("결제 통보와 새 주문 만들기가 겹쳐도 결제가 사라지지 않는다 (진짜 데이터베이스 길로)", async () => {
    const w = await makeWorker();
    const o = await createOrder(w.store, T0);
    const results = await Promise.all([
      handlePayAppNotice(w.store, cfg, paidForm(o.orderId, "3101"), T0 + 1000),
      ...Array.from({ length: 12 }, (_, i) => createOrder(w.store, T0 + 2000 + i)),
    ]);
    expect(results[0]).toMatchObject({ reply: "SUCCESS", action: "paid" });
    const orders = await loadOrders(w.store);
    expect(orders.find((x) => x.orderId === o.orderId)).toMatchObject({ status: "paid" });
    expect(orders).toHaveLength(13);
  });

  it("손님 기기 여러 대가 동시에 알림을 켜도 모두 목록에 남는다", async () => {
    const w = await makeWorker();
    const devs = await Promise.all(Array.from({ length: 10 }, (_, i) => fakeDevice(`d${i}`)));
    await Promise.all(devs.map((d, i) => addSub(w.store, d.sub, "paid", T0 + i)));
    expect((await loadSubs(w.store)).map((s) => s.endpoint).sort()).toEqual(devs.map((d) => d.sub.endpoint).sort());
  });

  it("발송 결과를 적는 사이에 새로 켠 기기가 지워지지 않는다", async () => {
    const { broadcastWebPush } = await import("../src/core/webpush.js");
    const store = new MemoryStore();
    const old = await fakeDevice("old"), late = await fakeDevice("late");
    await addSub(store, old.sub, "paid", T0);
    let added = false;
    const net = fakeNet((url) => { if (url === old.sub.endpoint && !added) { added = true; void addSub(store, late.sub, "paid", T0 + 1); } return new Response("gone", { status: 410 }); });
    const r = await broadcastWebPush(store, "mailto:x@example.com", { title: "t", body: "b" }, net.fn);
    await vi.waitFor(async () => expect((await loadSubs(store)).map((s) => s.endpoint)).toEqual([late.sub.endpoint]));
    expect(r).toMatchObject({ removed: 1, failed: 1 });
  });

  it("저장 충돌이 끝없이 이어지면 조용히 덮어쓰지 않고 실패를 알린다", async () => {
    const { updateJson } = await import("../src/core/store.js");
    const store = new MemoryStore();
    await store.setKv("k", "[]");
    const busy = { getKv: (k: string) => store.getKv(k), setKv: (k: string, v: string) => store.setKv(k, v), casKv: async () => false };
    await expect(updateJson<number[], void>(busy, "k", () => [], (cur) => ({ next: [...cur, 1], result: undefined }))).rejects.toThrow(/저장 충돌/);
    expect(await store.getKv("k")).toBe("[]");
  });
});
